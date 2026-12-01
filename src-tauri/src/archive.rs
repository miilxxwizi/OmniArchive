//! Архив: веб-архив и копилка — группы ленты, сохранённые элементы, офлайн-копии статей и медиа.
//!
//! Всё лежит в `<локальные данные приложения>/archive`:
//! - `items/<id>.json` — элемент (ссылка, статья, код, промпт, цитата, заметка, картинка, файл);
//! - `pages/<id>.html` — офлайн-копия статьи: очищенный HTML, картинки — из `media`;
//! - `docs/<ключ>.json` — группы ленты (`groups`) и настройки раздела (`settings`);
//! - `media/<имя>.<расширение>` — картинки, PDF, видео и звук; адрес для `<img>`, `<video>` и
//!   `<iframe>` — `http://omniarc.localhost/<имя>`;
//! - `trash/` — элементы, удалённые в этом сеансе (удаление можно отменить до перезапуска).
//!
//! `archive_fetch` скачивает страницу по ссылке: HTML отдаётся веб-части (она достаёт текст статьи),
//! файл по прямой ссылке (картинка, PDF, видео) сразу ложится в `media`. `archive_fetch_media` —
//! картинка статьи для офлайн-копии; адреса внутренней сети для картинок чужих страниц закрыты.
//! Формат элементов ведёт веб-часть (js/sections/archive/store.js): здесь это JSON без схемы,
//! проверяются только имена файлов и размеры.

use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::net::{IpAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::http::{header, Request as HttpRequest, Response as HttpResponse, StatusCode};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, Runtime};

/// Схема адресов медиа архива для `<img>`, `<video>`, `<audio>` и `<iframe>`.
pub const PROTOCOL: &str = "omniarc";

const MAX_ITEM: usize = 8 << 20; // элемент в JSON
const MAX_PAGE: usize = 16 << 20; // офлайн-копия страницы
const MAX_HTML: usize = 12 << 20; // скачиваемая страница
const MAX_MEDIA: usize = 64 << 20; // файл в media: картинка, PDF, видео, звук
const MAX_ASSET: usize = 16 << 20; // одна картинка статьи
const RANGE_STEP: u64 = 4 << 20; // столько отдаём за один запрос диапазона (перемотка видео)

/// Браузерная строка с именем приложения: многие сайты отдают статью только «браузеру».
const UA: &str = concat!(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 OmniArchive/",
    env!("CARGO_PKG_VERSION")
);

/// Расширения файлов в media и их типы.
const MEDIA: [(&str, &str); 15] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("bmp", "image/bmp"),
    ("svg", "image/svg+xml"),
    ("avif", "image/avif"),
    ("ico", "image/x-icon"),
    ("pdf", "application/pdf"),
    ("mp4", "video/mp4"),
    ("webm", "video/webm"),
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("ogg", "audio/ogg"),
    ("m4a", "audio/mp4"),
];
const IMAGE_EXT: [&str; 8] = ["png", "jpg", "gif", "webp", "bmp", "svg", "avif", "ico"];

struct Paths {
    root: PathBuf,
    items: PathBuf,
    pages: PathBuf,
    docs: PathBuf,
    media: PathBuf,
    trash: PathBuf,
}

impl Paths {
    fn at(root: &Path) -> Paths {
        Paths {
            root: root.to_path_buf(),
            items: root.join("items"),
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
            .join("archive");
        let paths = Paths::at(&root);
        paths.ensure()?;
        Ok(paths)
    }

    fn ensure(&self) -> Result<(), String> {
        for dir in [&self.items, &self.pages, &self.docs, &self.media, &self.trash] {
            fs::create_dir_all(dir).map_err(|e| format!("не удалось создать папку архива: {e}"))?;
        }
        Ok(())
    }
}

/// Имя элемента или документа: латиница, цифры, «-» и «_», не длиннее 64 символов.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Имя файла в media: `<id>.<расширение из списка>`.
fn valid_media(name: &str) -> bool {
    match name.rsplit_once('.') {
        Some((stem, ext)) => valid_id(stem) && MEDIA.iter().any(|(e, _)| *e == ext),
        None => false,
    }
}

fn mime_of_ext(ext: &str) -> &'static str {
    MEDIA.iter().find(|(e, _)| *e == ext).map(|(_, m)| *m).unwrap_or("application/octet-stream")
}

