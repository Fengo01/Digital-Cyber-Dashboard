//! Updates von GitHub: neueste Veröffentlichung (Release) suchen, das Installationsprogramm laden, prüfen
//! (Größe, SHA-256 aus der GitHub-Angabe, Programmkopf) und im Update-Modus starten. Es wartet, bis das Dashboard
//! zu ist, ersetzt nur die Programmdatei und startet es neu – Einstellungen und Anmeldungen bleiben unberührt.
//!
//! GET  /api/update/check   -> {current, latest, newer, notes, url, asset, size}
//! POST /api/update/install -> lädt im Hintergrund; Stand über GET /api/update/state {phase, pct, error}
use crate::server::{Req, Resp};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::sync::Mutex;
use std::time::Duration;

pub const REPO: &str = "Fengo01/Digital-Cyber-Dashboard";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// so heißt das Installationsprogramm unter den Dateien einer Veröffentlichung
const ASSET_SUFFIX: &str = "setup.exe";
const MAX_SIZE: u64 = 150 * 1024 * 1024;

#[derive(Clone)]
struct Release {
    version: String,
    notes: String,
    page: String,
    asset_url: String,
    asset_name: String,
    size: u64,
    sha256: Option<String>,
}

static LAST: Mutex<Option<Release>> = Mutex::new(None);
static STATE: Mutex<(String, u32, Option<String>)> = Mutex::new((String::new(), 0, None));

fn set_state(phase: &str, pct: u32, error: Option<String>) {
    *STATE.lock().unwrap_or_else(|e| e.into_inner()) = (phase.into(), pct, error);
}

/// "v1.2.3" / "1.2" -> [1,2,3]
fn parse(v: &str) -> Vec<u64> {
    v.trim().trim_start_matches(['v', 'V']).split(['.', '-', '+']).take(3).map(|p| p.parse().unwrap_or(0)).collect()
}

pub fn newer(latest: &str, current: &str) -> bool {
    let (mut a, mut b) = (parse(latest), parse(current));
    a.resize(3, 0);
    b.resize(3, 0);
    a > b
}

fn api_client() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .user_agent(concat!("Digital-Cyber-Dashboard/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(20))
        .build()
        .unwrap_or_else(|_| crate::util::HTTP.clone())
}

fn latest() -> Result<Release, String> {
    let mut url = format!("https://api.github.com/repos/{REPO}/releases/latest");
    // nur in einer Testinstanz: Antwort von einem eigenen Server (zum Ausprobieren der Anzeige)
    if let (Some(_), Some(u)) = (std::env::var_os("AIO_INSTANCE"), std::env::var("AIO_UPDATE_API").ok()) {
        url = u;
    }
    let r = api_client()
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|_| {
            crate::net::hint();
            "GitHub ist nicht erreichbar – bitte die Internetverbindung prüfen.".to_string()
        })?;
    match r.status().as_u16() {
        200 => {}
        404 => return Err("Auf GitHub ist keine Version zu finden (noch keine veröffentlicht oder das Repository ist privat).".into()),
        403 | 429 => return Err("GitHub hat zu viele Anfragen gezählt – bitte später noch einmal versuchen.".into()),
        s => return Err(format!("GitHub antwortet mit Fehler {s}.")),
    }
    let v: Value = r.json().map_err(|_| "Antwort von GitHub nicht lesbar.".to_string())?;
    let tag = v["tag_name"].as_str().unwrap_or_default().to_string();
    let asset = v["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["name"].as_str().is_some_and(|n| n.to_lowercase().ends_with(ASSET_SUFFIX)))
        .ok_or("Die neueste Version enthält kein Installationsprogramm.")?;
    let asset_url = asset["browser_download_url"].as_str().unwrap_or_default().to_string();
    if !asset_url.starts_with(&format!("https://github.com/{REPO}/releases/download/")) {
        return Err("Unerwartete Download-Adresse – Update abgebrochen.".into());
    }
    Ok(Release {
        version: tag.trim_start_matches(['v', 'V']).to_string(),
        notes: v["body"].as_str().unwrap_or_default().chars().take(4000).collect(),
        page: v["html_url"].as_str().unwrap_or_default().to_string(),
        asset_url,
        asset_name: asset["name"].as_str().unwrap_or_default().to_string(),
        size: asset["size"].as_u64().unwrap_or(0),
        sha256: asset["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).map(str::to_lowercase),
    })
}

fn check() -> Value {
    match latest() {
        Ok(r) => {
            let out = json!({
                "ok": true, "current": VERSION, "latest": r.version, "newer": newer(&r.version, VERSION),
                "notes": r.notes, "url": r.page, "asset": r.asset_name, "size": r.size,
            });
            *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(r);
            out
        }
        Err(e) => json!({"ok": false, "current": VERSION, "error": e}),
    }
}

/// Installationsprogramm laden und prüfen -> Pfad
fn download(r: &Release) -> Result<std::path::PathBuf, String> {
    if r.size == 0 || r.size > MAX_SIZE {
        return Err("Das Installationsprogramm hat eine unerwartete Größe.".into());
    }
    let dir = std::env::temp_dir().join("DigitalCyberDashboard-Update");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Temp-Ordner: {e}"))?;
    let path = dir.join(format!("Digital-Cyber-Dashboard-{}-Setup.exe", r.version.replace(|c: char| !c.is_ascii_alphanumeric() && c != '.', "")));
    let mut resp = api_client()
        .get(&r.asset_url)
        .timeout(Duration::from_secs(600))
        .send()
        .ok()
        .filter(|x| x.status().is_success())
        .ok_or("Download fehlgeschlagen.")?;
    let mut f = std::fs::File::create(&path).map_err(|e| format!("Datei: {e}"))?;
    let mut hash = Sha256::new();
    let (mut got, mut buf) = (0u64, vec![0u8; 64 * 1024]);
    loop {
        let n = resp.read(&mut buf).map_err(|_| "Download abgebrochen.".to_string())?;
        if n == 0 {
            break;
        }
        got += n as u64;
        if got > MAX_SIZE {
            return Err("Download größer als erwartet – abgebrochen.".into());
        }
        if got == n as u64 && !buf[..n].starts_with(b"MZ") {
            return Err("Download ist kein Programm.".into());
        }
        hash.update(&buf[..n]);
        f.write_all(&buf[..n]).map_err(|e| format!("Schreiben: {e}"))?;
        set_state("download", ((got * 100) / r.size.max(1)).min(100) as u32, None);
    }
    drop(f);
    if got != r.size {
        return Err("Download unvollständig.".into());
    }
    let mut head = [0u8; 2];
    std::fs::File::open(&path).and_then(|mut f| f.read_exact(&mut head)).map_err(|_| "Download nicht lesbar.".to_string())?;
    if &head != b"MZ" {
        return Err("Download ist kein Programm.".into());
    }
    if let Some(want) = &r.sha256 {
        let have: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if &have != want {
            let _ = std::fs::remove_file(&path);
            return Err("Prüfsumme stimmt nicht – Update verworfen.".into());
        }
    }
    Ok(path)
}

fn install() -> Result<(), String> {
    if std::env::var_os("AIO_INSTANCE").is_some() {
        return Err("In einer Testinstanz werden keine Updates installiert.".into());
    }
    let r = LAST.lock().unwrap_or_else(|e| e.into_inner()).clone().ok_or("Bitte zuerst nach Updates suchen.")?;
    if !newer(&r.version, VERSION) {
        return Err("Es gibt keine neuere Version.".into());
    }
    set_state("download", 0, None);
    let setup = download(&r)?;
    let dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())).ok_or("Programmordner unbekannt.")?;
    set_state("install", 100, None);
    crate::log_info!("Update auf {} wird installiert ({})", r.version, setup.display());
    std::process::Command::new(&setup)
        .args(["--update", "--dir", &dir.to_string_lossy(), "--wait", &std::process::id().to_string()])
        .spawn()
        .map_err(|e| format!("Installationsprogramm startet nicht: {e}"))?;
    // Dashboard normal schließen (gibt eingebettete Apps frei); das Installationsprogramm startet es danach neu
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(800));
        if let Some(w) = tauri::Manager::get_window(crate::webapps::app(), "main") {
            let _ = w.close();
        }
    });
    Ok(())
}

