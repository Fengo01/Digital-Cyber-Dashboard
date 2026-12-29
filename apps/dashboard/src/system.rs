//! Dashboard-System: Start-Optionen, Windows-Autostart, Laufwerke/Betriebszeit (Widgets), Daten & Speicher
//! (Cache leeren, Cookies loeschen, Zuruecksetzen, Sichern/Wiederherstellen) und Desktop-Apps statt Web-Ansicht.
//!
//! settings.json: "system" = {start: normal|max|fs|min, sleep: Sekunden (0 = nie), keep: ws|page, freeze: bool,
//!                             idle: 0 aus | 1 beim Minimieren | Sekunden ohne Fokus, autoFix: bool,
//!                             updCheck: bool (selbst nach Updates suchen und melden),
//!                             backup: bool (täglich selbst sichern, backup.rs; vor einem Import wird immer gesichert)}
//! Zuruecksetzen laeuft beim naechsten Start (pending_reset.json), weil laufende Ansichten ihre Dateien sperren.
use crate::lang::tx;
use crate::{backup, config};
use crate::server::{status, Req, Resp};
use crate::settings::{self, patch1};
use crate::util::{self, truthy};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

pub const START_MODES: [&str; 4] = ["normal", "max", "fs", "min"];
const SLEEP_STEPS: [u64; 5] = [0, 60, 300, 900, 1800];
const IDLE_STEPS: [u64; 4] = [0, 1, 300, 900];

static SLEEP: AtomicU64 = AtomicU64::new(60);
static IDLE: AtomicU64 = AtomicU64::new(0);
static KEEP_PAGE: AtomicBool = AtomicBool::new(false);
static FREEZE: AtomicBool = AtomicBool::new(true);
static AUTO_FIX: AtomicBool = AtomicBool::new(true);
static PRELOAD_ALL: AtomicBool = AtomicBool::new(false);
static UPD_CHECK: AtomicBool = AtomicBool::new(true);
static BACKUP: AtomicBool = AtomicBool::new(true);

// ---------------------------------------------------------------
// Einstellungen "system"
// ---------------------------------------------------------------
pub fn clean_prefs(raw: &Value) -> Value {
    let start = raw.get("start").and_then(Value::as_str).filter(|s| START_MODES.contains(s)).unwrap_or("normal");
    let sleep = raw.get("sleep").and_then(Value::as_u64).filter(|s| SLEEP_STEPS.contains(s)).unwrap_or(60);
    let idle = raw.get("idle").and_then(Value::as_u64).filter(|s| IDLE_STEPS.contains(s)).unwrap_or(0);
    let keep = if raw.get("keep").and_then(Value::as_str) == Some("page") { "page" } else { "ws" };
    // preload: "start" = beim Wechsel des Arbeitsbereichs nur Apps mit „Beim Start laden“ vorladen (Standard),
    //          "all"   = alle Apps des Arbeitsbereichs sofort laden (braucht viel Arbeitsspeicher)
    let preload = if raw.get("preload").and_then(Value::as_str) == Some("all") { "all" } else { "start" };
    json!({"start": start, "sleep": sleep, "keep": keep, "freeze": raw.get("freeze").map(truthy).unwrap_or(true), "idle": idle,
           "autoFix": raw.get("autoFix").map(truthy).unwrap_or(true), "preload": preload,
           "updCheck": raw.get("updCheck").map(truthy).unwrap_or(true), "backup": raw.get("backup").map(truthy).unwrap_or(true)})
}

pub fn prefs() -> Value {
    clean_prefs(settings::load_settings().get("system").unwrap_or(&Value::Null))
}

fn apply(p: &Value) {
    SLEEP.store(p["sleep"].as_u64().unwrap_or(60), Ordering::Relaxed);
    IDLE.store(p["idle"].as_u64().unwrap_or(0), Ordering::Relaxed);
    KEEP_PAGE.store(p["keep"] == "page", Ordering::Relaxed);
    FREEZE.store(p["freeze"].as_bool().unwrap_or(true), Ordering::Relaxed);
    AUTO_FIX.store(p["autoFix"].as_bool().unwrap_or(true), Ordering::Relaxed);
    PRELOAD_ALL.store(p["preload"] == "all", Ordering::Relaxed);
    UPD_CHECK.store(p["updCheck"].as_bool().unwrap_or(true), Ordering::Relaxed);
    BACKUP.store(p["backup"].as_bool().unwrap_or(true), Ordering::Relaxed);
}

/// Täglich selbst sichern
pub fn backup_on() -> bool {
    BACKUP.load(Ordering::Relaxed)
}

/// Selbst nach Updates suchen und sie melden
pub fn upd_check() -> bool {
    UPD_CHECK.load(Ordering::Relaxed)
}

/// Beim Wechsel des Arbeitsbereichs alle seine Apps vorladen (true) oder nur die mit „Beim Start laden“ (false)
pub fn preload_all() -> bool {
    PRELOAD_ALL.load(Ordering::Relaxed)
}

pub fn init() {
    apply(&prefs());
}

/// Nach wie vielen Sekunden versteckte Apps schlafen gelegt werden (0 = nie)
pub fn sleep_secs() -> u64 {
    SLEEP.load(Ordering::Relaxed)
}

/// Im Arbeitsspeicher bleibt nur die gezeigte Seite (true) oder der ganze Arbeitsbereich (false)
pub fn keep_page() -> bool {
    KEEP_PAGE.load(Ordering::Relaxed)
}
/// Schlafende Apps zusätzlich einfrieren (Skripte angehalten)
pub fn freeze() -> bool {
    FREEZE.load(Ordering::Relaxed)
}
/// Alles Web auslagern, wenn das Dashboard nicht benutzt wird: 0 aus, 1 beim Minimieren, sonst Sekunden ohne Fokus
pub fn idle_secs() -> u64 {
    IDLE.load(Ordering::Relaxed)
}

/// Leere Apps automatisch neu laden?
pub fn auto_fix() -> bool {
    AUTO_FIX.load(Ordering::Relaxed)
}

pub fn start_mode() -> String {
    prefs()["start"].as_str().unwrap_or("normal").to_string()
}

fn test_instance() -> bool {
    std::env::var_os("AIO_INSTANCE").is_some()
}

// ---------------------------------------------------------------
// Mit Windows starten (Verknuepfung "Dashboard.lnk" im Autostart-Ordner, wie build.bat sie anlegt)
// ---------------------------------------------------------------
fn startup_lnk() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(r"Microsoft\Windows\Start Menu\Programs\Startup\Dashboard.lnk"))
}

pub fn win_autostart() -> bool {
    startup_lnk().is_some_and(|p| p.is_file())
}

