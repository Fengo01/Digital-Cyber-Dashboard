//! Die Web-Apps (Claude, Gemini, To Do, ...) als WebView2-Ansichten im selben Prozess:
//! angedockt im Hauptfenster (dock.rs) oder als eigene kleine Fenster (Erweiterungen, Chrome Web Store).
//!
//! Website-Daten (Cookies, Logins) liegen pro Anmelde-Profil in %LOCALAPPDATA%\AIODashboard\web\<profil>
//! (dieselben Ordner wie bei aio-web.exe - Anmeldungen bleiben erhalten). Apps mit demselben Profil teilen
//! Anmeldung und WebView2-Grundprozesse.
use crate::config;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Theme, WebviewUrl, Wry};

pub static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn app() -> &'static AppHandle {
    APP.get().expect("App laeuft")
}

static N: AtomicU64 = AtomicU64::new(0);

/// Fortlaufende Nummer fuer eindeutige Bezeichnungen (eine alte Ansicht darf sich noch schliessen)
pub fn next_n() -> u64 {
    N.fetch_add(1, Ordering::Relaxed) + 1
}

/// `--compact`: Microsoft To Do ohne die Office-Kopfleiste (App-Startfeld, Titel, Suche, Einstellungen, Konto).
const TODO_COMPACT_JS: &str = r#"
(() => {
  if (location.hostname !== 'to-do.live.com') return;
  const css = '#O365ShellHeader{display:none!important}';
  // Laeuft beim Anlegen des Dokuments - da gibt es noch kein <head>. Ein "adoptiertes" Stylesheet geht trotzdem.
  try {
    const sh = new CSSStyleSheet();
    sh.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sh];
  } catch (e) {
    document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style');
      s.textContent = css;
      document.head.appendChild(s);
    });
  }
})();
"#;

/// Knopf "Im Dashboard installieren" auf Seiten des Chrome Web Store (Seite ist eine SPA -> Adresse beobachten).
const STORE_JS: &str = r#"
(() => {
  if (location.hostname !== 'chromewebstore.google.com' || window.__aio) return;
  window.__aio = true;
  let btn = null, busy = false;
  const make = () => {
    btn = document.createElement('button');
    btn.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:2147483647;padding:14px 22px;border-radius:24px;border:0;' +
      'background:#00a8cc;color:#fff;font:600 15px Segoe UI,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.35);cursor:pointer';
    btn.onclick = () => {
      const m = location.pathname.match(/\/detail\/(?:[^/]+\/)?([a-p]{32})/);
      if (!m || busy) return;
      busy = true; btn.textContent = 'Wird installiert …';
      location.href = 'https://aio-install.invalid/' + m[1];
    };
    document.documentElement.appendChild(btn);
  };
  window.__aioDone = (ok, msg) => { busy = false; if (btn) { btn.textContent = (ok ? '✓ ' : '✕ ') + msg; btn.style.background = ok ? '#16a34a' : '#b91c1c'; } };
  setInterval(() => {
    const on = /\/detail\/(?:[^/]+\/)?[a-p]{32}/.test(location.pathname);
    if (on && !btn) make();
    if (btn) { btn.style.display = on ? '' : 'none'; if (!busy && on) { btn.textContent = 'Im Dashboard installieren'; btn.style.background = '#00a8cc'; } }
  }, 500);
})();
"#;

static PROFILE_CHARS: LazyLock<regex::Regex> = LazyLock::new(|| crate::util::re("[^A-Za-z0-9_-]"));

/// Ordnername aus einem Profilnamen ableiten (nur fuer neue Profile und alte Einstellungen ohne Profil-Liste)
pub fn sanitize_dir(p: &str) -> String {
    let s: String = PROFILE_CHARS.replace_all(p, "_").chars().take(40).collect();
    if s.is_empty() { "Default".into() } else { s }
}

/// Profilname -> Datenordner laut Profil-Liste (settings.json "profiles"). Der Ordner bleibt beim Umbenennen
/// gleich, damit die Anmeldungen erhalten bleiben.
static DIRS: std::sync::RwLock<Vec<(String, String)>> = std::sync::RwLock::new(Vec::new());

