//! Встроенное распознавание речи для голосового ввода: библиотека transcribe.cpp и модели
//! GigaAM-v3 (русский), Whisper small (другие языки) и Silero VAD (паузы в речи).
//!
//! Файлы встроены в исполняемый файл (build.rs → main.rs). Сразу после запуска приложение в фоне
//! распаковывает их в `<локальные данные приложения>/stt/<версия>` (один раз на версию), загружает
//! библиотеку (stt_engine.rs) и русскую модель — первая диктовка не ждёт. Распознавание идёт на
//! этом компьютере, без интернета: на дискретной видеокарте (Vulkan), если она есть, иначе на
//! процессоре.
//!
//! Команды: `stt_stream_*` — диктовка по ходу речи (stt_stream.rs: ИИ-панель присылает звук
//! кусками и получает черновик, по «Стоп» — итоговый текст), `stt_transcribe` — готовая запись
//! WAV целиком.

use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::ipc::{Channel, InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager};

use crate::stt_engine::{self, Engine, Kind};
use crate::stt_stream::{self, Lang, Stream};

/// Пометка распакованной версии внутри её папки.
const READY: &str = ".ready";

/// Встроенные файлы: метка версии и (имя, содержимое).
#[derive(Clone, Copy)]
pub struct Bundle {
    pub stamp: &'static str,
    pub files: &'static [(&'static str, &'static [u8])],
}

static BUNDLE: OnceLock<Bundle> = OnceLock::new();
static ENGINE: OnceLock<Result<Engine, String>> = OnceLock::new();

/// Запоминает встроенные файлы (вызывается при запуске из main.rs через `run`).
pub fn set_bundle(bundle: Bundle) {
    let _ = BUNDLE.set(bundle);
}

fn file(b: &Bundle, prefix: &str, ext: &str) -> Option<&'static str> {
    b.files.iter().map(|(n, _)| *n).find(|n| n.starts_with(prefix) && n.ends_with(ext))
}

fn ru_model(b: &Bundle) -> Option<&'static str> {
    file(b, "gigaam-", ".gguf")
}

fn whisper_model(b: &Bundle) -> Option<&'static str> {
    file(b, "whisper-", ".gguf")
}

fn vad_model(b: &Bundle) -> Option<&'static str> {
    file(b, "silero-", ".gguf")
}

/// Встроенные файлы, если в сборке есть библиотека, русская модель и модель пауз.
fn bundle() -> Option<&'static Bundle> {
    BUNDLE.get().filter(|b| {
        !b.stamp.is_empty() && ru_model(b).is_some() && vad_model(b).is_some() && b.files.iter().any(|(n, _)| *n == stt_engine::LIB_FILE)
    })
}

#[derive(Default)]
pub struct Stt {
    prepare: Mutex<()>,
    preparing: AtomicBool,
    seq: AtomicU32,
    streams: Mutex<HashMap<u32, Arc<Stream>>>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SttInfo {
    /// Распознавание встроено в эту сборку.
    ready: bool,
    engine: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    /// Файлы ещё распаковываются (первый запуск после установки).
    preparing: bool,
    /// Текст появляется по ходу речи.
    streaming: bool,
    /// Видеокарта, на которой идёт распознавание (None — процессор или ещё прогревается).
    #[serde(skip_serializing_if = "Option::is_none")]
    device: Option<String>,
    /// Ошибка запуска движка.
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

pub fn info(app: &AppHandle) -> SttInfo {
    let b = bundle();
    let engine = ENGINE.get();
    let model = b.map(|b| if whisper_model(b).is_some() { "GigaAM-v3 · Whisper small" } else { "GigaAM-v3" }.to_string());
    SttInfo {
        ready: b.is_some(),
        engine: "transcribe.cpp",
        model,
        preparing: app.state::<Stt>().preparing.load(Ordering::Relaxed),
        streaming: b.is_some(),
        device: engine.and_then(|e| e.as_ref().ok()).and_then(|e| e.device()),
        error: engine.and_then(|e| e.as_ref().err().cloned()),
    }
}

// ───────── распаковка ─────────

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("не найдена папка данных приложения: {e}"))?
        .join("stt");
    fs::create_dir_all(&dir).map_err(|e| format!("не удалось создать папку распознавания речи: {e}"))?;
    Ok(dir)
}

