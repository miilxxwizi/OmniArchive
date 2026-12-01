//! Встроенный проводник: локальное хранилище файлов пользователя.
//!
//! Файлы лежат в `<локальные данные приложения>/explorer/files` под своими именами (совпадающие
//! имена получают суффикс « (2)», как в Windows), сведения о них — в `explorer/index.json`:
//! когда файл добавлен и открывался, в избранном ли, как попал в хранилище. Разделы по типам
//! строит веб-часть по расширению. Файлы, положенные в папку вручную, подхватываются при
//! следующем обновлении списка, а удалённые из неё вручную — пропадают из списка.
//!
//! Перетаскивание и вложения ИИ-панели дают веб-части содержимое файла, а не путь, поэтому файл
//! передаётся кусками: `explorer_upload_begin` → `explorer_upload_chunk`… → `explorer_upload_finish`.
//! Удалённые файлы до следующего запуска лежат в `explorer/trash` — удаление можно отменить.
//! Картинки, видео и PDF показываются по адресу протокола `omnifile` (`http://omnifile.localhost/<id>`).

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::http::{header, Request as HttpRequest, Response as HttpResponse, StatusCode};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, Runtime, State};

/// Схема адресов файлов хранилища для <img>, <video>, <audio> и <iframe>.
pub const PROTOCOL: &str = "omnifile";

const MAX_NAME: usize = 180; // символов в имени файла
const MAX_READ: u64 = 32 << 20; // предел одного чтения для разбора содержимого
const MAX_WHOLE: u64 = 256 << 20; // без Range отдаём файлы не больше этого
const RANGE_STEP: u64 = 8 << 20; // предел одного ответа на запрос диапазона
const SOURCES: [&str; 3] = ["drop", "ai", "picker"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub id: String,
    /// Имя файла в хранилище (оно же отображаемое).
    pub name: String,
    pub size: u64,
    /// Когда файл попал в проводник (мс с 1970 г.).
    pub added: u64,
    /// Дата изменения файла (мс).
    pub modified: u64,
    /// Когда файл последний раз открывали из приложения (мс; 0 — не открывали).
    #[serde(default)]
    pub opened: u64,
    #[serde(default)]
    pub favorite: bool,
    /// Как файл попал в проводник: "drop", "ai", "picker" или "folder" (положен в папку вручную).
    #[serde(default)]
    pub source: String,
}

#[derive(Serialize, Deserialize, Default, Debug)]
struct Index {
    #[serde(default)]
    files: Vec<FileEntry>,
    /// Удалённые в этом сеансе — их ещё можно вернуть.
    #[serde(default)]
    trash: Vec<FileEntry>,
}

struct Upload {
    tmp: PathBuf,
    name: String,
    size: u64,
    modified: u64,
    source: String,
    written: u64,
}

/// Состояние проводника в памяти приложения.
#[derive(Default)]
pub struct Explorer {
    /// Список файлов; None — ещё не прочитан с диска.
    index: Mutex<Option<Index>>,
    uploads: Mutex<HashMap<String, Upload>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplorerInfo {
    dir: String,
    files: Vec<FileEntry>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    entry: FileEntry,
    /// Такой же файл (имя и содержимое) уже был в проводнике — новый не добавлен.
    duplicate: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    id: String,
    error: String,
}

// ───────── пути и список файлов ─────────

struct Paths {
    files: PathBuf,
    tmp: PathBuf,
    trash: PathBuf,
    index: PathBuf,
}

impl Paths {
    fn at(root: &Path) -> Paths {
        Paths {
            files: root.join("files"),
            tmp: root.join("tmp"),
            trash: root.join("trash"),
            index: root.join("index.json"),
        }
    }

    fn of<R: Runtime>(app: &AppHandle<R>) -> Result<Paths, String> {
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("не найдена папка данных приложения: {e}"))?
            .join("explorer");
        let paths = Paths::at(&root);
        for dir in [&paths.files, &paths.tmp, &paths.trash] {
            fs::create_dir_all(dir).map_err(|e| format!("не удалось создать папку хранилища: {e}"))?;
        }
        Ok(paths)
    }
}

impl Explorer {
    /// Работа со списком под замком. Второе значение из `f` — список изменился, его нужно сохранить.
    fn with<T>(&self, paths: &Paths, f: impl FnOnce(&mut Index) -> Result<(T, bool), String>) -> Result<T, String> {
        let mut guard = self.index.lock().map_err(|e| e.to_string())?;
        let index = guard.get_or_insert_with(|| read_index(&paths.index));
        let (out, dirty) = f(index)?;
        if dirty {
            write_index(&paths.index, index)?;
        }
        Ok(out)
    }

    fn path_of(&self, paths: &Paths, id: &str) -> Result<PathBuf, String> {
        self.with(paths, |idx| {
            let f = idx.files.iter().find(|f| f.id == id).ok_or("файл не найден в проводнике")?;
            Ok((paths.files.join(&f.name), false))
        })
    }
}

fn read_index(path: &Path) -> Index {
    let Ok(bytes) = fs::read(path) else { return Index::default() };
    serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        // испорченный список не затираем молча — сохраняем копию рядом
        let _ = fs::copy(path, path.with_extension("bad.json"));
        Index::default()
    })
}

