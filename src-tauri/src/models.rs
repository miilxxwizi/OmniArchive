//! Локальные модели: реестр установленных моделей, импорт своих файлов и загрузка рекомендованных.
//!
//! Скачанные модели лежат в `<локальные данные приложения>/models`, реестр — `models.json` рядом.
//! Свои модели пользователя не копируются: в реестре хранится путь к файлу, и при удалении
//! из списка файл остаётся на месте. Ход загрузки сообщается событием `models:progress`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const PROGRESS_EVENT: &str = "models:progress";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
    /// "llm" — языковая модель
    pub kind: String,
    pub path: String,
    pub size: u64,
    /// "download" — скачана приложением, "import" — своя модель пользователя
    pub source: String,
    #[serde(default)]
    pub catalog_id: Option<String>,
    #[serde(default)]
    pub added: u64,
    /// Файл модели не найден на диске (вычисляется при каждом запросе списка).
    #[serde(default, skip_deserializing, skip_serializing_if = "std::ops::Not::not")]
    pub missing: bool,
}

#[derive(Serialize, Deserialize, Default)]
struct Registry {
    #[serde(default)]
    models: Vec<ModelEntry>,
}

struct Download {
    cancel: Arc<AtomicBool>,
    received: Arc<AtomicU64>,
    total: Arc<AtomicU64>,
}

/// Состояние моделей в памяти приложения.
#[derive(Default)]
pub struct Models {
    /// Реестр на диске меняет только одна операция за раз.
    registry: Mutex<()>,
    downloads: Mutex<HashMap<String, Download>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadInfo {
    id: String,
    received: u64,
    total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsInfo {
    dir: String,
    models: Vec<ModelEntry>,
    downloads: Vec<DownloadInfo>,
    /// Файлы `.gguf` в папке моделей: так веб-часть находит скачанные, но не попавшие в реестр
    /// (приложение закрыли в момент окончания загрузки), и возвращает их в список (`models_adopt`).
    files: Vec<String>,
    /// Встроенное распознавание речи (stt.rs).
    stt: crate::stt::SttInfo,
    /// Движок запуска языковых моделей (llm.rs).
    llm: crate::llm::LlmInfo,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Progress {
    id: String,
    received: u64,
    total: u64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    done: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    entry: Option<ModelEntry>,
}

// ───────── пути и реестр ─────────

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|e| format!("не найдена папка данных приложения: {e}"))
}

fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = data_dir(app)?.join("models");
    fs::create_dir_all(&dir).map_err(|e| format!("не удалось создать папку моделей: {e}"))?;
    Ok(dir)
}

fn registry_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("models.json"))
}

fn read_registry(path: &Path) -> Registry {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_registry(path: &Path, reg: &Registry) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("не удалось сохранить список моделей: {e}");
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(fail)?;
    }
    let json = serde_json::to_vec_pretty(reg).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(fail)?;
    fs::rename(&tmp, path).map_err(fail)
}

fn register(app: &AppHandle, state: &Models, entry: ModelEntry) -> Result<(), String> {
    let _lock = state.registry.lock().map_err(|e| e.to_string())?;
    let path = registry_path(app)?;
    let mut reg = read_registry(&path);
    reg.models.retain(|m| m.id != entry.id);
    reg.models.push(entry);
    write_registry(&path, &reg)
}

// ───────── проверки ─────────

/// Файл начинается с сигнатуры формата GGUF.
fn is_gguf(path: &Path) -> bool {
    let mut magic = [0u8; 4];
    fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut magic))
        .is_ok()
        && &magic == b"GGUF"
}

/// Имя файла для загрузки: без путей и служебных символов, расширение .gguf.
fn valid_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.starts_with('.')
        && !name.chars().any(|c| "/\\:*?\"<>|".contains(c) || c.is_control())
        && name.to_ascii_lowercase().ends_with(".gguf")
}

fn same_path(a: &str, b: &str) -> bool {
    let (a, b) = (a.replace('/', "\\"), b.replace('/', "\\"));
    if cfg!(windows) {
        a.to_lowercase() == b.to_lowercase()
    } else {
        a == b
    }
}

fn now() -> Duration {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default()
}

// ───────── команды ─────────