/// Имя папки версии: только латиница, цифры, «-», «_», «.».
fn folder(stamp: &str) -> String {
    stamp.chars().map(|c| if c.is_ascii_alphanumeric() || "-_.".contains(c) { c } else { '_' }).collect()
}

fn safe_file(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\', ':']) && name.len() <= 128
}

/// Распакованные файлы этой версии (распаковывает при первом обращении).
fn prepare(app: &AppHandle, state: &Stt) -> Result<PathBuf, String> {
    let b = bundle().ok_or_else(|| "распознавание речи не встроено в эту сборку приложения".to_string())?;
    let root = root(app)?;
    let dir = root.join(folder(b.stamp));
    let _lock = state.prepare.lock().map_err(|e| e.to_string())?;
    if fs::read_to_string(dir.join(READY)).is_ok_and(|s| s == b.stamp) {
        return Ok(dir);
    }
    state.preparing.store(true, Ordering::Relaxed);
    let result = unpack(b, &root, &dir);
    state.preparing.store(false, Ordering::Relaxed);
    result.map(|()| dir)
}

fn unpack(b: &Bundle, root: &Path, dir: &Path) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("не удалось подготовить распознавание речи ({e})");
    let tmp = root.join(format!("{}.tmp", folder(b.stamp)));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(fail)?;
    for (name, data) in b.files {
        if !safe_file(name) {
            return Err(format!("недопустимое имя встроенного файла: {name}"));
        }
        fs::write(tmp.join(name), data).map_err(fail)?;
    }
    let _ = fs::remove_dir_all(dir);
    fs::rename(&tmp, dir).map_err(fail)?;
    fs::write(dir.join(READY), b.stamp).map_err(fail)?;
    // прежние версии (и временные файлы старого whisper-cli) больше не нужны
    if let Ok(entries) = fs::read_dir(root) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() && p != dir {
                let _ = fs::remove_dir_all(p);
            }
        }
    }
    Ok(())
}

/// Движок распознавания (один на всё приложение): распаковка, библиотека, устройства.
fn engine(app: &AppHandle) -> Result<&'static Engine, String> {
    ENGINE
        .get_or_init(|| {
            let b = bundle().ok_or("распознавание речи не встроено в эту сборку приложения")?;
            let dir = prepare(app, &app.state::<Stt>())?;
            let pick = |name: Option<&str>| name.map(|n| dir.join(n));
            stt_engine::Engine::start(stt_engine::Files {
                ru: pick(ru_model(b)).ok_or("нет модели распознавания")?,
                whisper: pick(whisper_model(b)),
                vad: pick(vad_model(b)).ok_or("нет модели пауз")?,
                state: root(app)?,
                dir: dir.clone(),
            })
        })
        .as_ref()
        .map_err(|e| e.clone())
}

/// Сразу после запуска: распаковать файлы и загрузить русскую модель в фоне, чтобы первая
/// диктовка не ждала. Когда видеокарта прогреется, окно получит событие `stt:status`.
pub fn warm_up(app: &AppHandle) {
    if bundle().is_none() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let engine = match engine(&app) {
            Ok(e) => e,
            Err(e) => {
                eprintln!("распознавание речи: {e}");
                let _ = app.emit("stt:status", info(&app));
                return;
            }
        };
        if let Err(e) = engine.prepare(Kind::Ru) {
            stt_engine::log(&e);
        }
        let _ = app.emit("stt:status", info(&app));
        // прогрев видеокарты идёт в фоне (впервые — до полуминуты); сообщаем, когда закончится
        for _ in 0..240 {
            if engine.device().is_some() {
                let _ = app.emit("stt:status", info(&app));
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    });
}

/// Выход из приложения: отменить незаконченную диктовку.
pub fn shutdown(app: &AppHandle) {
    if let Some(Ok(e)) = ENGINE.get() {
        if let Ok(mut streams) = app.state::<Stt>().streams.lock() {
            for (_, s) in streams.drain() {
                s.cancel(e);
            }
        }
        e.on_exit();
    }
}

// ───────── звук ─────────