fn write_index(path: &Path, index: &Index) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("не удалось сохранить список файлов: {e}");
    let json = serde_json::to_vec_pretty(index).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(fail)?;
    fs::rename(&tmp, path).map_err(fail)
}

/// Сверяет список с папкой: файлы, удалённые вручную, убирает, положенные вручную — добавляет.
fn sync(files_dir: &Path, index: &mut Index) -> bool {
    let Ok(entries) = fs::read_dir(files_dir) else { return false };
    let mut disk: HashMap<String, (String, fs::Metadata)> = HashMap::new();
    for e in entries.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        let Ok(name) = e.file_name().into_string() else { continue };
        if meta.is_file() {
            disk.insert(name.to_lowercase(), (name, meta));
        }
    }
    let mut dirty = false;
    index.files.retain_mut(|f| match disk.remove(&f.name.to_lowercase()) {
        Some((name, meta)) => {
            let modified = mtime_ms(&meta);
            if f.name != name || f.size != meta.len() || (modified != 0 && f.modified != modified) {
                f.name = name;
                f.size = meta.len();
                f.modified = modified;
                dirty = true;
            }
            true
        }
        None => {
            dirty = true;
            false
        }
    });
    let mut fresh: Vec<(String, fs::Metadata)> = disk.into_values().filter(|(n, m)| !ignored(n, m)).collect();
    fresh.sort_by(|a, b| a.0.cmp(&b.0));
    for (name, meta) in fresh {
        index.files.push(FileEntry {
            id: new_id(),
            name,
            size: meta.len(),
            added: now_ms(),
            modified: mtime_ms(&meta),
            opened: 0,
            favorite: false,
            source: "folder".into(),
        });
        dirty = true;
    }
    dirty
}

/// Служебные файлы, которые программы создают рядом с открытыми документами, — не добавляем.
fn ignored(name: &str, meta: &fs::Metadata) -> bool {
    let n = name.to_lowercase();
    if n == "desktop.ini" || n == "thumbs.db" || n.starts_with("~$") || n.starts_with(".~lock.")
        || n.ends_with(".tmp") || n.ends_with(".crdownload") || n.ends_with(".part")
    {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN_OR_SYSTEM: u32 = 0x2 | 0x4;
        if meta.file_attributes() & HIDDEN_OR_SYSTEM != 0 {
            return true;
        }
    }
    #[cfg(not(windows))]
    let _ = meta;
    false
}

// ───────── имена файлов ─────────

const FORBIDDEN: &str = "<>:\"/\\|?*";
const RESERVED: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// "отчёт.final.docx" → ("отчёт.final", ".docx"); у ".gitignore" расширения нет.
fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

/// Имя для хранилища из имени присланного файла: без пути и запрещённых в Windows символов.
fn clean_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let replaced: String = base
        .chars()
        .map(|c| if FORBIDDEN.contains(c) || c.is_control() { '_' } else { c })
        .collect();
    // Windows отбрасывает точки и пробелы в конце имени
    let mut name = replaced.trim_start().trim_end_matches(['.', ' ']).to_string();
    if name.is_empty() {
        name = "Без имени".into();
    }
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        name.insert(0, '_');
    }
    if name.chars().count() > MAX_NAME {
        let (stem, ext) = split_ext(&name);
        let ext = if ext.chars().count() <= 16 { ext } else { "" };
        let keep = MAX_NAME - ext.chars().count();
        name = stem.chars().take(keep).collect::<String>().trim_end_matches(['.', ' ']).to_string() + ext;
    }
    name
}

/// Имя, введённое при переименовании, принимается только без исправлений.
fn valid_name(name: &str) -> bool {
    !name.is_empty() && clean_name(name) == name
}

