//! Lokaler HTTP-Server (nur 127.0.0.1): Startseite und /api/* fuer die Oberflaeche.
//! Schutz wie vorher: nur eigene Host-Namen (gegen DNS-Rebinding), fremde Origins duerfen nichts aendern (CSRF),
//! /api/ antwortet nur der eigenen Oberflaeche (Sec-Fetch-Site), strikte Header, hoechstens 256 KB pro Anfrage (Apps mit Logos und Sicherungen mehr, siehe `body_limit`).
//! Eigene kleine HTTP/1.1-Annahme (eine Anfrage pro Verbindung, `Connection: close`) statt tiny_http: nur so
//! bekommt jede Verbindung ein Lese-/Schreib-Zeitlimit, und haengende Clients halten keinen Thread fest.
use crate::lang::tx;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::time::Duration;

pub static PORT: AtomicU16 = AtomicU16::new(0);

/// Hoechstens so viele Verbindungen gleichzeitig in Arbeit; darueber wird sofort geschlossen
const MAX_INFLIGHT: usize = 64;
static INFLIGHT: AtomicUsize = AtomicUsize::new(0);
/// Zeitlimit fuer Lesen/Schreiben einer Verbindung
const IO_TIMEOUT: Duration = Duration::from_secs(10);
/// Kopfzeilen zusammen hoechstens so gross
const MAX_HEAD: u64 = 32 * 1024;
const MAX_BODY: usize = 256 * 1024;
/// bis hierhin wird eine zu grosse Anfrage noch ausgelesen, damit der Absender die Antwort bekommt
const MAX_DRAIN: u64 = 64 * 1024 * 1024;

/// Groesste Anfrage je Schnittstelle: Apps bringen alle Logos mit (bis 60 zu 90 KB, dazu je App eines),
/// eine Sicherung alles zusammen (die Oberflaeche nimmt Dateien bis 20 MB)
fn body_limit(path: &str) -> usize {
    match path {
        "/api/apps" => 16 * 1024 * 1024,
        "/api/system/import" => 24 * 1024 * 1024,
        _ => MAX_BODY,
    }
}

/// Zaehlt eine laufende Verbindung, gibt sie beim Verlassen (auch bei Panik) wieder frei
struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        INFLIGHT.fetch_sub(1, Ordering::Relaxed);
    }
}

pub struct Req {
    pub method: String,
    pub path: String,
    pub query: HashMap<String, String>,
    pub host: String,
    pub body: Vec<u8>,
}

impl Req {
    /// request.get_json(silent=True) or {}
    pub fn json(&self) -> Map<String, Value> {
        match serde_json::from_slice::<Value>(&self.body) {
            Ok(Value::Object(m)) => m,
            _ => Map::new(),
        }
    }
    pub fn arg(&self, k: &str) -> Option<&str> {
        self.query.get(k).map(String::as_str)
    }
    /// Port aus dem Host-Kopf (fuer Ruecksprung-Adressen)
    pub fn port(&self) -> u16 {
        self.host.rsplit_once(':').and_then(|(_, p)| p.parse().ok()).unwrap_or(5000)
    }
}

pub struct Resp {
    pub status: u16,
    pub ctype: String,
    pub body: Vec<u8>,
    pub headers: Vec<(String, String)>,
}

impl Resp {
    pub fn json(status: u16, v: Value) -> Resp {
        Resp { status, ctype: "application/json".into(), body: v.to_string().into_bytes(), headers: vec![] }
    }
    pub fn ok(v: Value) -> Resp {
        Resp::json(200, v)
    }
    pub fn bytes(status: u16, ctype: &str, body: Vec<u8>) -> Resp {
        Resp { status, ctype: ctype.into(), body, headers: vec![] }
    }
    pub fn text(status: u16, ctype: &str, body: impl Into<String>) -> Resp {
        Resp::bytes(status, ctype, body.into().into_bytes())
    }
    pub fn not_found() -> Resp {
        Resp::text(404, "text/html; charset=utf-8", "<!doctype html><title>404 Not Found</title><h1>Not Found</h1>")
    }
    pub fn header(mut self, k: &str, v: &str) -> Resp {
        self.headers.retain(|(a, _)| !a.eq_ignore_ascii_case(k));
        self.headers.push((k.into(), v.into()));
        self
    }
}