/// Deinstallationsprogramm neben der Programmdatei (legt das Installationsprogramm an)
fn uninstaller() -> Option<std::path::PathBuf> {
    let p = std::env::current_exe().ok()?.parent()?.join("Deinstallieren.exe");
    p.is_file().then_some(p)
}

/// öffnet den Deinstallations-Assistenten; der beendet das Dashboard selbst, sobald man „Entfernen“ wählt
fn uninstall() -> Result<(), String> {
    if std::env::var_os("AIO_INSTANCE").is_some() {
        return Err("In einer Testinstanz wird nichts deinstalliert.".into());
    }
    let p = uninstaller().ok_or("Diese Kopie wurde nicht mit dem Installationsprogramm installiert – es gibt kein Deinstallationsprogramm.")?;
    crate::log_info!("Deinstallation gestartet ({})", p.display());
    std::process::Command::new(&p).arg("--uninstall").spawn().map(|_| ()).map_err(|e| format!("Deinstallationsprogramm startet nicht: {e}"))
}

pub fn route(r: &Req, ps: &[&str]) -> Resp {
    match (r.method.as_str(), ps) {
        ("GET", ["check"]) => Resp::ok(check()),
        ("GET", ["state"]) => {
            let s = STATE.lock().unwrap_or_else(|e| e.into_inner()).clone();
            Resp::ok(json!({"phase": s.0, "pct": s.1, "error": s.2, "current": VERSION, "uninstall": uninstaller().is_some()}))
        }
        ("POST", ["uninstall"]) => Resp::ok(match uninstall() {
            Ok(()) => json!({"ok": true}),
            Err(e) => json!({"ok": false, "error": e}),
        }),
        ("POST", ["install"]) => {
            let busy = matches!(STATE.lock().unwrap_or_else(|e| e.into_inner()).0.as_str(), "download" | "install");
            if !busy {
                set_state("download", 0, None);
                std::thread::spawn(|| {
                    if let Err(e) = install() {
                        crate::config::log("WARNING", "update::install", &e);
                        set_state("error", 0, Some(e));
                    }
                });
            }
            Resp::ok(json!({"ok": true}))
        }
        _ => Resp::json(404, json!({"error": "unbekannt"})),
    }
}

#[cfg(test)]
mod tests {
    use super::newer;
    #[test]
    fn versions() {
        assert!(newer("v1.0.1", "1.0.0"));
        assert!(newer("2.0", "1.9.9"));
        assert!(!newer("v1.0.0", "1.0.0"));
        assert!(!newer("0.9.0", "1.0.0"));
    }
}
