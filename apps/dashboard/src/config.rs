//! Feste Werte, Datenordner, Protokoll und der gemeinsame Zustand der App-Liste (Registry).
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex, RwLock};
use std::time::Instant;

pub const APP_NAME: &str = "Digital Cyber Dashboard";

// ---------------------------------------------------------------
// EINSTELLUNGEN (hier anpassen)
// ---------------------------------------------------------------
pub const CITY: &str = "Berlin";
pub const LAT: f64 = 52.52;
pub const LON: f64 = 13.405;
// Namen der Graphen, Grafikspeicher usw. erkennt hw.rs selbst
/// Sekunden zwischen zwei Messpunkten (1 s wie im Task-Manager)
pub const STATS_INTERVAL: f64 = 1.0;
pub const WEATHER_TTL: u64 = 600;
pub const TODO_PROVIDERS: [&str; 6] = ["mstodo", "ms", "google", "local", "app", "web"];
pub const TODO_WEB_URL: &str = "https://to-do.live.com/tasks/";
/// Anwendungs-ID aus der App-Registrierung (oder in den Einstellungen eintragen)
pub const TODO_CLIENT_ID: &str = "";
/// "utility" = wie Task-Manager, "time" = klassische Auslastung
pub const CPU_METHOD: &str = "utility";
/// "Mbit" = Mbit/s wie im Task-Manager, "MB" = MByte/s
pub const NET_UNIT: &str = "Mbit";
/// Apps beim Start im Hintergrund laden (Standard; aenderbar in den Einstellungen)
pub const AI_AUTOSTART: bool = true;
pub const PORTS: std::ops::Range<u16> = 5000..5020;

/// Standard-Apps: komplett bearbeitbar, loeschbar und wiederherstellbar
pub const BUILTIN_APPS: [(&str, &str, &str, &str); 4] = [
    ("claude", "Claude", "https://claude.ai", "#d97757"),
    ("gemini", "Gemini", "https://gemini.google.com/app", "#6096ff"),
    ("copilot", "Copilot", "https://copilot.microsoft.com", "#966eff"),
    ("chatgpt", "ChatGPT", "https://chatgpt.com", "#19c37d"),
];
pub const MAX_APPS: usize = 30;
pub const MAX_GROUPS: usize = 10;

pub fn builtin_url(id: &str) -> Option<&'static str> {
    BUILTIN_APPS.iter().find(|a| a.0 == id).map(|a| a.2)
}

/// %LOCALAPPDATA%\AIODashboard - derselbe Ordner wie bei der frueheren Python-Version (Daten bleiben erhalten).
pub static DATA_DIR: LazyLock<PathBuf> = LazyLock::new(|| {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    base.join("AIODashboard")
});

// ---------------------------------------------------------------
// REGISTRY: Zustand der App-Liste, wird von settings::rebuild_apps in einem Schritt ausgetauscht
// ---------------------------------------------------------------
#[derive(Clone, Default)]
pub struct Registry {
    /// sichtbare Apps fuer die Oberflaeche (key, name, url, color "r g b", hex, groups, icon, profile, start)
    pub apps: Vec<serde_json::Value>,
    pub ai_keys: Vec<String>,
    pub urls: HashMap<String, String>,
    pub titles: HashMap<String, String>,
    pub profiles: HashMap<String, String>,
    pub autostart_keys: Vec<String>,
    /// To Do als eigene Oberflaeche (ms/google/local) statt angedockter App/Website
    pub todo_native: bool,
    /// Ansichten im linken Bereich, die als Website angedockt werden ("todo", "notes", "cal")
    pub side_web: Vec<String>,
    /// Apps, die als Desktop-Programm statt im Dashboard laufen: Schluessel -> Startadresse (z. B. "spotify:")
    pub desktop: HashMap<String, String>,
    /// davon im Dashboard eingebettet: Schluessel -> Programmordner (Fenster werden dort gesucht, embed.rs)
    pub desk_dir: HashMap<String, std::path::PathBuf>,
}

static REG: LazyLock<RwLock<Arc<Registry>>> = LazyLock::new(|| {
    let mut r = Registry::default();
    r.urls.insert("todo".into(), TODO_WEB_URL.into());
    r.titles.insert("todo".into(), "To Do".into());
    r.todo_native = true;
    RwLock::new(Arc::new(r))
});

pub fn reg() -> Arc<Registry> {
    REG.read().unwrap_or_else(|e| e.into_inner()).clone()
}

pub fn set_reg(r: Registry) {
    *REG.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(r);
}

// ---------------------------------------------------------------
// PROTOKOLL: %LOCALAPPDATA%\AIODashboard\dashboard.log (max. ~400 KB, 2 Vorgaenger),
// dieselbe Stelle hoechstens einmal pro Minute
// ---------------------------------------------------------------
struct LogState {
    seen: HashMap<String, Instant>,
}

static LOG: LazyLock<Mutex<LogState>> = LazyLock::new(|| Mutex::new(LogState { seen: HashMap::new() }));

/// --console: auch DEBUG-Zeilen ins Protokoll (sonst nur INFO und hoeher, wie bisher)
pub static DEBUG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn log(level: &str, site: &str, msg: &str) {
    if level == "DEBUG" && !DEBUG.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let mut st = LOG.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    if let Some(t) = st.seen.get(site) {
        if now.duration_since(*t).as_secs() < 60 {
            return;
        }
    }
    st.seen.insert(site.to_string(), now);
    let path = DATA_DIR.join("dashboard.log");
    let _ = std::fs::create_dir_all(&*DATA_DIR);
    if std::fs::metadata(&path).map(|m| m.len() > 400_000).unwrap_or(false) {
        let _ = std::fs::rename(DATA_DIR.join("dashboard.log.1"), DATA_DIR.join("dashboard.log.2"));
        let _ = std::fs::rename(&path, DATA_DIR.join("dashboard.log.1"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{} {level} {msg}", now_str());
    }
}

/// Ortszeit "JJJJ-MM-TT hh:mm:ss,mmm" (wie das Python-Protokoll)
pub fn now_str() -> String {
    #[cfg(windows)]
    let s = {
        let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
        format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02},{:03}", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds)
    };
    #[cfg(not(windows))]
    let s = format!("{:?}", std::time::SystemTime::now());
    s
}

#[macro_export]
macro_rules! log_info { ($($a:tt)*) => { $crate::config::log("INFO", concat!(file!(), ":", line!()), &format!($($a)*)) } }
#[macro_export]
macro_rules! log_warn { ($($a:tt)*) => { $crate::config::log("WARNING", concat!(file!(), ":", line!()), &format!($($a)*)) } }
#[macro_export]
macro_rules! log_debug { ($($a:tt)*) => { $crate::config::log("DEBUG", concat!(file!(), ":", line!()), &format!($($a)*)) } }

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Sekunden seit 1970 (wie time.time())
pub fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

/// Zufaellige Hex-Zeichen (secrets.token_hex)
pub fn token_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).expect("Zufallszahlen von Windows");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Datei atomar schreiben (erst .tmp, dann umbenennen)
pub fn write_atomic(path: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d)?;
    }
    // eindeutiger Zwischenname: zwei gleichzeitige Schreiber dürfen nie dieselbe .tmp-Datei teilen
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let name = path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = path.with_file_name(format!("{name}.{}.{n}.tmp", std::process::id()));
    std::fs::write(&tmp, data)?;
    std::fs::rename(&tmp, path)
}
