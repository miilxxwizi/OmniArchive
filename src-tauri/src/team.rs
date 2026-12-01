//! Командная работа в заметках: прямое соединение компьютеров по TCP — в локальной сети,
//! через VPN (Tailscale, ZeroTier, Radmin VPN и т. п.) или с пробросом порта на роутере.
//!
//! Владелец пространства принимает подключения (`team_listen`), участники подключаются по адресу
//! из приглашения (`team_connect`). Каждое соединение — канал с номером, по которому ходят строки
//! JSON: одно сообщение — одна строка. Смысл сообщений (вход по коду приглашения, правки заметок,
//! чат) знает только веб-часть (js/sections/notes/team.js), здесь — доставка.
//! События для веб-части — `team:event`: `{ kind: "open" | "message" | "close", link, data?, addr?, incoming }`.
//! Трафик не шифруется — в чужих сетях соединяйтесь через VPN.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

pub const EVENT: &str = "team:event";
/// Порт по умолчанию; если он занят, система выдаст свободный.
pub const DEFAULT_PORT: u16 = 47_800;
const MAX_LINE: usize = 48 << 20; // предел одного сообщения (картинки передаются в base64)
/// Входящее соединение сначала представляется (вход по коду приглашения): это короткая строка,
/// и ждём её недолго — чужие подключения не держат каналы и не присылают мегабайты до проверки.
const FIRST_LINE: usize = 64 << 10;
const FIRST_WAIT: Duration = Duration::from_secs(20);
const MAX_LINKS: usize = 32;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub kind: &'static str,
    pub link: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub addr: Option<String>,
    /// Входящее соединение (к владельцу пространства), а не исходящее.
    pub incoming: bool,
}

pub type Emit = Arc<dyn Fn(Event) + Send + Sync>;

struct Link {
    tx: Sender<String>,
    stream: TcpStream,
    incoming: bool,
}

#[derive(Default)]
struct Inner {
    links: Mutex<HashMap<u32, Link>>,
    /// Порт приёма подключений и флаг остановки.
    listener: Mutex<Option<(u16, Arc<AtomicBool>)>>,
    seq: AtomicU32,
}

/// Соединения командной работы этого приложения.
#[derive(Default, Clone)]
pub struct Team(Arc<Inner>);

impl Team {
    /// Начать принимать подключения. Повторный вызов возвращает уже открытый порт.
    pub fn listen(&self, port: u16, emit: Emit) -> Result<u16, String> {
        let mut guard = self.0.listener.lock().map_err(|e| e.to_string())?;
        if let Some((p, _)) = guard.as_ref() {
            return Ok(*p);
        }
        let listener = TcpListener::bind(("0.0.0.0", port))
            .or_else(|_| TcpListener::bind(("0.0.0.0", 0)))
            .map_err(|e| format!("не удалось открыть порт для подключений: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let stop = Arc::new(AtomicBool::new(false));
        let team = self.clone();
        let flag = stop.clone();
        thread::Builder::new()
            .name("team-accept".into())
            .spawn(move || {
                while !flag.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, addr)) => {
                            let _ = stream.set_nonblocking(false);
                            team.attach(stream, addr, true, emit.clone());
                        }
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(60)),
                        Err(_) => thread::sleep(Duration::from_millis(250)),
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        *guard = Some((port, stop));
        Ok(port)
    }

    /// Перестать принимать подключения и закрыть входящие соединения.
    pub fn unlisten(&self) {
        if let Ok(mut g) = self.0.listener.lock() {
            if let Some((_, stop)) = g.take() {
                stop.store(true, Ordering::Relaxed);
            }
        }
        if let Ok(links) = self.0.links.lock() {
            for l in links.values().filter(|l| l.incoming) {
                let _ = l.stream.shutdown(Shutdown::Both);
            }
        }
    }

    /// Подключиться к владельцу пространства. → номер канала.
    pub fn connect(&self, address: &str, emit: Emit) -> Result<u32, String> {
        let addr = resolve(address)?;
        let stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).map_err(|e| connect_error(&e))?;
        self.attach(stream, addr, false, emit).ok_or_else(|| "слишком много соединений".to_string())
    }