pub fn set_profile_dirs(list: &[serde_json::Value]) {
    let v = list.iter().filter_map(|p| Some((p["name"].as_str()?.to_string(), p["dir"].as_str()?.to_string()))).collect();
    *DIRS.write().unwrap_or_else(|e| e.into_inner()) = v;
}

pub fn profile_dir_name(p: &str) -> String {
    if p.is_empty() {
        return "Default".into();
    }
    let dirs = DIRS.read().unwrap_or_else(|e| e.into_inner());
    dirs.iter().find(|(n, _)| n.eq_ignore_ascii_case(p)).map(|(_, d)| d.clone()).unwrap_or_else(|| sanitize_dir(p))
}

/// Anzeigename eines Datenordners
pub fn profile_label(dir: &str) -> String {
    if dir == "Default" {
        return crate::lang::tx("programm.standardProfil").into();
    }
    let dirs = DIRS.read().unwrap_or_else(|e| e.into_inner());
    dirs.iter().find(|(_, d)| d == dir).map(|(n, _)| n.clone()).unwrap_or_else(|| dir.replace('_', " "))
}

/// Datenordner-Name der Web-App: das Anmelde-Profil der App, sonst "Default"
pub fn web_profile(key: &str) -> String {
    profile_dir_name(config::reg().profiles.get(key).map(String::as_str).unwrap_or(""))
}

/// Eigene Anmelde-Profile (ohne "Standard"): die Profil-Liste aus den Einstellungen
pub fn web_profiles() -> Vec<String> {
    crate::settings::profile_list().iter().filter_map(|p| p["name"].as_str().map(String::from)).collect()
}

/// Vor der Profil-Liste (aeltere Einstellungen): vorhandene Datenordner und Profile, die Apps schon nutzen
pub fn discovered_profiles() -> Vec<String> {
    let mut names: Vec<(String, String)> = Vec::new();
    let reg = config::reg();
    let mut profs: Vec<&String> = reg.profiles.values().collect();
    profs.sort();
    for p in profs {
        let d = profile_dir_name(p);
        if !p.is_empty() && d != "Default" && !names.iter().any(|n| n.0 == d) {
            names.push((d, p.clone()));
        }
    }
    let ok = crate::util::full("[A-Za-z0-9_-]{1,40}");
    if let Ok(rd) = std::fs::read_dir(config::DATA_DIR.join("web")) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if e.path().is_dir() && n != "Default" && ok.is_match(&n) && !names.iter().any(|x| x.0 == n) {
                names.push((n.clone(), n.replace('_', " ")));
            }
        }
    }
    let mut v: Vec<String> = names.into_iter().map(|x| x.1).collect();
    v.sort_by_key(|s| s.to_lowercase());
    v
}

fn data_dir(profile: &str) -> PathBuf {
    config::DATA_DIR.join("web").join(profile)
}

