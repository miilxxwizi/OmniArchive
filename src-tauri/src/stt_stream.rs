//! Голосовой ввод по ходу речи.
//!
//! Звук приходит из ИИ-панели кусками (~0,15 с). Silero VAD оценивает каждый кадр (32 мс), и
//! `Segmenter` делит речь на фразы по паузам. Текущая фраза перераспознаётся, пока вы говорите, —
//! это черновик в поле ИИ-панели; законченная фраза распознаётся целиком и закрепляется.
//! По «Стоп» вся запись распознаётся ещё раз одним проходом (длинные паузы укорочены, тишина по
//! краям срезана) — так знаки препинания и заглавные буквы согласованы по всему тексту.

use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;

use crate::stt_engine::{Engine, Kind, RunError};

/// Частота звука: 16 кГц, моно.
pub const RATE: usize = 16_000;
/// Кадр Silero VAD — 512 отсчётов (32 мс).
pub const FRAME: usize = 512;

const ON: f32 = 0.5; // кадр с такой вероятностью начинает речь
const OFF: f32 = 0.35; // внутри речи ниже этого — тишина
const MIN_SPEECH: usize = 6; // ~0,2 с: короче — щелчок, а не речь
const PAUSE: usize = 22; // ~0,7 с тишины заканчивает фразу
const PRE: usize = 7; // ~0,22 с звука перед началом речи
const POST: usize = 9; // ~0,29 с после конца
const MAX_LEN: usize = 18 * RATE / FRAME; // фраза длиннее ~18 с делится в самом тихом месте

/// Деление речи на фразы по вероятностям речи из VAD. Фразы — отрезки в отсчётах [начало, конец).
#[derive(Default)]
pub struct Segmenter {
    probs: Vec<f32>,
    speech: bool,
    start: usize, // кадр начала текущей речи
    voice: usize, // последний кадр с речью
    floor: usize, // отсчёт: новая фраза не начинается раньше конца прошлой
    phrases: Vec<(usize, usize)>,
    taken: usize,
}

impl Segmenter {
    pub fn push(&mut self, probs: &[f32]) {
        for &p in probs {
            let i = self.probs.len();
            self.probs.push(p);
            if !self.speech {
                if p >= ON {
                    self.speech = true;
                    self.start = i;
                    self.voice = i;
                }
                continue;
            }
            if p >= OFF {
                self.voice = i;
            }
            if i - self.voice >= PAUSE {
                self.close(self.voice + 1);
            } else if i + 1 - self.start >= MAX_LEN {
                let cut = self.quietest();
                self.cut(cut);
            }
        }
    }

    fn begin(&self) -> usize {
        (self.start.saturating_sub(PRE) * FRAME).max(self.floor)
    }

    /// Закончить текущую речь: end — кадр после последнего кадра с речью.
    fn close(&mut self, end: usize) {
        if end.saturating_sub(self.start) >= MIN_SPEECH {
            let s = self.begin();
            let e = ((end + POST).min(self.probs.len()) * FRAME).max(s);
            self.phrases.push((s, e));
            self.floor = e;
        }
        self.speech = false;
    }

    /// Слишком длинная фраза: разрезать в кадре cut, речь продолжается.
    fn cut(&mut self, cut: usize) {
        let s = self.begin();
        let e = (cut * FRAME).max(s);
        self.phrases.push((s, e));
        self.floor = e;
        self.start = cut;
    }

    /// Самый тихий кадр за последние ~4 с (но не в последние полсекунды).
    fn quietest(&self) -> usize {
        let end = self.probs.len().saturating_sub(16);
        let from = end.saturating_sub(125).max(self.start + MIN_SPEECH).min(end);
        (from..end).min_by(|a, b| self.probs[*a].total_cmp(&self.probs[*b])).unwrap_or(end)
    }