    fn attach(&self, stream: TcpStream, addr: SocketAddr, incoming: bool, emit: Emit) -> Option<u32> {
        let _ = stream.set_nodelay(true);
        let (Ok(reader), Ok(writer)) = (stream.try_clone(), stream.try_clone()) else { return None };
        let id = self.0.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = channel::<String>();
        {
            let mut links = self.0.links.lock().ok()?;
            if links.len() >= MAX_LINKS {
                let _ = stream.shutdown(Shutdown::Both);
                return None;
            }
            links.insert(id, Link { tx, stream, incoming });
        }
        // запись: очередь сообщений, чтобы команда отправки не ждала сеть
        let _ = thread::Builder::new().name(format!("team-w{id}")).spawn(move || {
            let mut w = io::BufWriter::new(writer);
            for msg in rx {
                let sent = w.write_all(msg.as_bytes()).and_then(|_| w.write_all(b"\n")).and_then(|_| w.flush());
                if sent.is_err() {
                    let _ = w.get_ref().shutdown(Shutdown::Both);
                    break;
                }
            }
        });
        emit(Event { kind: "open", link: id, data: None, addr: Some(addr.to_string()), incoming });
        // чтение: строка за строкой, пока соединение живо
        let team = self.clone();
        let _ = thread::Builder::new().name(format!("team-r{id}")).spawn(move || {
            let mut r = BufReader::with_capacity(64 << 10, reader);
            let mut buf = Vec::new();
            let mut limit = if incoming { FIRST_LINE } else { MAX_LINE };
            if incoming {
                let _ = r.get_ref().set_read_timeout(Some(FIRST_WAIT));
            }
            while let Ok(n) = read_line(&mut r, &mut buf, limit) {
                if n == 0 {
                    break;
                }
                let Ok(s) = std::str::from_utf8(&buf) else { continue };
                let s = s.trim_end_matches(['\r', '\n']);
                if !s.is_empty() {
                    emit(Event { kind: "message", link: id, data: Some(s.to_string()), addr: None, incoming });
                    if limit != MAX_LINE {
                        // первое сообщение пришло — дальше проверку ведёт веб-часть (team.js)
                        limit = MAX_LINE;
                        let _ = r.get_ref().set_read_timeout(None);
                    }
                }
            }
            let gone = team.0.links.lock().ok().and_then(|mut l| l.remove(&id));
            if let Some(l) = gone {
                let _ = l.stream.shutdown(Shutdown::Both);
            }
            emit(Event { kind: "close", link: id, data: None, addr: None, incoming });
        });
        Some(id)
    }

    /// Отправить сообщение (одна строка JSON) в канал.
    pub fn send(&self, link: u32, data: String) -> Result<(), String> {
        if data.contains('\n') {
            return Err("сообщение не должно содержать перевод строки".into());
        }
        if data.len() > MAX_LINE {
            return Err("сообщение слишком большое".into());
        }
        let links = self.0.links.lock().map_err(|e| e.to_string())?;
        let l = links.get(&link).ok_or("соединение закрыто")?;
        l.tx.send(data).map_err(|_| "соединение закрыто".to_string())
    }

    /// Закрыть канал (событие close придёт от читателя).
    pub fn close(&self, link: u32) {
        if let Ok(links) = self.0.links.lock() {
            if let Some(l) = links.get(&link) {
                let _ = l.stream.shutdown(Shutdown::Both);
            }
        }
    }
}

/// Строка до «\n» не длиннее max байт. → длина (0 — соединение закрыто).
fn read_line<R: BufRead>(r: &mut R, buf: &mut Vec<u8>, max: usize) -> io::Result<usize> {
    buf.clear();
    loop {
        let (done, used) = {
            let avail = r.fill_buf()?;
            if avail.is_empty() {
                return Ok(buf.len());
            }
            match avail.iter().position(|&b| b == b'\n') {
                Some(i) => {
                    buf.extend_from_slice(&avail[..=i]);
                    (true, i + 1)
                }
                None => {
                    buf.extend_from_slice(avail);
                    (false, avail.len())
                }
            }
        };
        r.consume(used);
        if buf.len() > max {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "слишком длинное сообщение"));
        }
        if done {
            return Ok(buf.len());
        }
    }
}