/// Profile (Datenordner + Stand der Erweiterungen), in denen die Erweiterungen schon installiert wurden.
static EXT_DONE: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn ext_signature(dir: &std::path::Path) -> String {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .map(|r| {
            r.flatten()
                .map(|e| {
                    let s = e.metadata().and_then(|m| m.modified()).ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
                    format!("{}:{s}", e.file_name().to_string_lossy())
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v.join(",")
}

/// Was eine App-Ansicht braucht
pub struct Opts {
    pub url: tauri::Url,
    pub profile: String,
    pub compact: bool,
    pub store: bool,
}

/// Erzeugte Ansicht: Builder, Ziel fuer den Nachhelfer (falls sie leer startet), Flags
pub struct Built {
    pub builder: WebviewBuilder<Wry>,
    pub target: Option<tauri::Url>,
    pub started: Arc<AtomicBool>,
    pub loaded: Arc<AtomicBool>,
}

pub fn web_url(raw: &str) -> Option<tauri::Url> {
    raw.parse::<tauri::Url>().ok().filter(|u| matches!(u.scheme(), "https" | "http" | "chrome-extension"))
}

/// Ansicht einer Web-App bauen (wie aio-web.exe: Profilordner, Erweiterungen, Popups, Store-Knopf)
pub fn build(label: &str, o: Opts) -> Built {
    // Erweiterungen nur EINMAL pro Profil installieren: wry ruft sonst fuer jede neue Ansicht AddBrowserExtension
    // auf, und das brach laufende Seitenaufrufe anderer Ansichten ab (Laden dauerte 15-30 s). Die erste Ansicht
    // eines Profils startet leer (sonst laufen die Inhaltsskripte auf der ersten Seite nicht).
    let dir = crate::extensions::ext_dir();
    let has_ext = std::fs::read_dir(&dir).map(|mut r| r.next().is_some()).unwrap_or(false);
    let ext = if has_ext { {
            let key = format!("{:?}|{}", data_dir(&o.profile), ext_signature(&dir));
            let mut done = EXT_DONE.lock().unwrap_or_else(|e| e.into_inner());
            if done.contains(&key) {
                false
            } else {
                done.push(key);
                true
            }
        } } else { false };
    let first: tauri::Url = if ext && o.url.scheme() != "chrome-extension" { "about:blank".parse().expect("about:blank") } else { o.url.clone() };
    let started = Arc::new(AtomicBool::new(false));
    let loaded = Arc::new(AtomicBool::new(false));
    let ld = loaded.clone();
    let st = started.clone();
    let store = o.store;
    let lbl = label.to_string();
    // Installationsbitte nur annehmen, solange im Store-Fenster wirklich der Chrome Web Store geladen ist
    // (das Fenster darf auf andere Seiten weitergehen – die dürfen keine Erweiterung installieren lassen)
    let on_store = Arc::new(AtomicBool::new(false));
    let os = on_store.clone();
    let mut b = WebviewBuilder::new(label, WebviewUrl::External(first.clone()))
        .data_directory(data_dir(&o.profile))
        .disable_drag_drop_handler()
        .on_page_load(move |_wv, p| {
            if store && p.event() == PageLoadEvent::Started {
                os.store(p.url().scheme() == "https" && p.url().host_str() == Some("chromewebstore.google.com"), Ordering::Relaxed);
            }
            // Seite fertig geladen (nicht die leere Startseite) -> Dashboard: Ladeanzeige kann weg
            if p.event() == PageLoadEvent::Finished && p.url().scheme() != "about" {
                ld.store(true, Ordering::Relaxed);
            }
        })
        .on_new_window(|url, features| {
            // Anmeldefenster kommen mit Groessenangabe -> als Popup zulassen (gleiche Anmeldung)
            if url.scheme() == "about" || features.size().is_some() {
                NewWindowResponse::Allow
            } else {
                crate::util::open_external(url.as_str());
                NewWindowResponse::Deny
            }
        })
        .on_navigation(move |url| {
            if url.scheme() != "about" {
                st.store(true, Ordering::Relaxed); // echte Seite wird angefordert
            }
            if !store || url.host_str() != Some("aio-install.invalid") {
                return true;
            }
            // Knopf "Im Dashboard installieren": diese Adresse wird nie geladen, sie ist die Bitte um Installation
            let id: String = url.path().trim_start_matches('/').chars().take(32).collect();
            if !on_store.load(Ordering::Relaxed) {
                crate::config::log("WARN", "webapps.store", "Installationsbitte nicht vom Chrome Web Store – ignoriert");
            } else if id.len() == 32 && id.chars().all(|c| ('a'..='p').contains(&c)) {
                let lbl = lbl.clone();
                std::thread::spawn(move || {
                    let (ok, msg) = crate::extensions::install_from_store(&id);
                    if let Some(w) = app().get_webview(&lbl) {
                        let _ = w.eval(format!("window.__aioDone&&window.__aioDone({ok},{})", serde_json::Value::from(msg)));
                    }
                });
            }
            false
        })
        // Erweiterungen immer einschalten: alle Ansichten eines Profils brauchen dieselben WebView2-Optionen,
        // sonst kann WebView2 den gemeinsamen Grundprozess nicht teilen.
        .browser_extensions_enabled(true);
    if ext {
        b = b.extensions_path(&dir);
    }
    if o.compact {
        b = b.initialization_script(TODO_COMPACT_JS);
    }
    if o.store {
        b = b.initialization_script(STORE_JS);
    }
    Built { builder: b, target: (first != o.url).then_some(o.url), started, loaded }
}

/// Nachhelfen, falls der Sprung von der leeren Startseite verloren geht - aber nur, solange noch KEIN
/// Seitenaufruf begonnen hat (eine laufende, langsame Navigation darf nicht abgebrochen werden).
pub fn watchdog(label: String, target: Option<tauri::Url>, started: Arc<AtomicBool>) {
    let Some(url) = target else { return };
    std::thread::spawn(move || {
        for wait in [1000u64, 1500, 2500, 4000] {
            std::thread::sleep(std::time::Duration::from_millis(wait));
            if started.load(Ordering::Relaxed) {
                break;
            }
            match app().get_webview(&label) {
                Some(w) if w.navigate(url.clone()).is_ok() => {}
                _ => break,
            }
        }
    });
}

/// DevTools-Befehl an eine Ansicht schicken (z. B. Cache oder Cookies ihres Profils leeren); Antwort egal
pub fn cdp(w: &tauri::Webview, method: &str, params: &str) {
    #[cfg(windows)]
    {
        let (m, p): (Vec<u16>, Vec<u16>) = (method.encode_utf16().chain([0]).collect(), params.encode_utf16().chain([0]).collect());
        let _ = w.with_webview(move |pw| unsafe {
            use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
            let Ok(core) = pw.controller().CoreWebView2() else { return };
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
            let _ = core.CallDevToolsProtocolMethod(windows_core::PCWSTR(m.as_ptr()), windows_core::PCWSTR(p.as_ptr()), &done);
        });
    }
    #[cfg(not(windows))]
    let _ = (w, method, params);
}

/// Seitenaufruf gescheitert, weil das Netz fehlt (keine Verbindung, Name nicht aufloesbar, Zeitueberschreitung)?
/// -> `off` setzen; jeder gelungene Seitenaufruf setzt es zurueck. dock.rs laedt solche Apps neu, sobald das
/// Netz wieder da ist (sonst bliebe die Fehlerseite „Sie sind nicht verbunden“ stehen).
pub fn watch_net(w: &tauri::Webview, off: Arc<AtomicBool>) {
    #[cfg(windows)]
    {
        let _ = w.with_webview(move |pw| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::*;
            use webview2_com::NavigationCompletedEventHandler;
            let Ok(core) = pw.controller().CoreWebView2() else { return };
            let h = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                let Some(a) = args else { return Ok(()) };
                let mut ok = windows_core::BOOL::default();
                let _ = a.IsSuccess(&mut ok);
                if ok.as_bool() {
                    off.store(false, Ordering::Relaxed);
                    return Ok(());
                }
                let mut st = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                let _ = a.WebErrorStatus(&mut st);
                let net = [
                    COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
                    COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
                    COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET,
                    COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
                    COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
                    COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE,
                    COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
                    COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN,
                ];
                if net.contains(&st) {
                    off.store(true, Ordering::Relaxed);
                    crate::net::hint();
                }
                Ok(())
            }));
            let mut tok = 0i64;
            let _ = core.add_NavigationCompleted(&h, &mut tok);
        });
    }
    #[cfg(not(windows))]
    let _ = (w, off);
}

