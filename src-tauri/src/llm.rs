//! Запуск локальных языковых моделей: движок llama.cpp (`llama-server`) и диалоги с ним.
//!
//! Движок не входит в установщик: по кнопке в окне «Локальные модели» приложение скачивает
//! официальную сборку llama.cpp для своей системы (Windows — zip, Linux — tar.gz) с GitHub — для
//! процессора или для видеокарты через Vulkan — в `<локальные данные приложения>/engine`. Скрытый
//! `llama-server` с выбранной моделью запускается заранее (`llm_warm` — прогрев при запуске
//! приложения) или по первому запросу — только на 127.0.0.1 и со случайным ключом API; смена модели
//! перезапускает его, выход из приложения останавливает. Ответ приходит по частям через канал
//! (`llm_chat`), вместе с ходом чтения промпта (`Progress`). Ход установки — событие `llm:engine`.
//! Модели можно дать инструменты (OpenAI tools): вызовы приходят в `Done`.
//!
//! Скорость держится на кэше промптов движка: начало запроса, совпавшее с уже прочитанным, заново не
//! читается (у гибридных моделей вроде Qwen3.5 — через чекпоинты состояния). `llm_warm` заранее читает
//! неизменные начала промптов разделов (системный текст и инструменты), и запрос пользователя читает
//! только своё: на процессоре это секунда вместо двадцати.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};

const ENGINE_EVENT: &str = "llm:engine";
const RELEASES: &str = "https://api.github.com/repos/ggml-org/llama.cpp/releases";
/// Размер контекста модели в токенах: диалог и ответ должны в него помещаться.
pub const CTX: u32 = 8192;
const SERVER_EXE: &str = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };
const OS_NAME: &str = if cfg!(windows) { "Windows" } else { "Linux" };
/// Недокачанный архив движка.
const PART: &str = "download.part";
const LOAD_TIMEOUT: Duration = Duration::from_secs(600);

// ───────── состояние ─────────

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    /// Сборка llama.cpp, например «b12359».
    version: String,
    /// "cpu" или "vulkan".
    variant: String,
    /// Папка с llama-server внутри engine/.
    dir: String,
    installed: u64,
}

struct Install {
    cancel: Arc<AtomicBool>,
    received: Arc<AtomicU64>,
    total: Arc<AtomicU64>,
    variant: String,
}

struct Server {
    child: Child,
    port: u16,
    key: String,
    /// id модели из реестра (models.rs).
    model: String,
    /// Запущен с видеокартой (сборка Vulkan и она не отказала).
    gpu: bool,
}