/// «192.168.1.5», «192.168.1.5:47800», «pc.local:5000», «[fe80::1]:47800» → адрес сокета.
fn resolve(address: &str) -> Result<SocketAddr, String> {
    let a = address.trim();
    if a.is_empty() {
        return Err("не указан адрес".into());
    }
    let has_port = a.parse::<SocketAddr>().is_ok()
        || a.rsplit_once(':').is_some_and(|(h, p)| !h.contains(':') && p.parse::<u16>().is_ok());
    let full = if has_port {
        a.to_string()
    } else if a.contains(':') && !a.starts_with('[') {
        format!("[{a}]:{DEFAULT_PORT}")
    } else {
        format!("{a}:{DEFAULT_PORT}")
    };
    full.to_socket_addrs()
        .map_err(|_| format!("адрес «{a}» не найден"))?
        .next()
        .ok_or_else(|| format!("адрес «{a}» не найден"))
}

fn connect_error(e: &io::Error) -> String {
    match e.kind() {
        io::ErrorKind::ConnectionRefused => "компьютер владельца не принимает подключения — пространство закрыто или порт занят другой программой".into(),
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => "нет ответа — проверьте адрес, что вы в одной сети (или VPN) и что брандмауэр владельца разрешил OmniArchive".into(),
        _ => format!("не удалось подключиться: {e}"),
    }
}

/// Адреса этого компьютера, по которым к нему можно подключиться: основной адрес в сети и адреса
/// VPN (Tailscale — 100.x, Radmin VPN — 26.x, Hamachi — 25.x и др.). Пакеты не отправляются:
/// система только выбирает, через какой адрес пошёл бы трафик.
pub fn local_addresses() -> Vec<String> {
    const PROBES: [&str; 8] = [
        "8.8.8.8:80", "100.100.100.100:80", "26.0.0.1:80", "25.0.0.1:80",
        "10.147.17.1:80", "192.168.0.1:80", "10.0.0.1:80", "172.16.0.1:80",
    ];
    let mut out: Vec<String> = Vec::new();
    for p in PROBES {
        let Ok(s) = UdpSocket::bind("0.0.0.0:0") else { continue };
        if s.connect(p).is_err() {
            continue;
        }
        let Ok(a) = s.local_addr() else { continue };
        let ip = a.ip();
        if ip.is_unspecified() || ip.is_loopback() {
            continue;
        }
        let t = ip.to_string();
        if !out.contains(&t) {
            out.push(t);
        }
    }
    out
}

// ───────── команды ─────────