    /// Фразы, закончившиеся с прошлого вызова.
    pub fn take_closed(&mut self) -> Vec<(usize, usize)> {
        let v = self.phrases[self.taken..].to_vec();
        self.taken = self.phrases.len();
        v
    }

    /// Начало текущей, ещё не законченной фразы (в отсчётах).
    pub fn open_start(&self) -> Option<usize> {
        self.speech.then(|| self.begin())
    }

    /// Запись закончилась: текущая речь — последняя фраза.
    pub fn finish(&mut self) {
        if self.speech {
            self.close(self.voice + 1);
        }
    }

    pub fn phrases(&self) -> &[(usize, usize)] {
        &self.phrases
    }
}

/// Звук для итогового распознавания: фразы подряд, паузы длиннее 0,8 с укорочены до 0,8 с.
pub fn condense(audio: &[f32], phrases: &[(usize, usize)]) -> Vec<f32> {
    const KEEP: usize = RATE * 2 / 5;
    let mut out = Vec::with_capacity(audio.len());
    let mut prev: Option<usize> = None;
    for &(s, e) in phrases {
        let (s, e) = (s.min(audio.len()), e.min(audio.len()));
        if e <= s {
            continue;
        }
        if let Some(p) = prev.filter(|p| *p < s) {
            if s - p <= 2 * KEEP {
                out.extend_from_slice(&audio[p..s]);
            } else {
                out.extend_from_slice(&audio[p..p + KEEP]);
                out.extend_from_slice(&audio[s - KEEP..s]);
            }
        }
        out.extend_from_slice(&audio[s.max(prev.unwrap_or(0))..e]);
        prev = Some(e);
    }
    out
}

/// Фразы, которые Whisper «слышит» в тишине (титры видео, на которых он обучался).
const PHANTOMS: [&str; 9] = [
    "субтитр", "продолжение следует", "спасибо за просмотр", "dimatorzok", "редактор субтитров",
    "подписывайтесь на канал", "thank you for watching", "thanks for watching", "amara.org",
];

/// Текст модели: одна строка, без пометок вроде [музыка] и без «фантомных» фраз Whisper.
pub fn clean_text(raw: &str) -> String {
    let mut text = String::new();
    for line in raw.lines() {
        let mut l = line.trim().to_string();
        // [BLANK_AUDIO], [музыка], (смех) — не речь
        for (open, close) in [('[', ']'), ('(', ')'), ('*', '*')] {
            while let Some(a) = l.find(open) {
                match l[a + open.len_utf8()..].find(close) {
                    Some(b) => l.replace_range(a..a + open.len_utf8() + b + close.len_utf8(), ""),
                    None => break,
                }
            }
        }
        let l = l.split_whitespace().collect::<Vec<_>>().join(" ");
        if l.is_empty() {
            continue;
        }
        let low = l.to_lowercase();
        if PHANTOMS.iter().any(|p| low.contains(p)) {
            continue;
        }
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&l);
    }
    text.trim_matches(|c: char| c == '-' || c.is_whitespace()).to_string()
}

/// Фразы черновика в одну строку.
pub fn join(parts: &[String]) -> String {
    parts.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Текущая фраза черновика: оборванное на полуслове модель помечает многоточием — его не показываем.
pub fn tidy_partial(s: &str) -> String {
    s.trim().trim_start_matches(['.', '…']).trim_end_matches(['.', '…', ',']).trim().to_string()
}

/// Самый громкий отсчёт.
fn peak(audio: &[f32]) -> f32 {
    audio.iter().fold(0.0f32, |m, v| m.max(v.abs()))
}

/// Язык диктовки.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Lang {
    Ru,
    Code(String),
    Auto,
}

impl Lang {
    pub fn parse(v: &str) -> Lang {
        let v = v.trim();
        match v {
            "ru" => Lang::Ru,
            "auto" => Lang::Auto,
            _ if (2..=3).contains(&v.len()) && v.chars().all(|c| c.is_ascii_lowercase()) => Lang::Code(v.to_string()),
            _ => Lang::Ru,
        }
    }
}