/// Ansicht ohne Zwischenspeicher neu laden (wie Strg+Umschalt+R)
pub fn hard_reload(w: &tauri::Webview) {
    #[cfg(windows)]
    {
        let _ = w.with_webview(|pw| unsafe {
            use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
            let Ok(core) = pw.controller().CoreWebView2() else { return };
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
            if core.CallDevToolsProtocolMethod(windows_core::w!("Page.reload"), windows_core::w!("{\"ignoreCache\":true}"), &done).is_err() {
                let _ = core.Reload();
            }
        });
    }
    #[cfg(not(windows))]
    let _ = w.reload();
}

/// Zeigt die Ansicht etwas? Bildschirmfoto (PNG) der Ansicht machen und pruefen, ob es praktisch nur aus einer
/// Farbe besteht. `done(Some(true))` = leer, `Some(false)` = Inhalt, `None` = Foto nicht moeglich
/// (z. B. abgestuerzter Seitenprozess). Die Auswertung laeuft in einem eigenen Thread.
pub fn check_blank(w: &tauri::Webview, done: impl FnOnce(Option<bool>) + Send + 'static) {
    #[cfg(windows)]
    {
        let done = Arc::new(Mutex::new(Some(Box::new(done) as Box<dyn FnOnce(Option<bool>) + Send>)));
        let d2 = done.clone();
        let finish = move |v: Option<Vec<u8>>| {
            if let Some(f) = d2.lock().unwrap_or_else(|e| e.into_inner()).take() {
                std::thread::spawn(move || f(v.and_then(|b| png_is_blank(&b))));
            }
        };
        let finish = Arc::new(Mutex::new(Some(finish)));
        let f2 = finish.clone();
        let r = w.with_webview(move |pw| unsafe {
            use webview2_com::CapturePreviewCompletedHandler;
            use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
            use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
            use windows::Win32::System::Com::{STREAM_SEEK_END, STREAM_SEEK_SET};
            let call = |v: Option<Vec<u8>>| {
                if let Some(f) = f2.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    f(v);
                }
            };
            let (Ok(core), Ok(stream)) = (pw.controller().CoreWebView2(), CreateStreamOnHGlobal(Default::default(), true)) else {
                call(None);
                return;
            };
            let s2 = stream.clone();
            let f3 = f2.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |res| {
                let mut out = None;
                if res.is_ok() {
                    let mut size = 0u64;
                    if s2.Seek(0, STREAM_SEEK_END, Some(&mut size)).is_ok() && size > 0 && size < 64_000_000 && s2.Seek(0, STREAM_SEEK_SET, None).is_ok() {
                        let mut buf = vec![0u8; size as usize];
                        let mut got = 0u32;
                        if s2.Read(buf.as_mut_ptr().cast(), size as u32, Some(&mut got)).is_ok() {
                            buf.truncate(got as usize);
                            out = Some(buf);
                        }
                    }
                }
                if let Some(f) = f3.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    f(out);
                }
                Ok(())
            }));
            if core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler).is_err() {
                call(None);
            }
        });
        if r.is_err() {
            if let Some(f) = finish.lock().unwrap_or_else(|e| e.into_inner()).take() {
                f(None);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = w;
        done(Some(false));
    }
}

