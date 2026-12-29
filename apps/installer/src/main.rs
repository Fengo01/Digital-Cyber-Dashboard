//! Installationsprogramm des Digital Cyber Dashboards.
//! Führt durch Voraussetzungen (WebView2), Speicherort (für mich / für alle mit Adminrechten / eigener Ordner) und
//! Optionen (Autostart, Desktop-Symbol, Startmenü) und legt die mitgebrachte App ab. Die Daten des Dashboards
//! (%LOCALAPPDATA%\AIODashboard: Einstellungen, Anmeldungen) werden dabei nie angefasst.
//!
//! Aufrufe:  (ohne)                          Assistent
//!           --update --dir <ordner> --wait <pid>   Update aus dem Dashboard: wartet, ersetzt die App, startet sie neu
//!           --uninstall [--dir <ordner>]    Deinstallation (Daten behalten wählbar)
//!           --silent [--dir <ordner>] [--no-startmenu] [--desktop] [--autostart]   ohne Fenster installieren
//!           --uninstall --silent            ohne Fenster entfernen (Daten bleiben)
//!           --elevated-copy <ordner> [--startmenu|--no-startmenu]   intern (mit Adminrechten): Dateien + Eintrag für alle Benutzer
//!           --elevated-remove <ordner>      intern (mit Adminrechten): Dateien + Eintrag entfernen
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;

use files::{check_dir, clean_dir, same, Fail, Places, EXE, LICENSES, UNINST};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const NAME: &str = "Digital Cyber Dashboard";
/// Eintrag unter „Installierte Apps“ (Probelauf mit DCD_SETUP_TEST: eigener Schlüssel)
fn uninst_key() -> &'static str {
    if std::env::var_os("DCD_SETUP_TEST").is_some() {
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\DigitalCyberDashboardTest"
    } else {
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\DigitalCyberDashboard"
    }
}
const VERSION: &str = env!("CARGO_PKG_VERSION");
const PUBLISHER: &str = "Fengo01";
/// Evergreen-Bootstrapper von Microsoft (lädt die passende WebView2-Runtime)
const WEBVIEW2_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
static PAYLOAD: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/dashboard.exe.gz"));
static LICENSES_GZ: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/lizenzen.txt.gz"));

/// Fortschritt für die Oberfläche: Zeilen, fertig?, Fehler
#[derive(Default)]
struct Progress {
    lines: Vec<String>,
    done: bool,
    error: Option<String>,
}
static PROGRESS: Mutex<Progress> = Mutex::new(Progress { lines: Vec::new(), done: false, error: None });

/// ein Vorgang läuft: Das Fenster lässt sich so lange nicht schließen
static WORKING: AtomicBool = AtomicBool::new(false);
/// so lange auf gesperrte Dateien warten
const LOCK_WAIT: Duration = Duration::from_secs(15);

fn step(s: impl Into<String>) {
    let s = s.into();
    log(&s);
    PROGRESS.lock().unwrap_or_else(|e| e.into_inner()).lines.push(s);
}

/// Vorgang im Hintergrund ausführen; auch ein Absturz darin endet als Fehlermeldung statt als ewiges „Einen Moment bitte“
fn work(f: impl FnOnce() -> Result<(), String> + Send + 'static) {
    if WORKING.swap(true, Ordering::SeqCst) {
        return;
    }
    *PROGRESS.lock().unwrap_or_else(|e| e.into_inner()) = Progress::default();
    std::thread::spawn(move || {
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or_else(|_| Err("Unerwarteter Fehler im Installationsprogramm.".into()));
        if let Err(e) = &r {
            log(&format!("FEHLER: {e}"));
        }
        let mut p = PROGRESS.lock().unwrap_or_else(|e| e.into_inner());
        p.done = true;
        p.error = r.err();
        WORKING.store(false, Ordering::SeqCst);
    });
}

/// Protokoll neben den anderen Temp-Dateien (nicht im Datenordner: den kann die Deinstallation löschen)
fn log_file() -> PathBuf {
    std::env::temp_dir().join("DigitalCyberDashboard-Setup.log")
}

