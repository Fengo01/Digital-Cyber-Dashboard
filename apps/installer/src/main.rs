//! Installationsprogramm des Digital Cyber Dashboards.
//! Führt durch Voraussetzungen (WebView2), Speicherort (für mich / für alle mit Adminrechten / eigener Ordner) und
//! Optionen (Autostart, Desktop-Symbol, Startmenü) und legt die mitgebrachte App ab. Die Daten des Dashboards
//! (%LOCALAPPDATA%\AIODashboard: Einstellungen, Anmeldungen) werden dabei nie angefasst.
//!
//! Aufrufe:  (ohne)                          Assistent
//!           --update --dir <ordner> --wait <pid>   Update aus dem Dashboard: wartet, ersetzt die App, startet sie neu
//!           --uninstall [--dir <ordner>]    Deinstallation (Daten behalten wählbar)
//!           --elevated-copy <ordner>        intern (mit Adminrechten): Dateien + Eintrag für alle Benutzer
//!           --elevated-remove <ordner>      intern (mit Adminrechten): Dateien + Eintrag entfernen
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const NAME: &str = "Digital Cyber Dashboard";
const EXE: &str = "Digital Cyber Dashboard.exe";
const UNINST: &str = "Deinstallieren.exe";
const LICENSES: &str = "Lizenzen.txt";
/// Eintrag unter „Installierte Apps“ (Probelauf mit DCD_SETUP_TEST: eigener Schlüssel)
fn uninst_key() -> &'static str {
    if std::env::var_os("DCD_SETUP_TEST").is_some() {
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\DigitalCyberDashboardTest"
    } else {
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\DigitalCyberDashboard"
    }
}
const VERSION: &str = env!("CARGO_PKG_VERSION");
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

fn step(s: impl Into<String>) {
    PROGRESS.lock().unwrap_or_else(|e| e.into_inner()).lines.push(s.into());
}

fn finish(r: Result<(), String>) {
    let mut p = PROGRESS.lock().unwrap_or_else(|e| e.into_inner());
    p.done = true;
    p.error = r.err();
}