/// PNG pruefen: Some(true), wenn (fast) alle Stichproben dieselbe Farbe haben
fn png_is_blank(data: &[u8]) -> Option<bool> {
    let mut dec = png::Decoder::new(std::io::Cursor::new(data));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut rd = dec.read_info().ok()?;
    let mut buf = vec![0u8; rd.output_buffer_size()?];
    let info = rd.next_frame(&mut buf).ok()?;
    let (w, h, line) = (info.width as usize, info.height as usize, info.line_size);
    let ch = info.color_type.samples();
    if w < 40 || h < 40 || ch < 3 {
        return Some(false); // zu klein zum Beurteilen
    }
    let px = |x: usize, y: usize| {
        let o = y * line + x * ch;
        (buf[o] as i32, buf[o + 1] as i32, buf[o + 2] as i32)
    };
    // 48 x 32 Stichproben, Bezugsfarbe = Mitte
    let (nx, ny) = (48, 32);
    let mut samples = Vec::with_capacity(nx * ny);
    for j in 0..ny {
        for i in 0..nx {
            samples.push(px((i * 2 + 1) * w / (nx * 2), (j * 2 + 1) * h / (ny * 2)));
        }
    }
    let mut sorted = samples.clone();
    sorted.sort();
    let refc = sorted[sorted.len() / 2];
    let same = samples.iter().filter(|c| (c.0 - refc.0).abs() + (c.1 - refc.1).abs() + (c.2 - refc.2).abs() <= 24).count();
    Some(same as f64 / samples.len() as f64 >= 0.997)
}