/// Установленные модели, активные загрузки и состояние встроенного распознавания речи.
#[tauri::command]
pub fn models_list(app: AppHandle, state: State<'_, Models>) -> Result<ModelsInfo, String> {
    let dir = models_dir(&app)?;
    let mut reg = {
        let _lock = state.registry.lock().map_err(|e| e.to_string())?;
        read_registry(&registry_path(&app)?)
    };
    for m in &mut reg.models {
        m.missing = !Path::new(&m.path).is_file();
    }
    let downloads = state
        .downloads
        .lock()
        .map_err(|e| e.to_string())?
        .iter()
        .map(|(id, d)| DownloadInfo {
            id: id.clone(),
            received: d.received.load(Ordering::Relaxed),
            total: d.total.load(Ordering::Relaxed),
        })
        .collect();
    let files = fs::read_dir(&dir)
        .map(|it| {
            it.flatten()
                .filter(|e| e.path().is_file())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| valid_file_name(n))
                .collect()
        })
        .unwrap_or_default();
    Ok(ModelsInfo {
        dir: dir.to_string_lossy().into_owned(),
        models: reg.models,
        downloads,
        files,
        stt: crate::stt::info(&app),
        llm: crate::llm::info(&app),
    })
}

/// Путь к файлу установленной модели — для запуска движком (llm.rs).
pub fn model_path(app: &AppHandle, id: &str) -> Result<String, String> {
    let state = app.state::<Models>();
    let reg = {
        let _lock = state.registry.lock().map_err(|e| e.to_string())?;
        read_registry(&registry_path(app)?)
    };
    let m = reg
        .models
        .into_iter()
        .find(|m| m.id == id)
        .ok_or_else(|| "модель не найдена — выберите её заново в окне «Локальные модели»".to_string())?;
    if !Path::new(&m.path).is_file() {
        return Err(format!("файл модели «{}» не найден — верните его на место или выберите другую модель", m.name));
    }
    Ok(m.path)
}

/// Своя модель: запоминаем путь к файлу .gguf (файл не копируется).
#[tauri::command]
pub fn models_import(app: AppHandle, state: State<'_, Models>, path: String) -> Result<ModelEntry, String> {
    let file = PathBuf::from(&path);
    let meta = fs::metadata(&file).map_err(|_| "файл не найден".to_string())?;
    if !meta.is_file() {
        return Err("выберите файл модели".into());
    }
    let gguf_ext = file
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("gguf"));
    if !gguf_ext || !is_gguf(&file) {
        return Err("поддерживаются модели в формате GGUF (.gguf)".into());
    }

    let _lock = state.registry.lock().map_err(|e| e.to_string())?;
    let reg_path = registry_path(&app)?;
    let mut reg = read_registry(&reg_path);
    if let Some(m) = reg.models.iter().find(|m| same_path(&m.path, &path)) {
        return Ok(m.clone());
    }
    let name = file
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Своя модель".into());
    let entry = ModelEntry {
        id: format!("own-{}", now().as_millis()),
        name,
        kind: "llm".into(),
        path,
        size: meta.len(),
        source: "import".into(),
        catalog_id: None,
        added: now().as_secs(),
        missing: false,
    };
    reg.models.push(entry.clone());
    write_registry(&reg_path, &reg)?;
    Ok(entry)
}

/// Скачанная модель, которой нет в реестре (загрузка закончилась, а запись в реестр — нет: приложение
/// закрыли в этот момент), — вернуть в список. Файл должен лежать в папке моделей и быть GGUF.
#[tauri::command]
pub fn models_adopt(app: AppHandle, state: State<'_, Models>, id: String, name: String, file: String) -> Result<ModelEntry, String> {
    if !valid_file_name(&file) || id.trim().is_empty() {
        return Err("некорректная модель".into());
    }
    let path = models_dir(&app)?.join(&file);
    let meta = fs::metadata(&path).map_err(|_| "файла модели нет в папке моделей".to_string())?;
    if !meta.is_file() || meta.len() == 0 || !is_gguf(&path) {
        return Err("файл не похож на модель GGUF".into());
    }
    let added = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or_else(|| now().as_secs());
    let entry = ModelEntry {
        id: id.clone(),
        name,
        kind: "llm".into(),
        path: path.to_string_lossy().into_owned(),
        size: meta.len(),
        source: "download".into(),
        catalog_id: Some(id),
        added,
        missing: false,
    };
    {
        let _lock = state.registry.lock().map_err(|e| e.to_string())?;
        let reg = read_registry(&registry_path(&app)?);
        if let Some(m) = reg.models.iter().find(|m| m.id == entry.id || same_path(&m.path, &entry.path)) {
            return Ok(m.clone());
        }
    }
    register(&app, &state, entry.clone())?;
    Ok(entry)
}