// ---------------------------------------------------------------------------------------------------------------
// Aufrufparameter
// ---------------------------------------------------------------------------------------------------------------
#[derive(Clone, Default)]
struct Args {
    update: bool,
    uninstall: bool,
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
    use windows::Win32::Foundation::{CloseHandle, HWND};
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
            WaitForSingleObject(info.hProcess, 120_000);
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
fn stop_dashboard(dirs: &[PathBuf]) {
    let pids = dashboard_pids(dirs);
    if pids.is_empty() {
        return;
    }
    step("Laufendes Dashboard wird geschlossen …");
    let kill = |hard: bool, pids: &[u32]| {
        let mut c = hidden(&system32("taskkill.exe"));
        if hard {
            c.args(["/f", "/t"]);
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

/// Ordner sinnvoll? (absolut, nicht Laufwerkswurzel, nicht im Windows-Ordner, nicht der Datenordner selbst)
fn check_dir(dir: &Path) -> Result<(), String> {
    let low = dir.to_string_lossy().to_lowercase();
    let win = env_dir("SystemRoot").to_string_lossy().to_lowercase();
    if !dir.is_absolute() || dir.components().count() < 2 {
        return Err("Bitte einen vollständigen Ordner angeben (nicht nur ein Laufwerk).".into());
    }
    if !win.is_empty() && low.starts_with(&win) {
        return Err("Der Windows-Ordner ist als Speicherort nicht erlaubt.".into());
    }
    if dir == data_dir() {
        return Err("Das ist der Datenordner des Dashboards – bitte einen anderen Ordner wählen.".into());
    }
    Ok(())
}

/// App + Deinstallationsprogramm in den Ordner schreiben (alte Datei erst ersetzen, wenn die neue vollständig ist)
fn write_files(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Ordner nicht anlegbar: {e}"))?;
    let mut exe = Vec::new();
    flate2::read::GzDecoder::new(PAYLOAD).read_to_end(&mut exe).map_err(|e| format!("Programmdaten beschädigt: {e}"))?;
    let target = dir.join(EXE);
    let tmp = dir.join(format!("{EXE}.neu"));
    std::fs::write(&tmp, &exe).map_err(|e| format!("Schreiben fehlgeschlagen: {e}"))?;
    let t = Instant::now();
    loop {
        let _ = std::fs::remove_file(&target);
        match std::fs::rename(&tmp, &target) {
            Ok(_) => break,
            Err(e) if t.elapsed() > Duration::from_secs(15) => {
                let _ = std::fs::remove_file(&tmp);
                return Err(format!("Die alte App ist noch gesperrt ({e}). Bitte das Dashboard schließen und erneut versuchen."));
            }
            Err(_) => std::thread::sleep(Duration::from_millis(500)),
        }
    }
    // Lizenztexte; fehlen sie, läuft das Programm trotzdem
    let mut text = Vec::new();
    if flate2::read::GzDecoder::new(LICENSES_GZ).read_to_end(&mut text).is_ok() {
        let _ = std::fs::write(dir.join(LICENSES), text);
    }
    // dieses Programm als Deinstallations- und Update-Helfer daneben legen
    if let Ok(me) = std::env::current_exe() {
        if me != dir.join(UNINST) {
            let _ = std::fs::copy(me, dir.join(UNINST));
        }
    }
    Ok(())
}

/// Eintrag unter „Installierte Apps“ (für mich: HKCU, für alle: HKLM)
#[cfg(windows)]
fn write_uninstall_entry(root: windows::Win32::System::Registry::HKEY, dir: &Path) {
    let exe = dir.join(EXE).to_string_lossy().into_owned();
    let un = dir.join(UNINST).to_string_lossy().into_owned();
    let size_kb = std::fs::metadata(dir.join(EXE)).map(|m| (m.len() / 1024) as u32).unwrap_or(0);
    win::reg_set(root, uninst_key(), "DisplayName", NAME);
    win::reg_set(root, uninst_key(), "DisplayVersion", VERSION);
    win::reg_set(root, uninst_key(), "Publisher", NAME);
    win::reg_set(root, uninst_key(), "InstallLocation", &dir.to_string_lossy());
    win::reg_set(root, uninst_key(), "DisplayIcon", &format!("{exe},0"));
    win::reg_set(root, uninst_key(), "UninstallString", &format!("\"{un}\" --uninstall"));
    win::reg_set(root, uninst_key(), "URLInfoAbout", "https://github.com/Fengo01/Digital-Cyber-Dashboard");
    win::reg_set_dword(root, uninst_key(), "NoModify", 1);
    win::reg_set_dword(root, uninst_key(), "NoRepair", 1);
    win::reg_set_dword(root, uninst_key(), "EstimatedSize", size_kb);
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
    let dir = PathBuf::from(o.dir.trim());
    check_dir(&dir)?;
    let before = existing();
    if let Some(pid) = wait {
        step("Warte, bis das Dashboard geschlossen ist …");
        #[cfg(windows)]
        win::wait_pid(pid, 30_000);
    }
    let mut dirs = vec![dir.clone(), legacy_dir()];
    dirs.extend(before.as_ref().map(|b| b.0.clone()));
    stop_dashboard(&dirs);
    let admin = !writable(&dir);
    if admin {
        step("Dateien werden mit Administratorrechten abgelegt …");
        #[cfg(windows)]
        match win::run_elevated(&format!("--elevated-copy \"{}\"", dir.display()))? {
            0 => {}
            c => return Err(format!("Ablegen mit Administratorrechten fehlgeschlagen (Code {c}).")),
        }
    } else {
        step(format!("App wird nach {} kopiert …", dir.display()));
        write_files(&dir)?;
        #[cfg(windows)]
        write_uninstall_entry(HKEY_CURRENT_USER, &dir);
    }
    let exe = dir.join(EXE);
    // Verknüpfungen: gewählte anlegen bzw. auf die neue App setzen, abgewählte entfernen
    if update {
        // beim Update nur vorhandene Verknüpfungen auf den (gleichen) Ort setzen
        for l in [menu_lnk(), desktop_lnk(), startup_lnk()] {
            if l.is_file() {
                let _ = shortcut(&l, &exe);
            }
        }
    } else {
        for (on, l, what) in [(o.startmenu, menu_lnk(), "Startmenü"), (o.desktop, desktop_lnk(), "Desktop-Symbol"), (o.autostart, startup_lnk(), "Autostart")] {
            if on {
                step(format!("{what} wird eingerichtet …"));
                shortcut(&l, &exe)?;
            } else if l.is_file() {
                let _ = std::fs::remove_file(&l);
            }
        }
    }
    // alter Ort (z. B. aus build.bat) oder anderer bisheriger Ordner: alte App entfernen, Daten bleiben
    if let Some((old, _, all)) = before.filter(|(d, ..)| d != &dir) {
        if old == legacy_dir() || (!all && writable(&old)) {
            step("Alte Installation am bisherigen Ort wird entfernt …");
            let _ = std::fs::remove_file(old.join(EXE));
            let _ = std::fs::remove_file(old.join(UNINST));
            let _ = std::fs::remove_file(old.join(LICENSES));
            let _ = std::fs::remove_dir(&old); // nur wenn leer
        }
    }
    step(format!("Fertig – Version {VERSION} ist installiert."));
    Ok(())
}

fn launch(dir: &Path) {
    let _ = std::process::Command::new(dir.join(EXE)).current_dir(dir).spawn();
}

/// Deinstallation (läuft aus einer Kopie im Temp-Ordner, damit der Programmordner ganz gelöscht werden kann)
fn uninstall(dir: PathBuf, keep_data: bool) -> Result<(), String> {
    stop_dashboard(std::slice::from_ref(&dir));
    let all = existing().is_some_and(|(_, _, all)| all) || !writable(&dir);
    step("Verknüpfungen werden entfernt …");
    for l in [menu_lnk(), desktop_lnk(), startup_lnk()] {
        let _ = std::fs::remove_file(l);
    }
    step("Programmdateien werden entfernt …");
    if all {
        #[cfg(windows)]
        match win::run_elevated(&format!("--elevated-remove \"{}\"", dir.display()))? {
            0 => {}
            c => return Err(format!("Entfernen mit Administratorrechten fehlgeschlagen (Code {c}).")),
        }
    } else {
        remove_program(&dir);
        #[cfg(windows)]
        win::reg_delete(HKEY_CURRENT_USER, uninst_key());
    }
    if !keep_data {
        step("Einstellungen und Anmeldungen werden gelöscht …");
        let _ = std::fs::remove_dir_all(data_dir());
    }
    step("Das Dashboard wurde entfernt.");
    Ok(())
}

/// nur unsere Dateien und dann den Ordner (falls leer) löschen – nie fremde Dateien
fn remove_program(dir: &Path) {
    for f in [EXE, UNINST, LICENSES] {
        let _ = std::fs::remove_file(dir.join(f));
    }
    let _ = std::fs::remove_file(dir.join(format!("{EXE}.neu")));
    let _ = std::fs::remove_dir(dir);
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
        "startmenu": if fresh { true } else { menu_lnk().is_file() },
    })
}

#[tauri::command]
fn needs_admin(dir: String) -> Value {
    let d = PathBuf::from(dir.trim());
    json!({"admin": !writable(&d), "error": check_dir(&d).err()})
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
    *PROGRESS.lock().unwrap_or_else(|e| e.into_inner()) = Progress::default();
    let a = mode();
    std::thread::spawn(move || finish(install(opts, a.update, a.wait)));
}

#[tauri::command]
fn start_uninstall(keep_data: bool) {
    *PROGRESS.lock().unwrap_or_else(|e| e.into_inner()) = Progress::default();
    let dir = mode().dir.or_else(|| existing().map(|e| e.0));
    std::thread::spawn(move || {
        finish(match dir {
            Some(d) => uninstall(d, keep_data),
            None => Err("Keine Installation gefunden.".into()),
        })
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
fn ensure_webview2() -> bool {
    if win::webview2().is_some() {
        return true;
    }
    if !win::message("Für das Dashboard wird die Microsoft-Edge-WebView2-Runtime benötigt (kostenlos, von Microsoft).\n\nJetzt herunterladen und installieren?", true) {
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
        win::message("Die WebView2-Runtime konnte nicht heruntergeladen werden. Bitte die Internetverbindung prüfen und es erneut versuchen.", false);
        return false;
    }
    let _ = std::process::Command::new(&tmp).args(["/silent", "/install"]).status();
    let _ = std::fs::remove_file(&tmp);
    if win::webview2().is_none() {
        win::message("Die WebView2-Runtime ließ sich nicht installieren.", false);
        return false;
    }
    true
}

fn main() {
    let raw: Vec<String> = std::env::args().collect();
    // interne Schritte mit Adminrechten (ohne Oberfläche)
    if let Some(d) = arg_after(&raw, "--elevated-copy").map(PathBuf::from) {
        let r = check_dir(&d).and_then(|_| write_files(&d));
        #[cfg(windows)]
        if r.is_ok() {
            write_uninstall_entry(HKEY_LOCAL_MACHINE, &d);
        }
        std::process::exit(if r.is_ok() { 0 } else { 2 });
    }
    if let Some(d) = arg_after(&raw, "--elevated-remove").map(PathBuf::from) {
        if check_dir(&d).is_err() {
            std::process::exit(2);
        }
        remove_program(&d);
        #[cfg(windows)]
        win::reg_delete(HKEY_LOCAL_MACHINE, uninst_key());
        std::process::exit(0);
    }
    let mut a = args();
    // Deinstallation aus dem Programmordner: Kopie im Temp-Ordner starten, damit der Ordner gelöscht werden kann
    if a.uninstall {
        if let (Ok(me), Some((dir, ..))) = (std::env::current_exe(), existing()) {
            if me.parent() == Some(dir.as_path()) {
                let tmp = std::env::temp_dir().join("DigitalCyberDashboard-Deinstallieren.exe");
                if std::fs::copy(&me, &tmp).is_ok() {
                    let _ = std::process::Command::new(&tmp).args(["--uninstall", "--dir", &dir.to_string_lossy()]).spawn();
                    return;
                }
            }
            a.dir.get_or_insert(dir);
        }
    }
    #[cfg(windows)]
    if !ensure_webview2() {
        return;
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
        .invoke_handler(tauri::generate_handler![info, needs_admin, pick_folder, start_install, start_uninstall, progress, start_dashboard, quit, show])
        .run(tauri::generate_context!())
        .expect("Installationsprogramm konnte nicht starten");
}