/// Status-Antwort {"status": s}
pub fn status(code: u16, s: &str) -> Resp {
    Resp::json(code, serde_json::json!({ "status": s }))
}

fn allowed_host(host: &str) -> bool {
    let p = PORT.load(Ordering::Relaxed);
    p != 0 && (host == format!("127.0.0.1:{p}") || host == format!("localhost:{p}"))
}

fn allowed_origin(o: &str) -> bool {
    o.to_lowercase().strip_prefix("http://").is_some_and(allowed_host)
}

/// Ruft der Browser eine Schnittstelle fuer eine fremde Seite auf? Auch lesende Anfragen loesen etwas aus (z. B.
/// Abrufe im Netz). Geprueft wird der zerlegte Pfad, nach dem auch `route` geht (sonst reichte „//api/…“).
/// Ausnahme: der Ruecksprung der Google-Anmeldung, den ein eigener Zufallswert schuetzt. Ohne den Kopf (kein Browser)
/// gilt die Anfrage; die Web-Apps und die Einrichtung (setup.js, laeuft in der Dashboard-Seite) sind davon nicht betroffen.
fn foreign_api(path: &str, site: Option<&str>) -> bool {
    let p = parts(path);
    p[0] == "api" && !site.is_none_or(|s| matches!(s, "same-origin" | "none")) && p != ["api", "todo", "google", "callback"]
}

/// Methode, Ziel, Kopfzeilen (Name, Wert)
type Head = (String, String, Vec<(String, String)>);

/// Anfragekopf lesen. None = kaputt/zu gross/Zeitlimit
fn read_head(r: &mut impl BufRead) -> Option<Head> {
    let mut lim = r.take(MAX_HEAD);
    let mut line = Vec::new();
    let mut next = |line: &mut Vec<u8>| -> Option<String> {
        line.clear();
        if lim.read_until(b'\n', line).ok()? == 0 || !line.ends_with(b"\n") {
            return None;
        }
        Some(String::from_utf8_lossy(line).trim_end_matches(['\r', '\n']).to_string())
    };
    let first = next(&mut line)?;
    let mut it = first.split(' ');
    let (method, target, ver) = (it.next()?.to_uppercase(), it.next()?.to_string(), it.next()?);
    if !ver.starts_with("HTTP/1.") || method.is_empty() || !target.starts_with('/') {
        return None;
    }
    let mut headers = Vec::new();
    loop {
        let l = next(&mut line)?;
        if l.is_empty() {
            break;
        }
        let (k, v) = l.split_once(':')?;
        headers.push((k.trim().to_string(), v.trim().to_string()));
    }
    Some((method, target, headers))
}

fn reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        204 => "No Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        411 => "Length Required",
        413 => "Payload Too Large",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "Status",
    }
}

fn write_resp(s: &mut TcpStream, resp: Resp, head_only: bool) {
    let clean = |t: &str| t.replace(['\r', '\n'], " ");
    let mut out = format!("HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nCross-Origin-Resource-Policy: same-origin\r\n", resp.status, reason(resp.status), clean(&resp.ctype), resp.body.len());
    for (k, v) in &resp.headers {
        out.push_str(&format!("{}: {}\r\n", clean(k), clean(v)));
    }
    out.push_str("\r\n");
    let mut buf = out.into_bytes();
    if !head_only {
        buf.extend_from_slice(&resp.body);
    }
    let _ = s.write_all(&buf);
    let _ = s.flush();
    let _ = s.shutdown(std::net::Shutdown::Write);
}