/// Убирает модель из списка. Скачанный файл удаляется, свой файл пользователя остаётся на месте.
#[tauri::command]
pub fn models_remove(app: AppHandle, state: State<'_, Models>, id: String) -> Result<(), String> {
    let _lock = state.registry.lock().map_err(|e| e.to_string())?;
    let reg_path = registry_path(&app)?;
    let mut reg = read_registry(&reg_path);
    let Some(i) = reg.models.iter().position(|m| m.id == id) else {
        return Ok(());
    };
    let model = reg.models.remove(i);
    // загруженную в память модель сначала выгружаем — иначе файл занят движком
    crate::llm::release(&app, &model.id);
    if model.source == "download" {
        let file = PathBuf::from(&model.path);
        if file.starts_with(models_dir(&app)?) && file.is_file() {
            fs::remove_file(&file).map_err(|e| format!("не удалось удалить файл модели: {e}"))?;
        }
    }
    write_registry(&reg_path, &reg)
}

/// Запускает загрузку рекомендованной модели в фоне.
#[tauri::command]
pub fn models_download(
    app: AppHandle,
    state: State<'_, Models>,
    id: String,
    name: String,
    url: String,
    file: String,
) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("разрешены только ссылки https".into());
    }
    if !valid_file_name(&file) {
        return Err("некорректное имя файла модели".into());
    }
    let dest = models_dir(&app)?.join(&file);
    let job = Download {
        cancel: Arc::new(AtomicBool::new(false)),
        received: Arc::new(AtomicU64::new(0)),
        total: Arc::new(AtomicU64::new(0)),
    };
    let (cancel, received, total) = (job.cancel.clone(), job.received.clone(), job.total.clone());
    {
        let mut downloads = state.downloads.lock().map_err(|e| e.to_string())?;
        if downloads.contains_key(&id) {
            return Ok(());
        }
        downloads.insert(id.clone(), job);
    }

    std::thread::spawn(move || {
        let result = fetch(&app, &id, &url, &dest, &cancel, &received, &total);
        let state = app.state::<Models>();
        if let Ok(mut downloads) = state.downloads.lock() {
            downloads.remove(&id);
        }
        let mut p = Progress { id: id.clone(), ..Default::default() };
        match result {
            Ok(Some(size)) => {
                let entry = ModelEntry {
                    id: id.clone(),
                    name,
                    kind: "llm".into(),
                    path: dest.to_string_lossy().into_owned(),
                    size,
                    source: "download".into(),
                    catalog_id: Some(id.clone()),
                    added: now().as_secs(),
                    missing: false,
                };
                match register(&app, &state, entry.clone()) {
                    Ok(()) => {
                        p.done = true;
                        p.received = size;
                        p.total = size;
                        p.entry = Some(entry);
                    }
                    Err(e) => p.error = Some(e),
                }
            }
            Ok(None) => p.canceled = true,
            Err(e) => p.error = Some(e),
        }
        let _ = app.emit(PROGRESS_EVENT, p);
    });
    Ok(())
}

/// Отменяет загрузку; недокачанный файл удаляется.
#[tauri::command]
pub fn models_cancel(state: State<'_, Models>, id: String) {
    if let Ok(downloads) = state.downloads.lock() {
        if let Some(job) = downloads.get(&id) {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }
}

/// При запуске загрузок ещё нет — недокачанные файлы прошлых сессий удаляем.
pub fn cleanup_partial(app: &AppHandle) {
    let Ok(dir) = models_dir(app) else { return };
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().is_some_and(|x| x == "part") {
            let _ = fs::remove_file(p);
        }
    }
}