/// Versteckte App schlafen legen: Speicher-Ziel niedrig (WebView2 gibt Speicher frei, Windows lagert aus) und mit
/// `freeze` zusätzlich einfrieren (TrySuspend: Skripte und Zeitgeber stehen). Aufwecken = wieder sichtbar schalten,
/// das hebt das Einfrieren auf (vor dem Zeigen über das Container-Fenster, siehe dock::layout).
pub fn set_sleep(w: &tauri::Webview, low: bool, freeze: bool) {
    #[cfg(windows)]
    let _ = w.with_webview(move |pw| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, ICoreWebView2_3, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;
        let ctl = pw.controller();
        let Ok(core) = ctl.CoreWebView2() else { return };
        if !low {
            let _ = ctl.SetIsVisible(true);
        }
        if let Ok(c19) = core.cast::<ICoreWebView2_19>() {
            let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
            let _ = c19.SetMemoryUsageTargetLevel(level);
        }
        if low && freeze {
            if let Ok(c3) = core.cast::<ICoreWebView2_3>() {
                let _ = ctl.SetIsVisible(false); // TrySuspend geht nur unsichtbar
                let _ = c3.TrySuspend(&webview2_com::TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(()))));
            }
        }
    });
    #[cfg(not(windows))]
    let _ = (w, low, freeze);
}

/// Arbeitsspeicher aller Prozesse dieser Ansicht (ihres WebView2-Browsers) in die Auslagerungsdatei schieben
pub fn trim(w: &tauri::Webview) {
    #[cfg(windows)]
    let _ = w.with_webview(move |pw| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment8, ICoreWebView2_2};
        use windows::Win32::System::{ProcessStatus::K32EmptyWorkingSet, Threading::*};
        use windows_core::Interface;
        let Ok(env) = pw.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_2>()).and_then(|c| c.Environment()) else { return };
        let Ok(list) = env.cast::<ICoreWebView2Environment8>().and_then(|e| e.GetProcessInfos()) else { return };
        let mut n = 0u32;
        let _ = list.Count(&mut n);
        let pids: Vec<u32> = (0..n).filter_map(|i| list.GetValueAtIndex(i).ok()).filter_map(|p| { let mut id = 0i32; p.ProcessId(&mut id).ok().map(|_| id as u32) }).collect();
        std::thread::spawn(move || {
            for pid in pids {
                if let Ok(h) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                    let _ = K32EmptyWorkingSet(h);
                    let _ = windows::Win32::Foundation::CloseHandle(h);
                }
            }
        });
    });
    #[cfg(not(windows))]
    let _ = w;
}

/// Prozess-IDs des WebView2-Browsers dieser Ansicht (alle Prozesse ihres Anmelde-Profils). Wartet höchstens 2 s
/// auf den Hauptthread; nicht vom Hauptthread aus aufrufen.
pub fn process_ids(w: &tauri::Webview) -> Vec<u32> {
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u32>>();
        let _ = w.with_webview(move |pw| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment8, ICoreWebView2_2};
            use windows_core::Interface;
            // immer antworten (auch bei Fehlern), sonst wartet der Aufrufer die vollen 2 s
            let pids = (|| -> Option<Vec<u32>> {
                let env = pw.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_2>()).and_then(|c| c.Environment()).ok()?;
                let list = env.cast::<ICoreWebView2Environment8>().and_then(|e| e.GetProcessInfos()).ok()?;
                let mut n = 0u32;
                let _ = list.Count(&mut n);
                Some((0..n).filter_map(|i| list.GetValueAtIndex(i).ok())
                    .filter_map(|p| { let mut id = 0i32; p.ProcessId(&mut id).ok().map(|_| id as u32) }).collect())
            })();
            let _ = tx.send(pids.unwrap_or_default());
        });
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or_default()
    }
    #[cfg(not(windows))]
    {
        let _ = w;
        Vec::new()
    }
}

/// Speicher eines Prozesses in Bytes: (privater Arbeitssatz = „Arbeitsspeicher“ im Task-Manager, also wirklich im RAM;
/// zugesicherter privater Speicher, inklusive ausgelagerter Teile). (0, 0) wenn unbekannt.
pub fn process_memory(pid: u32) -> (u64, u64) {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX, PROCESS_MEMORY_COUNTERS_EX2};
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return (0, 0) };
        let mut c = PROCESS_MEMORY_COUNTERS_EX2 { cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32, ..Default::default() };
        let mut out = if K32GetProcessMemoryInfo(h, &mut c as *mut _ as *mut PROCESS_MEMORY_COUNTERS, c.cb).as_bool() {
            Some((c.PrivateWorkingSetSize as u64, c.PrivateUsage as u64))
        } else {
            None
        };
        if out.is_none() {
            // ältere Windows-Versionen kennen EX2 nicht: Arbeitssatz (inkl. geteilter Seiten) als Näherung
            let mut e = PROCESS_MEMORY_COUNTERS_EX { cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() };
            if K32GetProcessMemoryInfo(h, &mut e as *mut _ as *mut PROCESS_MEMORY_COUNTERS, e.cb).as_bool() {
                out = Some((e.WorkingSetSize as u64, e.PrivateUsage as u64));
            }
        }
        let _ = windows::Win32::Foundation::CloseHandle(h);
        out.unwrap_or((0, 0))
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        (0, 0)
    }
}