fn powershell(script: &str) -> bool {
    let mut c = std::process::Command::new(crate::util::win_exe("System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
    c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(config::CREATE_NO_WINDOW);
    }
    c.status().map(|s| s.success()).unwrap_or(false)
}

fn set_win_autostart(on: bool) -> Result<(), String> {
    if test_instance() {
        return Err(tx("programm.testlaufNichtVerfuegbar").into());
    }
    let lnk = startup_lnk().ok_or(tx("programm.autostartOrdnerNichtGefunden"))?;
    if !on {
        if lnk.exists() {
            std::fs::remove_file(&lnk).map_err(|e| txf!("programm.verknuepfungNichtEntfernt", e = e))?;
        }
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().map(Path::to_path_buf).unwrap_or_default();
    let q = |p: &Path| p.display().to_string().replace('\'', "''");
    let script = format!(
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{}');$s.TargetPath='{}';$s.WorkingDirectory='{}';$s.Description='{}';$s.Save()",
        q(&lnk),
        q(&exe),
        q(&dir),
        config::APP_NAME
    );
    if powershell(&script) && lnk.is_file() { Ok(()) } else { Err(tx("programm.verknuepfungKonnteNicht").into()) }
}

// ---------------------------------------------------------------
// Laufwerke und Betriebszeit (Widget "Speicherplatz")
// ---------------------------------------------------------------
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn disks() -> Vec<Value> {
    let mut out = Vec::new();
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDriveStringsW, GetVolumeInformationW};
        let mut buf = [0u16; 512];
        let n = GetLogicalDriveStringsW(Some(&mut buf)) as usize;
        for root in buf[..n.min(buf.len())].split(|c| *c == 0).filter(|s| !s.is_empty()) {
            let r: Vec<u16> = root.iter().copied().chain([0]).collect();
            let p = windows_core::PCWSTR(r.as_ptr());
            let kind = GetDriveTypeW(p);
            if kind != 3 && kind != 2 {
                continue; // nur feste und Wechsel-Laufwerke (keine Netz-/CD-Laufwerke: koennten haengen)
            }
            let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
            if GetDiskFreeSpaceExW(p, Some(&mut avail), Some(&mut total), Some(&mut free)).is_err() || total == 0 {
                continue;
            }
            let mut name = [0u16; 128];
            let _ = GetVolumeInformationW(p, Some(&mut name), None, None, None, None);
            let len = name.iter().position(|c| *c == 0).unwrap_or(0);
            let root_s = String::from_utf16_lossy(root).trim_end_matches('\\').to_string();
            out.push(json!({"root": root_s, "label": String::from_utf16_lossy(&name[..len]), "total": total, "free": avail, "removable": kind == 2}));
        }
    }
    out
}

fn uptime() -> u64 {
    #[cfg(windows)]
    unsafe {
        return windows::Win32::System::SystemInformation::GetTickCount64() / 1000;
    }
    #[allow(unreachable_code)]
    0
}

// ---------------------------------------------------------------
// Daten & Speicher
// ---------------------------------------------------------------
/// Zwischenspeicher-Ordner eines WebView2-Datenordners (wird beim Leeren geloescht, neu aufgebaut beim Surfen)
const CACHE_DIRS: [&str; 9] = [
    r"EBWebView\Default\Cache",
    r"EBWebView\Default\Code Cache",
    r"EBWebView\Default\GPUCache",
    r"EBWebView\Default\Service Worker\CacheStorage",
    r"EBWebView\Default\Service Worker\ScriptCache",
    r"EBWebView\Default\DawnGraphiteCache",
    r"EBWebView\Default\DawnWebGPUCache",
    r"EBWebView\GrShaderCache",
    r"EBWebView\ShaderCache",
];
const COOKIE_FILES: [&str; 4] = [r"EBWebView\Default\Network\Cookies", r"EBWebView\Default\Network\Cookies-journal", r"EBWebView\Default\Cookies", r"EBWebView\Default\Cookies-journal"];
/// Daten des Dashboards (ohne Anmeldungen), werden bei "Alles zuruecksetzen" geloescht
pub const DATA_FILES: [&str; 12] = [
    "settings.json", "notes_local.json", "cal_local.json", "todo_local.json", "todo_cache.json", "todo_auth.bin", "todo_google.bin",
    "pending_reset.json", "weather_cache.json", "lyrics_cache.json", "trash.json", "reminders.json",
];

fn dir_size(p: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![p.to_path_buf()];
    let mut n = 0usize;
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            n += 1;
            if n > 400_000 {
                return total; // Notbremse bei riesigen Ordnern
            }
            let Ok(t) = e.file_type() else { continue };
            if t.is_symlink() {
                continue;
            } else if t.is_dir() {
                stack.push(e.path());
            } else if let Ok(m) = e.metadata() {
                total += m.len();
            }
        }
    }
    total
}

fn web_root() -> PathBuf {
    config::DATA_DIR.join("web")
}

fn profile_dirs() -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(web_root())
        .map(|r| r.flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();
    v.sort_by_key(|s| (s != "Default", s.to_lowercase()));
    v
}

fn cache_size(dir: &Path) -> u64 {
    CACHE_DIRS.iter().map(|c| dir_size(&dir.join(c))).sum()
}

fn usage() -> Value {
    let profiles: Vec<Value> = profile_dirs()
        .into_iter()
        .map(|d| {
            let p = web_root().join(&d);
            json!({"dir": d, "name": crate::webapps::profile_label(&d), "size": dir_size(&p), "cache": cache_size(&p)})
        })
        .collect();
    let files: u64 = DATA_FILES.iter().filter_map(|f| std::fs::metadata(config::DATA_DIR.join(f)).ok()).map(|m| m.len()).sum();
    let logs: u64 = ["dashboard.log", "dashboard.log.1", "dashboard.log.2"].iter().filter_map(|f| std::fs::metadata(config::DATA_DIR.join(f)).ok()).map(|m| m.len()).sum();
    json!({
        "profiles": profiles,
        "data": files,
        "icons": dir_size(&config::DATA_DIR.join("icons")),
        "extensions": dir_size(&config::DATA_DIR.join("extensions")),
        "ui": dir_size(&config::DATA_DIR.join("ui")),
        "logs": logs,
        "backups": dir_size(&config::DATA_DIR.join("backups")),
        "folder": config::DATA_DIR.display().to_string(),
    })
}

fn clear_dir_contents(p: &Path) {
    if let Ok(rd) = std::fs::read_dir(p) {
        for e in rd.flatten() {
            let path = e.path();
            let _ = if path.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
        }
    }
}

/// Zwischenspeicher aller Profile leeren: offene Ansichten ueber DevTools, alle anderen direkt auf der Platte
fn clear_cache() -> Value {
    let before: u64 = profile_dirs().iter().map(|d| cache_size(&web_root().join(d))).sum::<u64>() + dir_size(&config::DATA_DIR.join("icons"));
    let live = crate::dock::live_views();
    let mut done: Vec<String> = Vec::new();
    for (prof, wv) in &live {
        if !done.contains(prof) {
            crate::webapps::cdp(wv, "Network.clearBrowserCache", "{}");
            done.push(prof.clone());
        }
    }
    for d in profile_dirs() {
        if !done.contains(&d) {
            for c in CACHE_DIRS {
                let _ = std::fs::remove_dir_all(web_root().join(&d).join(c));
            }
        }
    }
    if !crate::net::offline() {
        clear_dir_contents(&config::DATA_DIR.join("icons")); // Favicons werden bei Bedarf neu geladen (offline: behalten)
    }
    std::thread::sleep(Duration::from_millis(800));
    let after: u64 = profile_dirs().iter().map(|d| cache_size(&web_root().join(d))).sum::<u64>() + dir_size(&config::DATA_DIR.join("icons"));
    crate::log_info!("Cache geleert ({} MB frei)", before.saturating_sub(after) / 1_048_576);
    json!({"freed": before.saturating_sub(after)})
}

