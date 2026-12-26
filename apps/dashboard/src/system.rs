//! Dashboard-System: Start-Optionen, Windows-Autostart, Laufwerke/Betriebszeit (Widgets), Daten & Speicher
//! (Cache leeren, Cookies loeschen, Zuruecksetzen, Sichern/Wiederherstellen) und Desktop-Apps statt Web-Ansicht.
//!
//! settings.json: "system" = {start: normal|max|fs|min, sleep: Sekunden (0 = nie), keep: ws|page, freeze: bool,
//!                             idle: 0 aus | 1 beim Minimieren | Sekunden ohne Fokus, autoFix: bool,
//!                             updCheck: bool (selbst nach Updates suchen und melden)}
//! Zuruecksetzen laeuft beim naechsten Start (pending_reset.json), weil laufende Ansichten ihre Dateien sperren.
use crate::config;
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
           "updCheck": raw.get("updCheck").map(truthy).unwrap_or(true)})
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
        return Err("Im Testlauf nicht verfügbar.".into());
    }
    let lnk = startup_lnk().ok_or("Autostart-Ordner nicht gefunden.")?;
    if !on {
        if lnk.exists() {
            std::fs::remove_file(&lnk).map_err(|e| format!("Verknüpfung nicht entfernt: {e}"))?;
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
    if powershell(&script) && lnk.is_file() { Ok(()) } else { Err("Verknüpfung konnte nicht angelegt werden.".into()) }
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
const DATA_FILES: [&str; 10] = [
    "settings.json", "notes_local.json", "cal_local.json", "todo_local.json", "todo_cache.json", "todo_auth.bin", "todo_google.bin",
    "pending_reset.json", "weather_cache.json", "lyrics_cache.json",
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

/// Beim Start (vor allen Ansichten): vorgemerktes Zuruecksetzen ausfuehren
pub fn apply_pending_reset() {
    let f = config::DATA_DIR.join("pending_reset.json");
    let Some(kind) = std::fs::read(&f).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["kind"].as_str().map(String::from)) else {
        return;
    };
    let _ = std::fs::remove_file(&f);
    // die alte Instanz und ihre WebView2-Prozesse geben Dateien evtl. erst kurz nach dem Ende frei
    let remove = |p: PathBuf| {
        for _ in 0..20 {
            let r = if p.is_dir() { std::fs::remove_dir_all(&p) } else if p.exists() { std::fs::remove_file(&p) } else { Ok(()) };
            if r.is_ok() || !p.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    };
    match kind.as_str() {
        "settings" => remove(config::DATA_DIR.join("settings.json")),
        "all" => {
            for x in DATA_FILES {
                remove(config::DATA_DIR.join(x));
            }
            for d in ["web", "icons", "extensions", "ui", "ics_cache"] {
                remove(config::DATA_DIR.join(d));
            }
        }
        k => {
            if let Some(d) = k.strip_prefix("profile:").filter(|d| DIRNAME.is_match(d)) {
                remove(web_root().join(d));
            }
        }
    }
    crate::log_info!("Zurueckgesetzt: {kind}");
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

fn read_json(name: &str) -> Value {
    std::fs::read(config::DATA_DIR.join(name)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

/// Sicherung: Einstellungen, eigene Notizen, Termine und lokale Aufgaben (ohne Anmeldungen und ohne Schluessel)
fn export() -> Value {
    let mut st = settings::load_settings();
    if let Some(Value::Object(t)) = st.get_mut("todo") {
        t.remove("gSecret");
    }
    json!({
        "kind": "digital-cyber-dashboard-backup", "version": 1, "created": util::utc_iso_micro(),
        "settings": st, "notes": read_json("notes_local.json"), "events": read_json("cal_local.json"), "todoLocal": read_json("todo_local.json"),
    })
}

fn import(data: &Map<String, Value>) -> Result<(), String> {
    if data.get("kind").and_then(Value::as_str) != Some("digital-cyber-dashboard-backup") {
        return Err("Das ist keine Sicherung des Dashboards.".into());
    }
    let Some(Value::Object(new)) = data.get("settings") else { return Err("Die Sicherung enthält keine Einstellungen.".into()) };
    let mut new = new.clone();
    let _e = settings::edit_lock();
    // eigener Google-Schluessel bleibt (er steht nie in der Sicherung)
    if let Some(sec) = settings::load_settings().get("todo").and_then(|t| t.get("gSecret")).cloned() {
        if let Some(Value::Object(t)) = new.get_mut("todo") {
            t.entry("gSecret").or_insert(sec);
        }
    }
    let w = |name: &str, v: &Value| config::write_atomic(&config::DATA_DIR.join(name), v.to_string().as_bytes()).map_err(|e| e.to_string());
    {
        // unter denselben Sperren wie die normalen Speicherwege
        let _s = crate::side::STORE.lock().unwrap_or_else(|e| e.into_inner());
        for (k, file, inner) in [("notes", "notes_local.json", "notes"), ("events", "cal_local.json", "events")] {
            if let Some(items) = data.get(k).and_then(|v| v.get(inner)).filter(|v| v.is_array()) {
                w(file, &json!({ inner: items }))?;
            }
        }
    }
    if let Some(t) = data.get("todoLocal").filter(|v| v.is_object()) {
        let _t = crate::todo::LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        w("todo_local.json", t)?;
    }
    settings::replace_all(new).map_err(|e| e.to_string())?;
    Ok(())
}

fn open_path(p: &Path, with: &str) {
    let mut c = std::process::Command::new(with);
    c.arg(p);
    let _ = c.spawn();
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
            add("ui", "Dashboard-Oberfläche".into(), apps, &pids);
        } else {
            add("profile", crate::webapps::profile_label(&dir), apps, &pids);
        }
    }
    add("app", "Programm".into(), Vec::new(), &[std::process::id()]);
    json!({"items": items, "total": total, "commit": total_commit})
}

pub fn route(r: &Req, ps: &[&str]) -> Resp {
    match (r.method.as_str(), ps) {
        ("GET", ["prefs"]) => Resp::ok(json!({"prefs": prefs(), "winAutostart": win_autostart(), "testRun": test_instance()})),
        ("POST", ["prefs"]) => {
            let data = Value::Object(r.json());
            let p = clean_prefs(&data);
            settings::update_settings(patch1("system", p.clone()));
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
                return err("Unbekanntes Profil.");
            }
            Resp::ok(json!({"profiles": clear_cookies(p)}))
        }
        ("POST", ["reset"]) => {
            let kind = r.json().get("kind").and_then(Value::as_str).unwrap_or("").to_string();
            let ok = matches!(kind.as_str(), "settings" | "all") || kind.strip_prefix("profile:").is_some_and(|d| DIRNAME.is_match(d));
            if !ok {
                return err("Unbekannte Art.");
            }
            if config::write_atomic(&config::DATA_DIR.join("pending_reset.json"), json!({"kind": kind}).to_string().as_bytes()).is_err() {
                return status(500, "error");
            }
            restart();
            status(200, "ok")
        }
        ("POST", ["restart"]) => {
            restart();
            status(200, "ok")
        }
        ("GET", ["export"]) => Resp::ok(export()),
        ("POST", ["import"]) => match import(&r.json()) {
            Ok(()) => {
                restart();
                status(200, "ok")
            }
            Err(e) => err(&e),
        },
        ("POST", ["open", what]) => {
            match *what {
                "folder" => open_path(&config::DATA_DIR, "explorer.exe"),
                "log" => open_path(&config::DATA_DIR.join("dashboard.log"), "notepad.exe"),
                _ => return status(404, "n/a"),
            }
            status(200, "ok")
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
                Some(_) => err("Die App ließ sich nicht starten."),
                None => status(404, "unknown"),
            }
        }
        _ => status(404, "n/a"),
    }
}