/// Расширение для типа из заголовка Content-Type (None — не файл для media).
fn ext_of_mime(mime: &str) -> Option<&'static str> {
    let m = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    Some(match m.as_str() {
        "image/png" | "image/apng" => "png",
        "image/jpeg" | "image/jpg" | "image/pjpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" | "image/x-ms-bmp" => "bmp",
        "image/svg+xml" => "svg",
        "image/avif" => "avif",
        "image/x-icon" | "image/vnd.microsoft.icon" => "ico",
        "application/pdf" => "pdf",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "wav",
        "audio/ogg" | "application/ogg" => "ogg",
        "audio/mp4" | "audio/x-m4a" | "audio/m4a" => "m4a",
        _ => return None,
    })
}

/// Тип файла по первым байтам — когда сервер не назвал его или назвал неверно.
fn sniff(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        Some("gif")
    } else if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("webp")
    } else if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WAVE" {
        Some("wav")
    } else if b.starts_with(b"%PDF-") {
        Some("pdf")
    } else if b.len() >= 12 && &b[4..8] == b"ftyp" {
        match &b[8..12] {
            b"avif" | b"avis" => Some("avif"),
            b"M4A " => Some("m4a"),
            _ => Some("mp4"),
        }
    } else if b.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        Some("webm")
    } else if b.starts_with(b"OggS") {
        Some("ogg")
    } else if b.starts_with(b"ID3") {
        Some("mp3")
    } else if b.starts_with(&[0, 0, 1, 0]) && b.len() > 22 {
        Some("ico")
    } else {
        None
    }
}

fn is_text(mime: &str) -> bool {
    mime.starts_with("text/")
        || matches!(
            mime,
            "application/xhtml+xml" | "application/xml" | "application/json" | "application/ld+json" | "application/rss+xml" | "application/atom+xml"
        )
}

/// Похоже на текст: в начале нет нулевых байтов.
fn looks_textual(b: &[u8]) -> bool {
    !b[..b.len().min(4096)].contains(&0)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("не удалось сохранить архив: {e}");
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

fn to_json(value: &Value, max: usize) -> Result<Vec<u8>, String> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    if bytes.len() > max {
        return Err("элемент архива слишком большой — сократите текст".into());
    }
    Ok(bytes)
}

static SEQ: AtomicU32 = AtomicU32::new(0);

fn new_media_id() -> String {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("a{:x}{:04x}", ms, SEQ.fetch_add(1, Ordering::Relaxed) & 0xffff)
}

fn save_media(paths: &Paths, data: &[u8], ext: &str) -> Result<String, String> {
    if data.is_empty() {
        return Err("файл пустой".into());
    }
    if data.len() > MAX_MEDIA {
        return Err("файл больше 64 МБ — такие лучше хранить в Проводнике".into());
    }
    let name = format!("{}.{ext}", new_media_id());
    if !valid_media(&name) {
        return Err("такой формат файла архив не хранит".into());
    }
    write_atomic(&paths.media.join(&name), data)?;
    Ok(name)
}

// ───────── команды: хранилище ─────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveInfo {
    dir: String,
    items: Vec<Value>,
    docs: Map<String, Value>,
}

/// Все элементы и документы раздела.
#[tauri::command]
pub async fn archive_load(app: AppHandle) -> Result<ArchiveInfo, String> {
    let paths = Paths::of(&app)?;
    Ok(load(&paths))
}

fn load(paths: &Paths) -> ArchiveInfo {
    let items = read_dir_json(&paths.items).into_iter().map(|(_, v)| v).collect();
    let docs = read_dir_json(&paths.docs).into_iter().collect();
    ArchiveInfo { dir: paths.root.to_string_lossy().into_owned(), items, docs }
}

/// Сохраняет элемент целиком (поле `id` должно совпадать с именем).
#[tauri::command]
pub async fn archive_put(app: AppHandle, id: String, item: Value) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    put_item(&paths, &id, &item)
}