/// Cookies eines Profils (oder aller) loeschen -> dort abgemeldet; offene Apps laden danach neu
fn clear_cookies(only: Option<&str>) -> usize {
    let live = crate::dock::live_views();
    let mut done: Vec<String> = Vec::new();
    for (prof, wv) in &live {
        if prof != "ui" && only.is_none_or(|o| o == prof) && !done.contains(prof) {
            crate::webapps::cdp(wv, "Network.clearBrowserCookies", "{}");
            done.push(prof.clone());
        }
    }
    let mut n = done.len();
    for d in profile_dirs() {
        if only.is_none_or(|o| o == d) && !done.contains(&d) {
            for f in COOKIE_FILES {
                let _ = std::fs::remove_file(web_root().join(&d).join(f));
            }
            n += 1;
        }
    }
    let o = only.map(String::from);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        crate::dock::reload_profile(o);
    });
    crate::log_info!("Cookies geloescht ({})", only.unwrap_or("alle Profile"));
    n
}

static DIRNAME: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| util::full("[A-Za-z0-9_-]{1,40}"));

/// Was zu einer Art des Zurücksetzens gehört, relativ zum Datenordner (nur Vorhandenes)
fn reset_targets(dir: &Path, kind: &str) -> Vec<String> {
    let names = |d: &Path| -> Vec<String> { std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect() };
    match kind {
        "settings" => vec!["settings.json".into()],
        "all" => {
            // Rettungskopien beschaedigter Dateien (config::read_own) enthalten dieselben Daten. todo.json gehoert
            // nicht dazu (Altbestand der Python-Version, nur mit Rueckfrage)
            let mine = |n: &String| {
                DATA_FILES.contains(&n.as_str()) && n != "pending_reset.json"
                    || matches!(n.as_str(), "logo.svg" | "notify_icon.png" | "icons" | "extensions" | "ext_neu" | "ui" | "ics_cache" | "backups")
                    || n.contains(".kaputt")
                    || n.ends_with(".tmp")
                    || n.starts_with("dashboard.log")
            };
            let mut v: Vec<String> = names(dir).into_iter().filter(mine).collect();
            // Profile einzeln: bleibt eines haengen, trifft der naechste Versuch nicht die neuen Anmeldungen der anderen
            v.extend(names(&dir.join("web")).into_iter().map(|n| format!("web\\{n}")));
            v
        }
        k => k.strip_prefix("profile:").filter(|d| DIRNAME.is_match(d)).map(|d| format!("web\\{d}")).into_iter().collect(),
    }
}

/// so oft wird das Zuruecksetzen ueber Neustarts hinweg versucht
const RESET_TRIES: u64 = 3;

/// Vorgemerktes Zurücksetzen im Ordner `dir` ausführen -> Meldung, wenn es nicht ganz gelungen ist
/// (pending_reset.json: {kind, tries, rest: [was noch übrig ist]}; sie geht erst, wenn alles erledigt ist)
fn run_reset(dir: &Path, wait: Duration) -> Option<String> {
    let f = dir.join("pending_reset.json");
    let v: Value = serde_json::from_slice(&std::fs::read(&f).ok()?).unwrap_or(Value::Null);
    let kind = v["kind"].as_str().unwrap_or_default();
    let tries = v["tries"].as_u64().unwrap_or(0) + 1;
    let note = |rest: &[String]| config::write_atomic(&f, json!({"kind": kind, "tries": tries, "rest": rest}).to_string().as_bytes());
    let mut left = reset_targets(dir, kind);
    let known = !left.is_empty();
    // weiterer Versuch: nur noch, was beim letzten Mal übrig blieb – der Rest ist inzwischen vielleicht wieder in Gebrauch
    if let Some(rest) = v["rest"].as_array() {
        left.retain(|n| rest.iter().any(|r| r == n.as_str()));
    }
    // die alte Instanz und ihre WebView2-Prozesse geben Dateien evtl. erst kurz nach dem Ende frei
    let end = std::time::Instant::now() + wait;
    loop {
        left.retain(|n| {
            let p = dir.join(n);
            let r = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
            r.is_err() && std::fs::symlink_metadata(&p).is_ok()
        });
        if left.is_empty() || std::time::Instant::now() >= end {
            break;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    if kind == "all" {
        let _ = std::fs::remove_dir(dir.join("web")); // nur, wenn leer
    }
    // Stand immer festhalten: ließe sich die Vormerkung nicht löschen, darf der nächste Start nicht von vorne beginnen
    let noted = note(&left);
    if !left.is_empty() && tries < RESET_TRIES && noted.is_ok() {
        crate::log_warn!("Zuruecksetzen ({kind}): {} Eintraege noch gesperrt, naechster Versuch beim naechsten Start", left.len());
        return Some(format!(
            "Beim Zurücksetzen ließ sich noch nicht alles löschen – ein anderes Programm hält die Dateien fest.\n\nNoch vorhanden:\n{}\n\n\
             Beim nächsten Start wird es noch einmal versucht. Was bis dahin in diesen Dateien gespeichert wird, geht dabei verloren.",
            left.join("\n")
        ));
    }
    let _ = std::fs::remove_file(&f);
    if left.is_empty() {
        if known {
            crate::log_info!("Zurueckgesetzt: {kind}");
        }
        return None;
    }
    crate::log_warn!("Zuruecksetzen ({kind}) unvollstaendig, noch da: {}", left.join(", "));
    Some(format!(
        "Beim Zurücksetzen ließ sich nicht alles löschen – ein anderes Programm hält die Dateien fest.\n\nNoch vorhanden:\n{}\n\n\
         Bitte den PC neu starten und das Zurücksetzen in den Einstellungen noch einmal ausführen.",
        left.join("\n")
    ))
}

/// Diese Dateien wurden gerade neu geschrieben (Import): ein noch ausstehendes Zurücksetzen darf sie nicht mehr löschen
fn spare(dir: &Path, names: &[&str]) {
    let f = dir.join("pending_reset.json");
    let Some(mut v) = std::fs::read(&f).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return };
    let Some(rest) = v.get_mut("rest").and_then(Value::as_array_mut) else { return };
    rest.retain(|r| !names.iter().any(|n| r == n));
    let r = if rest.is_empty() { std::fs::remove_file(&f) } else { config::write_atomic(&f, v.to_string().as_bytes()) };
    if r.is_err() {
        crate::log_warn!("Vormerkung zum Zuruecksetzen nicht angepasst");
    }
}

/// Beim Start (vor allen Ansichten) -> Meldung für den Nutzer, falls Reste geblieben sind
pub fn apply_pending_reset() -> Option<String> {
    run_reset(&config::DATA_DIR, Duration::from_secs(15))
}

/// Neu starten: neue Instanz wartet, bis diese beendet ist (Einzelinstanz-Sperre), dann schliesst sich diese
pub fn restart() {
    let Ok(exe) = std::env::current_exe() else { return };
    let mut c = std::process::Command::new(exe);
    c.args(["--after", &std::process::id().to_string()]);
    if c.spawn().is_err() {
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(300));
        if let Some(w) = tauri::Manager::get_window(crate::webapps::app(), "main") {
            let _ = w.close();
        }
    });
}

/// Beim Start mit "--after <pid>": warten, bis die alte Instanz zu ist
pub fn wait_for_previous(args: &[String]) {
    let Some(pid) = args.iter().position(|a| a == "--after").and_then(|i| args.get(i + 1)).and_then(|p| p.parse::<u32>().ok()) else { return };
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
        if let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            let _ = WaitForSingleObject(h, 20_000);
            let _ = CloseHandle(h);
        }
    }
    let _ = pid;
}

/// Sicherung zum Herunterladen, siehe backup::state
fn export() -> std::io::Result<Value> {
    backup::state(&config::DATA_DIR).map(|s| s.data)
}

