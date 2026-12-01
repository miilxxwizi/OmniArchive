//! Движок распознавания речи: библиотека transcribe.cpp (ggml), загруженная прямо в процесс.
//!
//! Библиотеку и модели stt.rs распаковывает из исполняемого файла в папку данных, а здесь они
//! подключаются через C-API (`transcribe.h` версии 0.5.1, структуры сверяются с библиотекой при
//! запуске). Модели держатся в памяти — каждая диктовка начинается без загрузки: GigaAM-v3
//! (русский), Whisper small (другие языки) и Silero VAD (где речь, а где паузы).
//!
//! Если есть дискретная видеокарта, модель после фонового прогрева работает на ней (Vulkan), а
//! пока прогрев идёт — на процессоре. Первый прогрев после установки или обновления драйвера
//! занимает до полуминуты (драйвер собирает шейдеры и запоминает их), потом — доли секунды.
//! Видеокарта, на которой библиотека однажды упала при запуске, больше не используется.

use std::collections::HashMap;
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use libloading::Library;

/// Версия transcribe.cpp, под которую написаны структуры ниже.
pub const VERSION: &str = "0.5.1";

#[cfg(windows)]
pub const LIB_FILE: &str = "transcribe.dll";
#[cfg(not(windows))]
pub const LIB_FILE: &str = "libtranscribe.so";

// ───────── C-API (include/transcribe.h, include/transcribe/vad.h) ─────────

#[repr(C)]
pub struct RawModel {
    _p: [u8; 0],
}
#[repr(C)]
pub struct RawSession {
    _p: [u8; 0],
}
#[repr(C)]
pub struct RawVad {
    _p: [u8; 0],
}
#[repr(C)]
pub struct RawDevice {
    _p: [u8; 0],
}

const ST_OK: c_int = 0;
const ST_BACKEND: c_int = 8;
const ST_ABORTED: c_int = 13;
const ST_TRUNCATED: c_int = 18;
const ST_REPETITION: c_int = 19;

const BACKEND_AUTO: c_int = 0;
const BACKEND_CPU: c_int = 1;
const DEVICE_GPU: c_int = 1; // дискретная видеокарта (встроенная — 2)
const MASK_CPU: u32 = 0x1;
const MASK_ALL: u32 = 0xFFFF_FFFF;
const TIMESTAMPS_NONE: c_int = 0;
const LOG_DEBUG: c_int = 4;

const ABI_LOAD: c_int = 0;
const ABI_SESSION: c_int = 1;
const ABI_RUN: c_int = 2;
const ABI_DEVICE_INFO: c_int = 13;
const ABI_BACKEND_INIT: c_int = 15;
const ABI_VAD_SESSION: c_int = 25;
const ABI_VAD_RESULT: c_int = 27;

#[repr(C)]
struct BackendInitParams {
    struct_size: u64,
    artifact_dir: *const c_char,
    allowed_backends: u32,
}

#[repr(C)]
struct LoadParams {
    struct_size: u64,
    backend: c_int,
    device: *mut RawDevice,
    no_mmap: bool,
}

#[repr(C)]
struct SessionParams {
    struct_size: u64,
    n_threads: c_int,
    kv_type: c_int,
    n_ctx: i32,
}

#[repr(C)]
struct RunParams {
    struct_size: u64,
    task: c_int,
    timestamps: c_int,
    pnc: c_int,
    itn: c_int,
    diarize: c_int,
    language: *const c_char,
    target_language: *const c_char,
    keep_special_tags: bool,
    family: *const c_void,
    spec_k_drafts: i32,
    vocabulary: *const *const c_char,
    n_vocabulary: i32,
    prompt: *const c_char,
    prefix: *const c_char,
}

#[repr(C)]
struct DeviceInfo {
    struct_size: u64,
    name: *const c_char,
    description: *const c_char,
    kind: *const c_char,
    device_id: *const c_char,
    memory_total: u64,
    memory_free: u64,
    device_type: c_int,
}

#[repr(C)]
struct VadSessionParams {
    struct_size: u64,
    n_threads: i32,
}