fn put_item(paths: &Paths, id: &str, item: &Value) -> Result<(), String> {
    if !valid_id(id) || item.get("id").and_then(Value::as_str) != Some(id) {
        return Err("неверный номер элемента архива".into());
    }
    write_atomic(&paths.items.join(format!("{id}.json")), &to_json(item, MAX_ITEM)?)
}

/// Удаляет элементы (вместе с офлайн-копиями страниц) в корзину сеанса.
#[tauri::command]
pub async fn archive_remove(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    remove_items(&paths, &ids)
}

fn remove_items(paths: &Paths, ids: &[String]) -> Result<(), String> {
    for id in ids.iter().filter(|id| valid_id(id)) {
        let item = paths.items.join(format!("{id}.json"));
        if item.exists() {
            fs::rename(&item, paths.trash.join(format!("{id}.json"))).map_err(|e| format!("не удалось удалить элемент: {e}"))?;
        }
        let page = paths.pages.join(format!("{id}.html"));
        if page.exists() {
            let _ = fs::rename(&page, paths.trash.join(format!("{id}.html")));
        }
    }
    Ok(())
}

/// Возвращает элементы из корзины сеанса.
#[tauri::command]
pub async fn archive_restore(app: AppHandle, ids: Vec<String>) -> Result<Vec<Value>, String> {
    let paths = Paths::of(&app)?;
    Ok(restore_items(&paths, &ids))
}

fn restore_items(paths: &Paths, ids: &[String]) -> Vec<Value> {
    let mut back = Vec::new();
    for id in ids.iter().filter(|id| valid_id(id)) {
        let to = paths.items.join(format!("{id}.json"));
        if fs::rename(paths.trash.join(format!("{id}.json")), &to).is_ok() {
            let _ = fs::rename(paths.trash.join(format!("{id}.html")), paths.pages.join(format!("{id}.html")));
            if let Some(v) = read_json(&to) {
                back.push(v);
            }
        }
    }
    back
}

/// Документ раздела (группы, настройки); `null` удаляет его.
#[tauri::command]
pub async fn archive_doc_put(app: AppHandle, key: String, value: Value) -> Result<(), String> {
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
    write_atomic(&path, &to_json(value, MAX_ITEM)?)
}

/// Офлайн-копия статьи (очищенный HTML).
#[tauri::command]
pub async fn archive_page_put(app: AppHandle, id: String, html: String) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    put_page(&paths, &id, &html)
}

fn put_page(paths: &Paths, id: &str, html: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("неверный номер элемента архива".into());
    }
    if html.len() > MAX_PAGE {
        return Err("офлайн-копия больше 16 МБ".into());
    }
    write_atomic(&paths.pages.join(format!("{id}.html")), html.as_bytes())
}

#[tauri::command]
pub async fn archive_page_get(app: AppHandle, id: String) -> Result<String, String> {
    if !valid_id(&id) {
        return Err("неверный номер элемента архива".into());
    }
    let paths = Paths::of(&app)?;
    fs::read_to_string(paths.pages.join(format!("{id}.html"))).map_err(|_| "офлайн-копия не найдена".into())
}

/// Файл в media (картинка, PDF, видео, звук): тело — байты, `x-ext` — расширение. → имя файла.
#[tauri::command]
pub async fn archive_media_put(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("ожидались байты файла".into()) };
    let ext = request.headers().get("x-ext").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let ext = match ext.as_str() {
        "jpeg" | "jfif" => "jpg".to_string(),
        "oga" | "opus" => "ogg".to_string(),
        "m4v" => "mp4".to_string(),
        _ => ext,
    };
    let paths = Paths::of(&app)?;
    save_media(&paths, data, &ext)
}

/// Открывает ссылку в браузере по умолчанию (только http, https и mailto).
/// Синхронная команда: ShellExecute вызывается в главном потоке.
#[tauri::command]
pub fn archive_open_url(url: String) -> Result<(), String> {
    crate::notes::notes_open_url(url)
}

/// Открывает папку архива в проводнике Windows.
#[tauri::command]
pub fn archive_reveal(app: AppHandle) -> Result<(), String> {
    let paths = Paths::of(&app)?;
    crate::explorer::shell::open(&paths.root)
}