/// Выбор модели под язык. В режиме «определять по речи» язык определяет Whisper по первой
/// фразе; русскую речь дальше распознаёт GigaAM — она точнее.
pub struct Decoder {
    engine: &'static Engine,
    lang: Lang,
    detected: Option<String>,
}

impl Decoder {
    pub fn new(engine: &'static Engine, lang: Lang) -> Decoder {
        // без Whisper в сборке любой язык распознаём русской моделью
        let lang = if engine.has(Kind::Whisper) { lang } else { Lang::Ru };
        Decoder { engine, lang, detected: None }
    }

    fn russian(&self) -> bool {
        self.lang == Lang::Ru || (self.lang == Lang::Auto && self.detected.as_deref() == Some("ru"))
    }

    pub fn decode(&mut self, pcm: &[f32], stoppable: bool) -> Result<String, RunError> {
        if self.russian() {
            return Ok(clean_text(&self.engine.transcribe(Kind::Ru, pcm, Some("ru"), stoppable)?.text));
        }
        let hint = match &self.lang {
            Lang::Code(c) => Some(c.clone()),
            _ => self.detected.clone(),
        };
        let d = self.engine.transcribe(Kind::Whisper, pcm, hint.as_deref(), stoppable)?;
        if hint.is_none() && pcm.len() >= RATE {
            self.detected = d.language.clone();
            if self.russian() {
                return Ok(clean_text(&self.engine.transcribe(Kind::Ru, pcm, Some("ru"), stoppable)?.text));
            }
        }
        Ok(clean_text(&d.text))
    }

    /// Итоговый текст всей записи.
    pub fn finish(&mut self, audio: &[f32], phrases: &[(usize, usize)]) -> Result<String, String> {
        let pcm = if phrases.is_empty() {
            // VAD не нашёл речи: тихую речь GigaAM всё равно разберёт (на тишине она молчит),
            // а Whisper в тишине «слышит» несуществующие фразы
            if peak(audio) < 0.01 || !self.russian() {
                return Ok(String::new());
            }
            audio.to_vec()
        } else {
            condense(audio, phrases)
        };
        match self.decode(&pcm, false) {
            Ok(t) => Ok(t),
            Err(RunError::Failed(e)) => Err(e),
            Err(RunError::Aborted) => Ok(String::new()),
        }
    }
}

/// Итоговый текст записи целиком (без черновика): поиск речи и одно распознавание.
pub fn transcribe_all(engine: &'static Engine, audio: &[f32], lang: Lang) -> Result<String, String> {
    let mut seg = Segmenter::default();
    let mut vad = engine.vad()?;
    seg.push(&vad.feed(audio)?);
    seg.push(&vad.flush()?);
    seg.finish();
    Decoder::new(engine, lang).finish(audio, seg.phrases())
}

// ───────── поток диктовки ─────────

/// Сообщения ИИ-панели: черновик — закреплённые фразы и текущая.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Text { committed: String, partial: String },
}

#[derive(Default)]
struct State {
    audio: Vec<f32>,
    finish: bool,
    cancel: bool,
    result: Option<Result<String, String>>,
}

pub struct Stream {
    state: Mutex<State>,
    cv: Condvar,
}

/// Предел записи: ИИ-панель записывает не больше 2 минут, с запасом.
const MAX_AUDIO: usize = 150 * RATE;
/// Черновик обновляем не чаще чем раз в столько (и реже, если распознавание медленное).
const STEP: usize = RATE * 3 / 10;
/// Черновик появляется, когда во фразе есть хотя бы столько звука.
const FIRST: usize = RATE * 2 / 5;