#[repr(C)]
struct VadResult {
    struct_size: u64,
    n_probs: i32,
    first_frame: i64,
    n_segments: i32,
}

type LogCb = unsafe extern "C" fn(c_int, *const c_char, *mut c_void);
type AbortCb = unsafe extern "C" fn(*mut c_void) -> bool;

macro_rules! api {
    ($($name:ident: $sym:literal => $ty:ty,)*) => {
        struct Api { $($name: $ty,)* }
        impl Api {
            /// Адреса функций библиотеки. Библиотека должна жить дольше, чем Api.
            unsafe fn load(lib: &Library) -> Result<Api, String> {
                Ok(Api {
                    $($name: *lib.get::<$ty>(concat!($sym, "\0").as_bytes())
                        .map_err(|e| format!("в библиотеке распознавания нет {}: {e}", $sym))?,)*
                })
            }
        }
    };
}

api! {
    status_string: "transcribe_status_string" => unsafe extern "C" fn(c_int) -> *const c_char,
    version: "transcribe_version" => unsafe extern "C" fn() -> *const c_char,
    abi_size: "transcribe_abi_struct_size" => unsafe extern "C" fn(c_int) -> usize,
    log_set: "transcribe_log_set" => unsafe extern "C" fn(Option<LogCb>, *mut c_void),
    backend_init_params_init: "transcribe_backend_init_params_init" => unsafe extern "C" fn(*mut BackendInitParams),
    init_backends_ex: "transcribe_init_backends_ex" => unsafe extern "C" fn(*const BackendInitParams) -> c_int,
    device_count: "transcribe_device_count" => unsafe extern "C" fn() -> c_int,
    device_get: "transcribe_device_get" => unsafe extern "C" fn(c_int) -> *mut RawDevice,
    device_info_init: "transcribe_device_info_init" => unsafe extern "C" fn(*mut DeviceInfo),
    device_get_info: "transcribe_device_get_info" => unsafe extern "C" fn(*mut RawDevice, *mut DeviceInfo) -> c_int,
    load_params_init: "transcribe_model_load_params_init" => unsafe extern "C" fn(*mut LoadParams),
    model_load_file: "transcribe_model_load_file" => unsafe extern "C" fn(*const c_char, *const LoadParams, *mut *mut RawModel) -> c_int,
    model_free: "transcribe_model_free" => unsafe extern "C" fn(*mut RawModel),
    session_params_init: "transcribe_session_params_init" => unsafe extern "C" fn(*mut SessionParams),
    session_init: "transcribe_session_init" => unsafe extern "C" fn(*mut RawModel, *const SessionParams, *mut *mut RawSession) -> c_int,
    session_free: "transcribe_session_free" => unsafe extern "C" fn(*mut RawSession),
    run_params_init: "transcribe_run_params_init" => unsafe extern "C" fn(*mut RunParams),
    run: "transcribe_run" => unsafe extern "C" fn(*mut RawSession, *const f32, c_int, *const RunParams) -> c_int,
    full_text: "transcribe_full_text" => unsafe extern "C" fn(*const RawSession) -> *const c_char,
    detected_language: "transcribe_detected_language" => unsafe extern "C" fn(*const RawSession) -> *const c_char,
    set_abort: "transcribe_set_abort_callback" => unsafe extern "C" fn(*mut RawSession, Option<AbortCb>, *mut c_void),
    vad_session_params_init: "transcribe_vad_session_params_init" => unsafe extern "C" fn(*mut VadSessionParams),
    vad_session_init: "transcribe_vad_session_init" => unsafe extern "C" fn(*mut RawModel, *const VadSessionParams, *mut *mut RawVad) -> c_int,
    vad_session_free: "transcribe_vad_session_free" => unsafe extern "C" fn(*mut RawVad),
    vad_feed: "transcribe_vad_stream_feed" => unsafe extern "C" fn(*mut RawVad, *const f32, c_int) -> c_int,
    vad_flush: "transcribe_vad_stream_flush" => unsafe extern "C" fn(*mut RawVad) -> c_int,
    vad_result_init: "transcribe_vad_result_init" => unsafe extern "C" fn(*mut VadResult),
    vad_get_result: "transcribe_vad_get_result" => unsafe extern "C" fn(*const RawVad, *mut VadResult) -> c_int,
    vad_probs: "transcribe_vad_probs" => unsafe extern "C" fn(*const RawVad) -> *const f32,
}