/// Eigene Daten in einem offenen Format als Datei zum Herunterladen
fn open_format(file: &str, key: &str, ctype: &str, name: &str, f: impl Fn(&[Value]) -> String) -> Resp {
    let p = config::DATA_DIR.join(file);
    match config::read_own(&p, |v| v[key].is_array()) {
        Ok(None) if p.exists() => err(tx("programm.dateiBeschaedigtKopieLiegt")),
        Ok(v) => {
            let items = v.and_then(|v| v[key].as_array().cloned()).unwrap_or_default();
            Resp::text(200, &format!("{ctype}; charset=utf-8"), f(&items)).header("Content-Disposition", &format!("attachment; filename=\"{name}\""))
        }
        Err(_) => err(tx("programm.dateiGeradeNichtLesbarNoch")),
    }
}

/// Sichern unter der Sperre, die auch Import und Einstellungen nutzen: kein halb geänderter Stand
fn backup_now(reason: &str) -> Result<Option<String>, String> {
    let _e = settings::edit_lock();
    backup::before(reason)
}

/// Geprüfte Sicherung, bereit zum Schreiben
#[derive(Debug)]
struct Plan {
    files: Vec<(&'static str, Vec<u8>)>,
    /// None = die Sicherung enthält keine (sie waren beim Sichern beschädigt): die jetzigen bleiben
    settings: Option<Map<String, Value>>,
    /// unbrauchbare oder überzählige Einträge, die nicht übernommen werden
    skipped: usize,
}

static ITEM_ID: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| util::full("[A-Za-z0-9_-]{1,40}"));

/// Notizen oder Termine wie beim normalen Speichern bereinigen; gültige Kennung und Änderungszeit bleiben
fn clean_items(raw: &[Value], max: usize, clean: fn(&Value, Option<&Value>) -> Option<Value>) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for x in raw.iter().filter(|x| x.is_object()) {
        if out.len() >= max {
            break;
        }
        let old = x["id"].as_str().filter(|i| ITEM_ID.is_match(i) && !seen.contains(*i)).map(|i| json!({"id": i}));
        let Some(mut it) = clean(x, old.as_ref()) else { continue };
        if let (Some(t), Some(now)) = (x["updated"].as_i64().filter(|t| *t > 0), it["updated"].as_i64()) {
            it["updated"] = json!(t.min(now));
        }
        // Felder, die diese Version nicht kennt (z. B. aus einer neueren), nicht verlieren – aber nichts Riesiges
        for (k, v) in x.as_object().into_iter().flatten().filter(|(_, v)| !v.is_null()).take(40) {
            if it.get(k).is_none() && k.len() <= 40 && v.to_string().len() <= 4000 {
                it[k.as_str()] = v.clone();
            }
        }
        seen.insert(util::py_str(&it["id"]));
        out.push(it);
    }
    out
}

/// Sicherung vollständig prüfen, ohne etwas zu schreiben
fn plan(data: &Map<String, Value>) -> Result<Plan, String> {
    if data.get("kind").and_then(Value::as_str) != Some("digital-cyber-dashboard-backup") {
        return Err(tx("programm.keineSicherungDashboards").into());
    }
    let none = tx("programm.sicherungEnthaeltKeine");
    let Some(Value::Object(st)) = data.get("settings") else { return Err(none.into()) };
    let bad = |what: &str| txf!("programm.sicherungBeschaedigtWurde", what = what);
    // nur die grobe Form: Einzelheiten bereinigt das Lesen, und fehlende Werte haben eine Bedeutung (keep_old_defaults)
    let wrong = |keys: &[&str], ok: fn(&Value) -> bool| keys.iter().any(|k| st.get(*k).is_some_and(|v| !v.is_null() && !ok(v)));
    if wrong(&["apps", "groups", "profiles", "logos"], Value::is_array) || wrong(&["side", "look", "todo", "system", "boards", "update"], Value::is_object) {
        return Err(bad(tx("programm.einstellungen")));
    }
    let list = |k: &str, inner: &str, what: &str| match data.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.get(inner).and_then(Value::as_array).map(Some).ok_or_else(|| bad(what)),
    };
    let (mut files, mut skipped) = (Vec::new(), 0);
    let notes: fn(&Value, Option<&Value>) -> Option<Value> = |v, o| Some(crate::side::clean_note(v, o));
    for (raw, inner, file, max, clean) in [
        (list("notes", "notes", tx("programm.notizen"))?, "notes", "notes_local.json", crate::side::MAX_NOTES, notes),
        (list("events", "events", tx("programm.termine"))?, "events", "cal_local.json", crate::side::MAX_EVENTS, crate::side::clean_event),
    ] {
        if let Some(raw) = raw {
            let items = clean_items(raw, max, clean);
            skipped += raw.len() - items.len();
            files.push((file, json!({ inner: items }).to_string().into_bytes()));
        }
    }
    if let Some(raw) = list("todoLocal", "lists", tx("programm.aufgaben"))? {
        let ok = |x: &Value| x.is_object() && crate::todo::GRAPH_ID.is_match(&util::py_str(&x["id"]));
        let mut lists: Vec<Value> = raw.iter().filter(|x| ok(x)).cloned().collect();
        skipped += raw.len() - lists.len();
        for l in &mut lists {
            let mut tasks = l["tasks"].as_array().cloned().unwrap_or_default();
            let n = tasks.len();
            tasks.retain(ok);
            skipped += n - tasks.len();
            l["tasks"] = Value::Array(tasks);
        }
        files.push(("todo_local.json", json!({ "lists": lists }).to_string().into_bytes()));
    }
    if st.is_empty() && files.is_empty() {
        return Err(none.into());
    }
    Ok(Plan { files, settings: (!st.is_empty()).then(|| st.clone()), skipped })
}

/// Dateien schreiben, danach `last`; geht etwas schief, kommt der vorherige Stand aller Dateien zurück
fn commit(dir: &Path, files: &[(&str, Vec<u8>)], last: impl FnOnce() -> std::io::Result<()>) -> Result<(), String> {
    let mut old = Vec::new();
    for (name, _) in files {
        old.push(match std::fs::read(dir.join(name)) {
            Ok(b) => Some(b),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(txf!("programm.dateiGeradeNichtLesbarWurde3", name = name, e = e)),
        });
    }
    let mut done = 0;
    let r = files.iter().try_for_each(|(name, data)| {
        config::write_atomic(&dir.join(name), data)?;
        done += 1;
        Ok(())
    });
    let Err(e) = r.and_then(|()| last()) else { return Ok(()) };
    let mut lost = Vec::new();
    for ((name, _), before) in files.iter().zip(&old).take(done) {
        let p = dir.join(name);
        let back = before.as_ref().map_or_else(|| std::fs::remove_file(&p), |b| config::write_atomic(&p, b));
        if back.is_err() {
            lost.push(*name);
        }
    }
    Err(if lost.is_empty() {
        txf!("programm.schreibenFehlgeschlagenAlte", e = e)
    } else {
        txf!("programm.schreibenFehlgeschlagenNicht", e = e, liste = lost.join(", "))
    })
}

/// Eigenen Google-Schlüssel in die eingespielten Einstellungen übernehmen (er steht nie in einer Sicherung)
fn keep_secret(new: &mut Map<String, Value>, sec: Value) {
    if let Value::Object(t) = new.entry("todo").or_insert_with(|| json!({})) {
        t.entry("gSecret").or_insert(sec);
    }
}