impl Stream {
    pub fn start(engine: &'static Engine, lang: Lang, events: Channel<Event>) -> Arc<Stream> {
        let stream = Arc::new(Stream { state: Mutex::new(State::default()), cv: Condvar::new() });
        let s = stream.clone();
        std::thread::spawn(move || {
            let result = s.work(engine, lang, &events);
            if let Ok(mut st) = s.state.lock() {
                st.result = Some(result);
            }
            s.cv.notify_all();
        });
        stream
    }

    pub fn push(&self, pcm: &[f32]) {
        if let Ok(mut st) = self.state.lock() {
            if st.finish || st.cancel {
                return;
            }
            let room = MAX_AUDIO.saturating_sub(st.audio.len());
            st.audio.extend_from_slice(&pcm[..pcm.len().min(room)]);
        }
        self.cv.notify_all();
    }

    /// Закончить запись и дождаться итогового текста.
    pub fn finish(&self, engine: &Engine) -> Result<String, String> {
        let mut st = self.state.lock().map_err(|e| e.to_string())?;
        st.finish = true;
        engine.stop_current(); // черновик больше не нужен
        self.cv.notify_all();
        let deadline = Instant::now() + Duration::from_secs(180);
        while st.result.is_none() {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err("распознавание речи заняло слишком много времени".into());
            }
            st = self.cv.wait_timeout(st, left).map_err(|e| e.to_string())?.0;
        }
        st.result.clone().unwrap_or_else(|| Ok(String::new()))
    }

    pub fn cancel(&self, engine: &Engine) {
        if let Ok(mut st) = self.state.lock() {
            st.cancel = true;
        }
        engine.stop_current();
        self.cv.notify_all();
    }

    /// Новый звук с позиции from: (звук, запись закончена, отменена).
    fn wait(&self, from: usize) -> Result<(Vec<f32>, bool, bool), String> {
        let mut st = self.state.lock().map_err(|e| e.to_string())?;
        while st.audio.len() <= from && !st.finish && !st.cancel {
            st = self.cv.wait_timeout(st, Duration::from_millis(500)).map_err(|e| e.to_string())?.0;
        }
        Ok((st.audio[from.min(st.audio.len())..].to_vec(), st.finish, st.cancel))
    }

    fn slice(&self, s: usize, e: usize) -> Vec<f32> {
        self.state.lock().map(|st| st.audio[s.min(st.audio.len())..e.min(st.audio.len())].to_vec()).unwrap_or_default()
    }

    fn work(&self, engine: &'static Engine, lang: Lang, events: &Channel<Event>) -> Result<String, String> {
        let log = crate::stt_engine::log;
        let mut dec = Decoder::new(engine, lang);
        // без поиска речи черновика не будет, но итоговый текст — будет
        let mut vad = engine.vad().map_err(|e| log(&e)).ok();
        let mut seg = Segmenter::default();
        let mut fed = 0usize;
        let mut done: Vec<((usize, usize), String)> = Vec::new(); // закрытые фразы и их текст
        let mut partial = String::new();
        let mut next = 0usize;
        let mut sent = (String::new(), String::new());
        loop {
            let (chunk, finishing, canceled) = self.wait(fed)?;
            if canceled {
                return Ok(String::new());
            }
            fed += chunk.len();
            if let Some(v) = vad.as_mut() {
                match v.feed(&chunk) {
                    Ok(p) => seg.push(&p),
                    Err(e) => {
                        log(&e);
                        vad = None;
                    }
                }
            }
            if finishing {
                break;
            }
            for (s, e) in seg.take_closed() {
                match dec.decode(&self.slice(s, e), true) {
                    Ok(t) => {
                        done.push(((s, e), t));
                        partial.clear();
                    }
                    Err(RunError::Aborted) => break,
                    Err(RunError::Failed(e)) => log(&e),
                }
            }
            if let Some(s) = seg.open_start() {
                if fed >= next && fed.saturating_sub(s) >= FIRST {
                    let t0 = Instant::now();
                    match dec.decode(&self.slice(s, fed), true) {
                        Ok(t) => partial = tidy_partial(&t),
                        Err(RunError::Aborted) => {}
                        Err(RunError::Failed(e)) => log(&e),
                    }
                    // медленный компьютер — обновляем реже, чтобы не отставать от речи
                    let spent = (t0.elapsed().as_secs_f64() * 1.5 * RATE as f64) as usize;
                    next = fed + spent.max(STEP);
                }
            } else {
                partial.clear();
            }
            let texts: Vec<String> = done.iter().map(|d| d.1.clone()).collect();
            let now = (join(&texts), partial.clone());
            if now != sent {
                let _ = events.send(Event::Text { committed: now.0.clone(), partial: now.1.clone() });
                sent = now;
            }
        }

        if let Some(v) = vad.as_mut() {
            if let Ok(p) = v.flush() {
                seg.push(&p);
            }
        }
        seg.finish();
        let audio = self.slice(0, usize::MAX);
        if vad.is_none() {
            // поиска речи нет — распознаём всё как есть
            return dec.finish(&audio, &[(0, audio.len())]);
        }
        let phrases = seg.phrases().to_vec();
        let known = |p: &(usize, usize)| done.iter().find(|d| d.0 == *p).map(|d| d.1.clone());
        // одна фраза, уже распознанная целиком (перед «Стоп» была пауза), — это и есть итог
        if let [only] = phrases.as_slice() {
            if let Some(t) = known(only) {
                return Ok(t);
            }
        }
        // долгая диктовка на процессоре: готовые фразы не распознаём повторно (иначе ждать итога
        // пришлось бы ~10 % длины записи), швы между ними поправит вычитка
        let total: usize = phrases.iter().map(|(s, e)| e - s).sum();
        if engine.device().is_none() && total > LONG && phrases.len() > 1 {
            let mut parts = Vec::new();
            for p in &phrases {
                match known(p) {
                    Some(t) => parts.push(t),
                    None => match dec.decode(&audio[p.0.min(audio.len())..p.1.min(audio.len())], false) {
                        Ok(t) => parts.push(t),
                        Err(RunError::Failed(e)) => return Err(e),
                        Err(RunError::Aborted) => {}
                    },
                }
            }
            return Ok(join(&parts));
        }
        // итог: вся запись одним проходом — знаки препинания согласованы по всему тексту
        dec.finish(&audio, &phrases)
    }
}