impl Server {
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn stop(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Движок в памяти приложения.
#[derive(Default)]
pub struct Llm {
    /// Запуск сервера — по одному: второй запрос ждёт, пока модель загрузится.
    start: Mutex<()>,
    server: Mutex<Option<Server>>,
    install: Mutex<Option<Install>>,
    /// Идущие ответы: id запроса → флаг остановки.
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

#[derive(Serialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LlmInfo {
    /// Движок установлен — можно генерировать текст.
    ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    variant: Option<String>,
    ctx: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    installing: Option<InstallInfo>,
    /// id модели, загруженной в память.
    #[serde(skip_serializing_if = "Option::is_none")]
    loaded: Option<String>,
    /// Загруженная модель работает на видеокарте (true) или на процессоре (false).
    #[serde(skip_serializing_if = "Option::is_none")]
    gpu: Option<bool>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InstallInfo {
    variant: String,
    received: u64,
    total: u64,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct EngineProgress {
    /// download | extract | done | error | canceled
    stage: &'static str,
    variant: String,
    received: u64,
    total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    info: Option<LlmInfo>,
}

// ───────── пути и описание движка ─────────

fn engine_root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("не найдена папка данных приложения: {e}"))?
        .join("engine");
    fs::create_dir_all(&dir).map_err(|e| format!("не удалось создать папку движка: {e}"))?;
    Ok(dir)
}

fn read_manifest(root: &Path) -> Option<Manifest> {
    fs::read(root.join("engine.json")).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

fn write_manifest(root: &Path, m: &Manifest) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(m).map_err(|e| e.to_string())?;
    let tmp = root.join("engine.json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("не удалось сохранить сведения о движке: {e}"))?;
    fs::rename(&tmp, root.join("engine.json")).map_err(|e| format!("не удалось сохранить сведения о движке: {e}"))
}

fn server_path(root: &Path, m: &Manifest) -> PathBuf {
    root.join(&m.dir).join(SERVER_EXE)
}

/// Установленный движок (описание есть и llama-server на месте).
fn installed(root: &Path) -> Option<Manifest> {
    let m = read_manifest(root)?;
    server_path(root, &m).is_file().then_some(m)
}

/// Состояние движка для окна моделей и разделов (входит в models_list).
pub fn info(app: &AppHandle) -> LlmInfo {
    let state = app.state::<Llm>();
    let mut out = LlmInfo { ctx: CTX, ..Default::default() };
    if let Some(m) = engine_root(app).ok().and_then(|root| installed(&root)) {
        out.ready = true;
        out.version = Some(m.version);
        out.variant = Some(m.variant);
    }
    if let Ok(job) = state.install.lock() {
        if let Some(j) = job.as_ref() {
            out.installing = Some(InstallInfo {
                variant: j.variant.clone(),
                received: j.received.load(Ordering::Relaxed),
                total: j.total.load(Ordering::Relaxed),
            });
        }
    }
    if let Ok(mut s) = state.server.lock() {
        if let Some(srv) = s.as_mut() {
            if srv.alive() {
                out.loaded = Some(srv.model.clone());
                out.gpu = Some(srv.gpu);
            }
        }
    }
    out
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Имя сборки или папки: латиница, цифры, «-», «_», «.» — без путей.
fn safe_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// Дочерний процесс (движок, распознавание речи) завершается вместе с приложением — даже если оно
/// упало или его закрыли из Диспетчера задач: Windows закрывает объект задания при выходе процесса,
/// а KILL_ON_JOB_CLOSE завершает всё, что в нём. На других системах — штатная остановка при выходе.
pub(crate) fn tie_to_app(child: &Child) {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use std::os::windows::io::AsRawHandle;
        use std::sync::OnceLock;

        #[repr(C)]
        #[derive(Default)]
        struct BasicLimit {
            per_process_user_time: i64,
            per_job_user_time: i64,
            limit_flags: u32,
            min_working_set: usize,
            max_working_set: usize,
            active_process_limit: u32,
            affinity: usize,
            priority_class: u32,
            scheduling_class: u32,
        }
        #[repr(C)]
        #[derive(Default)]
        struct ExtendedLimit {
            basic: BasicLimit,
            io: [u64; 6],
            process_memory_limit: usize,
            job_memory_limit: usize,
            peak_process_memory: usize,
            peak_job_memory: usize,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn CreateJobObjectW(attributes: *mut c_void, name: *const u16) -> *mut c_void;
            fn SetInformationJobObject(job: *mut c_void, class: i32, info: *mut c_void, len: u32) -> i32;
            fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        }
        const EXTENDED_LIMIT_INFORMATION: i32 = 9;
        const KILL_ON_JOB_CLOSE: u32 = 0x2000;

        // один объект на всё приложение; его дескриптор не закрываем — его закроет выход процесса
        static JOB: OnceLock<usize> = OnceLock::new();
        let job = *JOB.get_or_init(|| {
            // SAFETY: объект без имени и атрибутов; структура ограничений — по описанию Win32 (x64).
            unsafe {
                let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
                if job.is_null() {
                    return 0;
                }
                let mut info = ExtendedLimit::default();
                info.basic.limit_flags = KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    EXTENDED_LIMIT_INFORMATION,
                    (&mut info as *mut ExtendedLimit).cast(),
                    std::mem::size_of::<ExtendedLimit>() as u32,
                );
                if ok == 0 { 0 } else { job as usize }
            }
        });
        if job != 0 {
            // SAFETY: дескриптор процесса действителен, пока жив Child; ошибку (процесс уже в чужом
            // задании без вложенности) просто пропускаем — тогда сработает обычная остановка
            unsafe {
                AssignProcessToJobObject(job as *mut c_void, child.as_raw_handle());
            }
        }
    }
    #[cfg(not(windows))]
    let _ = child;
}

/// Скрытый процесс: без чёрного окна консоли.
fn hide(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

// ───────── HTTP ─────────

/// Клиент для GitHub: системный прокси, без общего предела времени (архив качается долго).
fn web_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent(concat!("OmniArchive/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(30))
        .timeout(None)
        .build()
        .map_err(|e| e.to_string())
}

/// Клиент для своего llama-server: адрес 127.0.0.1, системный прокси не нужен.
fn local_client(timeout: Option<Duration>) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())
}

fn get_json(client: &reqwest::blocking::Client, url: &str) -> Result<Value, String> {
    let resp = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(30))
        .send()
        .map_err(|e| format!("нет соединения с GitHub ({e})"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub ответил {}", resp.status()));
    }
    let text = resp.text().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("непонятный ответ GitHub ({e})"))
}

// ───────── установка движка ─────────

/// Окончание имени архива для этой системы: Windows — `llama-<сборка>-bin-win-<вариант>-x64.zip`,
/// Linux — `llama-<сборка>-bin-ubuntu-x64.tar.gz` (процессор) и `…-bin-ubuntu-vulkan-x64.tar.gz`.
fn asset_suffix(variant: &str) -> String {
    if cfg!(windows) {
        format!("-bin-win-{variant}-x64.zip")
    } else if variant == "vulkan" {
        "-bin-ubuntu-vulkan-x64.tar.gz".into()
    } else {
        "-bin-ubuntu-x64.tar.gz".into()
    }
}

/// Из описания выпуска GitHub: (сборка, адрес, размер) архива нужного варианта.
fn pick_asset(release: &Value, variant: &str) -> Option<(String, String, u64)> {
    let suffix = asset_suffix(variant);
    let asset = release.get("assets")?.as_array()?.iter().find(|a| {
        a.get("name").and_then(Value::as_str).is_some_and(|n| n.starts_with("llama-") && n.ends_with(&suffix))
    })?;
    let name = asset.get("name")?.as_str()?;
    let build = name.strip_prefix("llama-")?.strip_suffix(suffix.as_str())?.to_string();
    let url = asset.get("browser_download_url")?.as_str()?.to_string();
    if !url.starts_with("https://") || !safe_name(&build) {
        return None;
    }
    let size = asset.get("size").and_then(Value::as_u64).unwrap_or(0);
    Some((build, url, size))
}

/// Текст файла nightly-tag.txt стабильного выпуска → имя сборки с готовыми архивами.
fn parse_tag(text: &str) -> Option<String> {
    let tag = text.trim();
    (safe_name(tag) && tag.len() <= 32).then(|| tag.to_string())
}

/// Сборка для установки: стабильный выпуск llama.cpp (архивы при нём или сборка, на которую он
/// ссылается в nightly-tag.txt), иначе — самый свежий выпуск, где есть нужный архив.
fn find_release(client: &reqwest::blocking::Client, variant: &str) -> Result<(String, String, u64), String> {
    if let Ok(latest) = get_json(client, &format!("{RELEASES}/latest")) {
        if let Some(found) = pick_asset(&latest, variant) {
            return Ok(found);
        }
        let tag_url = latest
            .get("assets")
            .and_then(Value::as_array)
            .and_then(|list| list.iter().find(|a| a.get("name").and_then(Value::as_str) == Some("nightly-tag.txt")))
            .and_then(|a| a.get("browser_download_url"))
            .and_then(Value::as_str)
            .map(str::to_string);
        if let Some(url) = tag_url.filter(|u| u.starts_with("https://")) {
            let tag = client
                .get(&url)
                .timeout(Duration::from_secs(30))
                .send()
                .ok()
                .and_then(|r| r.text().ok())
                .and_then(|t| parse_tag(&t));
            if let Some(tag) = tag {
                if let Some(found) = get_json(client, &format!("{RELEASES}/tags/{tag}")).ok().and_then(|r| pick_asset(&r, variant)) {
                    return Ok(found);
                }
            }
        }
    }
    let list = get_json(client, &format!("{RELEASES}?per_page=15"))?;
    list.as_array()
        .into_iter()
        .flatten()
        .find_map(|r| pick_asset(r, variant))
        .ok_or_else(|| format!("на GitHub не нашлась сборка llama.cpp для {OS_NAME}"))
}

/// Скачанный файл — архив нужного вида: zip на Windows, gzip на Linux.
fn is_archive(path: &Path) -> bool {
    let mut magic = [0u8; 2];
    if fs::File::open(path).and_then(|mut f| f.read_exact(&mut magic)).is_err() {
        return false;
    }
    if cfg!(windows) { &magic == b"PK" } else { magic == [0x1f, 0x8b] }
}

/// Скачивает архив во временный файл. Ok(false) — загрузку отменили.
fn download(
    client: &reqwest::blocking::Client,
    url: &str,
    part: &Path,
    cancel: &AtomicBool,
    received: &AtomicU64,
    total: &AtomicU64,
    progress: &dyn Fn(&'static str, u64, u64),
) -> Result<bool, String> {
    let mut resp = client.get(url).send().map_err(|e| format!("нет соединения ({e})"))?;
    if !resp.status().is_success() {
        return Err(format!("сервер ответил {}", resp.status()));
    }
    let len = resp.content_length().unwrap_or_else(|| total.load(Ordering::Relaxed));
    total.store(len, Ordering::Relaxed);
    let mut out = fs::File::create(part).map_err(|e| format!("не удалось создать файл ({e})"))?;
    let mut buf = vec![0u8; 256 * 1024];
    let mut got = 0u64;
    let mut last = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(false);
        }
        let n = resp.read(&mut buf).map_err(|e| format!("загрузка прервалась ({e})"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| format!("не удалось записать файл ({e})"))?;
        got += n as u64;
        received.store(got, Ordering::Relaxed);
        if last.elapsed() >= Duration::from_millis(250) {
            last = Instant::now();
            progress("download", got, len);
        }
    }
    out.flush().map_err(|e| format!("не удалось записать файл ({e})"))?;
    drop(out);
    if len > 0 && got != len {
        return Err("архив скачан не полностью".into());
    }
    if !is_archive(part) {
        return Err("скачанный файл не похож на архив движка".into());
    }
    Ok(true)
}

#[cfg(windows)]
fn system32() -> PathBuf {
    std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows")).join("System32")
}

/// Распаковка tar.gz системным tar (есть в любом Linux; права на запуск сохраняются).
#[cfg(not(windows))]
fn extract(archive: &Path, dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("не удалось создать папку движка ({e})"))?;
    let ok = Command::new("tar")
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if ok {
        Ok(())
    } else {
        Err("не удалось распаковать архив движка".into())
    }
}