/// Отсчёты WAV (PCM 16 бит, 16 кГц) → моно в диапазоне [-1, 1].
pub(crate) fn wav_pcm(wav: &[u8]) -> Result<Vec<f32>, String> {
    let bad = || "запись повреждена — попробуйте ещё раз".to_string();
    if wav.len() < 44 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return Err(bad());
    }
    let (mut pos, mut channels, mut rate, mut bits) = (12usize, 0u16, 0u32, 0u16);
    while pos + 8 <= wav.len() {
        let id = &wav[pos..pos + 4];
        let size = u32::from_le_bytes(wav[pos + 4..pos + 8].try_into().map_err(|_| bad())?) as usize;
        let body = pos + 8;
        if id == b"fmt " && body + 16 <= wav.len() {
            channels = u16::from_le_bytes([wav[body + 2], wav[body + 3]]);
            rate = u32::from_le_bytes(wav[body + 4..body + 8].try_into().map_err(|_| bad())?);
            bits = u16::from_le_bytes([wav[body + 14], wav[body + 15]]);
        } else if id == b"data" {
            if bits != 16 || channels == 0 || rate as usize != stt_stream::RATE {
                return Err("нужна запись WAV 16 кГц, 16 бит".into());
            }
            let data = &wav[body..(body + size).min(wav.len())];
            let ch = channels as usize;
            let frames = data.len() / (2 * ch);
            return Ok((0..frames)
                .map(|f| {
                    let sum: f32 = (0..ch)
                        .map(|c| {
                            let o = (f * ch + c) * 2;
                            i16::from_le_bytes([data[o], data[o + 1]]) as f32 / 32768.0
                        })
                        .sum();
                    sum / ch as f32
                })
                .collect());
        }
        pos = body + size + (size & 1);
    }
    Err(bad())
}

/// Отсчёты 16 бит (little-endian) → [-1, 1].
fn pcm16(bytes: &[u8]) -> Vec<f32> {
    bytes.as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes(*b) as f32 / 32768.0).collect()
}

fn header<'a>(request: &'a Request<'_>, name: &str) -> Option<&'a str> {
    request.headers().get(name).and_then(|v| v.to_str().ok())
}

// ───────── команды ─────────

/// Подготовить модель выбранного языка заранее (при запуске и при смене языка): Whisper для
/// английского и «определять по речи» загружается и прогревает видеокарту в фоне.
#[tauri::command]
pub async fn stt_prepare(app: AppHandle, lang: String) -> Result<(), String> {
    if bundle().is_none() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let engine = engine(&app)?;
        if Lang::parse(&lang) != Lang::Ru {
            engine.prepare(Kind::Whisper)?;
        }
        engine.prepare(Kind::Ru)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Готовая запись целиком: тело запроса — WAV, заголовок `x-lang` — язык (ru, en, auto…). → текст.
#[tauri::command]
pub async fn stt_transcribe(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("ожидалась запись WAV".into()) };
    let lang = Lang::parse(header(&request, "x-lang").unwrap_or("ru"));
    let wav = data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let pcm = wav_pcm(&wav)?;
        if pcm.len() < stt_stream::RATE * 3 / 10 {
            return Ok(String::new());
        }
        stt_stream::transcribe_all(engine(&app)?, &pcm, lang)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Начать диктовку: черновик приходит в on_event по мере речи. → номер диктовки.
#[tauri::command]
pub async fn stt_stream_start(app: AppHandle, lang: String, on_event: Channel<stt_stream::Event>) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = engine(&app)?;
        let state = app.state::<Stt>();
        let id = state.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let stream = Stream::start(engine, Lang::parse(&lang), on_event);
        let mut streams = state.streams.lock().map_err(|e| e.to_string())?;
        // незаконченные прежние диктовки больше не нужны
        for (_, old) in streams.drain() {
            old.cancel(engine);
        }
        streams.insert(id, stream);
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Звук диктовки: тело — отсчёты 16 кГц, 16 бит; заголовок `x-stream` — номер диктовки.
#[tauri::command]
pub async fn stt_stream_push(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("ожидался звук".into()) };
    let id: u32 = header(&request, "x-stream").and_then(|v| v.parse().ok()).ok_or("нет номера диктовки")?;
    let stream = app.state::<Stt>().streams.lock().map_err(|e| e.to_string())?.get(&id).cloned();
    match stream {
        Some(s) => {
            s.push(&pcm16(data));
            Ok(())
        }
        None => Err("диктовка уже закончилась".into()),
    }
}