/// Диктовка длиннее этого на процессоре собирается из готовых фраз.
const LONG: usize = 40 * RATE;

#[cfg(test)]
mod tests {
    use super::*;

    /// Вероятности речи: n кадров со значением p.
    fn run(parts: &[(usize, f32)]) -> Vec<f32> {
        parts.iter().flat_map(|&(n, p)| std::iter::repeat_n(p, n)).collect()
    }

    #[test]
    fn phrases_split_on_pauses() {
        let mut seg = Segmenter::default();
        // 0,5 с тишины, 1 с речи, 1 с тишины, 0,6 с речи, 0,2 с тишины (фраза ещё идёт)
        seg.push(&run(&[(16, 0.02), (31, 0.9), (31, 0.05), (19, 0.8), (6, 0.1)]));
        let closed = seg.take_closed();
        assert_eq!(closed.len(), 1);
        let (s, e) = closed[0];
        assert_eq!(s, (16 - PRE) * FRAME);
        assert_eq!(e, (16 + 31 + POST) * FRAME);
        let open = seg.open_start().expect("вторая фраза ещё идёт");
        assert_eq!(open, (16 + 31 + 31 - PRE) * FRAME);
        assert!(seg.take_closed().is_empty());
        seg.finish();
        assert_eq!(seg.phrases().len(), 2);
        assert!(seg.open_start().is_none());
    }