// ---------------------------------------------------------------
// EIGENE FENSTER (Erweiterungen, Chrome Web Store, App ohne Andocken)
// ---------------------------------------------------------------
/// App-Kennung -> Fenster-Bezeichnung der offenen kleinen Fenster
static POPUPS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn popup_alive(key: &str) -> Option<tauri::Window> {
    let label = POPUPS.lock().unwrap_or_else(|e| e.into_inner()).get(key).cloned()?;
    app().get_window(&label)
}

/// Eigenes Fenster mit einer App-Ansicht oeffnen
pub fn open_window(key: &str, url: tauri::Url, title: &str, profile: &str, size: (f64, f64), store: bool) -> bool {
    if APP.get().is_none() {
        return false; // Tauri startet noch
    }
    let n = next_n();
    let wlabel = format!("w-{key}-{n}");
    let vlabel = format!("{key}-{n}");
    let res = (|| -> tauri::Result<()> {
        let win = tauri::window::WindowBuilder::new(app(), &wlabel)
            .title(title.chars().take(60).collect::<String>())
            .inner_size(size.0, size.1)
            .min_inner_size(300.0, 300.0)
            .theme(Some(Theme::Dark))
            .build()?;
        let b = build(&vlabel, Opts { url, profile: profile.into(), compact: false, store });
        let (target, started) = (b.target.clone(), b.started.clone());
        win.add_child(b.builder.auto_resize(), LogicalPosition::new(0.0, 0.0), LogicalSize::new(size.0, size.1))?;
        watchdog(vlabel.clone(), target, started);
        let _ = win.set_focus();
        Ok(())
    })();
    match res {
        Ok(()) => {
            POPUPS.lock().unwrap_or_else(|e| e.into_inner()).insert(key.into(), wlabel);
            true
        }
        Err(e) => {
            crate::log_warn!("Fenster {key} nicht geoeffnet: {e}");
            false
        }
    }
}

/// Chrome Web Store als eigenes Fenster (neue Suche -> neues Fenster)
pub fn open_store(url: &str) -> bool {
    if let Some(w) = popup_alive("cws") {
        let _ = w.close();
    }
    let Some(u) = web_url(url) else { return false };
    open_window("cws", u, "Chrome Web Store", "Default", (1180.0, 860.0), true)
}

/// Fenster einer Erweiterung im Profil der App `app` -> Some(true) = schon offen, nach vorne geholt
pub fn open_ext_popup(eid: &str, url: &str, title: &str, app_key: &str) -> Option<bool> {
    let key = format!("x{}", &eid[..20.min(eid.len())]);
    if let Some(w) = popup_alive(&key) {
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Some(true);
    }
    let u = web_url(url)?;
    open_window(&key, u, title, &web_profile(app_key), (420.0, 640.0), false).then_some(false)
}

/// Ohne angedockte Apps (Browser-Modus): App als eigenes Fenster oeffnen bzw. nach vorne holen
pub fn open_app_window(key: &str) -> Option<bool> {
    let reg = config::reg();
    let url = reg.urls.get(key)?.clone();
    if let Some(w) = popup_alive(key) {
        let _ = w.set_focus();
        return Some(true);
    }
    let title = reg.titles.get(key).cloned().unwrap_or_else(|| key.into());
    let ok = web_url(&url).is_some_and(|u| open_window(key, u, &title, &web_profile(key), (1100.0, 800.0), false));
    if !ok {
        crate::util::open_external(&url);
    }
    Some(false)
}