/// Sicherung einspielen: erst alles prüfen, dann den jetzigen Stand sichern, dann schreiben -> Zahl der ausgelassenen Einträge
fn import(data: &Map<String, Value>) -> Result<usize, String> {
    let Plan { files, settings: mut new, skipped } = plan(data)?;
    let _e = settings::edit_lock();
    backup::before(backup::IMPORT).map_err(|e| txf!("programm.jetzigeStandLiessSichNicht", e = e))?;
    if let (Some(n), Some(sec)) = (new.as_mut(), settings::load_settings().get("todo").and_then(|t| t.get("gSecret")).cloned()) {
        keep_secret(n, sec);
    }
    let mut written: Vec<&str> = files.iter().map(|f| f.0).collect();
    written.extend(new.is_some().then_some("settings.json"));
    // unter denselben Sperren wie die normalen Speicherwege
    let _s = crate::side::STORE.lock().unwrap_or_else(|e| e.into_inner());
    let _t = crate::todo::LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    commit(&config::DATA_DIR, &files, || new.map_or(Ok(()), settings::replace_all))?;
    spare(&config::DATA_DIR, &written);
    if skipped > 0 {
        crate::log_warn!("Sicherung eingespielt, {skipped} unbrauchbare Einträge ausgelassen");
    }
    Ok(skipped)
}

const NOTEPAD: &str = "System32\\notepad.exe";

/// Datei oder Ordner mit einem Windows-Programm (Pfad im Windows-Ordner) öffnen
fn open_path(p: &Path, with: &str) -> Result<(), String> {
    if !p.exists() {
        return Err(txf!("programm.gibtEsNochNicht", name = p.file_name().unwrap_or_default().to_string_lossy()));
    }
    std::process::Command::new(util::win_exe(with)).arg(p).spawn().map(|_| ()).map_err(|e| txf!("programm.liessSichNichtStarten", with = with, e = e))
}

// ---------------------------------------------------------------
// Desktop-Apps statt Web-Ansicht: bekannte Dienste und das Programm, das ihr Adress-Schema oeffnet
// ---------------------------------------------------------------
/// (Adressen, Name, Schema, Startadresse)
const KNOWN: &[(&[&str], &str, &str, &str)] = &[
    (&["open.spotify.com", "spotify.com"], "Spotify", "spotify", "spotify:"),
    (&["discord.com", "discordapp.com"], "Discord", "discord", "discord://"),
    (&["web.whatsapp.com", "whatsapp.com"], "WhatsApp", "whatsapp", "whatsapp:"),
    (&["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft"], "Microsoft Teams", "msteams", "msteams:"),
    (&["slack.com"], "Slack", "slack", "slack://open"),
    (&["notion.so", "notion.com"], "Notion", "notion", "notion://"),
    (&["web.telegram.org", "telegram.org"], "Telegram", "tg", "tg://"),
    (&["claude.ai"], "Claude", "claude", "claude://"),
    (&["chatgpt.com", "chat.openai.com"], "ChatGPT", "chatgpt", "chatgpt://"),
    (&["copilot.microsoft.com"], "Copilot", "ms-copilot", "ms-copilot:"),
    (&["outlook.live.com", "outlook.office.com", "outlook.office365.com"], "Outlook", "ms-outlook", "ms-outlook:"),
    (&["to-do.live.com", "to-do.office.com"], "Microsoft To Do", "ms-to-do", "ms-to-do:"),
    (&["onenote.com"], "OneNote", "onenote", "onenote:"),
    (&["figma.com"], "Figma", "figma", "figma://"),
    (&["store.steampowered.com", "steamcommunity.com"], "Steam", "steam", "steam://open/main"),
    (&["store.epicgames.com", "epicgames.com"], "Epic Games Launcher", "com.epicgames.launcher", "com.epicgames.launcher://store"),
    (&["vscode.dev"], "Visual Studio Code", "vscode", "vscode://"),
    (&["obsidian.md"], "Obsidian", "obsidian", "obsidian://"),
    (&["zoom.us"], "Zoom", "zoommtg", "zoommtg://"),
];

const BROWSERS: [&str; 7] = ["msedge.exe", "chrome.exe", "firefox.exe", "brave.exe", "opera.exe", "vivaldi.exe", "iexplore.exe"];

#[cfg(windows)]
fn assoc(scheme: &str, what: windows::Win32::UI::Shell::ASSOCSTR) -> Option<String> {
    use windows::Win32::UI::Shell::{AssocQueryStringW, ASSOCF_IS_PROTOCOL};
    let s = wide(scheme);
    let mut buf = [0u16; 520];
    let mut n = buf.len() as u32;
    let r = unsafe {
        AssocQueryStringW(ASSOCF_IS_PROTOCOL, what, windows_core::PCWSTR(s.as_ptr()), windows_core::w!("open"), Some(windows_core::PWSTR(buf.as_mut_ptr())), &mut n)
    };
    if r.is_err() {
        return None;
    }
    let len = buf.iter().position(|c| *c == 0).unwrap_or(0);
    Some(String::from_utf16_lossy(&buf[..len])).filter(|s| !s.is_empty())
}

/// Ist zu dieser Adresse eine Desktop-App installiert? -> (Name, Startadresse, Programmname)
pub fn desktop_for(url: &str) -> Option<(String, String, String)> {
    let host = url::Url::parse(url).ok()?.host_str()?.trim_start_matches("www.").to_lowercase();
    let (_, name, scheme, uri) = KNOWN.iter().find(|(hs, ..)| hs.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))))?;
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::{ASSOCSTR_EXECUTABLE, ASSOCSTR_FRIENDLYAPPNAME};
        let friendly = assoc(scheme, ASSOCSTR_FRIENDLYAPPNAME)?;
        // ein Browser als "Programm" ist keine Desktop-App
        if let Some(exe) = assoc(scheme, ASSOCSTR_EXECUTABLE) {
            let f = Path::new(&exe).file_name().map(|f| f.to_string_lossy().to_lowercase()).unwrap_or_default();
            if BROWSERS.contains(&f.as_str()) {
                return None;
            }
        }
        return Some((name.to_string(), uri.to_string(), friendly));
    }
    #[allow(unreachable_code)]
    {
        let _ = (name, scheme, uri);
        None
    }
}

/// Programmordner der Desktop-App zu dieser Adresse (zum Einbetten: deren Fenster werden dort gesucht).
/// None, wenn das Programm in einem System- oder zu allgemeinen Ordner liegt (z. B. Starter von Windows).
pub fn desktop_dir(url: &str) -> Option<std::path::PathBuf> {
    let host = url::Url::parse(url).ok()?.host_str()?.trim_start_matches("www.").to_lowercase();
    let (_, _, scheme, _) = KNOWN.iter().find(|(hs, ..)| hs.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))))?;
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::ASSOCSTR_EXECUTABLE;
        let exe = std::path::PathBuf::from(assoc(scheme, ASSOCSTR_EXECUTABLE)?);
        let mut dir = exe.parent()?.to_path_buf();
        // Squirrel-Apps (Discord, Slack, …) liegen in „app-<Version>“ und wechseln den Ordner bei jedem Update:
        // den Ordner darueber nehmen, sonst passt der gemerkte Ordner nach einem Update nicht mehr zum laufenden Programm
        if dir.file_name().map(|n| n.to_string_lossy().to_lowercase()).is_some_and(|n| n.starts_with("app-") && n[4..].chars().next().is_some_and(|c| c.is_ascii_digit())) {
            if let Some(p) = dir.parent() {
                dir = p.to_path_buf();
            }
        }
        let low = dir.to_string_lossy().to_lowercase();
        let win = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()).to_lowercase();
        if dir.components().count() < 4 || low.starts_with(&win) {
            return None;
        }
        return Some(dir);
    }
    #[allow(unreachable_code)]
    {
        let _ = scheme;
        None
    }
}