/// Указатель на объект библиотеки; доступ к нему всегда под Mutex или из одного потока.
struct Ptr<T>(*mut T);
impl<T> Clone for Ptr<T> {
    fn clone(&self) -> Self {
        *self
    }
}
impl<T> Copy for Ptr<T> {}
unsafe impl<T> Send for Ptr<T> {}
unsafe impl<T> Sync for Ptr<T> {}

fn cstr(p: *const c_char) -> String {
    if p.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned()
}

fn c_path(path: &Path) -> Result<CString, String> {
    let s = path.to_str().ok_or_else(|| format!("недопустимый путь: {}", path.display()))?;
    CString::new(s).map_err(|_| format!("недопустимый путь: {}", path.display()))
}

// ───────── журнал библиотеки ─────────

static LOG: Mutex<Option<fs::File>> = Mutex::new(None);

/// Сообщения библиотеки и ggml (кроме отладочных) — в `<stt>/engine.log`. Без паник: функция
/// вызывается из потоков библиотеки.
unsafe extern "C" fn log_line(level: c_int, msg: *const c_char, _ud: *mut c_void) {
    if level == LOG_DEBUG || msg.is_null() {
        return;
    }
    let text = CStr::from_ptr(msg).to_string_lossy();
    if let Ok(mut guard) = LOG.lock() {
        if let Some(f) = guard.as_mut() {
            let _ = f.write_all(text.as_bytes());
            if !text.ends_with('\n') {
                let _ = f.write_all(b"\n");
            }
        }
    }
}

pub fn log(text: &str) {
    if let Ok(mut guard) = LOG.lock() {
        if let Some(f) = guard.as_mut() {
            let _ = writeln!(f, "[omni] {text}");
        }
    }
}

/// Остановка распознавания из другого потока: флаг проверяется между шагами модели.
unsafe extern "C" fn should_abort(ud: *mut c_void) -> bool {
    !ud.is_null() && (*(ud as *const AtomicBool)).load(Ordering::Relaxed)
}

// ───────── загрузка библиотеки ─────────

#[cfg(windows)]
fn open_libs(dir: &Path) -> Result<Vec<Library>, String> {
    use libloading::os::windows::{Library as WinLib, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR};
    // зависимости (ggml.dll, ggml-base.dll, библиотеки Visual C++) ищутся рядом с transcribe.dll
    let lib = unsafe { WinLib::load_with_flags(dir.join(LIB_FILE), LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS) }
        .map_err(|e| load_error(&e.to_string()))?;
    Ok(vec![Library::from(lib)])
}

#[cfg(unix)]
fn open_libs(dir: &Path) -> Result<Vec<Library>, String> {
    use libloading::os::unix::{Library as UnixLib, RTLD_GLOBAL, RTLD_NOW};
    // сначала зависимости: загрузчик найдёт их среди уже открытых по имени, без LD_LIBRARY_PATH
    let mut libs = Vec::new();
    for name in ["libggml-base.so", "libggml.so", LIB_FILE] {
        let path = dir.join(name);
        if name != LIB_FILE && !path.exists() {
            continue;
        }
        let lib = unsafe { UnixLib::open(Some(&path), RTLD_NOW | RTLD_GLOBAL) }.map_err(|e| load_error(&e.to_string()))?;
        libs.push(Library::from(lib));
    }
    Ok(libs)
}

fn load_error(e: &str) -> String {
    let low = e.to_ascii_lowercase();
    if cfg!(windows) && (low.contains("126") || low.contains("module could not be found") || low.contains("не найден")) {
        return "распознаванию речи не хватает системных библиотек — установите Microsoft Visual C++ Redistributable (x64)".into();
    }
    format!("не удалось загрузить библиотеку распознавания речи ({e})")
}

