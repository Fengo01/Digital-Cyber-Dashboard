//! Digital Cyber Dashboard (Rust): Uhr, Wetter, Musik mit Lyrics, Leistungsgraphen, To Do und Web-Apps in einem
//! Fenster. Ein Prozess: lokaler HTTP-Server (127.0.0.1) fuer die Oberflaeche, Tauri/WebView2 fuer das Fenster
//! und alle Web-Apps. Daten wie bisher in %LOCALAPPDATA%\AIODashboard (Einstellungen, Anmeldungen, Profile).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[macro_use]
mod lang;
mod backup;
mod config;
mod diagnose;
mod dock;
mod export;
mod extensions;
mod favicon;
mod jobs;
mod media;
mod native;
mod net;
mod notify;
mod pages;
mod server;
mod settings;
mod side;
mod stats;
mod system;
mod hw;
mod gpuvendor;
mod embed;
mod todo;
mod trash;
mod util;
mod update;
mod volume;
mod weather;
mod webapps;

use crate::lang::tx;
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewUrl};

#[cfg(windows)]
fn message_box(text: &str) {
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION};
    let t: Vec<u16> = text.encode_utf16().chain([0]).collect();
    let c: Vec<u16> = config::APP_NAME.encode_utf16().chain([0]).collect();
    unsafe {
        MessageBoxW(None, windows_core::PCWSTR(t.as_ptr()), windows_core::PCWSTR(c.as_ptr()), MB_ICONINFORMATION);
    }
}
#[cfg(not(windows))]
fn message_box(text: &str) {
    eprintln!("{text}");
}

/// Zweite Instanz verhindern (sonst streiten zwei Fenster um dieselben Profile). Gleicher Name wie bei der
/// Python-Version: beide koennen nicht gleichzeitig laufen.
fn already_running() -> bool {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
        // AIO_INSTANCE: nur fuer Tests (zweite Instanz mit eigenem Datenordner neben dem normalen Dashboard)
        let suffix = std::env::var("AIO_INSTANCE").unwrap_or_default();
        let name: Vec<u16> = format!("Local\\AIODashboardSingleton{suffix}").encode_utf16().chain([0]).collect();
        let h = windows::Win32::System::Threading::CreateMutexW(None, false, windows_core::PCWSTR(name.as_ptr()));
        let exists = GetLastError() == ERROR_ALREADY_EXISTS;
        std::mem::forget(h); // Griff bleibt bis zum Ende offen
        return exists;
    }
    #[allow(unreachable_code)]
    false
}

/// Reste frueherer Versionen beenden (aio-web.exe der Python-Version), sonst liefen doppelte App-Saetze mit
fn kill_orphan_web_apps() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
        use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut n = 0;
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok {
            let len = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
            let name = String::from_utf16_lossy(&e.szExeFile[..len]).to_lowercase();
            if name == "aio-web.exe" {
                if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, e.th32ProcessID) {
                    if TerminateProcess(h, 1).is_ok() {
                        n += 1;
                    }
                    let _ = CloseHandle(h);
                }
            }
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
        if n > 0 {
            log_info!("{n} alte aio-web-Prozesse beendet");
        }
    }
}

fn set_app_id() {
    #[cfg(windows)]
    unsafe {
        let _ = windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(&windows_core::HSTRING::from(notify::AUMID));
    }
}

/// Fensterlage aus den Einstellungen: (x, y, b, h, maximiert)
fn saved_window() -> Option<(f64, f64, f64, f64, bool)> {
    let w = settings::load_settings().get("window").cloned()?;
    let f = |k: &str| w.get(k).and_then(|v| v.as_f64());
    let (x, y, ww, hh) = (f("x")?, f("y")?, f("w")?, f("h")?);
    (ww >= 300.0 && hh >= 200.0).then(|| (x, y, ww, hh, w.get("max").and_then(|v| v.as_bool()).unwrap_or(false)))
}