/// Startadresse ueber Windows oeffnen (startet die App oder holt sie nach vorne)
pub fn launch(uri: &str) -> bool {
    // Windows-Apps vom Gerät: nur Einträge, die wirklich im Startmenü stehen (kein beliebiges Shell-Ziel)
    if let Some(id) = uri.strip_prefix("shell:AppsFolder\\") {
        if !crate::native::known(id) {
            crate::config::log("WARNING", "system::launch", &format!("App nicht (mehr) installiert: {id}"));
            return false;
        }
    }
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
        let u = wide(uri);
        // ShellExecute braucht COM (Microsoft: STA); auf Hintergrund-Threads ist es sonst nicht eingerichtet
        let co = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok();
        let h = ShellExecuteW(None, windows_core::w!("open"), windows_core::PCWSTR(u.as_ptr()), None, None, SW_SHOWNORMAL);
        if co {
            CoUninitialize();
        }
        return h.0 as isize > 32;
    }
    #[allow(unreachable_code)]
    {
        let _ = uri;
        false
    }
}

// ---------------------------------------------------------------
// ROUTEN /api/system/*
// ---------------------------------------------------------------
fn err(msg: &str) -> Resp {
    Resp::json(400, json!({"status": "bad", "message": msg}))
}

/// Arbeitsspeicher jetzt: je Anmelde-Profil die Summe seiner WebView2-Prozesse, dazu Oberfläche und Programm.
/// Nur geladene Apps kosten Speicher – deshalb steht hier auch, welche Apps gerade offen sind.
fn ram() -> Value {
    let mut items: Vec<Value> = Vec::new();
    let (mut total, mut total_commit) = (0u64, 0u64);
    let mut add = |kind: &str, name: String, apps: Vec<String>, pids: &[u32]| {
        let (ram, commit) = pids.iter().map(|p| crate::webapps::process_memory(*p)).fold((0, 0), |a, m| (a.0 + m.0, a.1 + m.1));
        total += ram;
        total_commit += commit;
        items.push(json!({"kind": kind, "name": name, "apps": apps, "bytes": ram, "commit": commit, "procs": pids.len()}));
    };
    for (dir, apps, wv) in crate::dock::views_by_profile() {
        let pids = crate::webapps::process_ids(&wv);
        if dir == "ui" {
            add("ui", tx("programm.dashboardOberflaeche").into(), apps, &pids);
        } else {
            add("profile", crate::webapps::profile_label(&dir), apps, &pids);
        }
    }
    add("app", tx("programm.programm").into(), Vec::new(), &[std::process::id()]);
    json!({"items": items, "total": total, "commit": total_commit})
}