/// Скачивает файл во временный `<имя>.part` и переименовывает его по завершении.
/// Ok(None) — загрузку отменили.
fn fetch(
    app: &AppHandle,
    id: &str,
    url: &str,
    dest: &Path,
    cancel: &AtomicBool,
    received: &AtomicU64,
    total: &AtomicU64,
) -> Result<Option<u64>, String> {
    let file_name = dest.file_name().unwrap_or_default().to_string_lossy();
    let part = dest.with_file_name(format!("{file_name}.part"));

    let result = (|| -> Result<Option<u64>, String> {
        let client = reqwest::blocking::Client::builder()
            .user_agent(concat!("OmniArchive/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(30))
            .timeout(None)
            .build()
            .map_err(|e| e.to_string())?;
        let mut resp = client
            .get(url)
            .send()
            .map_err(|e| format!("нет соединения ({e})"))?;
        if !resp.status().is_success() {
            return Err(format!("сервер ответил {}", resp.status()));
        }
        let len = resp.content_length().unwrap_or(0);
        total.store(len, Ordering::Relaxed);

        let mut out = fs::File::create(&part).map_err(|e| format!("не удалось создать файл ({e})"))?;
        let mut buf = vec![0u8; 256 * 1024];
        let mut got = 0u64;
        let mut last = Instant::now();
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Ok(None);
            }
            let n = resp
                .read(&mut buf)
                .map_err(|e| format!("загрузка прервалась ({e})"))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n])
                .map_err(|e| format!("не удалось записать файл ({e})"))?;
            got += n as u64;
            received.store(got, Ordering::Relaxed);
            if last.elapsed() >= Duration::from_millis(250) {
                last = Instant::now();
                let _ = app.emit(
                    PROGRESS_EVENT,
                    Progress { id: id.into(), received: got, total: len, ..Default::default() },
                );
            }
        }
        out.flush().map_err(|e| format!("не удалось записать файл ({e})"))?;
        drop(out);
        if len > 0 && got != len {
            return Err("файл скачан не полностью".into());
        }
        if !is_gguf(&part) {
            return Err("скачанный файл не похож на модель GGUF".into());
        }
        fs::rename(&part, dest).map_err(|e| format!("не удалось сохранить файл ({e})"))?;
        Ok(Some(got))
    })();

    if !matches!(result, Ok(Some(_))) {
        let _ = fs::remove_file(&part);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("omniarchive-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn file_names() {
        assert!(valid_file_name("Qwen3.5-4B-Q4_K_M.gguf"));
        assert!(valid_file_name("gemma-4-E4B-it-Q4_K_M.GGUF"));
        assert!(!valid_file_name(""));
        assert!(!valid_file_name(".gguf"));
        assert!(!valid_file_name("../model.gguf"));
        assert!(!valid_file_name("dir\\model.gguf"));
        assert!(!valid_file_name("C:model.gguf"));
        assert!(!valid_file_name("model.bin"));
    }

    #[test]
    fn gguf_signature() {
        let dir = temp_dir("magic");
        let good = dir.join("good.gguf");
        let bad = dir.join("bad.gguf");
        fs::write(&good, b"GGUF\x03\x00\x00\x00").unwrap();
        fs::write(&bad, b"PK\x03\x04").unwrap();
        assert!(is_gguf(&good));
        assert!(!is_gguf(&bad));
        assert!(!is_gguf(&dir.join("absent.gguf")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn registry_roundtrip() {
        let dir = temp_dir("registry");
        let path = dir.join("models.json");
        assert!(read_registry(&path).models.is_empty());
        let entry = ModelEntry {
            id: "qwen3.5-4b".into(),
            name: "Qwen3.5 4B".into(),
            kind: "llm".into(),
            path: dir.join("Qwen3.5-4B-Q4_K_M.gguf").to_string_lossy().into_owned(),
            size: 2_740_937_888,
            source: "download".into(),
            catalog_id: Some("qwen3.5-4b".into()),
            added: 1,
            missing: false,
        };
        write_registry(&path, &Registry { models: vec![entry.clone()] }).unwrap();
        assert_eq!(read_registry(&path).models, vec![entry]);
        // служебный признак «файл не найден» в реестр не попадает
        assert!(!fs::read_to_string(&path).unwrap().contains("missing"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn paths_compare() {
        assert!(same_path("C:/Models/a.gguf", "C:\\Models\\a.gguf"));
        assert_eq!(same_path("C:\\Models\\A.gguf", "c:\\models\\a.gguf"), cfg!(windows));
    }
}