/// Потоки процессора: на процессорах с Hyper-Threading — по числу ядер (больше — только медленнее),
/// но не больше 8: на 16 потоках i7-12650H распознаёт втрое медленнее, чем на 8.
pub fn threads(logical: usize) -> c_int {
    let n = if logical >= 8 { logical / 2 } else { logical };
    n.clamp(1, 8) as c_int
}

// ───────── движок ─────────

/// Модель распознавания: русская (GigaAM) или многоязычная (Whisper).
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Kind {
    Ru,
    Whisper,
}

/// Результат распознавания: текст и язык, который определила модель (только при автоопределении).
pub struct Decoded {
    pub text: String,
    pub language: Option<String>,
}

pub enum RunError {
    /// Распознавание остановили (stop_current) — результат не нужен.
    Aborted,
    Failed(String),
}

impl From<String> for RunError {
    fn from(e: String) -> Self {
        RunError::Failed(e)
    }
}

/// Загруженная модель с сеансом распознавания. Один сеанс на модель: библиотека не умеет
/// распознавать одной моделью параллельно, поэтому вызовы идут по очереди (Mutex).
struct Asr {
    model: Ptr<RawModel>,
    session: Mutex<Ptr<RawSession>>,
    gpu: bool,
    free_session: unsafe extern "C" fn(*mut RawSession),
    free_model: unsafe extern "C" fn(*mut RawModel),
}

impl Drop for Asr {
    fn drop(&mut self) {
        if let Ok(s) = self.session.lock() {
            unsafe { (self.free_session)(s.0) };
        }
        unsafe { (self.free_model)(self.model.0) };
    }
}

#[derive(Default)]
struct Slot {
    cpu: Option<Arc<Asr>>,
    gpu: Option<Arc<Asr>>,
    gpu_tried: bool,
}

struct Gpu {
    device: Ptr<RawDevice>,
    name: String,
}

pub struct Engine {
    api: Api,
    _libs: Vec<Library>,
    threads: c_int,
    gpu: Option<Gpu>,
    files: HashMap<Kind, PathBuf>,
    vad_file: PathBuf,
    slots: Mutex<HashMap<Kind, Slot>>,
    vad_model: Mutex<Option<Ptr<RawModel>>>,
    /// флаг остановки текущего распознавания (если его можно остановить)
    current: Mutex<Option<Arc<AtomicBool>>>,
    /// отметка «видеокарту проверяем»: если приложение упало при запуске видеокарты, файл останется
    gpu_marker: PathBuf,
}

/// Файлы движка: папка с библиотекой и модели.
pub struct Files {
    pub dir: PathBuf,
    pub ru: PathBuf,
    pub whisper: Option<PathBuf>,
    pub vad: PathBuf,
    /// папка для журнала и отметок (общая для всех версий)
    pub state: PathBuf,
}