fn log(s: &str) {
    let p = log_file();
    let fresh = std::fs::metadata(&p).is_ok_and(|m| m.len() > 200_000);
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) % 86_400;
    let mut o = std::fs::OpenOptions::new();
    if fresh { o.write(true).truncate(true) } else { o.append(true) };
    if let Ok(mut f) = o.create(true).open(p) {
        let _ = writeln!(f, "{:02}:{:02}:{:02} UTC  {VERSION}  {s}", secs / 3600, secs / 60 % 60, secs % 60);
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Aufrufparameter
// ---------------------------------------------------------------------------------------------------------------
#[derive(Clone, Default)]
struct Args {
    update: bool,
    uninstall: bool,
    silent: bool,
    dir: Option<PathBuf>,
    wait: Option<u32>,
}

fn arg_after(a: &[String], k: &str) -> Option<String> {
    a.iter().position(|x| x == k).and_then(|i| a.get(i + 1)).cloned()
}

fn args() -> Args {
    let a: Vec<String> = std::env::args().collect();
    Args {
        update: a.iter().any(|x| x == "--update"),
        uninstall: a.iter().any(|x| x == "--uninstall"),
        silent: a.iter().any(|x| x == "--silent"),
        dir: arg_after(&a, "--dir").map(PathBuf::from),
        wait: arg_after(&a, "--wait").and_then(|p| p.parse().ok()),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Windows-Helfer
// ---------------------------------------------------------------------------------------------------------------
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn env_dir(k: &str) -> PathBuf {
    PathBuf::from(std::env::var_os(k).unwrap_or_default())
}

fn programs_menu() -> PathBuf {
    env_dir("APPDATA").join(r"Microsoft\Windows\Start Menu\Programs")
}

fn startup_lnk() -> PathBuf {
    programs_menu().join(r"Startup\Dashboard.lnk")
}

fn menu_lnk() -> PathBuf {
    programs_menu().join(format!("{NAME}.lnk"))
}

/// Startmenü-Eintrag für alle Benutzer (nur mit Adminrechten beschreibbar)
fn common_menu_lnk() -> PathBuf {
    env_dir("ProgramData").join(r"Microsoft\Windows\Start Menu\Programs").join(format!("{NAME}.lnk"))
}

/// Desktop-Ordner von Windows (auch wenn er z. B. in OneDrive liegt); Probelauf: DCD_TEST_DESKTOP
fn desktop_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("DCD_TEST_DESKTOP") {
        return PathBuf::from(d);
    }
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
        if let Ok(p) = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None) {
            let out = p.to_string().ok().map(PathBuf::from);
            windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as _));
            if let Some(d) = out {
                return d;
            }
        }
    }
    env_dir("USERPROFILE").join("Desktop")
}

fn desktop_lnk() -> PathBuf {
    desktop_dir().join(format!("{NAME}.lnk"))
}

fn user_dir() -> PathBuf {
    env_dir("LOCALAPPDATA").join(r"Programs").join(NAME)
}

fn all_dir() -> PathBuf {
    env_dir("ProgramFiles").join(NAME)
}

/// alter Ablageort (build.bat, frühe Versionen) – liegt im Datenordner
fn legacy_dir() -> PathBuf {
    env_dir("LOCALAPPDATA").join("AIODashboard").join(NAME)
}

fn data_dir() -> PathBuf {
    env_dir("LOCALAPPDATA").join("AIODashboard")
}

#[cfg(windows)]
mod win {
    use super::wide;
    use windows::Win32::Foundation::{CloseHandle, HWND, WAIT_OBJECT_0};
    use windows::Win32::System::Registry::*;
    use windows::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    use windows::Win32::UI::Shell::*;
    use windows::Win32::UI::WindowsAndMessaging::*;
    use windows_core::PCWSTR;

    pub fn is_admin() -> bool {
        unsafe { IsUserAnAdmin().as_bool() }
    }

