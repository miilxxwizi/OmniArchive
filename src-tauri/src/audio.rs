//! Тише на время голосового ввода: пока идёт запись, громкость компьютера вдвое ниже (музыка не
//! мешает думать и меньше попадает в микрофон), потом — как была.
//!
//! Windows — Core Audio: громкость устройства вывода по умолчанию; Linux — `pactl` (PulseAudio,
//! PipeWire) или `wpctl` (PipeWire). Если звук выключен или почти на нуле — ничего не трогаем;
//! если пользователь сам поменял громкость во время записи — его громкость оставляем.
//! Прежняя громкость записана в файл: после сбоя она вернётся при следующем запуске, а если веб-часть
//! не попросит вернуть (запись длится не больше 2 минут) — через `GUARD` вернётся сама.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

/// Во сколько раз тише.
const FACTOR: f32 = 0.5;
/// Тише ниже этого уже некуда — не трогаем.
const QUIET: f32 = 0.02;
/// Своя громкость: так узнаём, что пользователь её не менял.
const SAME: f32 = 0.02;
/// Запись идёт не дольше 2 минут: позже громкость возвращается без просьбы веб-части.
const GUARD: Duration = Duration::from_secs(150);

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
struct Saved {
    level: f32,
    lowered: f32,
}

/// Состояние: прежняя громкость, пока стало тише.
#[derive(Default)]
pub struct Duck {
    saved: Mutex<Option<Saved>>,
    seq: AtomicU64,
}

#[derive(Serialize)]
pub struct DuckInfo {
    /// Сейчас тише, чем было.
    active: bool,
    /// Громкость после изменения (0…1), если она менялась.
    level: Option<f32>,
}

fn marker<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("audio-duck.json"))
}

impl Duck {
    /// Сделать тише. → новая громкость или None — менять нечего (звук выключен, почти тихо, уже тише).
    fn lower<R: Runtime>(&self, app: &AppHandle<R>) -> Result<Option<f32>, String> {
        let mut saved = self.saved.lock().map_err(|e| e.to_string())?;
        if saved.is_some() {
            return Ok(None);
        }
        let Some(level) = sys::get()? else { return Ok(None) };
        if level < QUIET {
            return Ok(None);
        }
        let lowered = level * FACTOR;
        // сначала запоминаем — чтобы громкость вернулась и после сбоя посреди записи
        let s = Saved { level, lowered };
        if let Some(p) = marker(app) {
            if let Some(dir) = p.parent() {
                let _ = fs::create_dir_all(dir);
            }
            let _ = fs::write(&p, serde_json::to_vec(&s).unwrap_or_default());
        }
        sys::set(lowered)?;
        *saved = Some(s);
        Ok(Some(lowered))
    }

    /// Вернуть громкость. → прежняя громкость или None (не было тише или громкость поменяли вручную).
    fn restore<R: Runtime>(&self, app: &AppHandle<R>) -> Result<Option<f32>, String> {
        let saved = self.saved.lock().map_err(|e| e.to_string())?.take();
        let r = match saved {
            Some(s) => back(s),
            None => Ok(None),
        };
        if let Some(p) = marker(app) {
            let _ = fs::remove_file(p);
        }
        r
    }
}

/// Вернуть прежнюю громкость, если сейчас стоит та, что поставили мы.
fn back(s: Saved) -> Result<Option<f32>, String> {
    match sys::get()? {
        Some(now) if (now - s.lowered).abs() <= SAME => {
            sys::set(s.level)?;
            Ok(Some(s.level))
        }
        _ => Ok(None),
    }
}

/// Если веб-часть не вернёт громкость (закрыли окно посреди записи), она вернётся сама.
fn guard<R: Runtime>(app: &AppHandle<R>) {
    let seq = app.state::<Duck>().seq.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    let _ = std::thread::Builder::new().name("audio-guard".into()).spawn(move || {
        std::thread::sleep(GUARD);
        let duck = app.state::<Duck>();
        if duck.seq.load(Ordering::SeqCst) == seq {
            let _ = duck.restore(&app);
        }
    });
}

/// on = true — сделать тише на время записи, false — вернуть громкость.
#[tauri::command]
pub async fn audio_duck(app: AppHandle, on: bool) -> Result<DuckInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let duck = app.state::<Duck>();
        if on {
            let level = duck.lower(&app)?;
            if level.is_some() {
                guard(&app);
            }
            Ok(DuckInfo { active: level.is_some(), level })
        } else {
            Ok(DuckInfo { active: false, level: duck.restore(&app)? })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// При запуске: громкость, которую не вернули из-за сбоя, — вернуть.
pub fn recover<R: Runtime>(app: &AppHandle<R>) {
    let Some(p) = marker(app) else { return };
    let Ok(bytes) = fs::read(&p) else { return };
    let _ = std::thread::Builder::new().name("audio-recover".into()).spawn(move || {
        if let Ok(s) = serde_json::from_slice::<Saved>(&bytes) {
            let _ = back(s);
        }
        let _ = fs::remove_file(p);
    });
}

/// При выходе из приложения — вернуть громкость, если запись так и не закончилась.
pub fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.state::<Duck>().restore(app);
}