impl Engine {
    /// Загружает библиотеку и регистрирует устройства (процессор и, если можно, видеокарту).
    pub fn start(files: Files) -> Result<Engine, String> {
        if let Ok(f) = fs::File::create(files.state.join("engine.log")) {
            if let Ok(mut g) = LOG.lock() {
                *g = Some(f);
            }
        }
        let libs = open_libs(&files.dir)?;
        let api = unsafe { Api::load(libs.last().ok_or("нет библиотеки распознавания")?)? };
        let version = cstr(unsafe { (api.version)() });
        let layout = [
            (ABI_LOAD, std::mem::size_of::<LoadParams>()),
            (ABI_SESSION, std::mem::size_of::<SessionParams>()),
            (ABI_RUN, std::mem::size_of::<RunParams>()),
            (ABI_DEVICE_INFO, std::mem::size_of::<DeviceInfo>()),
            (ABI_BACKEND_INIT, std::mem::size_of::<BackendInitParams>()),
            (ABI_VAD_SESSION, std::mem::size_of::<VadSessionParams>()),
            (ABI_VAD_RESULT, std::mem::size_of::<VadResult>()),
        ];
        for (id, size) in layout {
            if unsafe { (api.abi_size)(id) } != size {
                return Err(format!("несовместимая версия библиотеки распознавания речи ({version}, нужна {VERSION})"));
            }
        }
        unsafe { (api.log_set)(Some(log_line), std::ptr::null_mut()) };
        log(&format!("transcribe.cpp {version}"));

        // видеокарта: не трогаем, если в прошлый раз приложение упало при её запуске (отметка лежит
        // в папке версии — после обновления приложения видеокарта проверится снова)
        let gpu_marker = files.dir.join("gpu-probe");
        let allow_gpu = std::env::var("OMNI_STT_GPU").map_or(true, |v| v != "0") && !gpu_marker.exists();
        if allow_gpu {
            let _ = fs::write(&gpu_marker, b"1");
        } else {
            log("видеокарта отключена (OMNI_STT_GPU=0 или сбой при прошлом запуске)");
        }
        let dir = c_path(&files.dir)?;
        let mut bp: BackendInitParams = unsafe { std::mem::zeroed() };
        unsafe { (api.backend_init_params_init)(&mut bp) };
        bp.artifact_dir = dir.as_ptr();
        bp.allowed_backends = if allow_gpu { MASK_ALL } else { MASK_CPU };
        let st = unsafe { (api.init_backends_ex)(&bp) };
        if st != ST_OK {
            let _ = fs::remove_file(&gpu_marker);
            return Err(format!("не удалось подготовить распознавание речи: {}", cstr(unsafe { (api.status_string)(st) })));
        }

        let mut gpu = None;
        if allow_gpu {
            for i in 0..unsafe { (api.device_count)() } {
                let dev = unsafe { (api.device_get)(i) };
                if dev.is_null() {
                    continue;
                }
                let mut info: DeviceInfo = unsafe { std::mem::zeroed() };
                unsafe { (api.device_info_init)(&mut info) };
                if unsafe { (api.device_get_info)(dev, &mut info) } != ST_OK {
                    continue;
                }
                let name = cstr(info.description);
                log(&format!("устройство {i}: {name} ({}, тип {})", cstr(info.kind), info.device_type));
                // встроенная графика обычно не быстрее процессора — берём только дискретную
                if gpu.is_none() && info.device_type == DEVICE_GPU {
                    gpu = Some(Gpu { device: Ptr(dev), name });
                }
            }
        }
        // регистрация видеокарты прошла без сбоя; отметку снимет прогрев (или сразу, если карты нет)
        if gpu.is_none() {
            let _ = fs::remove_file(&gpu_marker);
        }

        let logical = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        let mut paths = HashMap::from([(Kind::Ru, files.ru)]);
        if let Some(w) = files.whisper {
            paths.insert(Kind::Whisper, w);
        }
        Ok(Engine {
            api,
            _libs: libs,
            threads: threads(logical),
            gpu,
            files: paths,
            vad_file: files.vad,
            slots: Mutex::new(HashMap::new()),
            vad_model: Mutex::new(None),
            current: Mutex::new(None),
            gpu_marker,
        })
    }

    pub fn has(&self, kind: Kind) -> bool {
        self.files.contains_key(&kind)
    }

    /// Приложение закрывается штатно — значит, видеокарта его не уронила, даже если прогрев не
    /// успел закончиться: в следующий раз её можно пробовать снова.
    pub fn on_exit(&self) {
        let _ = fs::remove_file(&self.gpu_marker);
    }

    /// Видеокарта, на которой уже работает русская модель (после прогрева).
    pub fn device(&self) -> Option<String> {
        let slots = self.slots.lock().ok()?;
        let ready = slots.get(&Kind::Ru).is_some_and(|s| s.gpu.is_some());
        ready.then(|| self.gpu.as_ref().map(|g| g.name.clone())).flatten()
    }

    fn status(&self, st: c_int) -> String {
        cstr(unsafe { (self.api.status_string)(st) })
    }

