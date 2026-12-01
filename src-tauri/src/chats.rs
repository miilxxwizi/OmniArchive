//! Чаты с ИИ: сохранённые диалоги, история запросов ИИ-панели, плагины и запуск приложений.
//!
//! Всё лежит в `<локальные данные приложения>/chats`:
//! - `list/<id>.json` — диалог целиком (сообщения, название, закрепление);
//! - `docs/<ключ>.json` — история запросов ИИ-панели (`history`) и установленные плагины (`plugins`);
//! - `trash/` — диалоги, удалённые в этом сеансе (удаление можно отменить до перезапуска);
//! - `apps/<id>.html` — приложения из «Генератора приложений», запущенные в чате; адрес для
//!   `<iframe>` — `http://omniapp.localhost/<id>`. Папка временная и чистится при запуске.
//!
//! Формат диалогов ведёт веб-часть (js/sections/chats/store.js): здесь это JSON без схемы,
//! проверяются только имена файлов и размер.

use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::http::{header, Request as HttpRequest, Response as HttpResponse, StatusCode};
use tauri::{AppHandle, Manager, Runtime};

/// Схема адресов запущенных приложений для `<iframe>`.
pub const PROTOCOL: &str = "omniapp";

const MAX_DOC: usize = 24 << 20; // предел одного диалога или документа в JSON
const MAX_APP: usize = 8 << 20; // предел одного приложения

struct Paths {
    root: PathBuf,
    list: PathBuf,
    docs: PathBuf,
    trash: PathBuf,
    apps: PathBuf,
}

impl Paths {
    fn at(root: &Path) -> Paths {
        Paths {
            root: root.to_path_buf(),
            list: root.join("list"),
            docs: root.join("docs"),
            trash: root.join("trash"),
            apps: root.join("apps"),
        }
    }

    fn of<R: Runtime>(app: &AppHandle<R>) -> Result<Paths, String> {
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("не найдена папка данных приложения: {e}"))?
            .join("chats");
        let paths = Paths::at(&root);
        paths.ensure()?;
        Ok(paths)
    }

    fn ensure(&self) -> Result<(), String> {
        for dir in [&self.list, &self.docs, &self.trash, &self.apps] {
            fs::create_dir_all(dir).map_err(|e| format!("не удалось создать папку чатов: {e}"))?;
        }
        Ok(())
    }
}

/// Имя диалога или документа: латиница, цифры, «-» и «_», не длиннее 64 символов.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("не удалось сохранить чаты: {e}");
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(fail)?;
    fs::rename(&tmp, path).map_err(fail)
}

fn read_json(path: &Path) -> Option<Value> {
    let bytes = fs::read(path).ok()?;
    match serde_json::from_slice(&bytes) {
        Ok(v) => Some(v),
        Err(_) => {
            // испорченный файл не затираем молча — откладываем копию рядом
            let _ = fs::copy(path, path.with_extension("bad"));
            None
        }
    }
}

/// Все `*.json` папки: имя файла без расширения → содержимое.
fn read_dir_json(dir: &Path) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else { return out };
    for e in entries.flatten() {
        let path = e.path();
        if path.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
        if !valid_id(&stem) {
            continue;
        }
        if let Some(v) = read_json(&path) {
            out.push((stem, v));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn to_json(value: &Value) -> Result<Vec<u8>, String> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_DOC {
        return Err("диалог слишком большой — начните новый чат".into());
    }
    Ok(bytes)
}

static SEQ: AtomicU32 = AtomicU32::new(0);

fn new_app_id() -> String {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("a{:x}{:04x}", ms, SEQ.fetch_add(1, Ordering::Relaxed) & 0xffff)
}

// ───────── команды ─────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatsInfo {
    dir: String,
    chats: Vec<Value>,
    docs: Map<String, Value>,
}

/// Все диалоги и документы раздела.
#[tauri::command]
pub async fn chats_load(app: AppHandle) -> Result<ChatsInfo, String> {
    let paths = Paths::of(&app)?;
    Ok(load(&paths))
}

fn load(paths: &Paths) -> ChatsInfo {
    let chats = read_dir_json(&paths.list).into_iter().map(|(_, v)| v).collect();
    let docs = read_dir_json(&paths.docs).into_iter().collect();
    ChatsInfo { dir: paths.root.to_string_lossy().into_owned(), chats, docs }
}

/// Сохраняет диалог целиком (поле `id` должно совпадать с именем).
#[tauri::command]
pub async fn chats_put(app: AppHandle, id: String, chat: Value) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    put_chat(&paths, &id, &chat)
}

fn put_chat(paths: &Paths, id: &str, chat: &Value) -> Result<(), String> {
    if !valid_id(id) || chat.get("id").and_then(Value::as_str) != Some(id) {
        return Err("неверный номер чата".into());
    }
    write_atomic(&paths.list.join(format!("{id}.json")), &to_json(chat)?)
}

/// Удаляет диалоги в корзину сеанса.
#[tauri::command]
pub async fn chats_remove(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    remove_chats(&paths, &ids)
}

fn remove_chats(paths: &Paths, ids: &[String]) -> Result<(), String> {
    for id in ids.iter().filter(|id| valid_id(id)) {
        let from = paths.list.join(format!("{id}.json"));
        if from.exists() {
            fs::rename(&from, paths.trash.join(format!("{id}.json"))).map_err(|e| format!("не удалось удалить чат: {e}"))?;
        }
    }
    Ok(())
}

/// Возвращает диалоги из корзины сеанса.
#[tauri::command]
pub async fn chats_restore(app: AppHandle, ids: Vec<String>) -> Result<Vec<Value>, String> {
    let paths = Paths::of(&app)?;
    Ok(restore_chats(&paths, &ids))
}