fn same_name(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// Свободное имя: "фото.png" → "фото (2).png" → "фото (3).png"…
fn unique_name(name: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(name) {
        return name.to_string();
    }
    let (stem, ext) = split_ext(name);
    (2..).map(|n| format!("{stem} ({n}){ext}")).find(|c| !taken(c)).unwrap_or_default()
}

fn name_taken(paths: &Paths, index: &Index, name: &str, except: Option<&str>) -> bool {
    index.files.iter().any(|f| Some(f.id.as_str()) != except && same_name(&f.name, name))
        || (except.is_none() && paths.files.join(name).exists())
}

// ───────── мелочи ─────────

static SEQ: AtomicU32 = AtomicU32::new(0);

fn new_id() -> String {
    format!("{:x}{:03x}", now_ms(), SEQ.fetch_add(1, Ordering::Relaxed) & 0xfff)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Копия получает дату изменения исходного файла, как при копировании в Windows.
fn set_mtime(path: &Path, ms: u64) {
    if ms == 0 {
        return;
    }
    if let Ok(f) = fs::OpenOptions::new().write(true).open(path) {
        let _ = f.set_modified(UNIX_EPOCH + Duration::from_millis(ms));
    }
}

fn io_error(e: std::io::Error, what: &str) -> String {
    // 32/33 — файл занят: открыт в другой программе
    if matches!(e.raw_os_error(), Some(32) | Some(33)) {
        format!("{what}: файл открыт в другой программе — закройте её и попробуйте снова")
    } else {
        format!("{what}: {e}")
    }
}

fn read_full(f: &mut fs::File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        let k = f.read(&mut buf[n..])?;
        if k == 0 {
            break;
        }
        n += k;
    }
    Ok(n)
}

fn same_content(a: &Path, b: &Path) -> bool {
    let (Ok(mut fa), Ok(mut fb)) = (fs::File::open(a), fs::File::open(b)) else { return false };
    let (mut ba, mut bb) = (vec![0u8; 1 << 16], vec![0u8; 1 << 16]);
    loop {
        match (read_full(&mut fa, &mut ba), read_full(&mut fb, &mut bb)) {
            (Ok(0), Ok(0)) => return true,
            (Ok(x), Ok(y)) if x == y && ba[..x] == bb[..y] => continue,
            _ => return false,
        }
    }
}

// ───────── операции над списком (без Tauri — их проверяют тесты) ─────────

/// Переносит загруженный временный файл в хранилище. Тот же файл (имя и содержимое) не дублируется.
fn finish(paths: &Paths, st: &Explorer, up: Upload) -> Result<ImportResult, String> {
    let drop_tmp = |e: String| {
        let _ = fs::remove_file(&up.tmp);
        e
    };
    if up.written != up.size {
        return Err(drop_tmp("файл передан не полностью".into()));
    }
    let twins: Vec<FileEntry> = st
        .with(paths, |idx| {
            let same = idx.files.iter().filter(|f| f.size == up.size && same_name(&f.name, &up.name));
            Ok((same.cloned().collect(), false))
        })
        .map_err(drop_tmp)?;
    if let Some(twin) = twins.into_iter().find(|f| same_content(&paths.files.join(&f.name), &up.tmp)) {
        let _ = fs::remove_file(&up.tmp);
        return Ok(ImportResult { entry: twin, duplicate: true });
    }
    st.with(paths, |idx| {
        let name = unique_name(&up.name, |n| name_taken(paths, idx, n, None));
        let dest = paths.files.join(&name);
        fs::rename(&up.tmp, &dest).map_err(|e| io_error(e, "не удалось сохранить файл"))?;
        set_mtime(&dest, up.modified);
        let entry = FileEntry {
            id: new_id(),
            name,
            size: up.size,
            added: now_ms(),
            modified: up.modified,
            opened: 0,
            favorite: false,
            source: up.source.clone(),
        };
        idx.files.push(entry.clone());
        Ok((ImportResult { entry, duplicate: false }, true))
    })
    .map_err(drop_tmp)
}

fn rename_in(paths: &Paths, idx: &mut Index, id: &str, name: &str) -> Result<FileEntry, String> {
    let i = idx.files.iter().position(|f| f.id == id).ok_or("файл не найден в проводнике")?;
    if idx.files[i].name == name {
        return Ok(idx.files[i].clone());
    }
    let only_case = same_name(&idx.files[i].name, name);
    if name_taken(paths, idx, name, Some(id)) || (!only_case && paths.files.join(name).exists()) {
        return Err(format!("файл «{name}» уже есть в проводнике"));
    }
    fs::rename(paths.files.join(&idx.files[i].name), paths.files.join(name))
        .map_err(|e| io_error(e, "не удалось переименовать"))?;
    idx.files[i].name = name.to_string();
    Ok(idx.files[i].clone())
}

/// Переносит файлы в корзину сеанса. Возвращает те, что не удалось удалить.
fn trash_in(paths: &Paths, idx: &mut Index, ids: &[String]) -> Vec<Failure> {
    let mut failed = Vec::new();
    for id in ids {
        let Some(i) = idx.files.iter().position(|f| &f.id == id) else { continue };
        let from = paths.files.join(&idx.files[i].name);
        match fs::rename(&from, paths.trash.join(id)) {
            Ok(()) => {
                let entry = idx.files.remove(i);
                idx.trash.push(entry);
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                idx.files.remove(i);
            }
            Err(e) => failed.push(Failure { id: id.clone(), error: io_error(e, "не удалось удалить") }),
        }
    }
    failed
}

/// Возвращает файлы из корзины сеанса; занятые имена получают суффикс « (2)».
fn restore_in(paths: &Paths, idx: &mut Index, ids: &[String]) -> Vec<FileEntry> {
    let mut back = Vec::new();
    for id in ids {
        let Some(i) = idx.trash.iter().position(|f| &f.id == id) else { continue };
        let name = unique_name(&idx.trash[i].name, |n| name_taken(paths, idx, n, None));
        if fs::rename(paths.trash.join(id), paths.files.join(&name)).is_ok() {
            let mut entry = idx.trash.remove(i);
            entry.name = name;
            idx.files.push(entry.clone());
            back.push(entry);
        }
    }
    back
}

// ───────── команды ─────────

/// Список файлов хранилища (сверенный с папкой) и путь к папке.
#[tauri::command]
pub async fn explorer_list(app: AppHandle, state: State<'_, Explorer>) -> Result<ExplorerInfo, String> {
    let paths = Paths::of(&app)?;
    let files = state.with(&paths, |idx| {
        let dirty = sync(&paths.files, idx);
        Ok((idx.files.clone(), dirty))
    })?;
    Ok(ExplorerInfo { dir: paths.files.to_string_lossy().into_owned(), files })
}

/// Начало передачи файла; возвращает номер загрузки для `explorer_upload_chunk`.
#[tauri::command]
pub fn explorer_upload_begin(
    app: AppHandle,
    state: State<'_, Explorer>,
    name: String,
    size: u64,
    modified: u64,
    source: String,
) -> Result<String, String> {
    let paths = Paths::of(&app)?;
    let token = new_id();
    let tmp = paths.tmp.join(format!("{token}.part"));
    fs::File::create(&tmp).map_err(|e| format!("не удалось начать сохранение: {e}"))?;
    let source = if SOURCES.contains(&source.as_str()) { source } else { "drop".into() };
    let modified = if modified == 0 { now_ms() } else { modified };
    let upload = Upload { tmp, name: clean_name(&name), size, modified, source, written: 0 };
    state.uploads.lock().map_err(|e| e.to_string())?.insert(token.clone(), upload);
    Ok(token)
}

/// Очередной кусок файла: тело запроса — байты, заголовок `x-upload` — номер загрузки.
#[tauri::command]
pub async fn explorer_upload_chunk(state: State<'_, Explorer>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("ожидались байты файла".into()) };
    let token = request
        .headers()
        .get("x-upload")
        .and_then(|v| v.to_str().ok())
        .ok_or("не указан номер загрузки")?;
    let (tmp, written, size) = {
        let uploads = state.uploads.lock().map_err(|e| e.to_string())?;
        let up = uploads.get(token).ok_or("загрузка не найдена")?;
        (up.tmp.clone(), up.written, up.size)
    };
    if written + data.len() as u64 > size {
        return Err("файл больше заявленного размера".into());
    }
    let mut f = fs::OpenOptions::new()
        .append(true)
        .open(&tmp)
        .map_err(|e| format!("не удалось записать файл: {e}"))?;
    f.write_all(data).map_err(|e| format!("не удалось записать файл: {e}"))?;
    if let Some(up) = state.uploads.lock().map_err(|e| e.to_string())?.get_mut(token) {
        up.written += data.len() as u64;
    }
    Ok(())
}

/// Завершает передачу: файл попадает в хранилище.
#[tauri::command]
pub async fn explorer_upload_finish(app: AppHandle, state: State<'_, Explorer>, token: String) -> Result<ImportResult, String> {
    let up = state.uploads.lock().map_err(|e| e.to_string())?.remove(&token).ok_or("загрузка не найдена")?;
    let paths = Paths::of(&app).inspect_err(|_| {
        let _ = fs::remove_file(&up.tmp);
    })?;
    finish(&paths, &state, up)
}

/// Отмена передачи: недописанный файл удаляется.
#[tauri::command]
pub fn explorer_upload_abort(state: State<'_, Explorer>, token: String) {
    let up = state.uploads.lock().ok().and_then(|mut m| m.remove(&token));
    if let Some(up) = up {
        let _ = fs::remove_file(up.tmp);
    }
}

#[tauri::command]
pub fn explorer_rename(app: AppHandle, state: State<'_, Explorer>, id: String, name: String) -> Result<FileEntry, String> {
    if !valid_name(&name) {
        return Err("недопустимое имя файла".into());
    }
    let paths = Paths::of(&app)?;
    state.with(&paths, |idx| rename_in(&paths, idx, &id, &name).map(|e| (e, true)))
}

/// Удаляет файлы (до следующего запуска их можно вернуть). Возвращает те, что удалить не удалось.
#[tauri::command]
pub fn explorer_remove(app: AppHandle, state: State<'_, Explorer>, ids: Vec<String>) -> Result<Vec<Failure>, String> {
    let paths = Paths::of(&app)?;
    state.with(&paths, |idx| Ok((trash_in(&paths, idx, &ids), true)))
}

#[tauri::command]
pub fn explorer_restore(app: AppHandle, state: State<'_, Explorer>, ids: Vec<String>) -> Result<Vec<FileEntry>, String> {
    let paths = Paths::of(&app)?;
    state.with(&paths, |idx| Ok((restore_in(&paths, idx, &ids), true)))
}

#[tauri::command]
pub fn explorer_favorite(app: AppHandle, state: State<'_, Explorer>, ids: Vec<String>, value: bool) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    let ids: HashSet<&String> = ids.iter().collect();
    state.with(&paths, |idx| {
        let mut dirty = false;
        for f in idx.files.iter_mut().filter(|f| ids.contains(&f.id) && f.favorite != value) {
            f.favorite = value;
            dirty = true;
        }
        Ok(((), dirty))
    })
}

/// Отмечает, что файл открывали (раздел «Недавние»). Возвращает время отметки.
#[tauri::command]
pub fn explorer_touch(app: AppHandle, state: State<'_, Explorer>, id: String) -> Result<u64, String> {
    let paths = Paths::of(&app)?;
    touch(&paths, &state, &id)
}

fn touch(paths: &Paths, st: &Explorer, id: &str) -> Result<u64, String> {
    let at = now_ms();
    st.with(paths, |idx| {
        let f = idx.files.iter_mut().find(|f| f.id == id).ok_or("файл не найден в проводнике")?;
        f.opened = at;
        Ok((at, true))
    })
}

/// Открывает файл программой по умолчанию. Возвращает время отметки «открывался».
#[tauri::command]
pub fn explorer_open(app: AppHandle, state: State<'_, Explorer>, id: String) -> Result<u64, String> {
    let paths = Paths::of(&app)?;
    let path = state.path_of(&paths, &id)?;
    if !path.is_file() {
        return Err("файл не найден на диске".into());
    }
    shell::open(&path)?;
    touch(&paths, &state, &id)
}

/// Показывает файл в системном проводнике; без id — открывает папку хранилища.
#[tauri::command]
pub fn explorer_reveal(app: AppHandle, state: State<'_, Explorer>, id: Option<String>) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    match id {
        Some(id) => shell::reveal(&state.path_of(&paths, &id)?),
        None => shell::open(&paths.files),
    }
}