    #[test]
    fn short_pauses_and_clicks() {
        let mut seg = Segmenter::default();
        // пауза 0,4 с внутри фразы не делит её; щелчок 0,1 с — не речь
        seg.push(&run(&[(20, 0.9), (12, 0.1), (20, 0.9), (40, 0.05), (3, 0.95), (40, 0.05)]));
        let p = seg.take_closed();
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(p[0], (0, (52 + POST) * FRAME));
    }

    #[test]
    fn long_phrase_is_cut_in_quiet_place() {
        let mut seg = Segmenter::default();
        let mut probs = run(&[(MAX_LEN - 60, 0.9), (1, 0.4), (80, 0.9)]);
        probs.extend(run(&[(30, 0.05)]));
        seg.push(&probs);
        let p = seg.take_closed();
        assert_eq!(p.len(), 2, "{p:?}");
        assert_eq!(p[0], (0, (MAX_LEN - 60) * FRAME));
        assert_eq!(p[1].0, p[0].1);
    }

    #[test]
    fn condensed_audio_keeps_short_pauses() {
        let audio: Vec<f32> = (0..RATE * 10).map(|i| i as f32).collect();
        // пауза 0,5 с остаётся, пауза 4 с — укорачивается до 0,8 с, тишина по краям срезана
        let phrases = [(RATE, 2 * RATE), (2 * RATE + RATE / 2, 3 * RATE), (7 * RATE, 8 * RATE)];
        let out = condense(&audio, &phrases);
        let keep = RATE * 2 / 5;
        assert_eq!(out.len(), RATE + RATE / 2 + RATE / 2 + 2 * keep + RATE);
        assert_eq!(out[0], RATE as f32);
        assert_eq!(*out.last().unwrap(), (8 * RATE - 1) as f32);
        assert!(condense(&audio, &[]).is_empty());
        assert_eq!(condense(&audio, &[(9 * RATE, 20 * RATE)]).len(), RATE);
    }

    #[test]
    fn languages() {
        assert_eq!(Lang::parse("ru"), Lang::Ru);
        assert_eq!(Lang::parse("auto"), Lang::Auto);
        assert_eq!(Lang::parse("en"), Lang::Code("en".into()));
        assert_eq!(Lang::parse("-l"), Lang::Ru);
        assert_eq!(Lang::parse("ru;rm"), Lang::Ru);
    }

    /// Проверка на настоящей библиотеке и моделях (не входит в обычный прогон):
    /// OMNI_STT_TEST_DIR — папка с библиотекой и моделями (как её готовит scripts/stt.js),
    /// OMNI_STT_TEST_WAV — запись WAV 16 кГц.
    /// `cargo test --lib real_engine -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_engine() {
        use crate::stt_engine::Files;
        use std::path::PathBuf;
        let dir = PathBuf::from(std::env::var("OMNI_STT_TEST_DIR").expect("OMNI_STT_TEST_DIR"));
        let wav = std::fs::read(std::env::var("OMNI_STT_TEST_WAV").expect("OMNI_STT_TEST_WAV")).unwrap();
        let pcm = crate::stt::wav_pcm(&wav).unwrap();
        let find = |p: &str, e: &str| {
            std::fs::read_dir(&dir).unwrap().flatten().map(|x| x.path()).find(|x| {
                let n = x.file_name().unwrap().to_string_lossy().to_string();
                n.starts_with(p) && n.ends_with(e)
            })
        };
        let files = Files { dir: dir.clone(), ru: find("gigaam-", ".gguf").unwrap(), whisper: find("whisper-", ".gguf"), vad: find("silero-", ".gguf").unwrap(), state: std::env::temp_dir() };
        let t = Instant::now();
        let engine: &'static Engine = Box::leak(Box::new(Engine::start(files).unwrap_or_else(|e| panic!("{e}"))));
        engine.prepare(Kind::Ru).unwrap_or_else(|e| panic!("{e}"));
        println!("запуск движка: {} мс", t.elapsed().as_millis());