    pub fn reg_get(root: HKEY, key: &str, val: &str) -> Option<String> {
        let (k, v) = (wide(key), wide(val));
        let mut buf = vec![0u16; 1024];
        let mut n = (buf.len() * 2) as u32;
        let r = unsafe { RegGetValueW(root, PCWSTR(k.as_ptr()), PCWSTR(v.as_ptr()), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as _), Some(&mut n)) };
        if r.is_err() {
            return None;
        }
        let len = buf.iter().position(|c| *c == 0).unwrap_or(0);
        Some(String::from_utf16_lossy(&buf[..len])).filter(|s| !s.is_empty())
    }

    pub fn reg_set(root: HKEY, key: &str, val: &str, data: &str) -> bool {
        let (k, v, d) = (wide(key), wide(val), wide(data));
        unsafe { RegSetKeyValueW(root, PCWSTR(k.as_ptr()), PCWSTR(v.as_ptr()), REG_SZ.0, Some(d.as_ptr() as _), (d.len() * 2) as u32).is_ok() }
    }

    pub fn reg_set_dword(root: HKEY, key: &str, val: &str, data: u32) -> bool {
        let (k, v) = (wide(key), wide(val));
        unsafe { RegSetKeyValueW(root, PCWSTR(k.as_ptr()), PCWSTR(v.as_ptr()), REG_DWORD.0, Some(&data as *const u32 as _), 4).is_ok() }
    }

    pub fn reg_delete(root: HKEY, key: &str) {
        let k = wide(key);
        unsafe {
            let _ = RegDeleteTreeW(root, PCWSTR(k.as_ptr()));
            let _ = RegDeleteKeyW(root, PCWSTR(k.as_ptr()));
        }
    }

    /// WebView2-Runtime installiert? -> Version
    pub fn webview2() -> Option<String> {
        const C: &str = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
        [
            (HKEY_LOCAL_MACHINE, format!(r"SOFTWARE\WOW6432Node\{C}")),
            (HKEY_LOCAL_MACHINE, format!(r"SOFTWARE\{C}")),
            (HKEY_CURRENT_USER, format!(r"Software\{C}")),
        ]
        .into_iter()
        .find_map(|(r, k)| reg_get(r, &k, "pv").filter(|v| v != "0.0.0.0"))
    }

    pub fn message(text: &str, ask: bool) -> bool {
        let (t, c) = (wide(text), wide("Digital Cyber Dashboard – Installation"));
        let style = if ask { MB_YESNO | MB_ICONQUESTION } else { MB_OK | MB_ICONINFORMATION };
        unsafe { MessageBoxW(None, PCWSTR(t.as_ptr()), PCWSTR(c.as_ptr()), style) == IDYES }
    }

    /// dieses Programm mit Adminrechten (UAC-Abfrage) starten und auf das Ende warten -> Rückgabewert
    pub fn run_elevated(params: &str) -> Result<u32, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let (f, p, v) = (wide(&exe.to_string_lossy()), wide(params), wide("runas"));
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
            hwnd: HWND::default(),
            lpVerb: PCWSTR(v.as_ptr()),
            lpFile: PCWSTR(f.as_ptr()),
            lpParameters: PCWSTR(p.as_ptr()),
            nShow: SW_HIDE.0,
            ..Default::default()
        };
        unsafe {
            ShellExecuteExW(&mut info).map_err(|_| "Die Administratorrechte wurden nicht erteilt.".to_string())?;
            if info.hProcess.is_invalid() {
                return Err("Der Vorgang mit Administratorrechten ließ sich nicht starten.".into());
            }
            if WaitForSingleObject(info.hProcess, 180_000) != WAIT_OBJECT_0 {
                let _ = CloseHandle(info.hProcess);
                return Err("Der Vorgang mit Administratorrechten antwortet nicht. Bitte kurz warten und erneut versuchen.".into());
            }
            let mut code = 1u32;
            let _ = GetExitCodeProcess(info.hProcess, &mut code);
            let _ = CloseHandle(info.hProcess);
            Ok(code)
        }
    }

    pub fn wait_pid(pid: u32, ms: u32) {
        unsafe {
            if let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
                WaitForSingleObject(h, ms);
                let _ = CloseHandle(h);
            }
        }
    }

    /// Ordner wählen (Windows-Dialog)
    pub fn pick_folder(start: &str) -> Option<String> {
        use windows::Win32::System::Com::*;
        unsafe {
            let co = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
            let r = (|| -> Option<String> {
                let d: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
                d.SetOptions(d.GetOptions().ok()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM).ok()?;
                let t = wide("Ordner für das Digital Cyber Dashboard wählen");
                let _ = d.SetTitle(PCWSTR(t.as_ptr()));
                let s = wide(start);
                if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(s.as_ptr()), None) {
                    let _ = d.SetFolder(&item);
                }
                d.Show(None).ok()?;
                let p = d.GetResult().ok()?.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
                let out = p.to_string().ok();
                CoTaskMemFree(Some(p.0 as _));
                out
            })();
            if co {
                CoUninitialize();
            }
            r
        }
    }
}

#[cfg(windows)]
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

/// Kommando ohne Konsolenfenster
fn hidden(cmd: &str) -> std::process::Command {
    let mut c = std::process::Command::new(cmd);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

fn system32(exe: &str) -> String {
    env_dir("SystemRoot").join("System32").join(exe).to_string_lossy().into_owned()
}

/// Verknüpfung anlegen (WScript.Shell, wie das Dashboard selbst seinen Autostart anlegt)
fn shortcut(lnk: &Path, target: &Path) -> Result<(), String> {
    let q = |p: &Path| p.to_string_lossy().replace('\'', "''");
    let dir = target.parent().unwrap_or(Path::new("."));
    if let Some(p) = lnk.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    let script = format!(
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{}');$s.TargetPath='{}';$s.WorkingDirectory='{}';$s.IconLocation='{},0';$s.Description='{NAME}';$s.Save()",
        q(lnk), q(target), q(dir), q(target)
    );
    let ok = hidden(&system32(r"WindowsPowerShell\v1.0\powershell.exe")).args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script]).status().is_ok_and(|s| s.success());
    if ok && lnk.is_file() { Ok(()) } else { Err(format!("Verknüpfung {} konnte nicht angelegt werden.", lnk.display())) }
}