/// Закончить диктовку → итоговый текст всей записи.
#[tauri::command]
pub async fn stt_stream_finish(app: AppHandle, id: u32) -> Result<String, String> {
    let stream = app.state::<Stt>().streams.lock().map_err(|e| e.to_string())?.remove(&id);
    let stream = stream.ok_or("диктовка уже закончилась")?;
    tauri::async_runtime::spawn_blocking(move || stream.finish(engine(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

/// Отменить диктовку (Esc): черновик и звук отбрасываются.
#[tauri::command]
pub fn stt_stream_cancel(app: AppHandle, id: u32) {
    let stream = app.state::<Stt>().streams.lock().ok().and_then(|mut s| s.remove(&id));
    if let (Some(s), Ok(e)) = (stream, engine(&app)) {
        s.cancel(e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(samples: &[i16], channels: u16, rate: u32) -> Vec<u8> {
        let data = samples.len() * 2;
        let mut v = Vec::new();
        v.extend_from_slice(b"RIFF");
        v.extend_from_slice(&((36 + data) as u32).to_le_bytes());
        v.extend_from_slice(b"WAVEfmt ");
        v.extend_from_slice(&16u32.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&channels.to_le_bytes());
        v.extend_from_slice(&rate.to_le_bytes());
        v.extend_from_slice(&(rate * 2 * channels as u32).to_le_bytes());
        v.extend_from_slice(&(2 * channels).to_le_bytes());
        v.extend_from_slice(&16u16.to_le_bytes());
        v.extend_from_slice(b"data");
        v.extend_from_slice(&(data as u32).to_le_bytes());
        for s in samples {
            v.extend_from_slice(&s.to_le_bytes());
        }
        v
    }

    #[test]
    fn wav_samples() {
        let pcm = wav_pcm(&wav(&[0, 16384, -32768, 32767], 1, 16000)).unwrap();
        assert_eq!(pcm, vec![0.0, 0.5, -1.0, 32767.0 / 32768.0]);
        // стерео сводится в моно
        let st = wav_pcm(&wav(&[16384, 0, -16384, -16384], 2, 16000)).unwrap();
        assert_eq!(st, vec![0.25, -0.5]);
        assert!(wav_pcm(&wav(&[0; 8], 1, 44100)).is_err());
        assert!(wav_pcm(b"not a wav file at all, definitely not one!!").is_err());
        let mut cut = wav(&[1000; 100], 1, 16000);
        cut.truncate(44 + 50); // запись оборвана: берём то, что есть
        assert_eq!(wav_pcm(&cut).unwrap().len(), 25);
        assert_eq!(pcm16(&[0, 64, 0, 192, 1]), vec![0.5, -0.5]);
    }

    #[test]
    fn names() {
        assert_eq!(folder("transcribe.cpp-0.5.1+gigaam-v3-e2e-ctc-Q8_0+windows-x64"), "transcribe.cpp-0.5.1_gigaam-v3-e2e-ctc-Q8_0_windows-x64");
        assert!(safe_file("transcribe.dll"));
        assert!(!safe_file("../x"));
        assert!(!safe_file(".ready"));
        static FILES: &[(&str, &[u8])] = &[
            ("transcribe.dll", b""),
            ("ggml-base.dll", b""),
            ("gigaam-v3-e2e-ctc-Q8_0.gguf", b""),
            ("whisper-small-Q5_K_M.gguf", b""),
            ("silero-vad-v6.2-F32.gguf", b""),
        ];
        let b = Bundle { stamp: "x", files: FILES };
        assert_eq!(ru_model(&b), Some("gigaam-v3-e2e-ctc-Q8_0.gguf"));
        assert_eq!(whisper_model(&b), Some("whisper-small-Q5_K_M.gguf"));
        assert_eq!(vad_model(&b), Some("silero-vad-v6.2-F32.gguf"));
    }
}