/// Часть содержимого файла (для разбора и просмотра текста) — сырые байты.
#[tauri::command]
pub async fn explorer_read(
    app: AppHandle,
    state: State<'_, Explorer>,
    id: String,
    offset: u64,
    length: u64,
) -> Result<Response, String> {
    let paths = Paths::of(&app)?;
    let path = state.path_of(&paths, &id)?;
    let fail = |e: std::io::Error| io_error(e, "не удалось прочитать файл");
    let mut f = fs::File::open(&path).map_err(fail)?;
    f.seek(SeekFrom::Start(offset)).map_err(fail)?;
    let mut buf = Vec::new();
    f.take(length.min(MAX_READ)).read_to_end(&mut buf).map_err(fail)?;
    Ok(Response::new(buf))
}

/// Картинка, которую браузер сам не показывает (TIFF, HEIC, RAW, JPEG XR…), — в PNG силами Windows
/// (Windows Imaging Component, те же кодеки, что у «Фотографий»). max — наибольшая сторона в точках:
/// крупные снимки уменьшаются, чтобы окно просмотра не держало в памяти сотни мегабайт.
#[tauri::command]
pub async fn explorer_image(app: AppHandle, state: State<'_, Explorer>, id: String, max: u32) -> Result<Response, String> {
    let paths = Paths::of(&app)?;
    let path = state.path_of(&paths, &id)?;
    let max = max.clamp(64, 8192);
    let png = tauri::async_runtime::spawn_blocking(move || picture::to_png(&path, max))
        .await
        .map_err(|e| e.to_string())??;
    Ok(Response::new(png))
}

