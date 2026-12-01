//! Заметки: страницы, словарь терминов, командные пространства и картинки заметок.
//!
//! Всё лежит в `<локальные данные приложения>/notes`:
//! - `pages/<id>.json` — заметка (свои и заметки командных пространств, которые ведёт этот компьютер);
//! - `docs/<ключ>.json` — словарь терминов, список пространств, чаты и копии чужих пространств;
//! - `media/<id>.<расширение>` — картинки заметок; для `<img>` — адрес `http://omninote.localhost/<id>`;
//! - `trash/` — заметки, удалённые в этом сеансе (удаление можно отменить до перезапуска).
//!
//! Формат заметок ведёт веб-часть (js/sections/notes/store.js): здесь это JSON без схемы,
//! проверяются только имена файлов и размер.

use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::http::{header, Request as HttpRequest, Response as HttpResponse, StatusCode};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, Runtime};

/// Схема адресов картинок заметок для `<img>`.
pub const PROTOCOL: &str = "omninote";

const MAX_PAGE: usize = 16 << 20; // предел одной заметки или документа в JSON
const MAX_MEDIA: usize = 48 << 20; // предел одной картинки
const MEDIA_EXT: [&str; 8] = ["png", "jpg", "gif", "webp", "bmp", "svg", "avif", "ico"];

struct Paths {
    root: PathBuf,
    pages: PathBuf,
    docs: PathBuf,
    media: PathBuf,
    trash: PathBuf,
}

impl Paths {
    fn at(root: &Path) -> Paths {
        Paths {
            root: root.to_path_buf(),
            pages: root.join("pages"),
            docs: root.join("docs"),
            media: root.join("media"),
            trash: root.join("trash"),
        }
    }

    fn of<R: Runtime>(app: &AppHandle<R>) -> Result<Paths, String> {
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("не найдена папка данных приложения: {e}"))?
            .join("notes");
        let paths = Paths::at(&root);
        paths.ensure()?;
        Ok(paths)
    }

    fn ensure(&self) -> Result<(), String> {
        for dir in [&self.pages, &self.docs, &self.media, &self.trash] {
            fs::create_dir_all(dir).map_err(|e| format!("не удалось создать папку заметок: {e}"))?;
        }
        Ok(())
    }
}

/// Имя заметки или документа: латиница, цифры, «-» и «_», не длиннее 64 символов.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Имя картинки: `<id>.<расширение из списка>`.
fn valid_media(name: &str) -> bool {
    match name.rsplit_once('.') {
        Some((stem, ext)) => valid_id(stem) && MEDIA_EXT.contains(&ext),
        None => false,
    }
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("не удалось сохранить заметки: {e}");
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
    if bytes.len() > MAX_PAGE {
        return Err("заметка слишком большая — уберите часть содержимого или картинок".into());
    }
    Ok(bytes)
}

static SEQ: AtomicU32 = AtomicU32::new(0);

fn new_media_id() -> String {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("m{:x}{:04x}", ms, SEQ.fetch_add(1, Ordering::Relaxed) & 0xffff)
}

// ───────── команды ─────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesInfo {
    dir: String,
    pages: Vec<Value>,
    docs: Map<String, Value>,
}

/// Все заметки и документы раздела.
#[tauri::command]
pub async fn notes_load(app: AppHandle) -> Result<NotesInfo, String> {
    let paths = Paths::of(&app)?;
    Ok(load(&paths))
}

fn load(paths: &Paths) -> NotesInfo {
    let pages = read_dir_json(&paths.pages).into_iter().map(|(_, v)| v).collect();
    let docs = read_dir_json(&paths.docs).into_iter().collect();
    NotesInfo { dir: paths.root.to_string_lossy().into_owned(), pages, docs }
}

/// Сохраняет заметку целиком (поле `id` должно совпадать с именем).
#[tauri::command]
pub async fn notes_put(app: AppHandle, id: String, page: Value) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    put_page(&paths, &id, &page)
}

fn put_page(paths: &Paths, id: &str, page: &Value) -> Result<(), String> {
    if !valid_id(id) || page.get("id").and_then(Value::as_str) != Some(id) {
        return Err("неверный номер заметки".into());
    }
    write_atomic(&paths.pages.join(format!("{id}.json")), &to_json(page)?)
}

