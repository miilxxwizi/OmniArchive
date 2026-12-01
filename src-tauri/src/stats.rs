//! Статистика: тайм-трекер — отрезки времени по занятиям, занятия и проекты, идущий таймер.
//!
//! Всё лежит в `<локальные данные приложения>/stats`:
//! - `entries/<ГГГГ-ММ>.json` — отрезки месяца одним массивом (отрезок относится к месяцу, в котором
//!   начался): так тысячи сессий читаются за раз, а правка переписывает один небольшой файл;
//! - `docs/<ключ>.json` — занятия и проекты (`board`), идущий таймер (`timer`), настройки (`settings`).
//!
//! Удалённые отрезки веб-часть держит в памяти до конца сеанса («Вернуть» записывает месяц заново),
//! поэтому отдельной корзины нет. Формат отрезков ведёт веб-часть (js/sections/stats/store.js): здесь
//! это JSON без схемы, проверяются только имена файлов, вид данных (массив) и размер.

use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

const MAX_MONTH: usize = 16 << 20; // предел файла месяца
const MAX_DOC: usize = 2 << 20; // предел документа

struct Paths {
    root: PathBuf,
    entries: PathBuf,
    docs: PathBuf,
}

impl Paths {
    fn at(root: &Path) -> Paths {
        Paths { root: root.to_path_buf(), entries: root.join("entries"), docs: root.join("docs") }
    }

    fn of<R: Runtime>(app: &AppHandle<R>) -> Result<Paths, String> {
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("не найдена папка данных приложения: {e}"))?
            .join("stats");
        let paths = Paths::at(&root);
        paths.ensure()?;
        Ok(paths)
    }

    fn ensure(&self) -> Result<(), String> {
        for dir in [&self.entries, &self.docs] {
            fs::create_dir_all(dir).map_err(|e| format!("не удалось создать папку статистики: {e}"))?;
        }
        Ok(())
    }
}

/// Месяц: «ГГГГ-ММ».
fn valid_month(m: &str) -> bool {
    let b = m.as_bytes();
    b.len() == 7
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && b[5..].iter().all(u8::is_ascii_digit)
        && matches!(&m[5..], "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12")
}

/// Имя документа: латиница, цифры, «-» и «_», не длиннее 64 символов.
fn valid_key(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("не удалось сохранить статистику: {e}");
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

/// Все `*.json` папки, имена которых проходят проверку: имя без расширения → содержимое.
fn read_dir_json(dir: &Path, valid: fn(&str) -> bool) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    let Ok(list) = fs::read_dir(dir) else { return out };
    for e in list.flatten() {
        let path = e.path();
        if path.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
        if !valid(&stem) {
            continue;
        }
        if let Some(v) = read_json(&path) {
            out.push((stem, v));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

// ───────── команды ─────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsInfo {
    dir: String,
    months: Map<String, Value>,
    docs: Map<String, Value>,
}

/// Все отрезки (по месяцам) и документы раздела.
#[tauri::command]
pub async fn stats_load(app: AppHandle) -> Result<StatsInfo, String> {
    let paths = Paths::of(&app)?;
    Ok(load(&paths))
}

fn load(paths: &Paths) -> StatsInfo {
    let months = read_dir_json(&paths.entries, valid_month).into_iter().filter(|(_, v)| v.is_array()).collect();
    let docs = read_dir_json(&paths.docs, valid_key).into_iter().collect();
    StatsInfo { dir: paths.root.to_string_lossy().into_owned(), months, docs }
}

/// Отрезки месяца целиком; пустой массив удаляет файл месяца.
#[tauri::command]
pub async fn stats_month_put(app: AppHandle, month: String, entries: Value) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    put_month(&paths, &month, &entries)
}

fn put_month(paths: &Paths, month: &str, entries: &Value) -> Result<(), String> {
    if !valid_month(month) {
        return Err("неверный месяц".into());
    }
    let Some(list) = entries.as_array() else { return Err("отрезки месяца должны быть списком".into()) };
    let path = paths.entries.join(format!("{month}.json"));
    if list.is_empty() {
        let _ = fs::remove_file(path);
        return Ok(());
    }
    let bytes = serde_json::to_vec(entries).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_MONTH {
        return Err("слишком много отрезков за месяц".into());
    }
    write_atomic(&path, &bytes)
}

/// Документ раздела (занятия и проекты, таймер, настройки); `null` удаляет его.
#[tauri::command]
pub async fn stats_doc_put(app: AppHandle, key: String, value: Value) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    put_doc(&paths, &key, &value)
}