#[cfg(windows)]
mod picture {
    use std::path::Path;
    use windows::core::{Interface, HSTRING};
    use windows::Win32::Foundation::{E_FAIL, GENERIC_READ, HGLOBAL};
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_ContainerFormatPng, GUID_WICPixelFormat32bppBGRA, IWICBitmapSource, IWICImagingFactory,
        IWICPalette, WICBitmapDitherTypeNone, WICBitmapEncoderNoCache, WICBitmapInterpolationModeFant, WICBitmapPaletteTypeCustom,
        WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::StructuredStorage::{CreateStreamOnHGlobal, IPropertyBag2};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
    };

    pub fn to_png(path: &Path, max: u32) -> Result<Vec<u8>, String> {
        // SAFETY: COM инициализируется в этом (отдельном) потоке и освобождается после работы;
        // все объекты WIC — умные указатели windows-rs и освобождаются сами.
        unsafe {
            let inited = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
            let result = convert(path, max);
            if inited {
                CoUninitialize();
            }
            result.map_err(|e| format!("Windows не смогла открыть картинку: {}", e.message()))
        }
    }

    unsafe fn convert(path: &Path, max: u32) -> windows::core::Result<Vec<u8>> {
        unsafe {
            let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let name = HSTRING::from(path.as_os_str());
            let decoder = factory.CreateDecoderFromFilename(&name, None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)?;
            let frame = decoder.GetFrame(0)?;
            let (mut w, mut h) = (0u32, 0u32);
            frame.GetSize(&mut w, &mut h)?;
            let mut source: IWICBitmapSource = frame.cast()?;
            if w.max(h) > max {
                let k = f64::from(max) / f64::from(w.max(h));
                let scaler = factory.CreateBitmapScaler()?;
                let (sw, sh) = (((f64::from(w) * k).round() as u32).max(1), ((f64::from(h) * k).round() as u32).max(1));
                scaler.Initialize(&source, sw, sh, WICBitmapInterpolationModeFant)?;
                source = scaler.cast()?;
            }
            let conv = factory.CreateFormatConverter()?;
            conv.Initialize(&source, &GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, None::<&IWICPalette>, 0.0, WICBitmapPaletteTypeCustom)?;
            let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
            let encoder = factory.CreateEncoder(&GUID_ContainerFormatPng, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let mut out = None;
            encoder.CreateNewFrame(&mut out, std::ptr::null_mut())?;
            let Some(out) = out else { return Err(windows::core::Error::from_hresult(E_FAIL)) };
            out.Initialize(None::<&IPropertyBag2>)?;
            let (mut cw, mut ch) = (0u32, 0u32);
            conv.GetSize(&mut cw, &mut ch)?;
            out.SetSize(cw, ch)?;
            let mut format = GUID_WICPixelFormat32bppBGRA;
            out.SetPixelFormat(&mut format)?;
            out.WriteSource(&conv, std::ptr::null())?;
            out.Commit()?;
            encoder.Commit()?;
            let mut stat = STATSTG::default();
            stream.Stat(&mut stat, STATFLAG_NONAME)?;
            stream.Seek(0, STREAM_SEEK_SET, None)?;
            let mut buf = vec![0u8; stat.cbSize as usize];
            let mut read = 0u32;
            stream.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut read)).ok()?;
            buf.truncate(read as usize);
            Ok(buf)
        }
    }
}