// ───────── громкость устройства вывода по умолчанию: 0…1, None — звук выключен ─────────

#[cfg(windows)]
mod sys {
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

    /// Вызов Core Audio в своём потоке (COM — в многопоточном режиме, не мешая окну).
    fn with_volume<T: Send + 'static>(
        f: impl FnOnce(&IAudioEndpointVolume) -> windows::core::Result<T> + Send + 'static,
    ) -> Result<T, String> {
        std::thread::spawn(move || unsafe {
            let inited = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
            let r = (|| {
                let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let device = devices.GetDefaultAudioEndpoint(eRender, eConsole)?;
                let volume: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)?;
                f(&volume)
            })();
            if inited {
                CoUninitialize();
            }
            r.map_err(|e| format!("не удалось изменить громкость: {e}"))
        })
        .join()
        .map_err(|_| "не удалось изменить громкость".to_string())?
    }

    pub fn get() -> Result<Option<f32>, String> {
        with_volume(|v| unsafe {
            if v.GetMute()?.as_bool() {
                return Ok(None);
            }
            Ok(Some(v.GetMasterVolumeLevelScalar()?))
        })
    }

    pub fn set(level: f32) -> Result<(), String> {
        with_volume(move |v| unsafe { v.SetMasterVolumeLevelScalar(level.clamp(0.0, 1.0), std::ptr::null()) })
    }
}

#[cfg(target_os = "linux")]
mod sys {
    use std::process::Command;

    fn run(cmd: &str, args: &[&str]) -> Option<String> {
        // вывод без перевода («Mute: yes», «Volume: … 60% …») при любом языке системы
        let out = Command::new(cmd).args(args).env("LC_ALL", "C").output().ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    }

    /// «Volume: front-left: 39321 /  60% / -13.31 dB, …» → 60. Цифры перед первым «%» (и «60 %»);
    /// граница среза — всегда на границе символа, даже если перед числом не латиница.
    fn first_percent(s: &str) -> Option<f32> {
        let head = s[..s.find('%')?].trim_end();
        head[head.trim_end_matches(|c: char| c.is_ascii_digit()).len()..].parse().ok()
    }

    pub fn get() -> Result<Option<f32>, String> {
        // PulseAudio и PipeWire (pipewire-pulse)
        if let Some(mute) = run("pactl", &["get-sink-mute", "@DEFAULT_SINK@"]) {
            if mute.contains("yes") || mute.contains("да") {
                return Ok(None);
            }
            if let Some(p) = run("pactl", &["get-sink-volume", "@DEFAULT_SINK@"]).as_deref().and_then(first_percent) {
                return Ok(Some(p / 100.0));
            }
        }
        // PipeWire без pactl: «Volume: 0.40» или «Volume: 0.40 [MUTED]»
        if let Some(v) = run("wpctl", &["get-volume", "@DEFAULT_AUDIO_SINK@"]) {
            if v.contains("MUTED") {
                return Ok(None);
            }
            if let Some(x) = v.split_whitespace().nth(1).and_then(|s| s.parse::<f32>().ok()) {
                return Ok(Some(x));
            }
        }
        Err("не удалось узнать громкость: нужен pactl или wpctl".into())
    }

    pub fn set(level: f32) -> Result<(), String> {
        let level = level.clamp(0.0, 1.0);
        let pct = format!("{}%", (level * 100.0).round() as i32);
        if run("pactl", &["set-sink-volume", "@DEFAULT_SINK@", &pct]).is_some() {
            return Ok(());
        }
        if run("wpctl", &["set-volume", "@DEFAULT_AUDIO_SINK@", &format!("{level:.2}")]).is_some() {
            return Ok(());
        }
        Err("не удалось изменить громкость".into())
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn percent_from_pactl() {
            assert_eq!(super::first_percent("Volume: front-left: 39321 /  60% / -13.31 dB,   front-right: 39321 /  60%"), Some(60.0));
            assert_eq!(super::first_percent("нет процентов"), None);
            assert_eq!(super::first_percent("Volume: mono: 60 % / -13 dB"), Some(60.0));
            // буква в два байта прямо перед числом — без паники на границе символа
            assert_eq!(super::first_percent("громкость60%"), Some(60.0));
            assert_eq!(super::first_percent("громкость%"), None);
        }
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod sys {
    pub fn get() -> Result<Option<f32>, String> {
        Err("на этой системе громкость не меняется".into())
    }
    pub fn set(_level: f32) -> Result<(), String> {
        Err("на этой системе громкость не меняется".into())
    }
}