/// Распаковка zip: tar из Windows 10+ (понимает zip), запасной путь — PowerShell Expand-Archive.
#[cfg(windows)]
fn extract(zip: &Path, dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("не удалось создать папку движка ({e})"))?;
    let tar = system32().join("tar.exe");
    let mut cmd = Command::new(if tar.is_file() { tar } else { PathBuf::from("tar") });
    cmd.arg("-xf").arg(zip).arg("-C").arg(dir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    hide(&mut cmd);
    if cmd.status().map(|s| s.success()).unwrap_or(false) {
        return Ok(());
    }
    let quote = |p: &Path| p.to_string_lossy().replace('\'', "''");
    let script = format!("Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force", quote(zip), quote(dir));
    let mut ps = Command::new(system32().join(r"WindowsPowerShell\v1.0\powershell.exe"));
    ps.args(["-NoProfile", "-NonInteractive", "-Command", script.as_str()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    hide(&mut ps);
    if ps.status().map(|s| s.success()).unwrap_or(false) {
        Ok(())
    } else {
        Err("не удалось распаковать архив движка".into())
    }
}

/// Файл с этим именем в папке или её подпапках (не глубже depth).
fn find_file(dir: &Path, name: &str, depth: u32) -> Option<PathBuf> {
    let mut subdirs = Vec::new();
    for e in fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() {
            subdirs.push(p);
        } else if p.file_name().is_some_and(|n| n.eq_ignore_ascii_case(name)) {
            return Some(p);
        }
    }
    if depth == 0 {
        return None;
    }
    subdirs.sort();
    subdirs.into_iter().find_map(|d| find_file(&d, name, depth - 1))
}

/// Установка: выпуск → архив → распаковка рядом → замена прежней версии. Ok(false) — отменили.
fn install(
    app: &AppHandle,
    variant: &str,
    cancel: &AtomicBool,
    received: &AtomicU64,
    total: &AtomicU64,
    progress: &dyn Fn(&'static str, u64, u64),
) -> Result<bool, String> {
    let root = engine_root(app)?;
    let client = web_client()?;
    let (build, url, size) = find_release(&client, variant)?;
    total.store(size, Ordering::Relaxed);
    progress("download", 0, size);
    if cancel.load(Ordering::Relaxed) {
        return Ok(false);
    }

    let part = root.join(PART);
    let got = download(&client, &url, &part, cancel, received, total, progress);
    if !matches!(got, Ok(true)) {
        let _ = fs::remove_file(&part);
        return got;
    }

    progress("extract", size, size);
    let dir_name = format!("{build}-{variant}");
    let tmp = root.join(format!("{dir_name}.tmp"));
    let _ = fs::remove_dir_all(&tmp);
    let placed = (|| -> Result<PathBuf, String> {
        extract(&part, &tmp)?;
        let exe = find_file(&tmp, SERVER_EXE, 3).ok_or_else(|| "в архиве движка нет llama-server".to_string())?;
        Ok(exe.parent().and_then(|p| p.strip_prefix(&tmp).ok()).map(Path::to_path_buf).unwrap_or_default())
    })();
    let _ = fs::remove_file(&part);
    let rel = match placed {
        Ok(rel) => rel,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };

    // прежний движок мог держать файлы — сначала останавливаем сервер
    stop_server(app);
    let dest = root.join(&dir_name);
    let _ = fs::remove_dir_all(&dest);
    if let Err(e) = fs::rename(&tmp, &dest) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(format!("не удалось установить движок ({e})"));
    }
    let m = Manifest {
        version: build,
        variant: variant.to_string(),
        dir: Path::new(&dir_name).join(rel).to_string_lossy().into_owned(),
        installed: now_secs(),
    };
    write_manifest(&root, &m)?;
    // прежние версии больше не нужны
    if let Ok(entries) = fs::read_dir(&root) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() && p.file_name().is_some_and(|n| n != std::ffi::OsStr::new(&dir_name)) {
                let _ = fs::remove_dir_all(p);
            }
        }
    }
    Ok(true)
}

// ───────── сервер ─────────

fn free_port() -> Result<u16, String> {
    let l = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("нет свободного порта ({e})"))?;
    l.local_addr().map(|a| a.port()).map_err(|e| e.to_string())
}

/// Случайный ключ API: два значения от случайно засеянного хешера стандартной библиотеки.
fn random_key() -> String {
    let mut out = String::new();
    for i in 0..2u64 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.write_u32(std::process::id());
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

fn pid_file(root: &Path) -> PathBuf {
    root.join("server.pid")
}

/// Объём оперативной памяти компьютера, МБ.
#[cfg(windows)]
fn total_ram_mb() -> Option<u64> {
    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatusEx {
        length: u32,
        load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page: u64,
        avail_page: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended: u64,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(buf: *mut MemoryStatusEx) -> i32;
    }
    let mut s = MemoryStatusEx { length: std::mem::size_of::<MemoryStatusEx>() as u32, ..Default::default() };
    // SAFETY: структура — по описанию Win32 (MEMORYSTATUSEX), её размер записан в length
    let ok = unsafe { GlobalMemoryStatusEx(&mut s) };
    (ok != 0 && s.total_phys > 0).then_some(s.total_phys / (1024 * 1024))
}

#[cfg(not(windows))]
fn total_ram_mb() -> Option<u64> {
    let text = fs::read_to_string("/proc/meminfo").ok()?;
    let kb: u64 = text.lines().find_map(|l| l.strip_prefix("MemTotal:"))?.trim().trim_end_matches("kB").trim().parse().ok()?;
    Some(kb / 1024)
}

/// Сколько памяти отвести под кэш промптов движка, МБ. Сам llama-server по умолчанию берёт до 8 ГБ:
/// на ноутбуке с 16 ГБ это вытесняет другие программы и саму модель в файл подкачки. Хватает 1/16
/// памяти (512–2048 МБ): прогретые начала промптов разделов и несколько недавних диалогов.
fn cache_ram_mb(total: Option<u64>) -> u64 {
    total.map(|m| (m / 16).clamp(512, 2048)).unwrap_or(1024)
}

/// Параметры запуска llama-server, кроме модели, адреса и порта.
fn server_args(gpu: bool, cache_mb: u64) -> Vec<String> {
    let mut args: Vec<String> = vec!["-c".into(), CTX.to_string(), "-np".into(), "1".into()];
    // шаблон диалога из самой модели: рассуждения отдельно от ответа и вызовы инструментов
    args.push("--jinja".into());
    // кэш промптов в ОЗУ — с пределом; чекпоинтов на слот — не больше 8: у гибридных моделей
    // (Qwen3.5) каждый — копия рекуррентного состояния, около 50 МБ
    args.extend(["--cache-ram".to_string(), cache_mb.to_string(), "--ctx-checkpoints".into(), "8".into()]);
    if !gpu {
        // на процессоре — пачки по 256 токенов: ход чтения промпта и отмена фоновой работы приходят
        // чаще (промпт читается пачками), а скорость почти та же (замер: −2,5 %)
        args.extend(["-ngl", "0", "-b", "256", "-ub", "256"].map(String::from));
    }
    args
}

fn spawn_server(root: &Path, m: &Manifest, model_path: &str, model_id: &str, gpu: bool) -> Result<Server, String> {
    let exe = server_path(root, m);
    let port = free_port()?;
    let key = random_key();
    let log = fs::File::create(root.join("server.log")).map_err(|e| format!("не удалось создать журнал движка ({e})"))?;
    let err_log = log.try_clone().map_err(|e| e.to_string())?;
    let port_arg = port.to_string();
    let mut cmd = Command::new(&exe);
    cmd.arg("-m")
        .arg(model_path)
        .args(["--host", "127.0.0.1", "--port", port_arg.as_str()])
        .args(server_args(gpu, cache_ram_mb(total_ram_mb())))
        // ключ — через окружение, а не в командной строке
        .env("LLAMA_API_KEY", &key)
        .current_dir(exe.parent().unwrap_or(root))
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(err_log);
    #[cfg(target_os = "linux")]
    {
        // библиотеки llama.cpp (libllama.so, libggml*.so) лежат рядом с llama-server
        let mut paths = vec![exe.parent().unwrap_or(root).to_path_buf()];
        if let Some(old) = std::env::var_os("LD_LIBRARY_PATH") {
            paths.extend(std::env::split_paths(&old));
        }
        if let Ok(joined) = std::env::join_paths(paths) {
            cmd.env("LD_LIBRARY_PATH", joined);
        }
    }
    hide(&mut cmd);
    let child = cmd.spawn().map_err(|e| format!("не удалось запустить движок ({e})"))?;
    tie_to_app(&child);
    let _ = fs::write(pid_file(root), child.id().to_string());
    Ok(Server { child, port, key, model: model_id.to_string(), gpu })
}

/// Последние строки журнала движка с ошибкой — для понятного сообщения.
fn log_tail(path: &Path) -> String {
    let Ok(mut f) = fs::File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let _ = f.seek(SeekFrom::Start(len.saturating_sub(24 * 1024)));
    let mut buf = Vec::new();
    let _ = f.read_to_end(&mut buf);
    error_lines(&String::from_utf8_lossy(&buf))
}

fn error_lines(text: &str) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| {
            let l = l.to_ascii_lowercase();
            l.contains("error") || l.contains("failed") || l.contains("unknown model") || l.contains("unsupported")
        })
        .collect();
    let picked = lines[lines.len().saturating_sub(2)..].join(" · ");
    picked.chars().take(320).collect()
}