// ───────── команды: загрузка из сети ─────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FetchMeta {
    url: String,
    status: u16,
    mime: String,
    charset: String,
    size: usize,
    media: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    name: String,
    mime: String,
    size: usize,
}

/// Страница по ссылке. Ответ — байты: 4 байта длины сведений (LE), сведения в JSON
/// (`url` после перенаправлений, `mime`, `charset`, `media` — имя файла, если по ссылке файл), тело.
#[tauri::command]
pub async fn archive_fetch(app: AppHandle, url: String) -> Result<Response, String> {
    let paths = Paths::of(&app)?;
    tauri::async_runtime::spawn_blocking(move || fetch_page(&paths, &url))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

/// Картинка статьи → файл в media. referer — адрес страницы (некоторые сайты без него не отдают картинки).
#[tauri::command]
pub async fn archive_fetch_media(app: AppHandle, url: String, referer: Option<String>) -> Result<MediaInfo, String> {
    let paths = Paths::of(&app)?;
    tauri::async_runtime::spawn_blocking(move || fetch_media(&paths, &url, referer.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

fn parse_web_url(raw: &str) -> Result<reqwest::Url, String> {
    let s = raw.trim();
    if s.len() > 4096 {
        return Err("слишком длинная ссылка".into());
    }
    let url = reqwest::Url::parse(s).map_err(|_| "неверная ссылка".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none_or(str::is_empty) {
        return Err("сохранить можно только ссылки http и https".into());
    }
    Ok(url)
}

/// Адрес внутренней сети или самого компьютера.
fn private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64.0.0/10
                || (o[0] == 198 && (o[1] & 0xfe) == 18) // 198.18.0.0/15
        }
        IpAddr::V6(v6) => {
            let s0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || (s0 & 0xfe00) == 0xfc00 // уникальные локальные
                || (s0 & 0xffc0) == 0xfe80 // локальные для канала
                || v6.to_ipv4_mapped().is_some_and(|v4| private_ip(IpAddr::V4(v4)))
        }
    }
}

/// Имя или адрес в интернете (не во внутренней сети). Имя проверяется по всем его адресам.
fn public_host(host: &str, port: u16) -> bool {
    let h = host.trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_ascii_lowercase();
    if h.is_empty() || h == "localhost" || [".localhost", ".local", ".lan", ".internal", ".home.arpa"].iter().any(|s| h.ends_with(s)) {
        return false;
    }
    if let Ok(ip) = h.parse::<IpAddr>() {
        return !private_ip(ip);
    }
    match (h.as_str(), port).to_socket_addrs() {
        Ok(list) => {
            let mut any = false;
            for a in list {
                if private_ip(a.ip()) {
                    return false;
                }
                any = true;
            }
            any
        }
        Err(_) => false,
    }
}

fn host_of(url: &reqwest::Url) -> String {
    url.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase()
}

/// Картинку можно скачать: она в интернете или на том же сайте, что и сама страница
/// (страница из внутренней сети может показывать свои картинки, чужая — нет).
fn asset_allowed(url: &reqwest::Url, page_host: Option<&str>) -> bool {
    let host = host_of(url);
    if !host.is_empty() && page_host == Some(host.as_str()) {
        return true;
    }
    public_host(&host, url.port_or_known_default().unwrap_or(443))
}

fn client_with(policy: reqwest::redirect::Policy, timeout: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent(UA)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(timeout))
        .redirect(policy)
        .build()
        .map_err(|e| e.to_string())
}

fn page_client() -> Result<reqwest::blocking::Client, String> {
    client_with(
        reqwest::redirect::Policy::custom(|a| {
            if a.previous().len() >= 10 {
                a.error("слишком много перенаправлений")
            } else if matches!(a.url().scheme(), "http" | "https") {
                a.follow()
            } else {
                a.stop()
            }
        }),
        45,
    )
}

fn asset_client(page_host: Option<String>) -> Result<reqwest::blocking::Client, String> {
    client_with(
        reqwest::redirect::Policy::custom(move |a| {
            if a.previous().len() >= 6 {
                a.error("слишком много перенаправлений")
            } else if matches!(a.url().scheme(), "http" | "https") && asset_allowed(a.url(), page_host.as_deref()) {
                a.follow()
            } else {
                a.stop()
            }
        }),
        30,
    )
}

fn net_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "сайт не ответил вовремя".into()
    } else if e.is_redirect() {
        "сайт перенаправляет по кругу".into()
    } else if e.is_connect() {
        "нет соединения с сайтом — проверьте интернет".into()
    } else {
        format!("не удалось скачать ({e})")
    }
}