    fn load(&self, kind: Kind, gpu: bool) -> Result<Asr, String> {
        let file = self.files.get(&kind).ok_or("для этого языка нет модели распознавания")?;
        let path = c_path(file)?;
        let mut lp: LoadParams = unsafe { std::mem::zeroed() };
        unsafe { (self.api.load_params_init)(&mut lp) };
        match (&self.gpu, gpu) {
            (Some(g), true) => {
                lp.backend = BACKEND_AUTO;
                lp.device = g.device.0;
            }
            _ => lp.backend = BACKEND_CPU,
        }
        let mut model = std::ptr::null_mut();
        let st = unsafe { (self.api.model_load_file)(path.as_ptr(), &lp, &mut model) };
        if st != ST_OK || model.is_null() {
            return Err(format!("не удалось загрузить модель распознавания: {}", self.status(st)));
        }
        let mut sp: SessionParams = unsafe { std::mem::zeroed() };
        unsafe { (self.api.session_params_init)(&mut sp) };
        sp.n_threads = self.threads;
        let mut session = std::ptr::null_mut();
        let st = unsafe { (self.api.session_init)(model, &sp, &mut session) };
        if st != ST_OK || session.is_null() {
            unsafe { (self.api.model_free)(model) };
            return Err(format!("не удалось подготовить модель распознавания: {}", self.status(st)));
        }
        Ok(Asr {
            model: Ptr(model),
            session: Mutex::new(Ptr(session)),
            gpu,
            free_session: self.api.session_free,
            free_model: self.api.model_free,
        })
    }

    /// Готовая модель: на видеокарте, если она уже прогрета, иначе на процессоре (загружается за
    /// доли секунды). Первое обращение запускает фоновый прогрев видеокарты.
    fn pick(&'static self, kind: Kind) -> Result<Arc<Asr>, String> {
        let mut slots = self.slots.lock().map_err(|e| e.to_string())?;
        let slot = slots.entry(kind).or_default();
        if let Some(g) = &slot.gpu {
            return Ok(g.clone());
        }
        if slot.cpu.is_none() {
            let t = std::time::Instant::now();
            slot.cpu = Some(Arc::new(self.load(kind, false)?));
            log(&format!("{kind:?}: модель на процессоре за {} мс, потоков {}", t.elapsed().as_millis(), self.threads));
        }
        if !slot.gpu_tried && self.gpu.is_some() {
            slot.gpu_tried = true;
            std::thread::spawn(move || self.warm_gpu(kind));
        }
        Ok(slot.cpu.clone().expect("модель на процессоре загружена"))
    }

    /// Фоновый прогрев видеокарты: загрузка модели и пробное распознавание (сборка шейдеров).
    fn warm_gpu(&'static self, kind: Kind) {
        let t = std::time::Instant::now();
        let result = self.load(kind, true).and_then(|asr| {
            // тихий шум — короткий и длинный: драйвер собирает шейдеры под оба размера сразу,
            // иначе первая длинная диктовка ждала бы сборки (~15 с)
            let mut seed = 0x2545_F491_u32;
            let noise: Vec<f32> = (0..320_000)
                .map(|_| {
                    seed ^= seed << 13;
                    seed ^= seed >> 17;
                    seed ^= seed << 5;
                    (seed as f32 / u32::MAX as f32 - 0.5) * 0.01
                })
                .collect();
            for len in [24_000, noise.len()] {
                match self.run(&asr, &noise[..len], None, None) {
                    Ok(_) => {}
                    Err(RunError::Failed(e)) => return Err(e),
                    Err(RunError::Aborted) => return Err("прогрев остановлен".into()),
                }
            }
            Ok(asr)
        });
        let _ = fs::remove_file(&self.gpu_marker);
        match result {
            Ok(asr) => {
                log(&format!("{kind:?}: видеокарта готова за {} мс", t.elapsed().as_millis()));
                if let Ok(mut slots) = self.slots.lock() {
                    slots.entry(kind).or_default().gpu = Some(Arc::new(asr));
                }
            }
            Err(e) => log(&format!("{kind:?}: видеокарта недоступна, работаем на процессоре: {e}")),
        }
    }

    /// Загрузить модель заранее (при запуске приложения), чтобы первая диктовка не ждала.
    pub fn prepare(&'static self, kind: Kind) -> Result<(), String> {
        if !self.has(kind) {
            return Ok(());
        }
        self.pick(kind).map(|_| ())?;
        self.vad_model().map(|_| ())
    }