fn put_doc(paths: &Paths, key: &str, value: &Value) -> Result<(), String> {
    if !valid_key(key) {
        return Err("неверное имя документа".into());
    }
    let path = paths.docs.join(format!("{key}.json"));
    if value.is_null() {
        let _ = fs::remove_file(path);
        return Ok(());
    }
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_DOC {
        return Err("документ статистики слишком большой".into());
    }
    write_atomic(&path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_paths(name: &str) -> Paths {
        let root = std::env::temp_dir().join(format!("omniarchive-stats-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = Paths::at(&root);
        paths.ensure().unwrap();
        paths
    }

    #[test]
    fn names() {
        assert!(valid_month("2026-11"));
        assert!(valid_month("1999-01"));
        assert!(!valid_month("2026-13"));
        assert!(!valid_month("2026-00"));
        assert!(!valid_month("2026-1"));
        assert!(!valid_month("../2026"));
        assert!(!valid_month("２０２６-11"));
        assert!(valid_key("board"));
        assert!(!valid_key("../board"));
        assert!(!valid_key(""));
    }

    #[test]
    fn months_and_docs_roundtrip() {
        let p = temp_paths("roundtrip");
        let list = json!([
            { "id": "e1", "activity": "a1", "start": 1795374000000u64, "end": 1795377600000u64 },
            { "id": "e2", "activity": "a2", "start": 1795380000000u64, "end": 1795383600000u64 }
        ]);
        put_month(&p, "2026-11", &list).unwrap();
        assert!(put_month(&p, "2026-11", &json!({ "id": "e1" })).is_err(), "месяц — только список");
        assert!(put_month(&p, "../x", &list).is_err());
        put_doc(&p, "board", &json!({ "activities": [{ "id": "a1", "name": "Программирование", "color": 1 }], "projects": [] })).unwrap();
        put_doc(&p, "timer", &json!({ "id": "e3", "activity": "a1", "start": 1795390000000u64 })).unwrap();

        let info = load(&p);
        assert_eq!(info.months["2026-11"].as_array().unwrap().len(), 2);
        assert_eq!(info.docs["board"]["activities"][0]["name"], "Программирование");
        assert_eq!(info.docs["timer"]["activity"], "a1");

        // пустой месяц и null-документ удаляют файлы
        put_month(&p, "2026-11", &json!([])).unwrap();
        put_doc(&p, "timer", &Value::Null).unwrap();
        let info = load(&p);
        assert!(info.months.is_empty());
        assert!(!info.docs.contains_key("timer"));
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn broken_and_foreign_files_are_skipped() {
        let p = temp_paths("broken");
        fs::write(p.entries.join("2026-10.json"), b"[ not json").unwrap();
        fs::write(p.entries.join("notes.json"), b"[]").unwrap();
        fs::write(p.entries.join("2026-09.json"), b"{\"id\":1}").unwrap();
        let info = load(&p);
        assert!(info.months.is_empty());
        assert!(p.entries.join("2026-10.bad").exists());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn oversized_doc_is_rejected() {
        let p = temp_paths("big");
        assert!(put_doc(&p, "settings", &json!({ "x": "y".repeat(MAX_DOC + 1) })).is_err());
        assert!(load(&p).docs.is_empty());
        let _ = fs::remove_dir_all(&p.root);
    }
}
