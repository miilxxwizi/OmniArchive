//! Планы и задачи: задачи канбан-доски, её колонки, проекты и настройки раздела.
//!
//! Всё лежит в `<локальные данные приложения>/planner`:
//! - `tasks/<id>.json` — задача целиком (название, описание, статус, срок, подзадачи, вложения —
//!   ссылки на файлы Проводника, заметки, материалы Архива и чаты);
//! - `docs/<ключ>.json` — доска (`board`: колонки и проекты) и настройки (`settings`);
//! - `trash/` — задачи, удалённые в этом сеансе (удаление можно отменить до перезапуска).
//!
//! Формат задач ведёт веб-часть (js/sections/planner/store.js): здесь это JSON без схемы,
//! проверяются только имена файлов и размер.

use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

const MAX_DOC: usize = 4 << 20; // предел одной задачи или документа в JSON

struct Paths {
    root: PathBuf,
    tasks: PathBuf,
    docs: PathBuf,
    trash: PathBuf,
}

impl Paths {
    fn at(root: &Path) -> Paths {
        Paths {
            root: root.to_path_buf(),
            tasks: root.join("tasks"),
            docs: root.join("docs"),
            trash: root.join("trash"),
        }
    }

    fn of<R: Runtime>(app: &AppHandle<R>) -> Result<Paths, String> {
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("не найдена папка данных приложения: {e}"))?
            .join("planner");
        let paths = Paths::at(&root);
        paths.ensure()?;
        Ok(paths)
    }

    fn ensure(&self) -> Result<(), String> {
        for dir in [&self.tasks, &self.docs, &self.trash] {
            fs::create_dir_all(dir).map_err(|e| format!("не удалось создать папку планов: {e}"))?;
        }
        Ok(())
    }
}

/// Имя задачи или документа: латиница, цифры, «-» и «_», не длиннее 64 символов.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("не удалось сохранить задачи: {e}");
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
        return Err("задача слишком большая — сократите описание или список подзадач".into());
    }
    Ok(bytes)
}

// ───────── команды ─────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannerInfo {
    dir: String,
    tasks: Vec<Value>,
    docs: Map<String, Value>,
}

/// Все задачи и документы раздела.
#[tauri::command]
pub async fn planner_load(app: AppHandle) -> Result<PlannerInfo, String> {
    let paths = Paths::of(&app)?;
    Ok(load(&paths))
}

fn load(paths: &Paths) -> PlannerInfo {
    let tasks = read_dir_json(&paths.tasks).into_iter().map(|(_, v)| v).collect();
    let docs = read_dir_json(&paths.docs).into_iter().collect();
    PlannerInfo { dir: paths.root.to_string_lossy().into_owned(), tasks, docs }
}

/// Сохраняет задачу целиком (поле `id` должно совпадать с именем).
#[tauri::command]
pub async fn planner_put(app: AppHandle, id: String, task: Value) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    put_task(&paths, &id, &task)
}

fn put_task(paths: &Paths, id: &str, task: &Value) -> Result<(), String> {
    if !valid_id(id) || task.get("id").and_then(Value::as_str) != Some(id) {
        return Err("неверный номер задачи".into());
    }
    write_atomic(&paths.tasks.join(format!("{id}.json")), &to_json(task)?)
}

/// Удаляет задачи в корзину сеанса.
#[tauri::command]
pub async fn planner_remove(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    remove_tasks(&paths, &ids)
}

fn remove_tasks(paths: &Paths, ids: &[String]) -> Result<(), String> {
    for id in ids.iter().filter(|id| valid_id(id)) {
        let from = paths.tasks.join(format!("{id}.json"));
        if from.exists() {
            fs::rename(&from, paths.trash.join(format!("{id}.json"))).map_err(|e| format!("не удалось удалить задачу: {e}"))?;
        }
    }
    Ok(())
}

/// Возвращает задачи из корзины сеанса.
#[tauri::command]
pub async fn planner_restore(app: AppHandle, ids: Vec<String>) -> Result<Vec<Value>, String> {
    let paths = Paths::of(&app)?;
    Ok(restore_tasks(&paths, &ids))
}

fn restore_tasks(paths: &Paths, ids: &[String]) -> Vec<Value> {
    let mut back = Vec::new();
    for id in ids.iter().filter(|id| valid_id(id)) {
        let from = paths.trash.join(format!("{id}.json"));
        let to = paths.tasks.join(format!("{id}.json"));
        if fs::rename(&from, &to).is_ok() {
            if let Some(v) = read_json(&to) {
                back.push(v);
            }
        }
    }
    back
}

/// Документ раздела (доска, настройки); `null` удаляет его.
#[tauri::command]
pub async fn planner_doc_put(app: AppHandle, key: String, value: Value) -> Result<(), String> {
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

/// При запуске: корзину прошлого сеанса удаляем окончательно.
pub fn cleanup<R: Runtime>(app: &AppHandle<R>) {
    let Ok(paths) = Paths::of(app) else { return };
    let _ = fs::remove_dir_all(&paths.trash);
    let _ = fs::create_dir_all(&paths.trash);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_paths(name: &str) -> Paths {
        let root = std::env::temp_dir().join(format!("omniarchive-planner-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = Paths::at(&root);
        paths.ensure().unwrap();
        paths
    }

    #[test]
    fn ids() {
        assert!(valid_id("t_lx2k9abc"));
        assert!(valid_id("board"));
        assert!(!valid_id(""));
        assert!(!valid_id("../t1"));
        assert!(!valid_id("a.b"));
        assert!(!valid_id(&"x".repeat(65)));
    }

    #[test]
    fn tasks_roundtrip_trash_restore() {
        let p = temp_paths("tasks");
        let task = json!({ "id": "t1", "title": "Доделать вёрстку главного меню", "status": "todo", "due": "2026-11-27" });
        put_task(&p, "t1", &task).unwrap();
        assert!(put_task(&p, "t2", &task).is_err(), "id в имени и в задаче должны совпадать");
        assert!(put_task(&p, "../t1", &json!({ "id": "../t1" })).is_err());
        put_doc(&p, "board", &json!({ "columns": [{ "id": "todo", "name": "Запланировано" }], "projects": [] })).unwrap();

        let info = load(&p);
        assert_eq!(info.tasks.len(), 1);
        assert_eq!(info.tasks[0]["title"], "Доделать вёрстку главного меню");
        assert_eq!(info.docs["board"]["columns"][0]["name"], "Запланировано");

        remove_tasks(&p, &["t1".into(), "missing".into()]).unwrap();
        assert!(load(&p).tasks.is_empty());
        let back = restore_tasks(&p, &["t1".into(), "missing".into()]);
        assert_eq!(back.len(), 1);
        assert_eq!(back[0]["due"], "2026-11-27");
        assert_eq!(load(&p).tasks.len(), 1);

        put_doc(&p, "board", &Value::Null).unwrap();
        assert!(load(&p).docs.is_empty());
        assert!(put_doc(&p, "../evil", &json!({})).is_err());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn broken_json_is_kept_aside() {
        let p = temp_paths("broken");
        fs::write(p.tasks.join("bad.json"), b"{ not json").unwrap();
        assert!(load(&p).tasks.is_empty());
        assert!(p.tasks.join("bad.bad").exists());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn oversized_task_is_rejected() {
        let p = temp_paths("big");
        let task = json!({ "id": "t1", "desc": "x".repeat(MAX_DOC + 1) });
        assert!(put_task(&p, "t1", &task).is_err());
        assert!(load(&p).tasks.is_empty());
        let _ = fs::remove_dir_all(&p.root);
    }
}