/// Удаляет заметки в корзину сеанса.
#[tauri::command]
pub async fn notes_remove(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    remove_pages(&paths, &ids)
}

fn remove_pages(paths: &Paths, ids: &[String]) -> Result<(), String> {
    for id in ids.iter().filter(|id| valid_id(id)) {
        let from = paths.pages.join(format!("{id}.json"));
        if from.exists() {
            fs::rename(&from, paths.trash.join(format!("{id}.json"))).map_err(|e| format!("не удалось удалить заметку: {e}"))?;
        }
    }
    Ok(())
}

/// Возвращает заметки из корзины сеанса.
#[tauri::command]
pub async fn notes_restore(app: AppHandle, ids: Vec<String>) -> Result<Vec<Value>, String> {
    let paths = Paths::of(&app)?;
    Ok(restore_pages(&paths, &ids))
}

fn restore_pages(paths: &Paths, ids: &[String]) -> Vec<Value> {
    let mut back = Vec::new();
    for id in ids.iter().filter(|id| valid_id(id)) {
        let from = paths.trash.join(format!("{id}.json"));
        let to = paths.pages.join(format!("{id}.json"));
        if fs::rename(&from, &to).is_ok() {
            if let Some(v) = read_json(&to) {
                back.push(v);
            }
        }
    }
    back
}

/// Документ раздела (словарь, пространства, чаты); `null` удаляет его.
#[tauri::command]
pub async fn notes_doc_put(app: AppHandle, key: String, value: Value) -> Result<(), String> {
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

/// Картинка заметки: тело — байты, `x-ext` — расширение, `x-id` — имя (для картинок из
/// командного пространства — то же, что у владельца). → имя картинки.
#[tauri::command]
pub async fn notes_media_put(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("ожидались байты картинки".into()) };
    let head = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let paths = Paths::of(&app)?;
    put_media(&paths, data, head("x-ext").as_deref(), head("x-id").as_deref())
}

fn put_media(paths: &Paths, data: &[u8], ext: Option<&str>, id: Option<&str>) -> Result<String, String> {
    if data.is_empty() || data.len() > MAX_MEDIA {
        return Err("картинка пустая или больше 48 МБ".into());
    }
    let ext = ext.unwrap_or("png").to_ascii_lowercase();
    let ext = if ext == "jpeg" || ext == "jfif" { "jpg".to_string() } else { ext };
    let name = match id {
        Some(n) if valid_media(n) => n.to_string(),
        Some(_) => return Err("неверное имя картинки".into()),
        None => format!("{}.{ext}", new_media_id()),
    };
    if !valid_media(&name) {
        return Err("такой формат картинки не поддерживается".into());
    }
    let path = paths.media.join(&name);
    if !path.exists() {
        write_atomic(&path, data)?;
    }
    Ok(name)
}

/// Байты картинки (чтобы передать её участникам командного пространства).
#[tauri::command]
pub async fn notes_media_read(app: AppHandle, id: String) -> Result<Response, String> {
    if !valid_media(&id) {
        return Err("неверное имя картинки".into());
    }
    let paths = Paths::of(&app)?;
    fs::read(paths.media.join(&id)).map(Response::new).map_err(|_| "картинка не найдена".into())
}

/// Каких картинок из списка нет на этом компьютере.
#[tauri::command]
pub async fn notes_media_missing(app: AppHandle, ids: Vec<String>) -> Result<Vec<String>, String> {
    let paths = Paths::of(&app)?;
    Ok(ids.into_iter().filter(|id| valid_media(id) && !paths.media.join(id).exists()).collect())
}