/// Fensterlage speichern (minimiert/Vollbild nicht - sonst startet es beim naechsten Mal falsch)
fn save_window(win: &tauri::Window) {
    if win.is_minimized().unwrap_or(false) || win.is_fullscreen().unwrap_or(false) {
        return;
    }
    let max = win.is_maximized().unwrap_or(false);
    let sf = win.scale_factor().unwrap_or(1.0);
    let mut v = settings::load_settings().get("window").cloned().filter(|v| v.is_object()).unwrap_or_else(|| serde_json::json!({}));
    if !max {
        if let (Ok(p), Ok(s)) = (win.outer_position(), win.inner_size()) {
            let (p, s) = (p.to_logical::<f64>(sf), s.to_logical::<f64>(sf));
            v["x"] = serde_json::json!(p.x.round());
            v["y"] = serde_json::json!(p.y.round());
            v["w"] = serde_json::json!(s.width.round());
            v["h"] = serde_json::json!(s.height.round());
        }
    }
    v["max"] = serde_json::json!(max);
    settings::update_settings(settings::patch1("window", v));
}

/// Protokollzeile zu einem Absturz (einzeilig)
fn panic_line(info: &std::panic::PanicHookInfo) -> String {
    let p = info.payload();
    let msg = p.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_default();
    let at = info.location().map(|l| l.to_string()).unwrap_or_default();
    let thread = std::thread::current().name().unwrap_or("ohne Namen").to_string();
    format!("{} ERROR Absturz bei {at} (Thread {thread}): {}\n", config::now_str(), msg.replace(['\r', '\n'], " "))
}

/// Abstürze (auch in Hintergrund-Threads) ins Protokoll schreiben
/// Schreibt selbst statt über config::log: der abgestürzte Thread könnte dessen Sperre gerade halten. Nichts hierin darf
/// abstürzen (das beendete das ganze Programm), deshalb werden alle Fehler übergangen.
fn log_panics() {
    use std::io::Write;
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    let path = config::DATA_DIR.join("dashboard.log"); // schon hier: im Absturz keine Erstinitialisierung mehr
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // höchstens 50 je Sitzung, sonst füllt ein Fehler im Sekundentakt die Platte
        if N.fetch_add(1, Ordering::Relaxed) < 50 {
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
                let _ = f.write_all(panic_line(info).as_bytes());
            }
        }
        before(info);
    }));
}