fn status_error(status: StatusCode) -> String {
    let code = status.as_u16();
    let what = match code {
        401 | 403 => "доступ закрыт",
        404 | 410 => "страница не найдена",
        429 => "слишком много запросов, попробуйте позже",
        300..=399 => "перенаправление не разрешено",
        500..=599 => "ошибка на стороне сайта",
        _ => "ошибка",
    };
    format!("сайт ответил {code} — {what}")
}

/// Тело ответа, но не больше max байтов.
fn read_limited(mut resp: reqwest::blocking::Response, max: usize) -> Result<Vec<u8>, String> {
    let too_big = || format!("файл по ссылке больше {} МБ", max >> 20);
    if resp.content_length().is_some_and(|n| n > max as u64) {
        return Err(too_big());
    }
    let mut out = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = resp.read(&mut buf).map_err(|e| format!("загрузка прервалась ({e})"))?;
        if n == 0 {
            break;
        }
        if out.len() + n > max {
            return Err(too_big());
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(out)
}

fn content_type(resp: &reqwest::blocking::Response) -> String {
    resp.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
}

/// «text/html; charset=windows-1251» → «windows-1251».
fn charset_of(ctype: &str) -> String {
    ctype
        .split(';')
        .skip(1)
        .find_map(|p| {
            let (k, v) = p.split_once('=')?;
            (k.trim().eq_ignore_ascii_case("charset")).then(|| v.trim().trim_matches('"').trim_matches('\'').to_ascii_lowercase())
        })
        .unwrap_or_default()
}

fn frame(meta: &FetchMeta, body: &[u8]) -> Vec<u8> {
    let m = serde_json::to_vec(meta).unwrap_or_default();
    let mut out = Vec::with_capacity(4 + m.len() + body.len());
    out.extend_from_slice(&(m.len() as u32).to_le_bytes());
    out.extend_from_slice(&m);
    out.extend_from_slice(body);
    out
}

fn fetch_page(paths: &Paths, raw: &str) -> Result<Vec<u8>, String> {
    let url = parse_web_url(raw)?;
    let resp = page_client()?
        .get(url)
        .header(header::ACCEPT, "text/html,application/xhtml+xml,application/xml;q=0.9,image/*;q=0.8,*/*;q=0.5")
        .header(header::ACCEPT_LANGUAGE, "ru-RU,ru;q=0.9,en;q=0.8")
        .send()
        .map_err(net_error)?;
    if !resp.status().is_success() {
        return Err(status_error(resp.status()));
    }
    let ctype = content_type(&resp);
    let mime = ctype.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let mut meta = FetchMeta {
        url: resp.url().to_string(),
        status: resp.status().as_u16(),
        mime: mime.clone(),
        charset: charset_of(&ctype),
        size: 0,
        media: None,
    };
    // файл известного типа — сразу в media
    let named = ext_of_mime(&mime);
    let text = is_text(&mime);
    let body = read_limited(resp, if text { MAX_HTML } else { MAX_MEDIA })?;
    meta.size = body.len();
    let ext = if text { None } else { sniff(&body).or(named) };
    if let Some(ext) = ext {
        meta.mime = mime_of_ext(ext).to_string();
        meta.media = Some(save_media(paths, &body, ext)?);
        return Ok(frame(&meta, &[]));
    }
    if !text && !(looks_textual(&body) && body.len() <= MAX_HTML) {
        return Err("по ссылке файл неизвестного типа — его можно сохранить в Проводник".into());
    }
    Ok(frame(&meta, &body))
}

fn fetch_media(paths: &Paths, raw: &str, referer: Option<&str>) -> Result<MediaInfo, String> {
    let url = parse_web_url(raw)?;
    let page = referer.and_then(|r| reqwest::Url::parse(r).ok()).filter(|u| matches!(u.scheme(), "http" | "https"));
    let page_host = page.as_ref().map(host_of).filter(|h| !h.is_empty());
    if !asset_allowed(&url, page_host.as_deref()) {
        return Err("картинка во внутренней сети — пропущена".into());
    }
    let mut req = asset_client(page_host)?
        .get(url)
        .header(header::ACCEPT, "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8");
    if let Some(p) = &page {
        req = req.header(header::REFERER, p.as_str());
    }
    let resp = req.send().map_err(net_error)?;
    if !resp.status().is_success() {
        return Err(status_error(resp.status()));
    }
    let mime = content_type(&resp);
    let body = read_limited(resp, MAX_ASSET)?;
    let ext = sniff(&body).or_else(|| ext_of_mime(&mime)).filter(|e| IMAGE_EXT.contains(e));
    let Some(ext) = ext else { return Err("по ссылке не картинка".into()) };
    let name = save_media(paths, &body, ext)?;
    Ok(MediaInfo { name, mime: mime_of_ext(ext).to_string(), size: body.len() })
}

// ───────── запуск: корзина и неиспользуемые медиа ─────────

/// При запуске: корзину прошлого сеанса удаляем окончательно, а файлы media, на которые больше
/// не ссылается ни один элемент, — в отдельном потоке, чтобы не задерживать открытие окна.
pub fn cleanup<R: Runtime>(app: &AppHandle<R>) {
    let Ok(paths) = Paths::of(app) else { return };
    let _ = fs::remove_dir_all(&paths.trash);
    let _ = fs::create_dir_all(&paths.trash);
    std::thread::spawn(move || {
        sweep_media(&paths, Duration::from_secs(600));
    });
}

/// Удаляет файлы media без ссылок старше min_age (свежие могут принадлежать элементу,
/// который как раз сохраняется). → сколько удалено.
fn sweep_media(paths: &Paths, min_age: Duration) -> usize {
    let used = used_media(paths);
    let now = SystemTime::now();
    let mut removed = 0;
    let Ok(entries) = fs::read_dir(&paths.media) else { return 0 };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let stale = name.ends_with(".tmp") || (valid_media(&name) && !used.contains(&name));
        if !stale {
            continue;
        }
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age >= min_age);
        if old && fs::remove_file(e.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

fn used_media(paths: &Paths) -> HashSet<String> {
    let mut used = HashSet::new();
    for (_, v) in read_dir_json(&paths.items) {
        for key in ["media", "cover", "icon"] {
            if let Some(s) = v.get(key).and_then(Value::as_str) {
                used.insert(s.to_string());
            }
        }
        if let Some(list) = v.get("files").and_then(Value::as_array) {
            used.extend(list.iter().filter_map(Value::as_str).map(str::to_string));
        }
    }
    if let Ok(entries) = fs::read_dir(&paths.pages) {
        for e in entries.flatten() {
            if let Ok(html) = fs::read_to_string(e.path()) {
                used.extend(media_refs(&html));
            }
        }
    }
    used
}

/// Имена файлов media в офлайн-копии: `data-media="<имя>"`.
fn media_refs(html: &str) -> Vec<String> {
    const MARK: &str = "data-media=\"";
    let mut out = Vec::new();
    let mut rest = html;
    while let Some(i) = rest.find(MARK) {
        rest = &rest[i + MARK.len()..];
        let Some(j) = rest.find('"') else { break };
        if valid_media(&rest[..j]) {
            out.push(rest[..j].to_string());
        }
        rest = &rest[j..];
    }
    out
}

// ───────── протокол omniarc: медиа для <img>, <video>, <audio>, <iframe> ─────────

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
    let Ok(mut file) = fs::File::open(paths.media.join(name)) else { return plain(StatusCode::NOT_FOUND) };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mime = mime_of_ext(name.rsplit_once('.').map(|x| x.1).unwrap_or_default());
    let mut resp = HttpResponse::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        // имя файла не меняется — содержимое можно кэшировать надолго
        .header(header::CACHE_CONTROL, "max-age=31536000, immutable");
    if mime == "image/svg+xml" {
        resp = resp.header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'");
    }
    let range = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|v| parse_range(v, len));
    let (status, start, end) = match range {
        Some(Some((start, end))) => (StatusCode::PARTIAL_CONTENT, start, end),
        Some(None) => {
            return HttpResponse::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new())
                .unwrap_or_default();
        }
        None => (StatusCode::OK, 0, len.saturating_sub(1)),
    };
    let mut body = Vec::new();
    if len > 0 {
        let read = file.seek(SeekFrom::Start(start)).and_then(|_| (&mut file).take(end - start + 1).read_to_end(&mut body));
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_paths(name: &str) -> Paths {
        let root = std::env::temp_dir().join(format!("omniarchive-archive-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = Paths::at(&root);
        paths.ensure().unwrap();
        paths
    }

    #[test]
    fn ids_and_media_names() {
        assert!(valid_id("i_abc-123"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a.b"));
        assert!(!valid_id(&"x".repeat(65)));
        assert!(valid_media("a18c2f.png"));
        assert!(valid_media("a18c2f.pdf"));
        assert!(valid_media("a18c2f.mp4"));
        assert!(!valid_media("a18c2f.exe"));
        assert!(!valid_media("../a.png"));
        assert!(!valid_media("png"));
    }

    #[test]
    fn items_roundtrip_trash_restore() {
        let p = temp_paths("items");
        let item = json!({ "id": "i1", "group": "g1", "kind": "article", "title": "Rust и async", "files": ["a1.png"] });
        put_item(&p, "i1", &item).unwrap();
        assert!(put_item(&p, "i2", &item).is_err(), "id в имени и в элементе должны совпадать");
        assert!(put_item(&p, "../i1", &json!({ "id": "../i1" })).is_err());
        put_page(&p, "i1", "<p>Текст статьи</p>").unwrap();
        put_doc(&p, "groups", &json!({ "list": [{ "id": "g1", "name": "Статьи" }] })).unwrap();

        let info = load(&p);
        assert_eq!(info.items.len(), 1);
        assert_eq!(info.items[0]["title"], "Rust и async");
        assert_eq!(info.docs["groups"]["list"][0]["name"], "Статьи");

        remove_items(&p, &["i1".into()]).unwrap();
        assert!(load(&p).items.is_empty());
        assert!(!p.pages.join("i1.html").exists(), "офлайн-копия уходит в корзину вместе с элементом");
        let back = restore_items(&p, &["i1".into(), "missing".into()]);
        assert_eq!(back.len(), 1);
        assert_eq!(fs::read_to_string(p.pages.join("i1.html")).unwrap(), "<p>Текст статьи</p>");

        put_doc(&p, "groups", &Value::Null).unwrap();
        assert!(load(&p).docs.is_empty());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn broken_json_is_kept_aside() {
        let p = temp_paths("broken");
        fs::write(p.items.join("bad.json"), b"{ not json").unwrap();
        assert!(load(&p).items.is_empty());
        assert!(p.items.join("bad.bad").exists());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn media_types() {
        assert_eq!(ext_of_mime("image/jpeg; charset=binary"), Some("jpg"));
        assert_eq!(ext_of_mime("Application/PDF"), Some("pdf"));
        assert_eq!(ext_of_mime("text/html"), None);
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\n...."), Some("png"));
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some("webp"));
        assert_eq!(sniff(b"%PDF-1.7"), Some("pdf"));
        assert_eq!(sniff(b"\0\0\0\x1cftypisom\0\0"), Some("mp4"));
        assert_eq!(sniff(b"<!doctype html>"), None);
        assert!(looks_textual(b"<html>"));
        assert!(!looks_textual(b"ab\0cd"));
        assert_eq!(charset_of("text/html; charset=\"Windows-1251\""), "windows-1251");
        assert_eq!(charset_of("text/html"), "");
    }

    #[test]
    fn media_save_and_names() {
        let p = temp_paths("media");
        let a = save_media(&p, b"\x89PNG....", "png").unwrap();
        assert!(valid_media(&a) && a.ends_with(".png"));
        assert!(save_media(&p, b"x", "exe").is_err());
        assert!(save_media(&p, b"", "png").is_err());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn private_addresses_are_closed_for_assets() {
        assert!(private_ip("127.0.0.1".parse().unwrap()));
        assert!(private_ip("192.168.1.1".parse().unwrap()));
        assert!(private_ip("10.2.3.4".parse().unwrap()));
        assert!(private_ip("172.20.0.1".parse().unwrap()));
        assert!(private_ip("169.254.1.1".parse().unwrap()));
        assert!(private_ip("100.64.0.1".parse().unwrap()));
        assert!(private_ip("::1".parse().unwrap()));
        assert!(private_ip("fd00::1".parse().unwrap()));
        assert!(private_ip("::ffff:192.168.0.1".parse().unwrap()));
        assert!(!private_ip("93.184.216.34".parse().unwrap()));
        assert!(!private_ip("2606:2800:220:1::".parse().unwrap()));
        assert!(!public_host("localhost", 80));
        assert!(!public_host("router.local", 80));
        assert!(!public_host("[::1]", 80));
        assert!(!public_host("192.168.0.1", 80));
        assert!(public_host("93.184.216.34", 443));

        let lan = reqwest::Url::parse("http://192.168.0.10/img.png").unwrap();
        assert!(!asset_allowed(&lan, Some("example.com")), "чужая страница не достаёт картинки из внутренней сети");
        assert!(asset_allowed(&lan, Some("192.168.0.10")), "страница из внутренней сети показывает свои картинки");
        assert!(parse_web_url("file:///C:/Windows/win.ini").is_err());
        assert!(parse_web_url("javascript:alert(1)").is_err());
        assert!(parse_web_url("https://habr.com/ru/articles/1/").is_ok());
    }

    #[test]
    fn fetch_frame_layout() {
        let meta = FetchMeta { url: "https://x.ru/a".into(), status: 200, mime: "text/html".into(), charset: "utf-8".into(), size: 3, media: None };
        let out = frame(&meta, b"abc");
        let n = u32::from_le_bytes([out[0], out[1], out[2], out[3]]) as usize;
        let parsed: Value = serde_json::from_slice(&out[4..4 + n]).unwrap();
        assert_eq!(parsed["url"], "https://x.ru/a");
        assert_eq!(parsed["media"], Value::Null);
        assert_eq!(&out[4 + n..], b"abc");
    }

    #[test]
    fn unused_media_is_swept() {
        let p = temp_paths("sweep");
        let keep = save_media(&p, b"\x89PNG1", "png").unwrap();
        let cover = save_media(&p, b"\x89PNG2", "png").unwrap();
        let inline = save_media(&p, b"\x89PNG3", "png").unwrap();
        let orphan = save_media(&p, b"\x89PNG4", "png").unwrap();
        put_item(&p, "i1", &json!({ "id": "i1", "media": keep, "cover": cover })).unwrap();
        put_page(&p, "i1", &format!("<p><img data-media=\"{inline}\" alt=\"\"></p>")).unwrap();
        assert_eq!(media_refs(&format!("<img data-media=\"{inline}\"><img data-media=\"../x.png\">")), vec![inline.clone()]);
        assert_eq!(sweep_media(&p, Duration::from_secs(3600)), 0, "свежие файлы не трогаем");
        assert_eq!(sweep_media(&p, Duration::ZERO), 1);
        for name in [&keep, &cover, &inline] {
            assert!(p.media.join(name).exists());
        }
        assert!(!p.media.join(&orphan).exists());
        let _ = fs::remove_dir_all(&p.root);
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some(Some((0, 99))));
        assert_eq!(parse_range("bytes=-100", 1000), Some(Some((900, 999))));
        assert_eq!(parse_range("bytes=2000-", 1000), Some(None));
        assert_eq!(parse_range("items=0-1", 1000), None);
    }

    /// Настоящая загрузка из сети: `cargo test --lib archive -- --ignored`.
    #[test]
    #[ignore]
    fn fetches_real_page() {
        let p = temp_paths("net");
        let out = fetch_page(&p, "https://example.com/").unwrap();
        let n = u32::from_le_bytes([out[0], out[1], out[2], out[3]]) as usize;
        let meta: Value = serde_json::from_slice(&out[4..4 + n]).unwrap();
        assert_eq!(meta["mime"], "text/html");
        assert!(String::from_utf8_lossy(&out[4 + n..]).contains("Example Domain"));
        let _ = fs::remove_dir_all(&p.root);
    }
}