/// Prozess-IDs des Dashboards aus diesen Ordnern (nur genau diese Programmdatei – eine andere Kopie, z. B. eine
/// Testinstanz, bleibt unberührt)
fn dashboard_pids(dirs: &[PathBuf]) -> Vec<u32> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
        use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
        let want: Vec<String> = dirs.iter().map(|d| d.join(EXE).to_string_lossy().to_lowercase()).collect();
        let mut out = Vec::new();
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok {
            let name = String::from_utf16_lossy(&e.szExeFile[..e.szExeFile.iter().position(|c| *c == 0).unwrap_or(0)]);
            if name.eq_ignore_ascii_case(EXE) {
                if let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, e.th32ProcessID) {
                    let mut buf = [0u16; 1024];
                    let mut n = buf.len() as u32;
                    if QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, windows_core::PWSTR(buf.as_mut_ptr()), &mut n).is_ok()
                        && want.contains(&String::from_utf16_lossy(&buf[..n as usize]).to_lowercase())
                    {
                        out.push(e.th32ProcessID);
                    }
                    let _ = CloseHandle(h);
                }
            }
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
        return out;
    }
    #[allow(unreachable_code)]
    {
        let _ = dirs;
        Vec::new()
    }
}

/// laufendes Dashboard aus diesen Ordnern beenden: erst normal (gibt eingebettete Desktop-Apps frei), nach 12 s hart
/// -> lief eins?
fn stop_dashboard(dirs: &[PathBuf]) -> bool {
    let pids = dashboard_pids(dirs);
    if pids.is_empty() {
        return false;
    }
    step("Laufendes Dashboard wird geschlossen …");
    let kill = |hard: bool, pids: &[u32]| {
        let mut c = hidden(&system32("taskkill.exe"));
        if hard {
            c.arg("/f"); // ohne /t: beim Update ist dieses Setup ein Kindprozess des Dashboards und beendete sich selbst
        }
        for p in pids {
            c.args(["/pid", &p.to_string()]);
        }
        let _ = c.status();
    };
    kill(false, &pids);
    let t = Instant::now();
    while !dashboard_pids(dirs).is_empty() && t.elapsed() < Duration::from_secs(12) {
        std::thread::sleep(Duration::from_millis(400));
    }
    let left = dashboard_pids(dirs);
    if !left.is_empty() {
        kill(true, &left);
        std::thread::sleep(Duration::from_millis(1500));
    }
    true
}