#[cfg(not(windows))]
mod picture {
    pub fn to_png(_path: &std::path::Path, _max: u32) -> Result<Vec<u8>, String> {
        Err("перевод картинок в PNG есть только в Windows".into())
    }
}

/// При запуске: недописанные загрузки и корзину прошлого сеанса удаляем окончательно.
pub fn cleanup<R: Runtime>(app: &AppHandle<R>) {
    let Ok(paths) = Paths::of(app) else { return };
    for dir in [&paths.tmp, &paths.trash] {
        let _ = fs::remove_dir_all(dir);
        let _ = fs::create_dir_all(dir);
    }
    let mut index = read_index(&paths.index);
    if !index.trash.is_empty() {
        index.trash.clear();
        let _ = write_index(&paths.index, &index);
    }
}

// ───────── протокол omnifile: файлы для <img>, <video>, <audio>, <iframe> ─────────

/// Отдаёт файл хранилища по адресу `/<id>`; поддерживает запросы диапазона (перемотка видео).
pub fn serve<R: Runtime>(app: &AppHandle<R>, request: &HttpRequest<Vec<u8>>) -> HttpResponse<Vec<u8>> {
    let plain = |status: StatusCode| {
        HttpResponse::builder()
            .status(status)
            .body(Vec::new())
            .unwrap_or_default()
    };
    let id = request.uri().path().trim_start_matches('/');
    if !valid_id(id) {
        return plain(StatusCode::NOT_FOUND);
    }
    let state = app.state::<Explorer>();
    let Ok(path) = Paths::of(app).and_then(|paths| state.path_of(&paths, id)) else {
        return plain(StatusCode::NOT_FOUND);
    };
    let Ok(mut file) = fs::File::open(&path) else { return plain(StatusCode::NOT_FOUND) };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mime = mime_of(&path);
    let mut resp = HttpResponse::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-cache");
    if mime.starts_with("image/svg") {
        resp = resp.header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'");
    }
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_range(v, len));
    let (status, start, end) = match range {
        Some(Some((start, end))) => (StatusCode::PARTIAL_CONTENT, start, end),
        Some(None) => {
            return HttpResponse::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new())
                .unwrap_or_default();
        }
        None if len > MAX_WHOLE => return plain(StatusCode::PAYLOAD_TOO_LARGE),
        None => (StatusCode::OK, 0, len.saturating_sub(1)),
    };
    let mut body = Vec::new();
    if len > 0 {
        let read = file
            .seek(SeekFrom::Start(start))
            .and_then(|_| (&mut file).take(end - start + 1).read_to_end(&mut body));
        if read.is_err() {
            return plain(StatusCode::INTERNAL_SERVER_ERROR);
        }
    }
    if status == StatusCode::PARTIAL_CONTENT {
        resp = resp.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
    }
    resp.status(status).body(body).unwrap_or_default()
}

/// "bytes=0-" / "bytes=100-199" / "bytes=-500" → включительный диапазон, не длиннее RANGE_STEP.
/// None — заголовок не разобран (отдаём файл целиком), Some(None) — диапазон вне файла.
fn parse_range(value: &str, len: u64) -> Option<Option<(u64, u64)>> {
    let spec = value.trim().strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    let (start, end) = if a.is_empty() {
        let n: u64 = b.trim().parse().ok()?;
        if n == 0 || len == 0 {
            return Some(None);
        }
        (len.saturating_sub(n), len - 1)
    } else {
        let start: u64 = a.trim().parse().ok()?;
        let end = if b.trim().is_empty() { u64::MAX } else { b.trim().parse().ok()? };
        (start, end)
    };
    if start >= len || start > end {
        return Some(None);
    }
    Some(Some((start, end.min(len - 1).min(start + RANGE_STEP - 1))))
}

fn mime_of(path: &Path) -> &'static str {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "pdf" => "application/pdf",
        "txt" | "md" | "log" | "csv" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

// ───────── открыть файл и показать в папке ─────────

#[cfg(windows)]
pub(crate) mod shell {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(hwnd: *mut c_void, op: *const u16, file: *const u16, params: *const u16, dir: *const u16, show: i32) -> isize;
        fn ILCreateFromPathW(path: *const u16) -> *mut c_void;
        fn ILFree(pidl: *mut c_void);
        fn SHOpenFolderAndSelectItems(folder: *const c_void, count: u32, items: *const *const c_void, flags: u32) -> i32;
    }

    fn wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(Some(0)).collect()
    }

    /// Открывает файл или папку так же, как двойной щелчок в проводнике Windows.
    /// Вызывается из синхронной команды — в главном потоке, где уже инициализирован COM.
    pub fn open(path: &Path) -> Result<(), String> {
        let file = wide(path.as_os_str());
        let run = |verb: &str| {
            let verb = wide(OsStr::new(verb));
            // SAFETY: строки оканчиваются нулём и живут до конца вызова.
            unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1) }
        };
        let code = run("open");
        // 31 — для этого типа нет программы: предлагаем выбрать
        if code > 32 || (code == 31 && run("openas") > 32) {
            Ok(())
        } else {
            Err(format!("не удалось открыть файл (код {code})"))
        }
    }

    /// Открывает папку с файлом и выделяет его.
    pub fn reveal(path: &Path) -> Result<(), String> {
        let p = wide(path.as_os_str());
        // SAFETY: строка оканчивается нулём; PIDL освобождается после вызова.
        let hr = unsafe {
            let pidl = ILCreateFromPathW(p.as_ptr());
            if pidl.is_null() {
                return Err("файл не найден на диске".into());
            }
            let hr = SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0);
            ILFree(pidl);
            hr
        };
        if hr < 0 {
            Err(format!("не удалось открыть папку (0x{hr:08x})"))
        } else {
            Ok(())
        }
    }
}