        // где поиск речи (VAD) нашёл фразы и что модель слышит во всей записи без него: так видно,
        // не теряются ли слова до распознавания
        let mut vad = engine.vad().unwrap();
        let mut probs = vad.feed(&pcm).unwrap();
        probs.extend(vad.flush().unwrap());
        let mut seg = Segmenter::default();
        seg.push(&probs);
        seg.finish();
        let secs = |x: usize| x as f64 / RATE as f64;
        let spans: Vec<String> = seg.phrases().iter().map(|&(s, e)| format!("{:.2}–{:.2}", secs(s), secs(e))).collect();
        println!("речь по VAD: {} из {:.1} с", spans.join(", "), secs(pcm.len()));
        let peaks: Vec<String> = probs.chunks(15).map(|c| format!("{:.2}", c.iter().fold(0f32, |m, &p| m.max(p)))).collect();
        println!("VAD, наибольшая вероятность речи по 0,48 с: {}", peaks.join(" "));
        println!("без VAD: {}", Decoder::new(engine, Lang::Ru).finish(&pcm, &[]).unwrap());

        let pass = |name: &str| {
            let t = Instant::now();
            let text = transcribe_all(engine, &pcm, Lang::Ru).unwrap();
            println!("[{name}] целиком {:.1} с за {} мс: {text}", pcm.len() as f64 / RATE as f64, t.elapsed().as_millis());
            // по ходу речи: куски по 0,16 с вчетверо быстрее реального времени
            let events = Arc::new(Mutex::new(Vec::new()));
            let sink = events.clone();
            let ch = Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(s) = body {
                    sink.lock().unwrap().push(s);
                }
                Ok(())
            });
            let stream = Stream::start(engine, Lang::Ru, ch);
            for part in pcm.chunks(RATE * 16 / 100) {
                stream.push(part);
                std::thread::sleep(Duration::from_millis(40));
            }
            let t = Instant::now();
            let fin = stream.finish(engine).unwrap();
            println!("[{name}] итог через {} мс после «Стоп»: {fin}", t.elapsed().as_millis());
            for e in events.lock().unwrap().iter() {
                println!("    черновик: {e}");
            }
            assert!(!text.is_empty() && !fin.is_empty());
        };
        pass("процессор");
        // видеокарта прогревается в фоне
        for _ in 0..120 {
            if engine.device().is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        if let Some(d) = engine.device() {
            pass(&d);
        }
        if engine.has(Kind::Whisper) {
            let t = Instant::now();
            let auto = transcribe_all(engine, &pcm, Lang::Auto).unwrap();
            println!("[авто] {} мс: {auto}", t.elapsed().as_millis());
            let t = Instant::now();
            let en = transcribe_all(engine, &pcm, Lang::Code("en".into())).unwrap();
            println!("[en] {} мс: {en}", t.elapsed().as_millis());
        }
    }

    #[test]
    fn text_cleanup() {
        assert_eq!(clean_text(" Добавь задачу.\n Позвонить Ивану. \n"), "Добавь задачу. Позвонить Ивану.");
        assert_eq!(clean_text("[BLANK_AUDIO]\n"), "");
        assert_eq!(clean_text("Привет [музыка] мир (смех)"), "Привет мир");
        assert_eq!(clean_text("Субтитры сделал DimaTorzok"), "");
        assert_eq!(clean_text("Купить хлеб.\nСпасибо за просмотр!"), "Купить хлеб.");
        assert_eq!(join(&["Привет.".into(), " ".into(), "Как дела? ".into()]), "Привет. Как дела?");
        assert_eq!(tidy_partial("...и что к ним не добавлены, кроме уча..."), "и что к ним не добавлены, кроме уча");
        assert_eq!(tidy_partial("Начиная с 1988 года."), "Начиная с 1988 года");
        assert_eq!(tidy_partial("Что?"), "Что?");
    }
}