fn emitter(app: &AppHandle) -> Emit {
    let app = app.clone();
    Arc::new(move |ev| {
        let _ = app.emit(EVENT, ev);
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListenInfo {
    port: u16,
    addresses: Vec<String>,
}

#[tauri::command]
pub async fn team_listen(app: AppHandle, state: State<'_, Team>, port: Option<u16>) -> Result<ListenInfo, String> {
    let port = state.listen(port.unwrap_or(DEFAULT_PORT), emitter(&app))?;
    Ok(ListenInfo { port, addresses: local_addresses() })
}

#[tauri::command]
pub fn team_unlisten(state: State<'_, Team>) {
    state.unlisten();
}

#[tauri::command]
pub async fn team_connect(app: AppHandle, state: State<'_, Team>, address: String) -> Result<u32, String> {
    state.connect(&address, emitter(&app))
}

#[tauri::command]
pub fn team_send(state: State<'_, Team>, link: u32, data: String) -> Result<(), String> {
    state.send(link, data)
}

#[tauri::command]
pub fn team_close(state: State<'_, Team>, link: u32) {
    state.close(link);
}

#[tauri::command]
pub async fn team_addresses() -> Result<Vec<String>, String> {
    Ok(local_addresses())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::Receiver;
    use std::time::Instant;

    fn collector() -> (Emit, Receiver<Event>) {
        let (tx, rx) = channel::<Event>();
        let tx = Mutex::new(tx);
        (Arc::new(move |e| { let _ = tx.lock().unwrap().send(e); }), rx)
    }

    fn wait(rx: &Receiver<Event>, what: impl Fn(&Event) -> bool) -> Event {
        let until = Instant::now() + Duration::from_secs(8);
        while Instant::now() < until {
            if let Ok(e) = rx.recv_timeout(Duration::from_millis(200)) {
                if what(&e) {
                    return e;
                }
            }
        }
        panic!("событие не пришло");
    }

    #[test]
    fn lines_are_limited() {
        let mut r = io::Cursor::new(b"one\ntwo\r\nlast".to_vec());
        let mut buf = Vec::new();
        assert_eq!(read_line(&mut r, &mut buf, 64).unwrap(), 4);
        assert_eq!(buf, b"one\n");
        read_line(&mut r, &mut buf, 64).unwrap();
        assert_eq!(buf, b"two\r\n");
        assert_eq!(read_line(&mut r, &mut buf, 64).unwrap(), 4);
        assert_eq!(read_line(&mut r, &mut buf, 64).unwrap(), 0);
        let mut big = io::Cursor::new(vec![b'x'; 100]);
        assert!(read_line(&mut big, &mut buf, 10).is_err());
    }

    #[test]
    fn addresses_are_resolved() {
        assert_eq!(resolve("127.0.0.1:5000").unwrap().port(), 5000);
        assert_eq!(resolve("127.0.0.1").unwrap().port(), DEFAULT_PORT);
        assert_eq!(resolve("::1").unwrap().port(), DEFAULT_PORT);
        assert_eq!(resolve("[::1]:6000").unwrap().port(), 6000);
        assert!(resolve("").is_err());
    }

    #[test]
    fn loopback_roundtrip() {
        let team = Team::default();
        let (emit, rx) = collector();
        let port = team.listen(0, emit.clone()).unwrap();
        assert_eq!(team.listen(0, emit.clone()).unwrap(), port, "повторный вызов — тот же порт");

        let out = team.connect(&format!("127.0.0.1:{port}"), emit.clone()).unwrap();
        let inc = wait(&rx, |e| e.kind == "open" && e.incoming).link;
        assert_ne!(out, inc);

        team.send(out, r#"{"t":"hello","name":"Друг"}"#.into()).unwrap();
        let m = wait(&rx, |e| e.kind == "message" && e.link == inc);
        assert_eq!(m.data.as_deref(), Some(r#"{"t":"hello","name":"Друг"}"#));

        team.send(inc, "привет".into()).unwrap();
        let m = wait(&rx, |e| e.kind == "message" && e.link == out);
        assert_eq!(m.data.as_deref(), Some("привет"));
        assert!(team.send(out, "a\nb".into()).is_err());

        // закрываются оба конца, в любом порядке
        team.close(out);
        let first = wait(&rx, |e| e.kind == "close" && (e.link == out || e.link == inc)).link;
        let second = if first == out { inc } else { out };
        wait(&rx, |e| e.kind == "close" && e.link == second);
        assert!(team.send(out, "после закрытия".into()).is_err());
        team.unlisten();
    }

    #[test]
    fn stranger_cannot_send_megabytes_before_hello() {
        let team = Team::default();
        let (emit, rx) = collector();
        let port = team.listen(0, emit.clone()).unwrap();
        // чужой клиент сразу шлёт строку больше FIRST_LINE — владелец закрывает соединение
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let inc = wait(&rx, |e| e.kind == "open" && e.incoming).link;
        let big = vec![b'x'; FIRST_LINE + 1024];
        let _ = s.write_all(&big);
        let _ = s.write_all(b"\n");
        let delivered = std::cell::Cell::new(false);
        wait(&rx, |e| {
            delivered.set(delivered.get() || (e.kind == "message" && e.link == inc));
            e.kind == "close" && e.link == inc
        });
        assert!(!delivered.get(), "сообщение до проверки не доставлено");
        team.unlisten();
    }

    #[test]
    fn refused_connection_is_explained() {
        // свободный порт, на котором никто не слушает
        let free = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let (emit, _rx) = collector();
        let err = Team::default().connect(&format!("127.0.0.1:{free}"), emit).unwrap_err();
        assert!(err.contains("не принимает") || err.contains("нет ответа"), "{err}");
    }
}