fn restore_chats(paths: &Paths, ids: &[String]) -> Vec<Value> {
    let mut back = Vec::new();
    for id in ids.iter().filter(|id| valid_id(id)) {
        let from = paths.trash.join(format!("{id}.json"));
        let to = paths.list.join(format!("{id}.json"));
        if fs::rename(&from, &to).is_ok() {
            if let Some(v) = read_json(&to) {
                back.push(v);
            }
        }
    }
    back
}

/// Документ раздела (история запросов, плагины); `null` удаляет его.
#[tauri::command]
pub async fn chats_doc_put(app: AppHandle, key: String, value: Value) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    put_doc(&paths, &key, &value)
}

fn put_doc(paths: &Paths, key: &str, value: &Value) -> Result<(), String> {
    if !valid_id(key) {
        return Err("неверное имя документа".into());
    }
    let path = paths.docs.join(format!("{key}.json"));
    if value.is_null() {
        let _ = fs::remove_file(path);
        return Ok(());
    }
    write_atomic(&path, &to_json(value)?)
}

/// Приложение из ответа модели для запуска в чате → имя для адреса `omniapp`.
#[tauri::command]
pub async fn chats_app_put(app: AppHandle, html: String) -> Result<String, String> {
    let paths = Paths::of(&app)?;
    put_app(&paths, &html)
}

fn put_app(paths: &Paths, html: &str) -> Result<String, String> {
    if html.trim().is_empty() || html.len() > MAX_APP {
        return Err("приложение пустое или больше 8 МБ".into());
    }
    let id = new_app_id();
    write_atomic(&paths.apps.join(format!("{id}.html")), html.as_bytes())?;
    Ok(id)
}

/// При запуске: корзину и запущенные приложения прошлого сеанса удаляем окончательно.
pub fn cleanup<R: Runtime>(app: &AppHandle<R>) {
    let Ok(paths) = Paths::of(app) else { return };
    for dir in [&paths.trash, &paths.apps] {
        let _ = fs::remove_dir_all(dir);
        let _ = fs::create_dir_all(dir);
    }
}

// ───────── протокол omniapp: приложение для <iframe> ─────────

/// Политика для приложения: свои скрипты и стили в странице, данные и картинки; без доступа к
/// приложению OmniArchive — его <iframe> в песочнице без allow-same-origin.
const APP_CSP: &str = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data: https:; \
style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; \
connect-src https: data: blob:; worker-src blob: data:; form-action 'none'; base-uri 'none'";

pub fn serve<R: Runtime>(app: &AppHandle<R>, request: &HttpRequest<Vec<u8>>) -> HttpResponse<Vec<u8>> {
    let plain = |status: StatusCode| HttpResponse::builder().status(status).body(Vec::new()).unwrap_or_default();
    let id = request.uri().path().trim_start_matches('/');
    if !valid_id(id) {
        return plain(StatusCode::NOT_FOUND);
    }
    let Ok(paths) = Paths::of(app) else { return plain(StatusCode::NOT_FOUND) };
    let Ok(body) = fs::read(paths.apps.join(format!("{id}.html"))) else { return plain(StatusCode::NOT_FOUND) };
    HttpResponse::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, APP_CSP)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .body(body)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_paths(name: &str) -> Paths {
        let root = std::env::temp_dir().join(format!("omniarchive-chats-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = Paths::at(&root);
        paths.ensure().unwrap();
        paths
    }

    #[test]
    fn ids() {
        assert!(valid_id("c_lq2x9a-1"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a.b"));
        assert!(!valid_id(&"x".repeat(65)));
    }

    #[test]
    fn chats_roundtrip_trash_restore() {
        let p = temp_paths("list");
        let chat = json!({ "id": "c1", "title": "План поездки", "messages": [{ "role": "user", "text": "Привет" }] });
        put_chat(&p, "c1", &chat).unwrap();
        assert!(put_chat(&p, "c2", &chat).is_err(), "id в имени и в чате должны совпадать");
        assert!(put_chat(&p, "../c1", &json!({ "id": "../c1" })).is_err());
        put_doc(&p, "history", &json!({ "items": [{ "q": "Что такое GGUF?" }] })).unwrap();

        let info = load(&p);
        assert_eq!(info.chats.len(), 1);
        assert_eq!(info.chats[0]["title"], "План поездки");
        assert_eq!(info.docs["history"]["items"][0]["q"], "Что такое GGUF?");

        remove_chats(&p, &["c1".into()]).unwrap();
        assert!(load(&p).chats.is_empty());
        let back = restore_chats(&p, &["c1".into(), "missing".into()]);
        assert_eq!(back.len(), 1);
        assert_eq!(load(&p).chats.len(), 1);

        put_doc(&p, "history", &Value::Null).unwrap();
        assert!(load(&p).docs.is_empty());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn broken_json_is_kept_aside() {
        let p = temp_paths("broken");
        fs::write(p.list.join("bad.json"), b"{ not json").unwrap();
        assert!(load(&p).chats.is_empty());
        assert!(p.list.join("bad.bad").exists());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn apps_get_fresh_names() {
        let p = temp_paths("apps");
        let a = put_app(&p, "<!doctype html><p>1</p>").unwrap();
        let b = put_app(&p, "<!doctype html><p>2</p>").unwrap();
        assert_ne!(a, b);
        assert!(valid_id(&a));
        assert_eq!(fs::read_to_string(p.apps.join(format!("{a}.html"))).unwrap(), "<!doctype html><p>1</p>");
        assert!(put_app(&p, "   ").is_err());
        let _ = fs::remove_dir_all(&p.root);
    }
}