/// eine Verbindung: Kopf + Inhalt lesen (mit Zeitlimit), beantworten, schliessen
fn serve(mut s: TcpStream) {
    let _ = s.set_read_timeout(Some(IO_TIMEOUT));
    let _ = s.set_write_timeout(Some(IO_TIMEOUT));
    let _ = s.set_nodelay(true);
    let Ok(rs) = s.try_clone() else { return };
    let mut r = BufReader::new(rs);
    let Some((method, raw, headers)) = read_head(&mut r) else {
        write_resp(&mut s, Resp::text(400, "text/plain", "Bad Request"), false);
        return;
    };
    let hdr = |n: &str| headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(n)).map(|(_, v)| v.clone());
    let (path, qs) = raw.split_once('?').unwrap_or((&raw, ""));
    let path = path.to_string();
    let query: HashMap<String, String> = url::form_urlencoded::parse(qs.as_bytes()).into_owned().collect();
    let host = hdr("Host").unwrap_or_default().to_lowercase();
    let origin = hdr("Origin");
    let head_only = method == "HEAD";
    // fremder Host (DNS-Rebinding) oder ändernde Anfrage von fremder Seite -> abweisen
    let foreign = !allowed_host(&host) || (method != "GET" && method != "HEAD" && origin.as_deref().is_some_and(|o| !allowed_origin(o)))
        || foreign_api(&path, hdr("Sec-Fetch-Site").as_deref());
    let resp = if foreign {
        Resp::text(403, "text/plain", "Forbidden")
    } else if hdr("Transfer-Encoding").is_some() {
        Resp::text(411, "text/plain", "Length Required")
    } else {
        match hdr("Content-Length").map(|v| v.parse::<usize>()) {
            Some(Err(_)) => Resp::text(400, "text/plain", "Bad Request"),
            Some(Ok(n)) if n > body_limit(&path) => {
                // erst auslesen, dann antworten: sonst reisst Windows die Verbindung ab und die Meldung geht verloren
                let _ = std::io::copy(&mut r.by_ref().take((n as u64).min(MAX_DRAIN)), &mut std::io::sink());
                Resp::json(413, serde_json::json!({"status": "error", "message": tx("programm.datenSindGross")}))
            }
            len => {
                let mut body = vec![0u8; len.and_then(Result::ok).unwrap_or(0)];
                if r.read_exact(&mut body).is_err() {
                    return; // Zeitlimit oder Verbindung weg: nichts mehr zu antworten
                }
                let req = Req { method: method.clone(), path: path.clone(), query, host, body };
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| route(&req))).unwrap_or_else(|_| {
                    crate::log_warn!("Fehler bei {} {}", req.method, req.path);
                    Resp::json(500, serde_json::json!({"status": "error"}))
                })
            }
        }
    };
    let mut resp = resp;
    if !resp.headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("X-Content-Type-Options")) {
        resp.headers.push(("X-Content-Type-Options".into(), "nosniff".into()));
    }
    resp.headers.push(("Referrer-Policy".into(), "no-referrer".into()));
    if path.starts_with("/api/") && path != "/api/cover" {
        resp = resp.header("Cache-Control", "no-store");
    }
    write_resp(&mut s, resp, head_only);
}

/// Pfad-Teile nach dem Praefix, z. B. split("/api/todo/lists/x/tasks") -> ["api","todo","lists","x","tasks"]
fn parts(path: &str) -> Vec<String> {
    path.trim_matches('/')
        .split('/')
        .map(|s| url::form_urlencoded::parse(format!("x={}", s.replace('+', "%2B")).as_bytes()).next().map(|(_, v)| v.into_owned()).unwrap_or_default())
        .collect()
}