/// Код завершения движка → понятная причина.
fn exit_message(code: Option<i32>, tail: &str) -> String {
    match code.map(|c| c as u32) {
        Some(0xC000_0135) | Some(0xC000_007B) => {
            "движку не хватает системных библиотек — установите Microsoft Visual C++ Redistributable (x64) и попробуйте снова".into()
        }
        Some(0xC000_001D) => "процессор не поддерживает инструкции этой сборки движка".into(),
        _ if !tail.is_empty() => {
            let l = tail.to_ascii_lowercase();
            if l.contains("unknown model architecture") || l.contains("unsupported") {
                format!("эта модель не поддерживается установленной версией движка — обновите движок в окне «Локальные модели» ({tail})")
            } else if l.contains("out of memory") || l.contains("failed to allocate") || l.contains("alloc") {
                format!("не хватило памяти для модели — выберите модель поменьше ({tail})")
            } else {
                format!("движок не смог загрузить модель: {tail}")
            }
        }
        Some(c) => format!("движок завершился с кодом 0x{c:08X}"),
        None => "движок неожиданно завершился".into(),
    }
}

/// Ждёт, пока модель загрузится (/health → 200).
fn wait_ready(server: &mut Server, root: &Path) -> Result<(), String> {
    let client = local_client(Some(Duration::from_secs(3)))?;
    let url = format!("http://127.0.0.1:{}/health", server.port);
    let deadline = Instant::now() + LOAD_TIMEOUT;
    loop {
        if let Ok(Some(status)) = server.child.try_wait() {
            return Err(exit_message(status.code(), &log_tail(&root.join("server.log"))));
        }
        if client.get(&url).send().map(|r| r.status().is_success()).unwrap_or(false) {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err("модель загружается слишком долго — попробуйте модель поменьше".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Сервер с нужной моделью: запущенный или новый. → (порт, ключ).
fn ensure_server(app: &AppHandle, state: &Llm, model_id: &str, status: &dyn Fn(&str)) -> Result<(u16, String), String> {
    let _start = state.start.lock().map_err(|e| e.to_string())?;
    {
        let mut cur = state.server.lock().map_err(|e| e.to_string())?;
        if let Some(s) = cur.as_mut() {
            if s.model == model_id && s.alive() {
                return Ok((s.port, s.key.clone()));
            }
        }
        if let Some(s) = cur.take() {
            s.stop();
        }
    }
    let path = crate::models::model_path(app, model_id)?;
    let root = engine_root(app)?;
    let m = installed(&root).ok_or_else(|| "движок запуска моделей не установлен — установите его в окне «Локальные модели»".to_string())?;
    status("loading");
    // сборка для видеокарты сама подбирает слои под её память; если не вышло — повтор на процессоре
    let attempts: &[bool] = if m.variant == "cpu" { &[false] } else { &[true, false] };
    let mut last_err = String::new();
    for &gpu in attempts {
        let mut server = spawn_server(&root, &m, &path, model_id, gpu)?;
        match wait_ready(&mut server, &root) {
            Ok(()) => {
                let out = (server.port, server.key.clone());
                *state.server.lock().map_err(|e| e.to_string())? = Some(server);
                return Ok(out);
            }
            Err(e) => {
                server.stop();
                last_err = e;
            }
        }
    }
    let _ = fs::remove_file(pid_file(&root));
    Err(last_err)
}

fn stop_server(app: &AppHandle) {
    let state = app.state::<Llm>();
    let taken = state.server.lock().ok().and_then(|mut s| s.take());
    if let Some(s) = taken {
        s.stop();
    }
    if let Ok(root) = engine_root(app) {
        let _ = fs::remove_file(pid_file(&root));
    }
}

/// Перед удалением модели: если она загружена — выгрузить (иначе файл занят).
pub fn release(app: &AppHandle, model_id: &str) {
    let state = app.state::<Llm>();
    let busy = state.server.lock().map(|s| s.as_ref().is_some_and(|s| s.model == model_id)).unwrap_or(false);
    if busy {
        stop_server(app);
    }
}

/// Выход из приложения — остановить движок.
pub fn shutdown(app: &AppHandle) {
    stop_server(app);
}

/// При запуске: движок, оставшийся от аварийно закрытого приложения, останавливаем (только если
/// под этим номером процесса всё ещё llama-server), недокачанный архив удаляем.
pub fn cleanup(app: &AppHandle) {
    let Ok(root) = engine_root(app) else { return };
    let _ = fs::remove_file(root.join(PART));
    let _ = fs::remove_file(root.join("download.zip.part")); // имя из версии 1.0
    let Some(pid) = fs::read_to_string(pid_file(&root)).ok().and_then(|s| s.trim().parse::<u32>().ok()) else { return };
    let _ = fs::remove_file(pid_file(&root));
    #[cfg(target_os = "linux")]
    {
        let name = fs::read_to_string(format!("/proc/{pid}/comm")).unwrap_or_default();
        if name.trim() == SERVER_EXE {
            let _ = Command::new("kill").args(["-9", pid.to_string().as_str()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
    }
    #[cfg(windows)]
    {
        let (filter, pid_arg) = (format!("PID eq {pid}"), pid.to_string());
        let mut list = Command::new(system32().join("tasklist.exe"));
        list.args(["/FI", filter.as_str(), "/FO", "CSV", "/NH"]).stdin(Stdio::null()).stderr(Stdio::null());
        hide(&mut list);
        let ours = list
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_ascii_lowercase().contains(&SERVER_EXE.to_ascii_lowercase()))
            .unwrap_or(false);
        if ours {
            let mut kill = Command::new(system32().join("taskkill.exe"));
            kill.args(["/PID", pid_arg.as_str(), "/T", "/F"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            hide(&mut kill);
            let _ = kill.status();
        }
    }
}

// ───────── запросы к модели ─────────

#[derive(Deserialize, Clone, Debug)]
pub struct ChatMessage {
    role: String,
    content: String,
}

/// Вызов инструмента, который выбрала модель: имя и аргументы (JSON-строка).
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct ToolCall {
    name: String,
    arguments: String,
}

/// Сообщения канала ответа.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ChatEvent {
    /// loading — модель загружается в память, generating — запрос принят.
    Status { status: String },
    /// Ход чтения промпта: прочитано токенов (вместе со взятыми из кэша) из всего, из них из кэша.
    Progress { processed: u64, total: u64, cache: u64 },
    Delta {
        #[serde(skip_serializing_if = "String::is_empty")]
        content: String,
        #[serde(skip_serializing_if = "String::is_empty")]
        reasoning: String,
    },
    Done {
        finish: String,
        stopped: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        timings: Option<Value>,
        /// Инструменты, которые модель решила вызвать (если их дали в запросе).
        #[serde(rename = "toolCalls", skip_serializing_if = "Vec::is_empty")]
        tool_calls: Vec<ToolCall>,
    },
    Error { message: String },
}

/// Описание инструментов в запросе — непустой массив в формате OpenAI.
fn usable_tools(tools: Option<&Value>) -> Option<&Value> {
    tools.filter(|t| t.as_array().is_some_and(|a| !a.is_empty()))
}

/// Сообщения для движка: только известные роли.
fn message_list(messages: &[ChatMessage]) -> Vec<Value> {
    messages
        .iter()
        .filter(|m| matches!(m.role.as_str(), "system" | "user" | "assistant"))
        .map(|m| json!({ "role": m.role, "content": m.content }))
        .collect()
}

/// Тело запроса к /v1/chat/completions. tool_choice: "auto" (по умолчанию) или "none" — инструменты
/// остаются в промпте (его начало совпадает с прочитанным, кэш работает), но звать их не просим.
fn request_body(
    messages: &[ChatMessage],
    max_tokens: Option<i32>,
    temperature: Option<f32>,
    think: bool,
    stream: bool,
    tools: Option<&Value>,
    tool_choice: Option<&str>,
) -> Vec<u8> {
    let mut body = json!({
        "messages": message_list(messages),
        "stream": stream,
        "max_tokens": max_tokens.unwrap_or(2048).clamp(16, CTX as i32),
        "temperature": temperature.unwrap_or(0.7).clamp(0.0, 2.0),
        "cache_prompt": true,
        "chat_template_kwargs": { "enable_thinking": think },
    });
    if stream {
        // ход чтения промпта: на процессоре оно занимает секунды — показываем его и проверяем отмену
        body["return_progress"] = json!(true);
    }
    if !think {
        body["reasoning_effort"] = json!("none");
    }
    if let Some(t) = usable_tools(tools) {
        body["tools"] = t.clone();
        body["tool_choice"] = json!(if tool_choice == Some("none") { "none" } else { "auto" });
        body["parallel_tool_calls"] = json!(false);
    }
    serde_json::to_vec(&body).unwrap_or_default()
}

/// Понятный текст ошибки движка.
fn friendly(msg: &str) -> String {
    let l = msg.to_ascii_lowercase();
    if l.contains("context") && (l.contains("exceed") || l.contains("too long") || l.contains("size")) {
        return "диалог не помещается в память модели — начните новый чат или сократите сообщение".into();
    }
    msg.chars().take(400).collect()
}

fn error_text(e: &Value) -> String {
    let msg = e.get("message").and_then(Value::as_str).or_else(|| e.as_str()).unwrap_or("неизвестная ошибка движка");
    friendly(msg)
}

fn server_error(resp: reqwest::blocking::Response) -> String {
    let status = resp.status();
    let text = resp.text().unwrap_or_default();
    match serde_json::from_str::<Value>(&text).ok().and_then(|v| v.get("error").cloned()) {
        Some(e) => error_text(&e),
        None if !text.trim().is_empty() => friendly(text.trim()),
        None => format!("движок ответил {status}"),
    }
}

/// Часть вызова инструмента в потоке: номер вызова, имя (в первой части) и кусок аргументов.
#[derive(Debug, PartialEq)]
struct ToolDelta {
    index: usize,
    name: Option<String>,
    arguments: String,
}

#[derive(Debug, PartialEq)]
enum Sse {
    Done,
    Error(String),
    Chunk {
        content: String,
        reasoning: String,
        finish: Option<String>,
        timings: Option<Value>,
        tools: Vec<ToolDelta>,
        /// Ход чтения промпта: (прочитано, всего, из кэша).
        progress: Option<(u64, u64, u64)>,
    },
}

/// Собирает вызовы инструментов из частей потока.
fn merge_tools(calls: &mut Vec<ToolCall>, parts: Vec<ToolDelta>) {
    for p in parts {
        let i = p.index.min(15);
        while calls.len() <= i {
            calls.push(ToolCall::default());
        }
        if let Some(name) = p.name.filter(|n| !n.is_empty()) {
            calls[i].name = name;
        }
        calls[i].arguments.push_str(&p.arguments);
    }
}

/// Строка потока ответа (server-sent events) → часть ответа. None — служебная строка.
fn parse_sse(line: &str) -> Option<Sse> {
    let line = line.trim();
    if let Some(rest) = line.strip_prefix("error:") {
        let v = serde_json::from_str::<Value>(rest.trim()).unwrap_or_else(|_| Value::String(rest.trim().into()));
        return Some(Sse::Error(error_text(v.get("error").unwrap_or(&v))));
    }
    let data = line.strip_prefix("data:")?.trim();
    if data == "[DONE]" {
        return Some(Sse::Done);
    }
    let v: Value = serde_json::from_str(data).ok()?;
    if let Some(e) = v.get("error") {
        return Some(Sse::Error(error_text(e)));
    }
    let choice = v.get("choices").and_then(|c| c.get(0));
    let delta = choice.and_then(|c| c.get("delta"));
    let field = |k: &str| delta.and_then(|d| d.get(k)).and_then(Value::as_str).unwrap_or("").to_string();
    let tools = delta
        .and_then(|d| d.get("tool_calls"))
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .map(|t| ToolDelta {
                    index: t.get("index").and_then(Value::as_u64).unwrap_or(0) as usize,
                    name: t.pointer("/function/name").and_then(Value::as_str).map(str::to_string),
                    arguments: t.pointer("/function/arguments").and_then(Value::as_str).unwrap_or("").to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    let progress = v.get("prompt_progress").map(|p| {
        let n = |k: &str| p.get(k).and_then(Value::as_u64).unwrap_or(0);
        (n("processed"), n("total"), n("cache"))
    });
    Some(Sse::Chunk {
        content: field("content"),
        reasoning: field("reasoning_content"),
        finish: choice.and_then(|c| c.get("finish_reason")).and_then(Value::as_str).map(str::to_string),
        timings: v.get("timings").cloned(),
        tools,
        progress,
    })
}

fn chat_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/v1/chat/completions")
}

/// Запрос к модели — что спросить и как отвечать.
#[derive(Clone, Copy)]
struct Ask<'a> {
    messages: &'a [ChatMessage],
    max_tokens: Option<i32>,
    temperature: Option<f32>,
    think: bool,
    tools: Option<&'a Value>,
    tool_choice: Option<&'a str>,
}

fn run_chat(app: &AppHandle, state: &Llm, model: &str, ask: &Ask, cancel: &AtomicBool, events: &Channel<ChatEvent>) -> Result<ChatEvent, String> {
    let Ask { messages, max_tokens, temperature, think, tools, tool_choice } = *ask;
    let stopped = |timings: Option<Value>| ChatEvent::Done { finish: "stop".into(), stopped: true, timings, tool_calls: Vec::new() };
    let (port, key) = ensure_server(app, state, model, &|s| {
        let _ = events.send(ChatEvent::Status { status: s.into() });
    })?;
    if cancel.load(Ordering::Relaxed) {
        return Ok(stopped(None));
    }
    let _ = events.send(ChatEvent::Status { status: "generating".into() });
    let send = |tools: Option<&Value>| {
        local_client(None)?
            .post(chat_url(port))
            .bearer_auth(&key)
            .header("Content-Type", "application/json")
            .body(request_body(messages, max_tokens, temperature, think, true, tools, tool_choice))
            .send()
            .map_err(|e| format!("движок не отвечает ({e})"))
    };
    let tools = usable_tools(tools);
    let mut resp = send(tools)?;
    if !resp.status().is_success() {
        let err = server_error(resp);
        // шаблон этой модели не умеет инструменты — отвечаем без них
        if tools.is_none() || !err.to_ascii_lowercase().contains("tool") {
            return Err(err);
        }
        resp = send(None)?;
        if !resp.status().is_success() {
            return Err(server_error(resp));
        }
    }
    let mut reader = BufReader::new(resp);
    let mut line = String::new();
    let mut finish = String::new();
    let mut timings = None;
    let mut calls: Vec<ToolCall> = Vec::new();
    loop {
        if cancel.load(Ordering::Relaxed) {
            // соединение закроется вместе с reader — движок сам прекратит генерацию
            return Ok(stopped(timings));
        }
        line.clear();
        let n = reader.read_line(&mut line).map_err(|e| format!("связь с движком прервалась ({e})"))?;
        if n == 0 {
            break;
        }
        match parse_sse(&line) {
            None => {}
            Some(Sse::Done) => break,
            Some(Sse::Error(e)) => return Err(e),
            Some(Sse::Chunk { content, reasoning, finish: f, timings: t, tools: parts, progress }) => {
                if let Some((processed, total, cache)) = progress {
                    let _ = events.send(ChatEvent::Progress { processed, total, cache });
                }
                if t.is_some() {
                    timings = t;
                }
                if let Some(f) = f {
                    finish = f;
                }
                merge_tools(&mut calls, parts);
                if !content.is_empty() || !reasoning.is_empty() {
                    let _ = events.send(ChatEvent::Delta { content, reasoning });
                }
            }
        }
    }
    calls.retain(|c| !c.name.is_empty());
    Ok(ChatEvent::Done { finish, stopped: false, timings, tool_calls: calls })
}

// ───────── прогрев ─────────

/// Неизменное начало промпта раздела: системный текст и инструменты (как в запросах раздела).
#[derive(Deserialize, Debug)]
pub struct WarmPrefix {
    messages: Vec<ChatMessage>,
    #[serde(default)]
    tools: Option<Value>,
}

/// Итог прогрева: сколько токенов прочитано заново и сколько уже было в кэше движка.
#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Warmed {
    prefixes: u32,
    processed: u64,
    cached: u64,
    stopped: bool,
}

/// Общее начало двух текстов — до последнего перевода строки в нём: там граница токенов одна и та
/// же и в начале промпта, и в любом полном запросе с ним.
fn common_prefix<'a>(a: &'a str, b: &str) -> &'a str {
    let mut end = 0;
    for ((i, ca), cb) in a.char_indices().zip(b.chars()) {
        if ca != cb {
            break;
        }
        end = i + ca.len_utf8();
    }
    match a[..end].rfind('\n') {
        Some(i) => &a[..=i],
        None => "",
    }
}

fn post_json(client: &reqwest::blocking::Client, port: u16, key: &str, path: &str, body: &Value) -> Result<reqwest::blocking::Response, String> {
    let resp = client
        .post(format!("http://127.0.0.1:{port}{path}"))
        .bearer_auth(key)
        .header("Content-Type", "application/json")
        .body(serde_json::to_vec(body).unwrap_or_default())
        .send()
        .map_err(|e| format!("движок не отвечает ({e})"))?;
    if resp.status().is_success() {
        Ok(resp)
    } else {
        Err(server_error(resp))
    }
}

/// Текст начала промпта по шаблону модели: шаблон с двумя разными сообщениями пользователя,
/// общая часть (шаблон сам расставляет инструменты и служебные метки). None — шаблон не отдал текст.
fn prefix_text(client: &reqwest::blocking::Client, port: u16, key: &str, p: &WarmPrefix) -> Result<Option<String>, String> {
    let render = |probe: &str| -> Result<String, String> {
        let mut list = message_list(&p.messages);
        list.push(json!({ "role": "user", "content": probe }));
        let mut body = json!({ "messages": list, "chat_template_kwargs": { "enable_thinking": false } });
        if let Some(t) = usable_tools(p.tools.as_ref()) {
            body["tools"] = t.clone();
        }
        let text = post_json(client, port, key, "/apply-template", &body)?.text().map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_str(&text).map_err(|e| format!("непонятный ответ движка ({e})"))?;
        Ok(v.get("prompt").and_then(Value::as_str).unwrap_or("").to_string())
    };
    let (a, b) = (render("A")?, render("B")?);
    let prefix = common_prefix(&a, &b);
    Ok((!prefix.trim().is_empty()).then(|| prefix.to_string()))
}

/// Читает начало промпта (/completion потоком, с ходом чтения — так видна отмена). n_predict: 0 —
/// только прочитать, 1 — ещё и шаг генерации (веса модели снова в памяти). → (прочитано, из кэша, отменено).
fn read_prefix(client: &reqwest::blocking::Client, port: u16, key: &str, prompt: &str, n_predict: u32, cancel: &AtomicBool) -> Result<(u64, u64, bool), String> {
    let body = json!({ "prompt": prompt, "n_predict": n_predict, "cache_prompt": true, "stream": true, "return_progress": true });
    let mut reader = BufReader::new(post_json(client, port, key, "/completion", &body)?);
    let (mut line, mut processed, mut cached) = (String::new(), 0, 0);
    loop {
        if cancel.load(Ordering::Relaxed) {
            // соединение закроется вместе с reader — движок прервёт чтение на ближайшей пачке
            return Ok((processed, cached, true));
        }
        line.clear();
        if reader.read_line(&mut line).map_err(|e| format!("связь с движком прервалась ({e})"))? == 0 {
            break;
        }
        let Some(data) = line.trim().strip_prefix("data:") else { continue };
        let Ok(v) = serde_json::from_str::<Value>(data.trim()) else { continue };
        if let Some(e) = v.get("error") {
            return Err(error_text(e));
        }
        if let Some(t) = v.get("timings") {
            processed = t.get("prompt_n").and_then(Value::as_u64).unwrap_or(processed);
            cached = t.get("cache_n").and_then(Value::as_u64).unwrap_or(cached);
        }
        if v.get("stop").and_then(Value::as_bool) == Some(true) {
            break;
        }
    }
    Ok((processed, cached, false))
}

fn run_warm(app: &AppHandle, state: &Llm, model: &str, prefixes: &[WarmPrefix], touch: bool, cancel: &AtomicBool) -> Result<Warmed, String> {
    let (port, key) = ensure_server(app, state, model, &|_| {})?;
    let client = local_client(None)?;
    let mut out = Warmed::default();
    let texts: Vec<String> = prefixes.iter().filter_map(|p| prefix_text(&client, port, &key, p).transpose()).collect::<Result<_, _>>()?;
    for (i, text) in texts.iter().enumerate() {
        // шаг генерации — после последнего: тогда в слоте остаётся его начало
        let n_predict = u32::from(touch && i + 1 == texts.len());
        let (processed, cached, stopped) = read_prefix(&client, port, &key, text, n_predict, cancel)?;
        out.prefixes += 1;
        out.processed += processed;
        out.cached += cached;
        if stopped {
            out.stopped = true;
            return Ok(out);
        }
    }
    if touch && texts.is_empty() {
        out.stopped = read_prefix(&client, port, &key, "\n", 1, cancel)?.2;
    }
    Ok(out)
}

// ───────── команды ─────────

/// Состояние движка.
#[tauri::command]
pub fn llm_status(app: AppHandle) -> LlmInfo {
    info(&app)
}

/// Скачивает и устанавливает движок в фоне. variant: "cpu" | "vulkan".
#[tauri::command]
pub fn llm_engine_install(app: AppHandle, state: State<'_, Llm>, variant: String) -> Result<(), String> {
    if variant != "cpu" && variant != "vulkan" {
        return Err("неизвестный вариант движка".into());
    }
    let job = Install { cancel: Arc::default(), received: Arc::default(), total: Arc::default(), variant: variant.clone() };
    let (cancel, received, total) = (job.cancel.clone(), job.received.clone(), job.total.clone());
    {
        let mut cur = state.install.lock().map_err(|e| e.to_string())?;
        if cur.is_some() {
            return Ok(());
        }
        *cur = Some(job);
    }
    std::thread::spawn(move || {
        let progress = |stage: &'static str, got: u64, len: u64| {
            let _ = app.emit(ENGINE_EVENT, EngineProgress { stage, variant: variant.clone(), received: got, total: len, ..Default::default() });
        };
        let result = install(&app, &variant, &cancel, &received, &total, &progress);
        if let Ok(mut cur) = app.state::<Llm>().install.lock() {
            *cur = None;
        }
        let mut p = EngineProgress { variant: variant.clone(), ..Default::default() };
        match result {
            Ok(true) => p.stage = "done",
            Ok(false) => p.stage = "canceled",
            Err(e) => {
                p.stage = "error";
                p.error = Some(e);
            }
        }
        p.info = Some(info(&app));
        let _ = app.emit(ENGINE_EVENT, p);
    });
    Ok(())
}

/// Отменяет установку движка.
#[tauri::command]
pub fn llm_engine_cancel(state: State<'_, Llm>) {
    if let Ok(cur) = state.install.lock() {
        if let Some(job) = cur.as_ref() {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }
}

/// Удаляет движок с диска.
#[tauri::command]
pub async fn llm_engine_remove(app: AppHandle) -> Result<LlmInfo, String> {
    stop_server(&app);
    let root = engine_root(&app)?;
    let _ = fs::remove_file(root.join("engine.json"));
    for e in fs::read_dir(&root).map_err(|e| e.to_string())?.flatten() {
        let p = e.path();
        if p.is_dir() {
            fs::remove_dir_all(&p).map_err(|e| format!("не удалось удалить движок: {e}"))?;
        }
    }
    Ok(info(&app))
}

/// Выгружает модель из памяти (сервер остановится и запустится снова при следующем запросе).
#[tauri::command]
pub fn llm_unload(app: AppHandle) -> LlmInfo {
    stop_server(&app);
    info(&app)
}

/// Диалог: ответ модели по частям через канал on_event. Возвращается сразу; остановить — llm_cancel.
/// tool_choice: "none" — инструменты в промпте остаются (кэш), но ответ нужен текстом.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn llm_chat(
    app: AppHandle,
    state: State<'_, Llm>,
    id: String,
    model: String,
    messages: Vec<ChatMessage>,
    max_tokens: Option<i32>,
    temperature: Option<f32>,
    think: Option<bool>,
    tools: Option<Value>,
    tool_choice: Option<String>,
    on_event: Channel<ChatEvent>,
) -> Result<(), String> {
    if messages.is_empty() {
        return Err("пустой запрос".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    state.jobs.lock().map_err(|e| e.to_string())?.insert(id.clone(), cancel.clone());
    std::thread::spawn(move || {
        let state = app.state::<Llm>();
        let ask = Ask {
            messages: &messages,
            max_tokens,
            temperature,
            think: think.unwrap_or(false),
            tools: tools.as_ref(),
            tool_choice: tool_choice.as_deref(),
        };
        let result = run_chat(&app, &state, &model, &ask, &cancel, &on_event);
        if let Ok(mut jobs) = state.jobs.lock() {
            jobs.remove(&id);
        }
        let _ = on_event.send(result.unwrap_or_else(|message| ChatEvent::Error { message }));
    });
    Ok(())
}

/// Останавливает ответ.
#[tauri::command]
pub fn llm_cancel(state: State<'_, Llm>, id: String) {
    if let Ok(jobs) = state.jobs.lock() {
        if let Some(c) = jobs.get(&id) {
            c.store(true, Ordering::Relaxed);
        }
    }
}

/// Прогрев: запустить сервер с моделью (если ещё не запущен) и заранее прочитать неизменные начала
/// промптов разделов — их состояние остаётся в кэше движка, и запрос пользователя читает только своё.
/// touch — ещё и шаг генерации: веса, которые система вытеснила из памяти за время простоя, вернутся
/// заранее. Остановить — llm_cancel(id): прочитанное до отмены тоже остаётся в кэше.
#[tauri::command]
pub async fn llm_warm(app: AppHandle, id: String, model: String, prefixes: Vec<WarmPrefix>, touch: Option<bool>) -> Result<Warmed, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    app.state::<Llm>().jobs.lock().map_err(|e| e.to_string())?.insert(id.clone(), cancel.clone());
    let worker = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let state = worker.state::<Llm>();
        run_warm(&worker, &state, &model, &prefixes, touch.unwrap_or(false), &cancel)
    })
    .await
    .map_err(|e| e.to_string());
    if let Ok(mut jobs) = app.state::<Llm>().jobs.lock() {
        jobs.remove(&id);
    }
    result?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(names: &[&str]) -> Value {
        let assets: Vec<Value> = names
            .iter()
            .map(|n| json!({ "name": n, "size": 25_097_509, "browser_download_url": format!("https://github.com/ggml-org/llama.cpp/releases/download/b12359/{n}") }))
            .collect();
        json!({ "tag_name": "b12359", "assets": assets })
    }

    #[test]
    fn picks_asset_for_this_system() {
        let r = release(&[
            "cudart-llama-bin-win-cuda-12.4-x64.zip",
            "llama-b12359-bin-win-cpu-arm64.zip",
            "llama-b12359-bin-win-cpu-x64.zip",
            "llama-b12359-bin-win-vulkan-x64.zip",
            "llama-b12359-bin-ubuntu-cuda-12.8-x64.tar.gz",
            "llama-b12359-bin-ubuntu-vulkan-x64.tar.gz",
            "llama-b12359-bin-ubuntu-x64.tar.gz",
        ]);
        let (build, url, size) = pick_asset(&r, "cpu").unwrap();
        assert_eq!(build, "b12359");
        assert_eq!(size, 25_097_509);
        let vulkan = pick_asset(&r, "vulkan").unwrap().1;
        if cfg!(windows) {
            assert!(url.ends_with("llama-b12359-bin-win-cpu-x64.zip"));
            assert!(vulkan.ends_with("llama-b12359-bin-win-vulkan-x64.zip"));
        } else {
            assert!(url.ends_with("llama-b12359-bin-ubuntu-x64.tar.gz"));
            assert!(vulkan.ends_with("llama-b12359-bin-ubuntu-vulkan-x64.tar.gz"));
        }
        assert!(pick_asset(&release(&["nightly-tag.txt"]), "cpu").is_none());
        // имя сборки с путями не принимаем
        assert!(pick_asset(&release(&["llama-../x-bin-win-cpu-x64.zip", "llama-../x-bin-ubuntu-x64.tar.gz"]), "cpu").is_none());
    }

    #[test]
    fn nightly_tag() {
        assert_eq!(parse_tag("b12359\n").as_deref(), Some("b12359"));
        assert!(parse_tag("").is_none());
        assert!(parse_tag("../evil").is_none());
        assert!(parse_tag("b1 2").is_none());
    }

    #[test]
    fn sse_lines() {
        let chunk = r#"data: {"choices":[{"delta":{"content":"При"},"finish_reason":null}]}"#;
        assert_eq!(
            parse_sse(chunk),
            Some(Sse::Chunk { content: "При".into(), reasoning: String::new(), finish: None, timings: None, tools: vec![], progress: None })
        );
        // ход чтения промпта (return_progress): processed — вместе со взятым из кэша
        let progress = r#"data: {"choices":[],"object":"chat.completion.chunk","prompt_progress":{"total":860,"cache":256,"processed":512,"time_ms":1339}}"#;
        assert!(matches!(parse_sse(progress), Some(Sse::Chunk { progress: Some((512, 860, 256)), .. })));
        let ev = serde_json::to_value(ChatEvent::Progress { processed: 512, total: 860, cache: 256 }).unwrap();
        assert_eq!(ev["kind"], "progress");
        assert_eq!(ev["processed"], 512);
        let think = r#"data: {"choices":[{"delta":{"reasoning_content":"думаю"}}]}"#;
        assert!(matches!(parse_sse(think), Some(Sse::Chunk { reasoning, .. }) if reasoning == "думаю"));
        let last = r#"data: {"choices":[{"delta":{},"finish_reason":"stop"}],"timings":{"predicted_per_second":12.5}}"#;
        match parse_sse(last) {
            Some(Sse::Chunk { finish, timings, .. }) => {
                assert_eq!(finish.as_deref(), Some("stop"));
                assert_eq!(timings.unwrap()["predicted_per_second"], 12.5);
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(parse_sse("data: [DONE]"), Some(Sse::Done));
        assert_eq!(parse_sse(""), None);
        assert_eq!(parse_sse(": ping"), None);
        let err = r#"data: {"error":{"code":400,"message":"the request exceeds the available context size"}}"#;
        assert!(matches!(parse_sse(err), Some(Sse::Error(m)) if m.contains("новый чат")));
        let err2 = r#"error: {"message":"boom"}"#;
        assert_eq!(parse_sse(err2), Some(Sse::Error("boom".into())));
    }

    #[test]
    fn body_has_thinking_switch() {
        let msgs = vec![ChatMessage { role: "user".into(), content: "Привет".into() }, ChatMessage { role: "tool".into(), content: "x".into() }];
        let off: Value = serde_json::from_slice(&request_body(&msgs, Some(100), Some(0.5), false, true, None, None)).unwrap();
        assert_eq!(off["messages"].as_array().unwrap().len(), 1, "неизвестные роли не отправляем");
        assert_eq!(off["stream"], true);
        assert_eq!(off["return_progress"], true, "в потоке просим ход чтения промпта");
        assert_eq!(off["max_tokens"], 100);
        assert_eq!(off["chat_template_kwargs"]["enable_thinking"], false);
        assert_eq!(off["reasoning_effort"], "none");
        assert!(off.get("tools").is_none());
        let on: Value = serde_json::from_slice(&request_body(&msgs, Some(999_999), None, true, false, Some(&json!([])), None)).unwrap();
        assert_eq!(on["max_tokens"], CTX);
        assert_eq!(on["chat_template_kwargs"]["enable_thinking"], true);
        assert!(on.get("reasoning_effort").is_none());
        assert!(on.get("return_progress").is_none());
        assert!(on.get("tools").is_none(), "пустой список инструментов не отправляем");
    }

    #[test]
    fn server_launch_args() {
        let cpu = server_args(false, 1024).join(" ");
        assert!(cpu.contains("-c 8192 -np 1 --jinja"));
        assert!(cpu.contains("--cache-ram 1024 --ctx-checkpoints 8"));
        assert!(cpu.contains("-ngl 0 -b 256 -ub 256"), "на процессоре — мелкие пачки");
        let gpu = server_args(true, 2048).join(" ");
        assert!(gpu.contains("--cache-ram 2048"));
        assert!(!gpu.contains("-ngl") && !gpu.contains("-ub"), "на видеокарте слои и пачки подбирает сам движок");
        // кэш промптов — 1/16 памяти, но не меньше 512 и не больше 2048 МБ
        assert_eq!(cache_ram_mb(Some(16_087)), 1005);
        assert_eq!(cache_ram_mb(Some(4_000)), 512);
        assert_eq!(cache_ram_mb(Some(65_536)), 2048);
        assert_eq!(cache_ram_mb(None), 1024);
        assert!(total_ram_mb().is_some_and(|m| m > 256));
    }

    #[test]
    fn warm_prefix_is_common_start() {
        let a = "<|im_start|>system\n# Tools\n<tools>{…}</tools>\nТы помощник.<|im_end|>\n<|im_start|>user\nA<|im_end|>\n";
        let b = "<|im_start|>system\n# Tools\n<tools>{…}</tools>\nТы помощник.<|im_end|>\n<|im_start|>user\nB<|im_end|>\n";
        assert_eq!(common_prefix(a, b), "<|im_start|>system\n# Tools\n<tools>{…}</tools>\nТы помощник.<|im_end|>\n<|im_start|>user\n");
        // расхождение посреди строки — до предыдущего перевода строки, по границам символов
        assert_eq!(common_prefix("Привет\nмир", "Привет\nмэр"), "Привет\n");
        assert_eq!(common_prefix("без строк", "без строк!"), "");
        assert_eq!(common_prefix("", "x"), "");
        let w: WarmPrefix = serde_json::from_value(json!({ "messages": [{ "role": "system", "content": "Ты помощник." }] })).unwrap();
        assert!(w.tools.is_none());
        assert_eq!(message_list(&w.messages).len(), 1);
    }

    #[test]
    fn tools_in_request_and_stream() {
        let msgs = vec![ChatMessage { role: "user".into(), content: "Напомни позвонить Ивану завтра".into() }];
        let tools = json!([{ "type": "function", "function": { "name": "app_command", "parameters": { "type": "object" } } }]);
        let body: Value = serde_json::from_slice(&request_body(&msgs, None, None, false, true, Some(&tools), None)).unwrap();
        assert_eq!(body["tools"][0]["function"]["name"], "app_command");
        assert_eq!(body["tool_choice"], "auto");
        assert_eq!(body["parallel_tool_calls"], false);
        // «ответь текстом»: инструменты в промпте остаются (кэш), звать их не просим
        let none: Value = serde_json::from_slice(&request_body(&msgs, None, None, false, true, Some(&tools), Some("none"))).unwrap();
        assert_eq!(none["tool_choice"], "none");
        assert_eq!(none["tools"][0]["function"]["name"], "app_command");
        let odd: Value = serde_json::from_slice(&request_body(&msgs, None, None, false, true, Some(&tools), Some("required"))).unwrap();
        assert_eq!(odd["tool_choice"], "auto", "неизвестное значение — как обычно");

        // вызов приходит частями: имя в первой, аргументы — кусками
        let lines = [
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"app_command","arguments":""}}]}}]}"#,
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"section\":\"planner\","}}]}}]}"#,
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"command\":\"Добавь задачу: позвонить Ивану завтра\"}"}}]}}]}"#,
            r#"data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
        ];
        let mut calls = Vec::new();
        let mut finish = None;
        for l in lines {
            if let Some(Sse::Chunk { tools, finish: f, .. }) = parse_sse(l) {
                merge_tools(&mut calls, tools);
                finish = f.or(finish);
            }
        }
        assert_eq!(finish.as_deref(), Some("tool_calls"));
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "app_command");
        let args: Value = serde_json::from_str(&calls[0].arguments).unwrap();
        assert_eq!(args["section"], "planner");
        assert_eq!(args["command"], "Добавь задачу: позвонить Ивану завтра");

        let done = ChatEvent::Done { finish: "tool_calls".into(), stopped: false, timings: None, tool_calls: calls };
        let v = serde_json::to_value(&done).unwrap();
        assert_eq!(v["kind"], "done");
        assert_eq!(v["toolCalls"][0]["name"], "app_command");
        let plain = serde_json::to_value(ChatEvent::Done { finish: "stop".into(), stopped: false, timings: None, tool_calls: vec![] }).unwrap();
        assert!(plain.get("toolCalls").is_none());
    }

    #[test]
    fn readable_failures() {
        let log = "load_tensors: loading\nllama_model_load: error loading model: unknown model architecture: 'xyz'\nmain: exiting due to model loading error\n";
        let tail = error_lines(log);
        assert!(tail.contains("unknown model architecture"));
        assert!(exit_message(Some(1), &tail).contains("обновите движок"));
        assert!(exit_message(Some(0xC000_0135_u32 as i32), "").contains("Visual C++"));
        assert!(exit_message(Some(3), "").contains("0x00000003"));
        assert!(exit_message(None, "").contains("неожиданно"));
    }

    #[test]
    fn keys_and_names() {
        let a = random_key();
        assert_eq!(a.len(), 32);
        assert_ne!(a, random_key());
        assert!(safe_name("b12359-vulkan"));
        assert!(!safe_name("..\\x"));
        assert!(!safe_name(".hidden"));
        let port = free_port().unwrap();
        assert!(port > 0);
    }

    #[test]
    fn finds_server_in_subfolder() {
        let dir = std::env::temp_dir().join(format!("omniarchive-llm-find-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("build").join("bin")).unwrap();
        fs::write(dir.join("build").join("bin").join(SERVER_EXE), b"MZ").unwrap();
        let found = find_file(&dir, SERVER_EXE, 3).unwrap();
        assert!(found.ends_with(Path::new("build").join("bin").join(SERVER_EXE)));
        assert!(find_file(&dir, SERVER_EXE, 0).is_none());
        let _ = fs::remove_dir_all(dir);
    }
}