/// kann dieses Konto in den Ordner schreiben (sonst Adminrechte nötig)?
fn writable(dir: &Path) -> bool {
    let mut p = dir.to_path_buf();
    while !p.exists() {
        match p.parent() {
            Some(x) => p = x.to_path_buf(),
            None => return false,
        }
    }
    let probe = p.join(format!(".dcd-probe-{}", std::process::id()));
    let ok = std::fs::write(&probe, b"x").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

fn places() -> Places {
    Places { windows: env_dir("SystemRoot"), data: data_dir(), legacy: legacy_dir() }
}

/// eingegebenen Ordner prüfen und vereinheitlichen
fn target_dir(s: &str) -> Result<PathBuf, String> {
    let d = clean_dir(s)?;
    check_dir(&d, &places()).map(|_| d)
}

/// App + Deinstallationsprogramm in den Ordner schreiben (die alte App bleibt, bis die neue vollständig ist)
fn write_files(dir: &Path) -> Result<(), Fail> {
    let mut exe = Vec::new();
    flate2::read::GzDecoder::new(PAYLOAD).read_to_end(&mut exe).map_err(|_| Fail::Payload)?;
    // dieses Programm als Deinstallations- und Update-Helfer daneben legen
    let me = std::env::current_exe().map_err(|_| Fail::Write)?;
    let helper = if same(&me, &dir.join(UNINST)) { None } else { Some(std::fs::read(&me).map_err(|_| Fail::Write)?) };
    std::fs::create_dir_all(dir).map_err(|_| Fail::Write)?;
    if let Some(h) = helper {
        files::put_file(dir, UNINST, &h, LOCK_WAIT)?;
    }
    let mut text = Vec::new();
    flate2::read::GzDecoder::new(LICENSES_GZ).read_to_end(&mut text).map_err(|_| Fail::Payload)?;
    files::put_file(dir, LICENSES, &text, LOCK_WAIT)?;
    files::put_file(dir, EXE, &exe, LOCK_WAIT)
}

/// Eintrag unter „Installierte Apps“ (für mich: HKCU, für alle: HKLM)
#[cfg(windows)]
fn write_uninstall_entry(root: windows::Win32::System::Registry::HKEY, dir: &Path) -> Result<(), Fail> {
    let exe = dir.join(EXE).to_string_lossy().into_owned();
    let un = dir.join(UNINST).to_string_lossy().into_owned();
    let size_kb = [EXE, UNINST].iter().filter_map(|f| std::fs::metadata(dir.join(f)).ok()).map(|m| (m.len() / 1024) as u32).sum();
    let mut ok = true;
    for (k, v) in [
        ("DisplayName", NAME.to_string()),
        ("DisplayVersion", VERSION.to_string()),
        ("Publisher", PUBLISHER.to_string()),
        ("InstallLocation", dir.to_string_lossy().into_owned()),
        ("DisplayIcon", format!("{exe},0")),
        ("UninstallString", format!("\"{un}\" --uninstall")),
        ("QuietUninstallString", format!("\"{un}\" --uninstall --silent")),
        ("URLInfoAbout", "https://github.com/Fengo01/Digital-Cyber-Dashboard".to_string()),
    ] {
        ok &= win::reg_set(root, uninst_key(), k, &v);
    }
    for (k, v) in [("NoModify", 1), ("NoRepair", 1), ("EstimatedSize", size_kb)] {
        ok &= win::reg_set_dword(root, uninst_key(), k, v);
    }
    if ok { Ok(()) } else { Err(Fail::Registry) }
}

/// Eintrag nur löschen, wenn er zu diesem Ordner gehört (die andere Installation behält ihren)
#[cfg(windows)]
fn drop_entry(root: windows::Win32::System::Registry::HKEY, dir: &Path) {
    if win::reg_get(root, uninst_key(), "InstallLocation").is_some_and(|d| same(Path::new(&d), dir)) {
        win::reg_delete(root, uninst_key());
    }
}

/// gehört der Ordner zu einer Installation für alle Benutzer?
fn for_all(dir: &Path) -> bool {
    #[cfg(windows)]
    if win::reg_get(HKEY_LOCAL_MACHINE, uninst_key(), "InstallLocation").is_some_and(|d| same(Path::new(&d), dir)) {
        return true;
    }
    same(dir, &all_dir()) || !writable(dir)
}

/// Rückgabewert der Kopie mit Adminrechten -> Ergebnis mit verständlichem Text
#[cfg(windows)]
fn elevated(params: &str) -> Result<(), String> {
    match win::run_elevated(params)? {
        0 => Ok(()),
        c => Err(Fail::from_code(c).map(|f| f.text().to_string()).unwrap_or_else(|| format!("Der Vorgang mit Administratorrechten ist fehlgeschlagen (Code {c})."))),
    }
}

/// bisherige Installation: (Ordner, Version, für alle?)
fn existing() -> Option<(PathBuf, String, bool)> {
    #[cfg(windows)]
    for (root, all) in [(HKEY_CURRENT_USER, false), (HKEY_LOCAL_MACHINE, true)] {
        if let Some(d) = win::reg_get(root, uninst_key(), "InstallLocation").map(PathBuf::from).filter(|d| d.join(EXE).is_file()) {
            return Some((d, win::reg_get(root, uninst_key(), "DisplayVersion").unwrap_or_default(), all));
        }
    }
    legacy_dir().join(EXE).is_file().then(|| (legacy_dir(), String::new(), false))
}

// ---------------------------------------------------------------------------------------------------------------
// Installation
// ---------------------------------------------------------------------------------------------------------------
#[derive(Deserialize, Clone)]
struct Opts {
    dir: String,
    autostart: bool,
    desktop: bool,
    startmenu: bool,
}

fn install(o: Opts, update: bool, wait: Option<u32>) -> Result<(), String> {
    let dir = target_dir(&o.dir)?;
    let before = existing();
    if let Some(pid) = wait {
        step("Warte, bis das Dashboard geschlossen ist …");
        #[cfg(windows)]
        win::wait_pid(pid, 30_000);
    }
    // ein Update betrifft nur seinen eigenen Ordner, eine Neuinstallation löst die bisherige ab
    let before = before.filter(|(d, ..)| !update && !same(d, &dir));
    let mut dirs = vec![dir.clone()];
    if !update {
        dirs.push(legacy_dir());
        dirs.extend(before.as_ref().map(|b| b.0.clone()));
    }
    stop_dashboard(&dirs);
    let all = for_all(&dir);
    if all {
        step("Dateien werden mit Administratorrechten abgelegt …");
        let menu = if update { "" } else if o.startmenu { " --startmenu" } else { " --no-startmenu" };
        #[cfg(windows)]
        elevated(&format!("--elevated-copy {}{menu}", files::quoted(&dir)))?;
        // eine frühere Installation „für mich“ im selben Ordner: ihr Eintrag wäre jetzt doppelt
        #[cfg(windows)]
        drop_entry(HKEY_CURRENT_USER, &dir);
    } else {
        step(format!("App wird nach {} kopiert …", dir.display()));
        write_files(&dir).map_err(|f| f.text().to_string())?;
        #[cfg(windows)]
        write_uninstall_entry(HKEY_CURRENT_USER, &dir).map_err(|f| f.text().to_string())?;
    }
    let exe = dir.join(EXE);
    // Verknüpfungen: gewählte anlegen bzw. auf die neue App setzen, abgewählte entfernen. Klappt eine nicht, ist die App
    // trotzdem installiert – das ist ein Hinweis, kein Abbruch.
    if update {
        // beim Update nur vorhandene Verknüpfungen auf den (gleichen) Ort setzen
        for l in [menu_lnk(), desktop_lnk(), startup_lnk()] {
            if l.is_file() {
                let _ = shortcut(&l, &exe);
            }
        }
    } else {
        // „für alle“ liegt der Startmenü-Eintrag schon im gemeinsamen Startmenü
        for (on, l, what) in [(o.startmenu && !all, menu_lnk(), "Startmenü"), (o.desktop, desktop_lnk(), "Desktop-Symbol"), (o.autostart, startup_lnk(), "Autostart")] {
            if on {
                step(format!("{what} wird eingerichtet …"));
                if let Err(e) = shortcut(&l, &exe) {
                    step(format!("Hinweis: {e}"));
                }
            } else if l.is_file() {
                let _ = std::fs::remove_file(&l);
            }
        }
    }
    // alter Ort (z. B. aus build.bat) oder anderer bisheriger Ordner: alte App entfernen, Daten bleiben
    if let Some((old, _, all)) = before {
        if !all && writable(&old) {
            step("Alte Installation am bisherigen Ort wird entfernt …");
            match files::remove_program(&old, LOCK_WAIT) {
                #[cfg(windows)]
                Ok(()) => drop_entry(HKEY_CURRENT_USER, &old),
                #[cfg(not(windows))]
                Ok(()) => {}
                Err(f) => step(format!("Hinweis: {} {}", old.display(), f.text())),
            }
        } else {
            step(format!("Hinweis: Die Installation für alle Benutzer in {} bleibt bestehen und lässt sich über „Installierte Apps“ entfernen.", old.display()));
        }
    }
    step(format!("Fertig – Version {VERSION} ist installiert."));
    Ok(())
}

fn launch(dir: &Path) {
    if let Err(e) = std::process::Command::new(dir.join(EXE)).current_dir(dir).spawn() {
        log(&format!("Dashboard startet nicht: {e}"));
    }
}

/// Deinstallation (läuft aus einer Kopie im Temp-Ordner, damit der Programmordner ganz gelöscht werden kann).
/// Erst die Dateien, dann Eintrag und Verknüpfungen: Bricht es ab, bleibt das Dashboard auffindbar und entfernbar.
fn uninstall(dir: PathBuf, keep_data: bool) -> Result<(), String> {
    stop_dashboard(std::slice::from_ref(&dir));
    step("Programmdateien werden entfernt …");
    if for_all(&dir) {
        #[cfg(windows)]
        elevated(&format!("--elevated-remove {}", files::quoted(&dir)))?;
    } else {
        files::remove_program(&dir, LOCK_WAIT).map_err(|f| f.text().to_string())?;
    }
    #[cfg(windows)]
    drop_entry(HKEY_CURRENT_USER, &dir);
    // Verknüpfungen gehören zu einer zweiten Installation, wenn es noch eine gibt
    if existing().is_none() {
        step("Verknüpfungen werden entfernt …");
        for l in [menu_lnk(), desktop_lnk(), startup_lnk()] {
            let _ = std::fs::remove_file(l);
        }
        // Name und Symbol der Benachrichtigungen (legt das Dashboard an, notify.rs); im Probelauf nicht anfassen
        #[cfg(windows)]
        if std::env::var_os("DCD_SETUP_TEST").is_none() {
            win::reg_delete(HKEY_CURRENT_USER, r"Software\Classes\AppUserModelId\AIO.Cyber.Dashboard");
        }
    }
    if !keep_data {
        step("Einstellungen und Anmeldungen werden gelöscht …");
        files::remove_tree(&data_dir(), LOCK_WAIT)
            .map_err(|_| format!("Das Programm ist entfernt, aber ein Teil deiner Daten ist noch in Benutzung. Bitte den Ordner {} von Hand löschen.", data_dir().display()))?;
    }
    step("Das Dashboard wurde entfernt.");
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// Befehle für die Oberfläche
// ---------------------------------------------------------------------------------------------------------------
static MODE: Mutex<Option<Args>> = Mutex::new(None);

fn mode() -> Args {
    MODE.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

/// Animationen wie im Dashboard eingestellt (Darstellung → Animationen / Animationstempo)
fn motion() -> (bool, f64) {
    let v: Value = std::fs::read(data_dir().join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let u = &v["look"]["ui"];
    (u["motion"].as_bool().unwrap_or(true), u["speed"].as_f64().filter(|k| k.is_finite()).unwrap_or(1.0).clamp(0.25, 3.0))
}

#[tauri::command]
fn info() -> Value {
    let a = mode();
    let ex = existing();
    let win_ver = std::env::var("OS").unwrap_or_default();
    #[cfg(windows)]
    let (wv, admin) = (win::webview2(), win::is_admin());
    #[cfg(not(windows))]
    let (wv, admin): (Option<String>, bool) = (None, false);
    let fresh = ex.is_none();
    let (anim, speed) = motion();
    json!({
        "motion": anim, "speed": speed,
        "version": VERSION,
        "mode": if a.uninstall { "uninstall" } else if a.update { "update" } else { "install" },
        "dir": a.dir.as_ref().map(|d| d.to_string_lossy().into_owned()),
        "existing": ex.as_ref().map(|(d, v, all)| json!({"dir": d, "version": v, "all": all, "legacy": d == &legacy_dir()})),
        "userDir": user_dir(), "allDir": all_dir(),
        "webview2": wv, "admin": admin, "os": win_ver,
        "dataDir": data_dir(),
        "autostart": if fresh { true } else { startup_lnk().is_file() },
        "desktop": if fresh { true } else { desktop_lnk().is_file() },
        "startmenu": if fresh { true } else { menu_lnk().is_file() || common_menu_lnk().is_file() },
        "log": log_file(),
    })
}

#[tauri::command]
fn needs_admin(dir: String) -> Value {
    match target_dir(&dir) {
        Ok(d) => json!({"admin": for_all(&d), "error": null}),
        Err(e) => json!({"admin": false, "error": e}),
    }
}

#[tauri::command]
fn pick_folder(start: String) -> Option<String> {
    #[cfg(windows)]
    return win::pick_folder(&start);
    #[cfg(not(windows))]
    {
        let _ = start;
        None
    }
}

#[tauri::command]
fn start_install(opts: Opts) {
    let a = mode();
    work(move || {
        let dir = PathBuf::from(opts.dir.trim());
        let r = install(opts, a.update, a.wait);
        // Update gescheitert: Das Dashboard hat sich dafür geschlossen – die bisherige Version wieder starten
        if a.update && r.is_err() {
            launch(&dir);
        }
        r
    });
}

#[tauri::command]
fn start_uninstall(keep_data: bool) {
    let dir = mode().dir.or_else(|| existing().map(|e| e.0));
    work(move || match dir {
        Some(d) => uninstall(d, keep_data),
        None => Err("Keine Installation gefunden.".into()),
    });
}

#[tauri::command]
fn progress() -> Value {
    let p = PROGRESS.lock().unwrap_or_else(|e| e.into_inner());
    json!({"lines": p.lines, "done": p.done, "error": p.error})
}

#[tauri::command]
fn start_dashboard(dir: String) {
    launch(Path::new(&dir));
}

#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn show(window: tauri::Window) {
    let _ = window.show();
    let _ = window.set_focus();
}

// ---------------------------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------------------------
/// WebView2 fehlt (selten, z. B. ältere Windows-10-Installationen): vor der Oberfläche nachinstallieren
#[cfg(windows)]
fn ensure_webview2(silent: bool) -> bool {
    if win::webview2().is_some() {
        return true;
    }
    let tell = |t: &str| {
        log(t);
        if !silent {
            win::message(t, false);
        }
    };
    if !silent && !win::message("Für das Dashboard wird die Microsoft-Edge-WebView2-Runtime benötigt (kostenlos, von Microsoft).\n\nJetzt herunterladen und installieren?", true) {
        return false;
    }
    let tmp = std::env::temp_dir().join("MicrosoftEdgeWebview2Setup.exe");
    let ok = reqwest::blocking::Client::builder()
        .user_agent("Digital-Cyber-Dashboard-Setup")
        .timeout(Duration::from_secs(120))
        .build()
        .ok()
        .and_then(|c| c.get(WEBVIEW2_URL).send().ok())
        .filter(|r| r.status().is_success())
        .and_then(|r| r.bytes().ok())
        .is_some_and(|b| std::fs::write(&tmp, &b).is_ok());
    if !ok {
        tell("Die WebView2-Runtime konnte nicht heruntergeladen werden. Bitte die Internetverbindung prüfen und es erneut versuchen.");
        return false;
    }
    let _ = std::process::Command::new(&tmp).args(["/silent", "/install"]).status();
    let _ = std::fs::remove_file(&tmp);
    if win::webview2().is_none() {
        tell("Die WebView2-Runtime ließ sich nicht installieren.");
        return false;
    }
    true
}

/// ohne Fenster installieren bzw. entfernen -> Rückgabewert 0 = geklappt (Einzelheiten im Protokoll)
fn silent(a: Args, raw: &[String]) -> i32 {
    let has = |k: &str| raw.iter().any(|x| x == k);
    let ex = existing();
    let r = if a.uninstall {
        a.dir.or(ex.map(|e| e.0)).ok_or("Keine Installation gefunden.".to_string()).and_then(|d| uninstall(d, true))
    } else {
        let known = ex.is_some(); // auch am alten Ort im Datenordner
        let old = ex.map(|e| e.0).filter(|d| !same(d, &legacy_dir()));
        let dir = a.dir.clone().or(old.clone()).unwrap_or_else(user_dir);
        let was = !dashboard_pids(&[dir.clone(), legacy_dir()]).is_empty();
        let o = Opts {
            dir: dir.to_string_lossy().into_owned(),
            autostart: has("--autostart") || (known && startup_lnk().is_file()),
            desktop: has("--desktop") || (known && desktop_lnk().is_file()),
            startmenu: !has("--no-startmenu") && (!known || menu_lnk().is_file() || common_menu_lnk().is_file()),
        };
        let r = install(o, a.update, a.wait);
        // lief das Dashboard vorher, soll es danach wieder laufen
        if was || a.wait.is_some() {
            launch(&dir);
        }
        r
    };
    if let Err(e) = &r {
        log(&format!("FEHLER: {e}"));
    }
    r.is_err() as i32
}

/// interne Schritte mit Adminrechten (ohne Oberfläche); der Rückgabewert ist die Nummer aus `Fail`
fn elevated_step(raw: &[String]) -> Option<Result<(), Fail>> {
    if let Some(d) = arg_after(raw, "--elevated-copy") {
        let Ok(d) = target_dir(&d) else { return Some(Err(Fail::Dir)) };
        let r = write_files(&d);
        #[cfg(windows)]
        let r = r.and_then(|_| write_uninstall_entry(HKEY_LOCAL_MACHINE, &d));
        if r.is_ok() && (raw.iter().any(|x| x == "--startmenu") || common_menu_lnk().is_file()) {
            let _ = shortcut(&common_menu_lnk(), &d.join(EXE));
        }
        if raw.iter().any(|x| x == "--no-startmenu") {
            let _ = std::fs::remove_file(common_menu_lnk());
        }
        return Some(r);
    }
    let d = arg_after(raw, "--elevated-remove")?;
    let Ok(d) = clean_dir(&d) else { return Some(Err(Fail::Dir)) };
    let r = files::remove_program(&d, LOCK_WAIT);
    if r.is_ok() {
        let _ = std::fs::remove_file(common_menu_lnk());
        #[cfg(windows)]
        drop_entry(HKEY_LOCAL_MACHINE, &d);
    }
    Some(r)
}

fn main() {
    let raw: Vec<String> = std::env::args().collect();
    if let Some(r) = elevated_step(&raw) {
        std::process::exit(r.err().map_or(0, |f| f as i32));
    }
    let mut a = args();
    // Deinstallation aus dem Programmordner: Kopie im Temp-Ordner starten, damit der Ordner gelöscht werden kann.
    // Entfernt wird die Installation, neben der dieses Programm liegt – nicht irgendeine andere.
    if a.uninstall && a.dir.is_none() {
        let me = std::env::current_exe().unwrap_or_default();
        let own = me.parent().filter(|d| same(&me, &d.join(UNINST))).map(Path::to_path_buf);
        if let Some(dir) = &own {
            let tmp = std::env::temp_dir().join("DigitalCyberDashboard-Deinstallieren.exe");
            if std::fs::copy(&me, &tmp).is_ok() {
                let mut c = std::process::Command::new(&tmp);
                c.arg("--uninstall").arg("--dir").arg(dir);
                c.current_dir(std::env::temp_dir()); // sonst hielte die Kopie den Programmordner als Arbeitsordner fest
                if a.silent {
                    c.arg("--silent");
                }
                if c.spawn().is_ok() {
                    return;
                }
            }
        }
        a.dir = own.or_else(|| existing().map(|e| e.0));
    }
    log(&format!("Start: {}", if a.uninstall { "Deinstallation" } else if a.update { "Update" } else { "Installation" }));
    #[cfg(windows)]
    if !(a.uninstall && a.silent) && !ensure_webview2(a.silent) {
        if let Some(d) = a.dir.as_ref().filter(|_| a.update) {
            launch(d); // das Dashboard hat sich für das Update geschlossen
        }
        std::process::exit(1);
    }
    if a.silent {
        std::process::exit(silent(a, &raw));
    }
    *MODE.lock().unwrap_or_else(|e| e.into_inner()) = Some(a);
    tauri::Builder::default()
        .setup(|app| {
            // Sicherheitsnetz: zeigt sich das Fenster nicht über die Seite (z. B. Skriptfehler), nach 4 s trotzdem zeigen
            let h = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(4));
                if let Some(w) = tauri::Manager::get_webview_window(&h, "main") {
                    if !w.is_visible().unwrap_or(true) {
                        let _ = w.show();
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|_, e| {
            // mitten in der Arbeit nicht schließen (X, Alt+F4): sonst bliebe eine halbe Installation zurück
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                if WORKING.load(Ordering::SeqCst) {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![info, needs_admin, pick_folder, start_install, start_uninstall, progress, start_dashboard, quit, show])
        .run(tauri::generate_context!())
        .expect("Installationsprogramm konnte nicht starten");
}