#[cfg(not(windows))]
pub(crate) mod shell {
    use std::path::Path;
    use std::process::Command;

    pub fn open(path: &Path) -> Result<(), String> {
        let tool = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        let mut child = Command::new(tool).arg(path).spawn().map_err(|e| format!("не удалось открыть файл: {e}"))?;
        // xdg-open быстро завершается сам; дожидаемся его в фоне, чтобы не оставлять «зомби»-процесс
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }

    pub fn reveal(path: &Path) -> Result<(), String> {
        open(path.parent().unwrap_or(path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> (PathBuf, Paths) {
        let root = std::env::temp_dir().join(format!("omniarchive-explorer-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = Paths::at(&root);
        for d in [&paths.files, &paths.tmp, &paths.trash] {
            fs::create_dir_all(d).unwrap();
        }
        (root, paths)
    }

    fn upload(paths: &Paths, name: &str, data: &[u8]) -> Upload {
        let tmp = paths.tmp.join(format!("{}.part", new_id()));
        fs::write(&tmp, data).unwrap();
        Upload {
            tmp,
            name: clean_name(name),
            size: data.len() as u64,
            modified: 1_700_000_000_000,
            source: "drop".into(),
            written: data.len() as u64,
        }
    }

    /// BMP 24 бит w×h — его WIC читает в любой Windows.
    #[cfg(windows)]
    fn bmp(w: u32, h: u32) -> Vec<u8> {
        let stride = (w * 3).div_ceil(4) * 4;
        let size = 54 + stride * h;
        let mut b = Vec::with_capacity(size as usize);
        b.extend_from_slice(b"BM");
        b.extend_from_slice(&size.to_le_bytes());
        b.extend_from_slice(&[0, 0, 0, 0]);
        b.extend_from_slice(&54u32.to_le_bytes());
        b.extend_from_slice(&40u32.to_le_bytes());
        b.extend_from_slice(&w.to_le_bytes());
        b.extend_from_slice(&h.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&24u16.to_le_bytes());
        b.extend_from_slice(&[0; 24]);
        for y in 0..h {
            for x in 0..stride {
                b.push(if x < w * 3 { ((x * 7 + y * 3) % 256) as u8 } else { 0 });
            }
        }
        b
    }

    #[cfg(windows)]
    #[test]
    fn wic_makes_png() {
        let (root, _) = temp_root("wic");
        let path = root.join("кадр.bmp");
        fs::write(&path, bmp(40, 20)).unwrap();
        let size = |png: &[u8]| (u32::from_be_bytes(png[16..20].try_into().unwrap()), u32::from_be_bytes(png[20..24].try_into().unwrap()));
        let full = picture::to_png(&path, 8192).unwrap();
        assert_eq!(&full[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(size(&full), (40, 20));
        // больше max — уменьшается с сохранением пропорций
        let small = picture::to_png(&path, 10).unwrap();
        assert_eq!(size(&small), (10, 5));
        // не картинка — понятная ошибка, а не паника
        fs::write(&path, b"not an image").unwrap();
        assert!(picture::to_png(&path, 100).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("отчёт.docx"), "отчёт.docx");
        assert_eq!(clean_name("C:\\Users\\me\\фото.png"), "фото.png");
        assert_eq!(clean_name("../../evil.exe"), "evil.exe");
        assert_eq!(clean_name("a:b*c?.txt"), "a_b_c_.txt");
        assert_eq!(clean_name("  name. . "), "name");
        assert_eq!(clean_name(""), "Без имени");
        assert_eq!(clean_name("..."), "Без имени");
        assert_eq!(clean_name("con.txt"), "_con.txt");
        assert_eq!(clean_name(".gitignore"), ".gitignore");
        let long = format!("{}.pdf", "я".repeat(300));
        let cut = clean_name(&long);
        assert_eq!(cut.chars().count(), MAX_NAME);
        assert!(cut.ends_with(".pdf"));
    }

    #[test]
    fn names_are_validated() {
        assert!(valid_name("Новый отчёт (1).docx"));
        assert!(!valid_name(""));
        assert!(!valid_name("a/b.txt"));
        assert!(!valid_name("bad?.txt"));
        assert!(!valid_name("trailing."));
        assert!(!valid_name("NUL"));
    }

    #[test]
    fn unique_names() {
        let taken = ["фото.png", "фото (2).png", "README"];
        let is_taken = |n: &str| taken.iter().any(|t| same_name(t, n));
        assert_eq!(unique_name("новое.png", is_taken), "новое.png");
        assert_eq!(unique_name("фото.png", is_taken), "фото (3).png");
        assert_eq!(unique_name("ФОТО.PNG", is_taken), "ФОТО (3).PNG");
        assert_eq!(unique_name("readme", is_taken), "readme (2)");
        assert_eq!(split_ext("архив.tar.gz"), ("архив.tar", ".gz"));
        assert_eq!(split_ext(".env"), (".env", ""));
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-", 100), Some(Some((0, 99))));
        assert_eq!(parse_range("bytes=10-19", 100), Some(Some((10, 19))));
        assert_eq!(parse_range("bytes=-30", 100), Some(Some((70, 99))));
        assert_eq!(parse_range("bytes=90-500", 100), Some(Some((90, 99))));
        assert_eq!(parse_range("bytes=100-", 100), Some(None));
        assert_eq!(parse_range("bytes=5-1", 100), Some(None));
        assert_eq!(parse_range("items=0-1", 100), None);
        let big = 1u64 << 40;
        assert_eq!(parse_range("bytes=0-", big), Some(Some((0, RANGE_STEP - 1))));
    }

    #[test]
    fn import_dedup_and_conflicts() {
        let (root, paths) = temp_root("import");
        let st = Explorer::default();

        let first = finish(&paths, &st, upload(&paths, "заметка.txt", b"hello")).unwrap();
        assert!(!first.duplicate);
        assert_eq!(first.entry.name, "заметка.txt");
        assert_eq!(fs::read(paths.files.join("заметка.txt")).unwrap(), b"hello");

        // то же имя и содержимое — не дублируем
        let again = finish(&paths, &st, upload(&paths, "заметка.txt", b"hello")).unwrap();
        assert!(again.duplicate);
        assert_eq!(again.entry.id, first.entry.id);

        // то же имя, другое содержимое — сохраняем рядом под новым именем
        let other = finish(&paths, &st, upload(&paths, "Заметка.txt", b"world")).unwrap();
        assert!(!other.duplicate);
        assert_eq!(other.entry.name, "Заметка (2).txt");

        // временных файлов не остаётся
        assert_eq!(fs::read_dir(&paths.tmp).unwrap().count(), 0);

        // недописанный файл не принимается
        let mut broken = upload(&paths, "x.bin", b"12345");
        broken.written = 2;
        assert!(finish(&paths, &st, broken).is_err());
        assert_eq!(fs::read_dir(&paths.tmp).unwrap().count(), 0);

        // список сохранён на диск
        let saved = read_index(&paths.index);
        assert_eq!(saved.files.len(), 2);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn rename_trash_restore() {
        let (root, paths) = temp_root("ops");
        let st = Explorer::default();
        let a = finish(&paths, &st, upload(&paths, "a.txt", b"a")).unwrap().entry;
        let b = finish(&paths, &st, upload(&paths, "b.txt", b"b")).unwrap().entry;

        st.with(&paths, |idx| {
            assert!(rename_in(&paths, idx, &a.id, "b.txt").is_err());
            let r = rename_in(&paths, idx, &a.id, "A.txt").unwrap();
            assert_eq!(r.name, "A.txt");
            let r = rename_in(&paths, idx, &a.id, "новое имя.txt").unwrap();
            assert_eq!(r.name, "новое имя.txt");
            assert!(paths.files.join("новое имя.txt").is_file());

            let failed = trash_in(&paths, idx, std::slice::from_ref(&b.id));
            assert!(failed.is_empty());
            assert!(!paths.files.join("b.txt").exists());
            assert_eq!(idx.files.len(), 1);
            assert_eq!(idx.trash.len(), 1);

            // пока файл в корзине, имя заняли — вернётся как «b (2).txt»
            fs::write(paths.files.join("b.txt"), b"new").unwrap();
            sync(&paths.files, idx);
            let back = restore_in(&paths, idx, std::slice::from_ref(&b.id));
            assert_eq!(back.len(), 1);
            assert_eq!(back[0].name, "b (2).txt");
            assert_eq!(fs::read(paths.files.join("b (2).txt")).unwrap(), b"b");
            assert!(idx.trash.is_empty());
            Ok(((), true))
        })
        .unwrap();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn sync_with_folder() {
        let (root, paths) = temp_root("sync");
        let mut idx = Index::default();
        idx.files.push(FileEntry {
            id: "1".into(),
            name: "пропал.txt".into(),
            size: 1,
            added: 1,
            modified: 1,
            opened: 0,
            favorite: true,
            source: "drop".into(),
        });
        idx.files.push(FileEntry {
            id: "2".into(),
            name: "есть.txt".into(),
            size: 1,
            added: 1,
            modified: 1,
            opened: 0,
            favorite: true,
            source: "drop".into(),
        });
        fs::write(paths.files.join("есть.txt"), b"changed").unwrap();
        fs::write(paths.files.join("новый.md"), b"# hi").unwrap();
        fs::write(paths.files.join("~$черновик.docx"), b"lock").unwrap();
        fs::write(paths.files.join("desktop.ini"), b"").unwrap();

        assert!(sync(&paths.files, &mut idx));
        let names: Vec<&str> = idx.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["есть.txt", "новый.md"]);
        assert_eq!(idx.files[0].size, 7);
        assert!(idx.files[0].favorite);
        assert_eq!(idx.files[1].source, "folder");
        assert!(!sync(&paths.files, &mut idx));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn ids() {
        let a = new_id();
        let b = new_id();
        assert_ne!(a, b);
        assert!(valid_id(&a));
        assert!(!valid_id("../index.json"));
        assert!(!valid_id(""));
        assert!(!valid_id("ABC"));
    }
}