fn route(r: &Req) -> Resp {
    let p = parts(&r.path);
    let ps: Vec<&str> = p.iter().map(String::as_str).collect();
    let m = r.method.as_str();
    let get = m == "GET" || m == "HEAD";
    match (m, ps.as_slice()) {
        (_, [""]) if get => crate::pages::index(r),
        (_, ["static", name]) if get => crate::pages::static_file(name),
        (_, ["icon.svg"]) if get => crate::pages::icon_svg(),
        (_, ["api", "stats"]) if get => crate::stats::api_stats(),
        (_, ["api", "stats", "detail", kind]) if get => crate::stats::api_detail(kind),
        (_, ["api", "stats", "hw"]) if get => crate::stats::api_hw(),
        (_, ["api", "diag"]) if get => crate::stats::api_diag(),
        (_, ["api", "media"]) if get => crate::media::api_media(r),
        (_, ["api", "cover"]) if get => crate::media::api_cover(),
        ("POST", ["api", "media", "control", action]) => crate::media::api_control(action),
        ("POST", ["api", "media", "seek"]) => crate::media::api_seek(r),
        (_, ["api", "icon", key]) if get => crate::favicon::api_icon(key),
        ("POST", ["api", "apps"]) => crate::settings::api_apps(r),
        ("POST", ["api", "order"]) => crate::settings::api_order(r),
        ("POST", ["api", "board"]) => crate::settings::api_board(r),
        ("POST", ["api", "settings"]) => crate::settings::api_settings(r),
        ("POST", ["api", "open", key]) => crate::dock::api_open(key),
        ("POST", ["api", "ui", "notify"]) => crate::notify::api(r),
        ("POST", ["api", "ui", rest @ ..]) => crate::dock::api_ui(r, rest),
        (_, ["api", "todo", rest @ ..]) => crate::todo::route(r, rest),
        (_, ["api", "trash", rest @ ..]) => crate::trash::route(r, rest),
        (_, ["api", "ext", rest @ ..]) => crate::extensions::route(r, rest),
        (_, ["api", "side" | "look" | "notes" | "cal" | "fonts" | "geo", ..]) => crate::side::route(r, &ps[1..]),
        (_, ["api", "system", rest @ ..]) => crate::system::route(r, rest),
        (_, ["api", "update", rest @ ..]) => crate::update::route(r, rest),
        (_, ["api", "weather"]) if get => crate::weather::api(),
        (_, ["api", "net"]) if get => crate::server::Resp::ok(serde_json::json!({"online": crate::net::json()})),
        ("POST", ["api", "net", "retry"]) => crate::net::api_retry(),
        // Windows-Netzwerkeinstellungen (feste Adresse, nichts vom Aufrufer)
        ("POST", ["api", "net", "settings"]) => crate::server::Resp::ok(serde_json::json!({"ok": crate::system::launch("ms-settings:network-status")})),
        (_, ["api", "volume"]) if get => crate::server::Resp::ok(crate::volume::json()),
        ("POST", ["api", "volume"]) => crate::volume::api_set(r),
        _ => {
            let known = matches!(ps.as_slice(), ["api", ..] | [""] | ["static", _] | ["icon.svg"]);
            if known { Resp::text(405, "text/html; charset=utf-8", "Method Not Allowed") } else { Resp::not_found() }
        }
    }
}