static SAVE_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn main() {
    log_panics();
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--console") {
        config::DEBUG.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    system::wait_for_previous(&args); // Neustart aus den Einstellungen: alte Instanz erst zu Ende gehen lassen
    if already_running() {
        message_box(tx("programm.dashboardLaeuftBereits"));
        return;
    }
    config::clean_tmp(); // erst nach der Einzelinstanz-Prüfung: sonst träfe es Dateien der laufenden Instanz
    set_app_id();
    if std::env::var_os("AIO_INSTANCE").is_none() {
        kill_orphan_web_apps(); // nicht im Testlauf neben dem normalen Dashboard
    }
    // vor allen Ansichten: Dateien sind noch frei
    if let Some(m) = system::apply_pending_reset() {
        message_box(&m);
    }
    extensions::apply_updates();
    settings::migrate_settings();
    settings::apply_lang();
    system::init();
    settings::rebuild_apps();
    let port = match server::start() {
        Ok(p) => p,
        Err(e) => {
            message_box(&e);
            return;
        }
    };
    log_info!("{} gestartet auf http://127.0.0.1:{port}", config::APP_NAME);
    media::start();
    stats::start();
    stats::warm_up();
    net::start();
    weather::start();
    update::start();
    extensions::start();
    notify::start();
    backup::start();
    // Fenster beim Start: Einstellungen → Dashboard → Start; "--minimized" (Verknuepfung) geht vor
    let mode = system::start_mode();
    let minimized = args.iter().any(|a| a == "--minimized") || mode == "min";

    let app = tauri::Builder::default()
        .setup(move |app| {
            let _ = webapps::APP.set(app.handle().clone());
            let saved = saved_window();
            let mut wb = tauri::window::WindowBuilder::new(app, "main")
                .title(config::APP_NAME)
                .inner_size(1700.0, 980.0)
                .min_inner_size(640.0, 420.0)
                .theme(Some(tauri::Theme::Dark))
                .visible(false);
            if let Some((x, y, w, h, max)) = saved {
                wb = wb.position(x, y).inner_size(w, h).maximized(max);
            }
            if mode == "max" || mode == "fs" {
                wb = wb.maximized(true);
            }
            let win = wb.build()?;
            if win.current_monitor().ok().flatten().is_none() {
                let _ = win.center(); // gespeicherte Lage liegt auf keinem Bildschirm mehr
            }
            if let Some(rgba) = pages::logo_rgba(64).filter(|_| config::DATA_DIR.join("logo.svg").is_file()) {
                let _ = win.set_icon(tauri::image::Image::new_owned(rgba, 64, 64));
            }
            #[cfg(windows)]
            if let Ok(h) = win.hwnd() {
                dock::MAIN_HWND.store(h.0 as isize, std::sync::atomic::Ordering::Relaxed);
            }
            let sf = win.scale_factor().unwrap_or(1.0);
            let size = win.inner_size().map(|s| s.to_logical::<f64>(sf)).unwrap_or(LogicalSize::new(1700.0, 980.0));
            let url: tauri::Url = format!("http://127.0.0.1:{port}/?embedded=1").parse().expect("Adresse");
            let origin = format!("127.0.0.1:{port}");
            let wv = tauri::webview::WebviewBuilder::new("dash", WebviewUrl::External(url))
                .auto_resize()
                .data_directory(config::DATA_DIR.join("ui"))
                .disable_drag_drop_handler()
                .background_color(tauri::window::Color(6, 8, 12, 255))
                .on_page_load(|_wv, p| {
                    if p.event() == tauri::webview::PageLoadEvent::Finished {
                        dock::with_dock(|d| d.push_fs_state());
                    }
                })
                .on_navigation(move |u| {
                    // die Oberflaeche bleibt auf dem eigenen Server; fremde Links gehen an den Standardbrowser
                    let own = u.scheme() == "http" && u.host_str() == Some("127.0.0.1") && u.port().map(|p| format!("127.0.0.1:{p}")) == Some(origin.clone());
                    if !own && u.scheme() != "about" {
                        util::open_external(u.as_str());
                    }
                    own || u.scheme() == "about"
                })
                .on_new_window(|u, _| {
                    util::open_external(u.as_str());
                    tauri::webview::NewWindowResponse::Deny
                });
            dock::set_embedded();
            let main_wv = win.add_child(wv, LogicalPosition::new(0.0, 0.0), size)?;
            dock::init(main_wv);
            dock::start_f11_hotkey();
            let w2 = win.clone();
            win.on_window_event(move |ev| match ev {
                tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                    // Fensterlage etwas verzoegert speichern, Flaechen neu messen lassen
                    let gen = SAVE_GEN.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                    let w3 = w2.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(800));
                        if SAVE_GEN.load(std::sync::atomic::Ordering::Relaxed) == gen {
                            save_window(&w3);
                        }
                    });
                    if let tauri::WindowEvent::Resized(_) = ev {
                        for ms in [120u64, 450] {
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_millis(ms));
                                dock::with_dock(|d| d.push_fs_state());
                            });
                        }
                    }
                }
                tauri::WindowEvent::Focused(true) => dock::window_activated(),
                tauri::WindowEvent::CloseRequested { .. } => {
                    save_window(&w2);
                    dock::stop();
                    log_info!("Dashboard beendet");
                    webapps::app().exit(0);
                }
                _ => {}
            });
            if minimized {
                let _ = win.minimize(); // optional: nur in der Taskleiste starten
                let _ = win.show();
                let _ = win.minimize();
            } else {
                let _ = win.show();
                if mode == "fs" {
                    // ueber den Dock-Zustand, damit F11 danach wieder in "maximiert" zurueckkehrt
                    std::thread::spawn(|| {
                        std::thread::sleep(std::time::Duration::from_millis(400));
                        dock::with_dock(|d| d.toggle_fs());
                    });
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("App konnte nicht gestartet werden");
    app.run(|_app, ev| {
        // kleine Fenster (Erweiterungen) duerfen zugehen, ohne dass das Dashboard endet
        if let tauri::RunEvent::ExitRequested { code: None, api, .. } = ev {
            if webapps::app().get_window("main").is_some() {
                api.prevent_exit();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn absturz_steht_im_protokoll() {
        let _ = std::fs::create_dir_all(&*super::config::DATA_DIR);
        super::log_panics();
        let line = line!() + 1;
        let r = std::thread::Builder::new().name("probe".into()).spawn(|| panic!("Probe\nabsturz {}", 7)).unwrap().join();
        assert!(r.is_err());
        let log = std::fs::read_to_string(super::config::DATA_DIR.join("dashboard.log")).unwrap_or_default();
        let l = log.lines().find(|l| l.contains("Probe absturz 7")).expect("Absturz fehlt im Protokoll");
        assert!(l.contains(" ERROR ") && l.contains(&format!("main.rs:{line}:")) && l.contains("probe"), "{l}");
    }
}