    fn run(&self, asr: &Asr, pcm: &[f32], lang: Option<&str>, stop: Option<&Arc<AtomicBool>>) -> Result<Decoded, RunError> {
        if pcm.is_empty() {
            return Ok(Decoded { text: String::new(), language: None });
        }
        let session = asr.session.lock().map_err(|e| e.to_string())?;
        let lang = lang.map(CString::new).transpose().map_err(|_| "недопустимый код языка".to_string())?;
        let mut rp: RunParams = unsafe { std::mem::zeroed() };
        unsafe { (self.api.run_params_init)(&mut rp) };
        rp.timestamps = TIMESTAMPS_NONE;
        rp.language = lang.as_ref().map_or(std::ptr::null(), |l| l.as_ptr());
        let ud = stop.map_or(std::ptr::null_mut(), |f| Arc::as_ptr(f) as *mut c_void);
        unsafe { (self.api.set_abort)(session.0, stop.map(|_| should_abort as AbortCb), ud) };
        let st = unsafe { (self.api.run)(session.0, pcm.as_ptr(), pcm.len().min(c_int::MAX as usize) as c_int, &rp) };
        unsafe { (self.api.set_abort)(session.0, None, std::ptr::null_mut()) };
        match st {
            ST_OK | ST_TRUNCATED | ST_REPETITION => {
                let text = cstr(unsafe { (self.api.full_text)(session.0) });
                let language = Some(cstr(unsafe { (self.api.detected_language)(session.0) })).filter(|l| !l.is_empty());
                Ok(Decoded { text, language })
            }
            ST_ABORTED => Err(RunError::Aborted),
            ST_BACKEND => Err(RunError::Failed(format!("сбой видеокарты: {}", self.status(st)))),
            _ => Err(RunError::Failed(format!("не удалось распознать речь: {}", self.status(st)))),
        }
    }

    /// Распознать отрезок звука (16 кГц, моно). lang — подсказка языка для Whisper (None —
    /// определить по речи). stoppable — распознавание можно прервать через stop_current().
    pub fn transcribe(&'static self, kind: Kind, pcm: &[f32], lang: Option<&str>, stoppable: bool) -> Result<Decoded, RunError> {
        let asr = self.pick(kind)?;
        let flag = stoppable.then(|| Arc::new(AtomicBool::new(false)));
        if let (Some(f), Ok(mut cur)) = (&flag, self.current.lock()) {
            *cur = Some(f.clone());
        }
        let result = self.run(&asr, pcm, lang, flag.as_ref());
        if flag.is_some() {
            if let Ok(mut cur) = self.current.lock() {
                *cur = None;
            }
        }
        match result {
            Err(RunError::Failed(e)) if asr.gpu => {
                // видеокарта подвела — дальше только процессор
                log(&format!("{kind:?}: {e}; переходим на процессор"));
                if let Ok(mut slots) = self.slots.lock() {
                    slots.entry(kind).or_default().gpu = None;
                }
                drop(asr);
                let cpu = self.pick(kind)?;
                self.run(&cpu, pcm, lang, None)
            }
            other => other,
        }
    }

    /// Прервать текущее распознавание, если его разрешено прерывать (черновик по ходу речи).
    pub fn stop_current(&self) {
        if let Ok(cur) = self.current.lock() {
            if let Some(f) = cur.as_ref() {
                f.store(true, Ordering::Relaxed);
            }
        }
    }

    fn vad_model(&self) -> Result<Ptr<RawModel>, String> {
        let mut guard = self.vad_model.lock().map_err(|e| e.to_string())?;
        if let Some(m) = *guard {
            return Ok(m);
        }
        let path = c_path(&self.vad_file)?;
        let mut lp: LoadParams = unsafe { std::mem::zeroed() };
        unsafe { (self.api.load_params_init)(&mut lp) };
        lp.backend = BACKEND_CPU;
        let mut model = std::ptr::null_mut();
        let st = unsafe { (self.api.model_load_file)(path.as_ptr(), &lp, &mut model) };
        if st != ST_OK || model.is_null() {
            return Err(format!("не удалось загрузить модель пауз (VAD): {}", self.status(st)));
        }
        *guard = Some(Ptr(model));
        Ok(Ptr(model))
    }