/// Server auf dem ersten freien Port 5000-5019 starten (exklusiv gebunden) -> Port
pub fn start() -> Result<u16, String> {
    for port in crate::config::PORTS {
        let Ok(listener) = std::net::TcpListener::bind(("127.0.0.1", port)) else { continue };
        PORT.store(port, Ordering::Relaxed);
        std::thread::Builder::new()
            .name("http".into())
            .spawn(move || {
                for s in listener.incoming() {
                    let Ok(s) = s else { continue };
                    if INFLIGHT.fetch_add(1, Ordering::Relaxed) >= MAX_INFLIGHT {
                        // voll: sofort schliessen, ohne zu lesen – blockiert die Annahme nie
                        INFLIGHT.fetch_sub(1, Ordering::Relaxed);
                        crate::log_warn!("Zu viele gleichzeitige Verbindungen ({MAX_INFLIGHT}) - abgewiesen");
                        drop(s);
                        continue;
                    }
                    let slot = Slot;
                    let _ = std::thread::Builder::new().name("http-req".into()).spawn(move || {
                        let _slot = slot;
                        serve(s)
                    });
                }
            })
            .map_err(|e| e.to_string())?;
        return Ok(port);
    }
    Err(txf!("programm.keinFreierPortBereich", start = crate::config::PORTS.start, end = crate::config::PORTS.end - 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// eine echte Verbindung zu serve(): komplette Anfrage schicken, ganze Antwort lesen
    fn ask(path: &str, body: &[u8]) -> std::io::Result<String> {
        ask_as("POST", path, "", body)
    }
    fn ask_as(method: &str, path: &str, head: &str, body: &[u8]) -> std::io::Result<String> {
        let l = std::net::TcpListener::bind("127.0.0.1:0")?;
        let port = l.local_addr()?.port();
        static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(()); // PORT gilt fuer alle Tests
        let _g = ONE.lock().unwrap_or_else(|e| e.into_inner());
        PORT.store(port, Ordering::Relaxed);
        let h = std::thread::spawn(move || serve(l.accept().unwrap().0));
        let mut c = TcpStream::connect(("127.0.0.1", port))?;
        c.write_all(format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{head}Content-Length: {}\r\n\r\n", body.len()).as_bytes())?;
        c.write_all(body)?;
        let mut out = String::new();
        c.read_to_string(&mut out)?;
        h.join().unwrap();
        Ok(out)
    }

    #[test]
    fn fremde_seiten_kommen_nicht_an_die_schnittstellen() {
        let get = |path: &str, site: &str| {
            let h = if site.is_empty() { String::new() } else { format!("sec-fetch-site: {site}\r\n") };
            ask_as("GET", path, &h, b"").unwrap()
        };
        for site in ["cross-site", "same-site", "Unsinn"] {
            for p in ["/api/gibt-es-nicht", "//api/gibt-es-nicht", "/%61pi/gibt-es-nicht", "/api"] {
                let r = get(p, site);
                assert!(r.starts_with("HTTP/1.1 403"), "{site} {p}: {r}");
            }
        }
        for site in ["", "same-origin", "none"] {
            assert!(get("/api/gibt-es-nicht", site).starts_with("HTTP/1.1 405"), "{site}");
        }
        // Rücksprung der Google-Anmeldung kommt von einer fremden Seite, die Startseite darf verlinkt sein
        assert!(get("/api/todo/google/callback", "cross-site").starts_with("HTTP/1.1 200"));
        assert!(get("/icon.svg", "cross-site").starts_with("HTTP/1.1 200"));
    }

    #[test]
    fn antworten_duerfen_nicht_fremd_eingebunden_werden() {
        for (m, p) in [("GET", "/icon.svg"), ("GET", "/gibt-es-nicht"), ("GET", "/static/app.js"), ("KAPUTT", "ohne-schraegstrich")] {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = l.local_addr().unwrap().port();
            let h = std::thread::spawn(move || serve(l.accept().unwrap().0));
            let mut c = TcpStream::connect(("127.0.0.1", port)).unwrap();
            c.write_all(format!("{m} {p} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes()).unwrap();
            let mut out = Vec::new();
            c.read_to_end(&mut out).unwrap();
            h.join().unwrap();
            assert!(String::from_utf8_lossy(&out).contains("\r\nCross-Origin-Resource-Policy: same-origin\r\n"), "{m} {p}");
        }
    }

    #[test]
    fn grosse_sicherung_kommt_an() {
        // absichtlich keine gueltige Sicherung: import() lehnt sie ab, bevor etwas geschrieben wird
        let body = format!("{{\"kind\":\"nichts\",\"x\":\"{}\"}}", "a".repeat(5_000_000));
        let r = ask("/api/system/import", body.as_bytes()).unwrap();
        assert!(r.contains("keine Sicherung"), "{}", &r[..r.len().min(300)]);
    }

    #[test]
    fn zu_grosse_anfrage_bekommt_lesbare_antwort() {
        for _ in 0..5 {
            let r = ask("/api/gibt-es-nicht", &vec![b'a'; 3_000_000]).expect("Verbindung darf nicht abreissen");
            assert!(r.starts_with("HTTP/1.1 413"), "{r}");
            assert!(r.contains("zu groß"), "{r}");
        }
    }
}