/// Открывает ссылку из заметки в браузере по умолчанию (только http, https и mailto).
/// Синхронная команда: ShellExecute вызывается в главном потоке.
#[tauri::command]
pub fn notes_open_url(url: String) -> Result<(), String> {
    let u = url.trim();
    let lower = u.to_ascii_lowercase();
    let ok = (lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:"))
        && u.len() <= 2048
        && !u.chars().any(|c| c.is_control() || c == '"');
    if !ok {
        return Err("ссылку нельзя открыть".into());
    }
    crate::explorer::shell::open(Path::new(u)).map_err(|_| "не удалось открыть ссылку".into())
}

/// При запуске: корзину прошлого сеанса удаляем окончательно.
pub fn cleanup<R: Runtime>(app: &AppHandle<R>) {
    let Ok(paths) = Paths::of(app) else { return };
    let _ = fs::remove_dir_all(&paths.trash);
    let _ = fs::create_dir_all(&paths.trash);
}

// ───────── протокол omninote: картинки для <img> ─────────

pub fn serve<R: Runtime>(app: &AppHandle<R>, request: &HttpRequest<Vec<u8>>) -> HttpResponse<Vec<u8>> {
    let plain = |status: StatusCode| {
        HttpResponse::builder()
            .status(status)
            .body(Vec::new())
            .unwrap_or_default()
    };
    let name = request.uri().path().trim_start_matches('/');
    if !valid_media(name) {
        return plain(StatusCode::NOT_FOUND);
    }
    let Ok(paths) = Paths::of(app) else { return plain(StatusCode::NOT_FOUND) };
    let Ok(body) = fs::read(paths.media.join(name)) else { return plain(StatusCode::NOT_FOUND) };
    let mime = match name.rsplit_once('.').map(|x| x.1).unwrap_or_default() {
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    };
    let mut resp = HttpResponse::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        // имя картинки не меняется — содержимое можно кэшировать надолго
        .header(header::CACHE_CONTROL, "max-age=31536000, immutable");
    if mime == "image/svg+xml" {
        resp = resp.header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'");
    }
    resp.body(body).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_paths(name: &str) -> Paths {
        let root = std::env::temp_dir().join(format!("omniarchive-notes-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = Paths::at(&root);
        paths.ensure().unwrap();
        paths
    }

    #[test]
    fn ids_and_media_names() {
        assert!(valid_id("n_abc-123"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a.b"));
        assert!(!valid_id(&"x".repeat(65)));
        assert!(valid_media("m18c2f.png"));
        assert!(!valid_media("m18c2f.exe"));
        assert!(!valid_media("../m.png"));
        assert!(!valid_media("png"));
    }

    #[test]
    fn pages_roundtrip_trash_restore() {
        let p = temp_paths("pages");
        let page = json!({ "id": "n1", "title": "Архитектура", "blocks": [] });
        put_page(&p, "n1", &page).unwrap();
        assert!(put_page(&p, "n2", &page).is_err(), "id в имени и в заметке должны совпадать");
        assert!(put_page(&p, "../n1", &json!({ "id": "../n1" })).is_err());
        put_doc(&p, "terms", &json!({ "list": [{ "term": "API" }] })).unwrap();

        let info = load(&p);
        assert_eq!(info.pages.len(), 1);
        assert_eq!(info.pages[0]["title"], "Архитектура");
        assert_eq!(info.docs["terms"]["list"][0]["term"], "API");

        remove_pages(&p, &["n1".into()]).unwrap();
        assert!(load(&p).pages.is_empty());
        let back = restore_pages(&p, &["n1".into(), "missing".into()]);
        assert_eq!(back.len(), 1);
        assert_eq!(load(&p).pages.len(), 1);

        put_doc(&p, "terms", &Value::Null).unwrap();
        assert!(load(&p).docs.is_empty());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn broken_json_is_kept_aside() {
        let p = temp_paths("broken");
        fs::write(p.pages.join("bad.json"), b"{ not json").unwrap();
        assert!(load(&p).pages.is_empty());
        assert!(p.pages.join("bad.bad").exists());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn media_put_keeps_given_name() {
        let p = temp_paths("media");
        let a = put_media(&p, b"\x89PNG....", Some("PNG"), None).unwrap();
        assert!(a.ends_with(".png") && valid_media(&a));
        let b = put_media(&p, b"jpeg", Some("jpeg"), Some("mabc.jpg")).unwrap();
        assert_eq!(b, "mabc.jpg");
        assert!(put_media(&p, b"x", Some("exe"), None).is_err());
        assert!(put_media(&p, b"x", Some("png"), Some("../evil.png")).is_err());
        assert!(put_media(&p, b"", Some("png"), None).is_err());
        let _ = fs::remove_dir_all(&p.root);
    }
}