    /// Новый сеанс поиска речи (VAD) для потока звука.
    pub fn vad(&'static self) -> Result<Vad, String> {
        let model = self.vad_model()?;
        let mut sp: VadSessionParams = unsafe { std::mem::zeroed() };
        unsafe { (self.api.vad_session_params_init)(&mut sp) };
        sp.n_threads = 1;
        let mut session = std::ptr::null_mut();
        // сеансы одной модели работают по очереди: замок модели держим и здесь
        let _guard = self.vad_model.lock().map_err(|e| e.to_string())?;
        let st = unsafe { (self.api.vad_session_init)(model.0, &sp, &mut session) };
        if st != ST_OK || session.is_null() {
            return Err(format!("не удалось начать поиск речи (VAD): {}", self.status(st)));
        }
        Ok(Vad { engine: self, session: Ptr(session) })
    }
}

/// Поиск речи в потоке звука: вероятность речи для каждого кадра (Silero — 512 отсчётов, 32 мс).
pub struct Vad {
    engine: &'static Engine,
    session: Ptr<RawVad>,
}

impl Vad {
    pub fn feed(&mut self, pcm: &[f32]) -> Result<Vec<f32>, String> {
        if pcm.is_empty() {
            return Ok(Vec::new());
        }
        let api = &self.engine.api;
        let _guard = self.engine.vad_model.lock().map_err(|e| e.to_string())?;
        let st = unsafe { (api.vad_feed)(self.session.0, pcm.as_ptr(), pcm.len().min(c_int::MAX as usize) as c_int) };
        if st != ST_OK {
            return Err(format!("сбой поиска речи (VAD): {}", self.engine.status(st)));
        }
        Ok(self.probs())
    }

    /// Дослушать остаток (последний неполный кадр) и закончить поток.
    pub fn flush(&mut self) -> Result<Vec<f32>, String> {
        let api = &self.engine.api;
        let _guard = self.engine.vad_model.lock().map_err(|e| e.to_string())?;
        let st = unsafe { (api.vad_flush)(self.session.0) };
        if st != ST_OK {
            return Err(format!("сбой поиска речи (VAD): {}", self.engine.status(st)));
        }
        Ok(self.probs())
    }

    fn probs(&self) -> Vec<f32> {
        let api = &self.engine.api;
        let mut r: VadResult = unsafe { std::mem::zeroed() };
        unsafe { (api.vad_result_init)(&mut r) };
        if unsafe { (api.vad_get_result)(self.session.0, &mut r) } != ST_OK || r.n_probs <= 0 {
            return Vec::new();
        }
        let p = unsafe { (api.vad_probs)(self.session.0) };
        if p.is_null() {
            return Vec::new();
        }
        unsafe { std::slice::from_raw_parts(p, r.n_probs as usize) }.to_vec()
    }
}

impl Drop for Vad {
    fn drop(&mut self) {
        unsafe { (self.engine.api.vad_session_free)(self.session.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thread_count() {
        assert_eq!(threads(16), 8); // i7-12650H: 6+4 ядер, 16 потоков
        assert_eq!(threads(32), 8);
        assert_eq!(threads(12), 6);
        assert_eq!(threads(8), 4);
        assert_eq!(threads(6), 6);
        assert_eq!(threads(4), 4);
        assert_eq!(threads(1), 1);
    }

    #[test]
    fn struct_layout_matches_header() {
        // размеры из transcribe.h 0.5.1 для 64-битных систем (сверены с transcribe_abi_struct_size)
        assert_eq!(std::mem::size_of::<LoadParams>(), 32);
        assert_eq!(std::mem::size_of::<SessionParams>(), 24);
        assert_eq!(std::mem::size_of::<RunParams>(), 104);
        assert_eq!(std::mem::size_of::<DeviceInfo>(), 64);
        assert_eq!(std::mem::size_of::<BackendInitParams>(), 24);
        assert_eq!(std::mem::size_of::<VadSessionParams>(), 16);
        assert_eq!(std::mem::size_of::<VadResult>(), 32);
    }
}