pub fn route(r: &Req, ps: &[&str]) -> Resp {
    match (r.method.as_str(), ps) {
        ("GET", ["prefs"]) => Resp::ok(json!({"prefs": prefs(), "winAutostart": win_autostart(), "testRun": test_instance()})),
        ("POST", ["prefs"]) => {
            let mut data = Value::Object(r.json());
            if data.get("backup").is_none() {
                data["backup"] = json!(backup_on()); // ältere Oberfläche kennt den Schalter nicht: nicht heimlich umstellen
            }
            let p = clean_prefs(&data);
            if !settings::update_settings(patch1("system", p.clone())) {
                return settings::not_saved();
            }
            apply(&p);
            if let Some(on) = data.get("winAutostart").map(truthy) {
                if on != win_autostart() {
                    if let Err(e) = set_win_autostart(on) {
                        return err(&e);
                    }
                }
            }
            Resp::ok(json!({"prefs": p, "winAutostart": win_autostart()}))
        }
        ("GET", ["sys"]) => Resp::ok(json!({"uptime": uptime(), "disks": disks()})),
        ("GET", ["usage"]) => Resp::ok(usage()),
        ("GET", ["ram"]) => Resp::ok(ram()),
        ("POST", ["cache"]) => Resp::ok(clear_cache()),
        ("POST", ["cookies"]) => {
            let data = r.json();
            let p = data.get("profile").and_then(Value::as_str).filter(|p| !p.is_empty() && *p != "*");
            if p.is_some_and(|p| !DIRNAME.is_match(p)) {
                return err(tx("programm.unbekanntesProfil"));
            }
            Resp::ok(json!({"profiles": clear_cookies(p)}))
        }
        ("POST", ["reset"]) => {
            let kind = r.json().get("kind").and_then(Value::as_str).unwrap_or("").to_string();
            let ok = matches!(kind.as_str(), "settings" | "all") || kind.strip_prefix("profile:").is_some_and(|d| DIRNAME.is_match(d));
            if !ok {
                return err(tx("programm.unbekannteArt"));
            }
            if kind == "settings" {
                let _ = backup_now(backup::RESET); // Fehlschlag steht im Protokoll; zurücksetzen muss auch dann gehen
            }
            if config::write_atomic(&config::DATA_DIR.join("pending_reset.json"), json!({"kind": kind}).to_string().as_bytes()).is_err() {
                return status(500, "error");
            }
            restart();
            status(200, "ok")
        }
        ("GET", ["backups"]) => Resp::ok(json!({"items": backup::json_list()})),
        ("POST", ["backups"]) => match backup_now(backup::MANUAL) {
            Ok(Some(name)) => Resp::ok(json!({"status": "ok", "name": name, "items": backup::json_list()})),
            Ok(None) => err(tx("programm.gibtNochNichtsSichern")),
            Err(e) => err(&e),
        },
        ("POST", ["backups", "restore"]) => {
            match backup::load(&config::DATA_DIR, util::get_str(&r.json(), "name")).and_then(|d| import(&d)) {
                Ok(skipped) => {
                    restart();
                    Resp::ok(json!({"status": "ok", "skipped": skipped}))
                }
                Err(e) => err(&e),
            }
        }
        ("POST", ["restart"]) => {
            restart();
            status(200, "ok")
        }
        ("GET", ["export"]) => export().map(Resp::ok).unwrap_or_else(|_| err(tx("programm.dateiGeradeNichtLesbarNoch2"))),
        ("POST", ["import"]) => match import(&r.json()) {
            Ok(skipped) => {
                restart();
                Resp::ok(json!({"status": "ok", "skipped": skipped}))
            }
            Err(e) => err(&e),
        },
        ("GET", ["export", what]) => match *what {
            "ics" => open_format("cal_local.json", "events", "text/calendar", tx("programm.termineIcs"), |v| {
                let stamp: String = util::utc_iso_micro().chars().take(19).filter(|c| !"-:".contains(*c)).collect();
                crate::export::ics(v, &(stamp + "Z"))
            }),
            "md" => open_format("notes_local.json", "notes", "text/markdown", tx("programm.notizenMd"), crate::export::md),
            "csv" => open_format("todo_local.json", "lists", "text/csv", tx("programm.aufgabenCsv"), crate::export::csv),
            _ => status(404, "n/a"),
        },
        ("GET", ["diagnose"]) => Resp::text(200, "text/plain; charset=utf-8", crate::diagnose::report()),
        ("POST", ["open", what]) => {
            let r = match *what {
                "folder" => open_path(&config::DATA_DIR, "explorer.exe"),
                "log" => open_path(&config::DATA_DIR.join("dashboard.log"), NOTEPAD),
                _ => return status(404, "n/a"),
            };
            r.map_or_else(|e| err(&e), |()| status(200, "ok"))
        }
        ("GET", ["desktop"]) => {
            let (cfg, _) = settings::app_config();
            let mut m = Map::new();
            for a in &cfg {
                let id = util::py_str(&a["id"]);
                if let Some((name, _, prog)) = desktop_for(&util::py_str(&a["url"])) {
                    m.insert(id, json!({"name": name, "program": prog}));
                }
            }
            Resp::ok(json!({"apps": m}))
        }
        ("GET", ["native"]) => Resp::ok(json!({"apps": crate::native::list().iter().map(crate::native::App::json).collect::<Vec<_>>()})),
        ("GET", ["native", "icon"]) => match r.query.get("id").and_then(|id| crate::native::icon_png(id)) {
            Some(png) => {
                let mut x = Resp::bytes(200, "image/png", png);
                x.headers.push(("Cache-Control".into(), "max-age=3600".into()));
                x
            }
            None => status(404, "kein Symbol"),
        },
        ("POST", ["desktop", id, "open"]) => {
            let reg = config::reg();
            let uri = reg.desktop.get(*id).cloned().or_else(|| {
                settings::app_config().0.iter().find(|a| a["id"] == json!(id)).and_then(|a| desktop_for(&util::py_str(&a["url"]))).map(|x| x.1)
            });
            match uri {
                Some(u) if launch(&u) => status(200, "ok"),
                Some(_) => err(tx("programm.appLiessSichNichtStarten")),
                None => status(404, "unknown"),
            }
        }
        _ => status(404, "n/a"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = config::DATA_DIR.join(format!("system-{name}"));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn backup_of(v: Value) -> Map<String, Value> {
        let mut m = json!({"kind": "digital-cyber-dashboard-backup", "version": 1, "settings": {"apps": []}});
        m.as_object_mut().unwrap().extend(v.as_object().unwrap().clone());
        m.as_object().unwrap().clone()
    }
    fn file(p: &Plan, name: &str) -> Value {
        serde_json::from_slice(&p.files.iter().find(|f| f.0 == name).expect("Datei fehlt").1).unwrap()
    }

    #[test]
    fn import_bereinigt_notizen_und_termine() {
        let p = plan(&backup_of(json!({
            "notes": {"notes": [
                {"id": "n0123456789", "title": "Titel", "text": "a\u{7}b", "pinned": true, "updated": 1700000000000u64},
                {"id": "<b>", "title": "ohne gültige Kennung", "updated": "gestern"},
                {"id": "n0123456789", "title": "doppelt"},
                "keine Notiz",
            ]},
            "events": {"events": [
                {"id": "e1", "title": "Treffen", "start": "2026-01-02T10:00", "repeat": "weekly"},
                {"id": "e2", "title": "kaputt", "start": "morgen"},
            ]},
            "todoLocal": {"lists": [{"id": "default", "name": "A", "kind": "defaultList", "tasks": [{"id": "t1", "title": "x", "due": "2026-01-01"}, {"id": "a b"}, 5]}, {"id": "/"}]},
        }))).unwrap();
        let n = file(&p, "notes_local.json");
        assert_eq!(n["notes"].as_array().unwrap().len(), 3);
        assert_eq!((&n["notes"][0]["id"], &n["notes"][0]["updated"], &n["notes"][0]["text"]), (&json!("n0123456789"), &json!(1700000000000u64), &json!("ab")));
        assert!(n["notes"][1]["id"].as_str().unwrap().starts_with('n') && n["notes"][1]["updated"].is_number());
        assert_ne!(n["notes"][2]["id"], "n0123456789");
        let e = file(&p, "cal_local.json");
        assert_eq!((e["events"].as_array().unwrap().len(), &e["events"][0]["id"], &e["events"][0]["repeat"]), (1, &json!("e1"), &json!("weekly")));
        let t = file(&p, "todo_local.json");
        assert_eq!(t["lists"], json!([{"id": "default", "name": "A", "kind": "defaultList", "tasks": [{"id": "t1", "title": "x", "due": "2026-01-01"}]}]));
        assert_eq!(p.skipped, 5);
    }

    #[test]
    fn import_behaelt_unbekannte_felder() {
        let p = plan(&backup_of(json!({
            "settings": {"apps": [], "timer": {"alarms": [{"id": "a", "t": "07:00"}]}, "neu": 1},
            "notes": {"notes": [{"id": "n1", "title": "x", "neu": [1], "riesig": "x".repeat(5000), "leer": null}]},
            "events": {"events": [{"id": "e1", "title": "x", "start": "2026-01-02T10:00", "remind": 15, "allDay": true}]},
        }))).unwrap();
        let st = p.settings.as_ref().unwrap();
        assert_eq!((&st["timer"]["alarms"][0]["t"], &st["neu"]), (&json!("07:00"), &json!(1)));
        let (n, e) = (file(&p, "notes_local.json"), file(&p, "cal_local.json"));
        assert_eq!(n["notes"][0]["neu"], json!([1]));
        assert!(n["notes"][0].get("riesig").is_none() && n["notes"][0].get("leer").is_none());
        assert_eq!((&e["events"][0]["remind"], &e["events"][0]["allDay"]), (&json!(15), &json!(false)), "Bekanntes bleibt bereinigt");
    }

    #[test]
    fn import_begrenzt_und_laesst_apps_in_ruhe() {
        let many: Vec<Value> = (0..crate::side::MAX_NOTES + 3).map(|i| json!({"id": format!("n{i}"), "title": "x"})).collect();
        let apps = json!([{"id": "claude", "name": "Claude", "url": "https://claude.ai", "color": "#d97757"}]);
        let p = plan(&backup_of(json!({"settings": {"apps": apps}, "notes": {"notes": many}, "events": null}))).unwrap();
        assert_eq!((file(&p, "notes_local.json")["notes"].as_array().unwrap().len(), p.skipped), (crate::side::MAX_NOTES, 3));
        assert_eq!(p.settings.unwrap()["apps"], apps, "fehlendes start muss fehlen bleiben (keep_old_defaults)");
        let rest = plan(&backup_of(json!({"settings": {}, "notes": {"notes": []}}))).unwrap();
        assert!(rest.settings.is_none(), "leere Einstellungen ersetzen nie die jetzigen");
        assert_eq!(p.files.len(), 1, "was nicht in der Sicherung steht, bleibt unangetastet");
    }

    #[test]
    fn import_lehnt_kaputtes_ab() {
        for (v, want) in [
            (json!({"kind": "nichts"}), "keine Sicherung"),
            (json!({"settings": []}), "keine Einstellungen"),
            (json!({"settings": {}}), "keine Einstellungen"),
            (json!({"settings": {"apps": {}}}), "beschädigt"),
            (json!({"settings": {"apps": [], "todo": "x"}}), "beschädigt"),
            (json!({"notes": {"notes": "x"}}), "beschädigt"),
            (json!({"events": []}), "beschädigt"),
            (json!({"todoLocal": {"lists": 1}}), "beschädigt"),
        ] {
            let e = plan(&backup_of(v.clone())).unwrap_err();
            assert!(e.contains(want), "{v}: {e}");
        }
    }

    #[test]
    fn fehler_mitten_im_schreiben_stellt_den_alten_stand_her() {
        let d = tmp("commit");
        std::fs::write(d.join("a.json"), "alt").unwrap();
        let new = |n| (n, b"neu".to_vec());
        let rd = |n: &str| std::fs::read_to_string(d.join(n)).ok();
        assert!(commit(&d, &[new("a.json"), new("b.json")], || Err(std::io::Error::other("voll"))).is_err());
        assert_eq!((rd("a.json").as_deref(), rd("b.json")), (Some("alt"), None));
        // zweite Datei nicht schreibbar (dort liegt ein Ordner)
        std::fs::create_dir(d.join("c.json")).unwrap();
        assert!(commit(&d, &[new("a.json"), new("c.json")], || panic!("darf nicht mehr laufen")).is_err());
        assert_eq!(rd("a.json").as_deref(), Some("alt"));
        commit(&d, &[new("a.json"), new("b.json")], || Ok(())).unwrap();
        assert_eq!((rd("a.json").as_deref(), rd("b.json").as_deref()), (Some("neu"), Some("neu")));
    }

    #[test]
    fn oeffnen_meldet_fehler() {
        let d = tmp("oeffnen");
        assert!(open_path(&d.join("fehlt.log"), "explorer.exe").unwrap_err().contains("gibt es"));
        assert!(open_path(&d, "gibt-es-nicht.exe").unwrap_err().contains("starten"));
        assert!(util::win_exe("explorer.exe").is_file() && util::win_exe(NOTEPAD).is_file());
    }

    #[test]
    fn offene_formate_als_datei() {
        let _ = std::fs::create_dir_all(&*config::DATA_DIR);
        let p = config::DATA_DIR.join("t_format.json"); // eigene Datei: die echten nutzen andere Tests
        let get = || open_format("t_format.json", "notes", "text/markdown", "Notizen.md", crate::export::md);
        assert_eq!((get().status, get().body), (200, b"# Notizen\n".to_vec()));
        std::fs::write(&p, r#"{"notes":[{"title":"x"}]}"#).unwrap();
        let r = get();
        assert!(String::from_utf8(r.body).unwrap().contains("## x"));
        assert!(r.headers.contains(&("Content-Disposition".into(), "attachment; filename=\"Notizen.md\"".into())));
        std::fs::write(&p, "{kaputt").unwrap();
        assert_eq!(get().status, 400);
    }

    fn mark(d: &Path, kind: &str) {
        std::fs::write(d.join("pending_reset.json"), json!({"kind": kind}).to_string()).unwrap();
    }
    fn files_in(d: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        v.sort();
        v
    }
    /// offen ohne Lösch-Freigabe, wie es Windows-Programme meist tun
    fn hold(p: &Path) -> std::fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).share_mode(3).open(p).unwrap()
    }

    #[test]
    fn alles_zuruecksetzen_laesst_nur_den_altbestand() {
        let d = tmp("reset-alles");
        for f in ["settings.json", "trash.json", "reminders.json", "notify_icon.png", "notes_local.json", "notes_local.kaputt-2.json", "logo.svg", "dashboard.log", "dashboard.log.1", "settings.json.12.3.tmp", "todo.json", "fremd.txt"] {
            std::fs::write(d.join(f), "x").unwrap();
        }
        for x in ["web", "backups", "ext_neu", "extensions", "ui", "ics_cache"] {
            std::fs::create_dir_all(d.join(x).join("tief")).unwrap();
            std::fs::write(d.join(x).join("tief").join("f"), "x").unwrap();
        }
        mark(&d, "all");
        assert_eq!(run_reset(&d, Duration::ZERO), None);
        assert_eq!(files_in(&d), ["fremd.txt", "todo.json"]);
    }

    #[test]
    fn zuruecksetzen_versucht_reste_dreimal() {
        let d = tmp("reset-reste");
        for f in ["settings.json", "notes_local.json", "logo.svg"] {
            std::fs::write(d.join(f), "alt").unwrap();
        }
        let h = hold(&d.join("logo.svg"));
        mark(&d, "all");
        assert!(run_reset(&d, Duration::ZERO).expect("schon der erste Fehlschlag wird gemeldet").contains("nächsten Start"));
        assert_eq!(files_in(&d), ["logo.svg", "pending_reset.json"], "Vormerkung bleibt, solange etwas übrig ist");
        // inzwischen wird weitergearbeitet: der nächste Versuch darf nur den Rest löschen
        std::fs::write(d.join("notes_local.json"), "neu").unwrap();
        assert!(run_reset(&d, Duration::ZERO).is_some());
        let msg = run_reset(&d, Duration::ZERO).expect("nach drei Versuchen eine Meldung");
        assert!(msg.contains("logo.svg"), "{msg}");
        assert_eq!(files_in(&d), ["logo.svg", "notes_local.json"]);
        drop(h);
        assert_eq!(run_reset(&d, Duration::ZERO), None);
        assert_eq!(files_in(&d), ["logo.svg", "notes_local.json"], "ohne Vormerkung passiert nichts");
    }

    #[test]
    fn eingespieltes_ueberlebt_ausstehendes_zuruecksetzen() {
        let d = tmp("reset-import");
        let left = |v: Value| std::fs::write(d.join("pending_reset.json"), json!({"kind": "all", "tries": 1, "rest": v}).to_string()).unwrap();
        for f in ["settings.json", "logo.svg"] {
            std::fs::write(d.join(f), "x").unwrap();
        }
        left(json!(["settings.json", "logo.svg"]));
        spare(&d, &["settings.json", "notes_local.json"]);
        assert_eq!(run_reset(&d, Duration::ZERO), None);
        assert_eq!(files_in(&d), ["settings.json"], "nur der alte Rest geht noch weg");
        left(json!(["settings.json"]));
        spare(&d, &["settings.json"]);
        assert_eq!(files_in(&d), ["settings.json"], "ohne Rest keine Vormerkung");
    }

    #[test]
    fn google_schluessel_bleibt_beim_import() {
        let key = |v: Value| {
            let mut m = v.as_object().unwrap().clone();
            keep_secret(&mut m, json!("eigener"));
            m["todo"]["gSecret"].clone()
        };
        assert_eq!(key(json!({"apps": []})), "eigener", "Sicherung ohne To-Do-Abschnitt");
        assert_eq!(key(json!({"todo": {"provider": "google"}})), "eigener");
        assert_eq!(key(json!({"todo": {"gSecret": "neu"}})), "neu");
    }

    #[test]
    fn zuruecksetzen_einzelner_teile() {
        let d = tmp("reset-teile");
        for p in ["web/A", "web/B"] {
            std::fs::create_dir_all(d.join(p)).unwrap();
        }
        std::fs::write(d.join("settings.json"), "x").unwrap();
        mark(&d, "profile:A");
        assert_eq!(run_reset(&d, Duration::ZERO), None);
        assert_eq!((files_in(&d), files_in(&d.join("web"))), (vec!["settings.json".to_string(), "web".into()], vec!["B".to_string()]));
        for k in ["profile:..", "profile:", "unbekannt"] {
            mark(&d, k);
            assert_eq!(run_reset(&d, Duration::ZERO), None);
            assert_eq!(files_in(&d), ["settings.json", "web"], "{k}");
        }
        mark(&d, "settings");
        run_reset(&d, Duration::ZERO);
        assert_eq!(files_in(&d), ["web"]);
    }
}
