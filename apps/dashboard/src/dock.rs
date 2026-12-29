//! Hauptfenster: zeigt die Dashboard-Seite und legt die Web-Apps als eigene WebView2-Ansichten genau ueber die
//! Flaechen, die die Seite meldet (/api/ui/hole: "ai" rechts, "todo" links). Im Hintergrund geladene Apps bleiben
//! unsichtbar, bis sie gezeigt werden. Alles laeuft im Haupt-Thread (Zugriffe ueber `with_dock`).
use crate::config;
use crate::server::{status, Req, Resp};
use crate::webapps::{self, app};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{LogicalPosition, LogicalSize, Manager, Webview};

const SLIDE_S: f64 = 0.26;

pub static MAIN_HWND: AtomicIsize = AtomicIsize::new(0);
static EMBEDDED: AtomicBool = AtomicBool::new(false);

pub fn is_embedded() -> bool {
    EMBEDDED.load(Ordering::Relaxed)
}

/// Vor dem Laden der Seite: Apps werden angedockt (die Seite fragt das beim ersten Aufruf ab)
pub fn set_embedded() {
    *DOCK.lock().unwrap_or_else(|e| e.into_inner()) = Some(Dock::default());
    EMBEDDED.store(true, Ordering::Relaxed);
}

/// Ansichten im linken Bereich (Aufgaben, Notizen, Kalender) - jede hat ihre eigene Flaeche
pub const SIDE: [&str; 3] = ["todo", "notes", "cal"];

pub fn is_side(key: &str) -> bool {
    SIDE.contains(&key)
}

/// Zeigt eine Ansicht nichts (leere Seite, abgestuerzter Seitenprozess), wird sie hoechstens so oft
/// in 10 Minuten automatisch neu geladen (wie Strg+Umschalt+R)
const MAX_FIXES: usize = 2;

struct Entry {
    wv: Webview,
    /// Fenster, in dem WebView2 die Ansicht zeigt (zum Zeigen/Verstecken ohne SetIsVisible und fuer die Reihenfolge)
    hwnd: isize,
    loaded: Arc<AtomicBool>,
    /// zuletzt gesetzte Lage (x, y, b, h) und ob sichtbar
    placed: Option<(i32, i32, i32, i32)>,
    visible: bool,
    /// zuletzt ganz nach oben gelegt (sonst unter eine andere Ansicht)
    on_top: bool,
    /// Pruefung auf leere Anzeige
    was_loaded: bool,
    check_at: Option<Instant>,
    last_check: Option<Instant>,
    checking: bool,
    nudged: bool,
    fixes: Vec<Instant>,
    /// letzter Seitenaufruf scheiterte am fehlenden Netz (webapps::watch_net)
    offline: Arc<AtomicBool>,
}

impl Entry {
    fn new(wv: Webview, hwnd: isize, loaded: Arc<AtomicBool>, offline: Arc<AtomicBool>) -> Entry {
        Entry {
            wv, hwnd, loaded, placed: None, visible: false, on_top: false, was_loaded: false, check_at: None,
            last_check: None, checking: false, nudged: false, fixes: Vec::new(), offline,
        }
    }
}

/// eingebettete Desktop-App (fremdes Fenster, embed.rs)
struct Foreign {
    s: crate::embed::Saved,
    /// zuletzt gesetzte Lage in Bildschirmpixeln relativ zum Dashboard-Fenster
    placed: Option<(i32, i32, i32, i32)>,
    shown: bool,
    /// App hat ihr Fenster selbst geschlossen/versteckt (z. B. in den Infobereich)
    closed: bool,
    /// war versteckt: die App hat dabei ihren inneren Fokus verloren (siehe embed::wake)
    stale: bool,
}

#[derive(Default)]
pub struct Dock {
    docked: HashMap<String, Entry>,
    current: Option<String>,
    /// (App, bis wann, danach zeigen)
    pending: Option<(String, Instant, bool)>,
    queue: Vec<String>,
    rect_ai: Option<(f64, f64, f64, f64)>,
    rect_side: HashMap<String, (f64, f64, f64, f64)>,
    /// App -> (Adresse, Profil, Erweiterungen) beim Start
    sigs: HashMap<String, Sig>,
    asleep: HashSet<String>,
    hidden_since: HashMap<String, Instant>,
    /// Dashboard minimiert / ohne Fokus seit; idle = gerade alles ausgelagert
    unused_since: Option<Instant>,
    idle: bool,
    workspace: Option<HashSet<String>>,
    /// alte App bleibt beim Wechsel kurz unter der neuen
    leaving: Option<(String, Instant)>,
    /// neue App zeichnet sich erst hinter der alten
    reveal: Option<(String, Instant)>,
    /// (App, Start, Startversatz in px)
    slide: Option<(String, Instant, f64)>,
    sliding: bool,
    last_notify: String,
    n: u64,
    fs_at: Option<Instant>,
    max_before_fs: bool,
    main: Option<Webview>,
    stopped: bool,
    /// als eigenes Fenster geloeste Apps: App -> (Ansicht, Fenster). Tab anklicken oder Fenster schliessen
    /// holt sie zurueck (das Fenster wird geschlossen, nie zwei Kopien gleichzeitig).
    undocked: HashMap<String, (String, String)>,
    /// wird gerade zurueckgeholt (App -> danach zeigen)
    redocking: HashMap<String, bool>,
    /// nur zum Anmelden geöffnet (war nicht geladen): nach dem Schließen nicht im Hintergrund laden
    signin_only: HashSet<String>,
    /// eingebettete Desktop-Apps, gerade gesuchte und nicht gefundene
    foreign: HashMap<String, Foreign>,
    grabbing: HashSet<String>,
    failed: HashSet<String>,
    /// Netz-Pruefung fuer Apps, die offline geladen wurden: zuletzt wann, laeuft gerade
    net_at: Option<Instant>,
    net_busy: bool,
    /// wo die Tastatur zuletzt richtig lag (siehe focus_guard) und wann sie zuletzt zurückgeholt wurde
    focus_spot: Option<Spot>,
    focus_fixed: Option<Instant>,
    /// wo die Tastatur lag, als das Dashboard verlassen wurde (siehe activated)
    focus_left: Option<Spot>,
}

/// Was mit einer fertig geladenen Ansicht geschieht
#[derive(PartialEq, Debug)]
enum Adopt {
    Take,
    Drop,
    Reopen,
}

/// `wanted` = App gibt es noch, `free` = sonst nirgends offen, `same` = Adresse, Profil und Erweiterungen wie beim Start
fn adopt_plan(wanted: bool, free: bool, same: bool) -> Adopt {
    match (wanted && free, same) {
        (true, true) => Adopt::Take,
        (true, false) => Adopt::Reopen,
        _ => Adopt::Drop,
    }
}

/// Ziel der Tastatur im Hauptfenster
#[derive(Clone, PartialEq, Debug)]
enum Spot {
    Dash,
    Web(String),
    Foreign(String),
}

static DOCK: Mutex<Option<Dock>> = Mutex::new(None);

/// Im Haupt-Thread mit dem Zustand arbeiten
pub fn with_dock(f: impl FnOnce(&mut Dock) + Send + 'static) {
    // der HTTP-Server läuft schon, bevor Tauri fertig ist: Anfragen aus dieser Zeit einfach verwerfen
    let Some(a) = webapps::APP.get() else { return };
    let _ = a.run_on_main_thread(move || {
        let mut g = DOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(d) = g.as_mut() {
            f(d);
        }
    });
}

/// net.rs: Internet weg bzw. wieder da -> Seite informieren; wieder da: Fehlerseiten neu laden, Warteschlange laeuft weiter
pub fn net_changed(on: bool) {
    with_dock(move |d| {
        if on {
            d.net_at = None;
            d.reload_offline();
            after(30, |d| d.tick());
        }
        d.notify(false);
    });
}

/// Nach `ms` Millisekunden im Haupt-Thread ausfuehren
fn after(ms: u64, f: impl FnOnce(&mut Dock) + Send + 'static) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms));
        with_dock(f);
    });
}

/// (Adresse, Profil, Erweiterungen)
type Sig = (String, String, String);

fn sig(key: &str) -> Sig {
    let reg = config::reg();
    (
        reg.urls.get(key).cloned().unwrap_or_default(),
        reg.profiles.get(key).cloned().unwrap_or_default(),
        crate::extensions::signature(),
    )
}

fn title_of(key: &str) -> String {
    config::reg().titles.get(key).cloned().unwrap_or_else(|| key.into())
}

// ---------------------------------------------------------------
// Win32: Fenster der Ansicht zeigen/verstecken/ordnen (ohne WebView2-SetIsVisible: das liess Seiten beim Laden
// haengen und beim Zeigen weiss aufblitzen)
// ---------------------------------------------------------------
#[cfg(windows)]
mod w32 {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, ShowWindow, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE,
    };
    fn h(x: isize) -> HWND {
        HWND(x as *mut _)
    }
    pub fn hide(x: isize) {
        unsafe {
            let _ = ShowWindow(h(x), SW_HIDE);
        }
    }
    /// zeigen; `below` = direkt unter dieses Fenster legen, sonst nach oben
    pub fn show(x: isize, below: Option<isize>) {
        let after = below.map(h).unwrap_or(HWND_TOP);
        unsafe {
            let _ = SetWindowPos(h(x), Some(after), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
    }
}
#[cfg(not(windows))]
mod w32 {
    pub fn hide(_x: isize) {}
    pub fn show(_x: isize, _below: Option<isize>) {}
}

/// Fenster der Dashboard-Seite (Kind-Webview „dash“), einmal ermittelt
static DASH_HWND: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// Liegt der Tastaturfokus gerade in der Dashboard-Seite oder in einem der Fenster `others` (z. B. angedockte
/// Seitenleisten-Seiten)? Ist ein anderes Programm vorne, gilt das als nein.
fn typing_elsewhere(others: &[isize]) -> bool {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, IsChild, GUITHREADINFO};
        let dash = DASH_HWND.load(Ordering::Relaxed);
        if dash == 0 {
            // erst ermitteln (with_webview braucht den Hauptthread, der hier gerade läuft) – beim nächsten Mal gilt es
            std::thread::spawn(|| {
                if let Some(w) = webapps::app().get_webview("dash") {
                    DASH_HWND.store(container_hwnd(&w), Ordering::Relaxed);
                }
            });
            return true; // im Zweifel keinen Fokus wegnehmen
        }
        let fg = GetForegroundWindow();
        let tid = GetWindowThreadProcessId(fg, None);
        let mut gi = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
        if tid == 0 || GetGUIThreadInfo(tid, &mut gi).is_err() || gi.hwndFocus.is_invalid() {
            return false;
        }
        return [dash].iter().chain(others).any(|&h| {
            let h = HWND(h as *mut _);
            h.0 as isize != 0 && (gi.hwndFocus == h || IsChild(h, gi.hwndFocus).as_bool())
        });
    }
    #[allow(unreachable_code)]
    {
        let _ = others;
        false
    }
}

/// Fenster, in dem WebView2 eine Ansicht zeigt
/// Tastatur sicher an eine Ansicht geben: erst das Win32-Fenster (der Container reicht den Fokus an die Seite
/// weiter, so bekommt WebView2 ein frisches „Fokus verloren/erhalten“), dann WebView2 selbst (MoveFocus).
/// Nur MoveFocus allein half nicht, wenn WebView2 glaubte, den Fokus noch zu haben.
fn give_focus(container: isize, wv: &Webview) {
    #[cfg(windows)]
    if container != 0 && w32f::visible(container) {
        w32f::set_focus(container);
    }
    let _ = wv.set_focus();
}

/// Hauptfenster aktiviert (Alt+Tab, Klick in die Taskleiste, wiederhergestellt): Tastatur gleich richtig legen –
/// Windows legt sie dabei aufs Hauptfenster selbst, dort kommt keine Taste an.
pub fn window_activated() {
    for ms in [40u64, 250] {
        after(ms, |d| d.focus_guard());
    }
}

/// Fensterunterklasse des Hauptfensters: meldet Klicks in Kindfenster (WM_PARENTNOTIFY) an `Dock::clicked` und
/// Verlassen/Zurückkommen (WM_ACTIVATE) an `focus_left`/`Dock::returned`
#[cfg(windows)]
fn watch_clicks(main: isize) {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        WA_CLICKACTIVE, WA_INACTIVE, WM_ACTIVATE, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_PARENTNOTIFY, WM_POINTERDOWN, WM_RBUTTONDOWN,
    };
    unsafe extern "system" fn proc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM, _id: usize, _data: usize) -> LRESULT {
        // NIE with_dock direkt: auf dem Hauptthread läuft es sofort, und diese Meldungen kommen auch mitten in einem
        // with_dock-Aufruf (SetFocus, ShowWindow) – die Sperre wäre schon vergeben, das Dashboard hinge für immer.
        if msg == WM_PARENTNOTIFY {
            let ev = (wp.0 & 0xFFFF) as u32;
            if [WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_MBUTTONDOWN, WM_POINTERDOWN].contains(&ev) {
                // Punkt kommt in Fensterkoordinaten (bei WM_POINTERDOWN in Bildschirmkoordinaten)
                let (x, y) = ((lp.0 & 0xFFFF) as i16 as i32, ((lp.0 >> 16) & 0xFFFF) as i16 as i32);
                let (sx, sy) = if ev == WM_POINTERDOWN { (x, y) } else { w32f::to_screen(h.0 as isize, x, y) };
                after(1, move |d| d.clicked(sx, sy));
            }
        } else if msg == WM_ACTIVATE {
            match (wp.0 & 0xFFFF) as u32 {
                WA_INACTIVE => after(1, |d| d.focus_left = d.focus_spot.clone()),
                // per Klick zurück: die angeklickte Stelle bekommt die Tastatur
                WA_CLICKACTIVE => {
                    let (x, y) = w32f::cursor();
                    after(1, move |d| {
                        d.focus_left = None;
                        d.clicked(x, y);
                    });
                }
                _ => after(120, |d| d.returned()),
            }
        }
        unsafe { DefSubclassProc(h, msg, wp, lp) }
    }
    unsafe {
        let _ = SetWindowSubclass(HWND(main as *mut _), Some(proc), 0xDCD1, 0);
    }
}

#[cfg(windows)]
mod w32f {
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetWindowRect, GetWindowThreadProcessId, IsChild, IsWindowVisible, GUITHREADINFO,
    };
    fn h(x: isize) -> HWND {
        HWND(x as *mut _)
    }
    pub fn foreground() -> isize {
        unsafe { GetForegroundWindow().0 as isize }
    }
    /// Fenster mit dem Tastaturfokus im Eingabe-Thread des Hauptfensters (0 = keins)
    pub fn focus_of(main: isize) -> isize {
        unsafe {
            let tid = GetWindowThreadProcessId(h(main), None);
            let mut gi = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
            if tid == 0 || GetGUIThreadInfo(tid, &mut gi).is_err() {
                return 0;
            }
            gi.hwndFocus.0 as isize
        }
    }
    pub fn is_child(parent: isize, x: isize) -> bool {
        parent != 0 && x != 0 && unsafe { IsChild(h(parent), h(x)).as_bool() }
    }
    /// sichtbar samt aller Elternfenster
    pub fn visible(x: isize) -> bool {
        x != 0 && unsafe { IsWindowVisible(h(x)).as_bool() }
    }
    pub fn set_focus(x: isize) {
        unsafe {
            let _ = SetFocus(Some(h(x)));
        }
    }
    pub fn contains(x: isize, px: i32, py: i32) -> bool {
        let mut r = RECT::default();
        unsafe { GetWindowRect(h(x), &mut r).is_ok() && px >= r.left && px < r.right && py >= r.top && py < r.bottom }
    }
    /// Mauszeiger in Bildschirmpixeln
    pub fn cursor() -> (i32, i32) {
        let mut p = POINT::default();
        unsafe {
            let _ = GetCursorPos(&mut p);
        }
        (p.x, p.y)
    }
    pub fn to_screen(x: isize, px: i32, py: i32) -> (i32, i32) {
        let mut p = POINT { x: px, y: py };
        unsafe {
            let _ = ClientToScreen(h(x), &mut p);
        }
        (p.x, p.y)
    }
    /// fürs Protokoll: Fensterklasse und ob sichtbar
    pub fn describe(x: isize) -> String {
        if x == 0 {
            return "kein Fenster".into();
        }
        let mut buf = [0u16; 64];
        let n = unsafe { GetClassNameW(h(x), &mut buf) } as usize;
        format!("{}{}", String::from_utf16_lossy(&buf[..n]), if visible(x) { "" } else { ", versteckt" })
    }
}

fn container_hwnd(wv: &Webview) -> isize {
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = wv.with_webview(move |pw| {
            let mut h = windows::Win32::Foundation::HWND::default();
            let h = if unsafe { pw.controller().ParentWindow(&mut h) }.is_ok() { h.0 as isize } else { 0 };
            let _ = tx.send(h);
        });
        return rx.recv_timeout(Duration::from_secs(5)).unwrap_or(0);
    }
    #[allow(unreachable_code)]
    0
}

impl Dock {
    fn rect_of(&self, key: &str) -> Option<(f64, f64, f64, f64)> {
        let r = if is_side(key) { self.rect_side.get(key).copied() } else if self.current.as_deref() == Some(key) { self.rect_ai } else { None };
        r.filter(|r| r.2 >= 60.0 && r.3 >= 60.0)
    }

    pub fn open(&mut self, key: &str, show: bool) {
        self.queue.retain(|k| k != key);
        if config::reg().desk_dir.contains_key(key) {
            // Desktop-App im Dashboard: ihr Fenster wird eingehängt (nie im Hintergrund vorladen)
            if show {
                let prev = self.current.replace(key.into());
                self.open_foreign(key);
                self.start_slide(key, prev.as_deref()); // seitlich hereingleiten wie Web-Apps
            }
            self.layout();
            self.notify(false);
            return;
        }
        if let Some(s) = self.redocking.get_mut(key) {
            *s = *s || show; // kommt gleich zurueck -> dann zeigen, keine zweite Kopie laden
            return;
        }
        if self.undocked.contains_key(key) {
            // laeuft als eigenes Fenster: beim Anklicken zurueckholen, beim Vorladen in Ruhe lassen
            if show {
                self.redock(key, true); // danach ruft redocked() open() erneut auf
            }
            self.notify(false);
            return;
        }
        let prev = self.current.clone();
        if show {
            self.current = Some(key.into());
            if self.docked.contains_key(key) {
                self.set_asleep(key, false);
                let hp = prev.as_deref().filter(|p| *p != key && self.docked.contains_key(*p));
                if let (Some(p), Some(_)) = (hp, self.rect_ai) {
                    // Ablauf ohne Aufblitzen: neue App erst HINTER der alten zeigen (sie zeichnet sich dort),
                    // dann gleitet sie darueber, zuletzt verschwindet die alte.
                    let now = Instant::now();
                    self.reveal = Some((key.into(), now + Duration::from_millis(140)));
                    self.leaving = Some((p.into(), now + Duration::from_millis(140 + 360)));
                    let (k, pv) = (key.to_string(), prev.clone());
                    after(140, move |d| d.finish_reveal(&k, pv));
                    after(540, |d| d.layout());
                } else {
                    self.start_slide(key, prev.as_deref());
                }
            }
        }
        if !self.docked.contains_key(key) && config::reg().urls.contains_key(key) && crate::net::offline() {
            // ohne Internet keine Seite laden (die Dashboard-Seite zeigt solange die Offline-Flaeche); vormerken
            if !self.queue.iter().any(|k| k == key) && self.pending.as_ref().is_none_or(|p| p.0 != key) {
                self.queue.insert(0, key.into());
            }
        } else if !self.docked.contains_key(key) && config::reg().urls.contains_key(key) {
            match &mut self.pending {
                Some(p) if p.0 == key => p.2 = p.2 || show, // laedt schon -> nur ggf. "danach zeigen" merken
                _ => self.launch(key, show),
            }
        }
        self.layout();
        if show && self.docked.contains_key(key) {
            let k = key.to_string();
            after(120, move |d| d.focus_web(&k));
        }
        self.notify(false);
    }

    /// Web-App fokussieren – nur, wenn sie noch die gezeigte App bzw. eine sichtbare Seitenleisten-Seite ist.
    /// (Früher fokussierte ein Thread sie blind nach 120/500 ms: war inzwischen eine andere App dran, lag die
    /// Tastatur in einer versteckten Ansicht – Klicks gingen, Tippen nicht.)
    fn focus_web(&mut self, key: &str) {
        let wanted = self.current.as_deref() == Some(key) || is_side(key);
        let Some(e) = self.docked.get(key).filter(|e| e.visible && wanted) else { return };
        give_focus(e.hwnd, &e.wv);
        self.focus_spot = Some(Spot::Web(key.into()));
    }

    /// Ansicht im Hintergrund anlegen (unsichtbar ausserhalb der Flaeche); fertig -> `adopt`
    fn launch(&mut self, key: &str, show: bool) {
        let reg = config::reg();
        let Some(url) = reg.urls.get(key).and_then(|u| webapps::web_url(u)) else { return };
        let made = sig(key);
        self.sigs.insert(key.into(), made.clone());
        self.pending = Some((key.into(), Instant::now() + Duration::from_secs(25), show));
        let compact = key == "todo" && url.host_str() == Some("to-do.live.com"); // Microsoft To Do ohne Kopfleiste
        let profile = webapps::web_profile(key);
        let key = key.to_string();
        std::thread::spawn(move || {
            let label = format!("{key}-{}", webapps::next_n());
            let b = webapps::build(&label, webapps::Opts { url, profile, compact, store: false });
            let (target, started, loaded) = (b.target.clone(), b.started.clone(), b.loaded.clone());
            let Some(win) = app().get_window("main") else { return };
            match win.add_child(b.builder, LogicalPosition::new(-30000.0, 0.0), LogicalSize::new(1000.0, 800.0)) {
                Ok(wv) => {
                    let hwnd = container_hwnd(&wv);
                    let off = Arc::new(AtomicBool::new(false));
                    webapps::watch_net(&wv, off.clone());
                    webapps::watchdog(label, target, started);
                    with_dock(move |d| d.adopt(&key, wv, hwnd, loaded, off, made));
                }
                Err(e) => {
                    crate::log_warn!("App {key} konnte nicht geladen werden: {e}");
                    with_dock(move |d| {
                        if d.pending.as_ref().is_some_and(|p| p.0 == key) {
                            d.pending = None;
                        }
                    });
                }
            }
        });
    }

    /// Ansicht ist da: andocken (noch unsichtbar), zeigen nur, wenn sie dran ist
    fn adopt(&mut self, key: &str, wv: Webview, hwnd: isize, loaded: Arc<AtomicBool>, offline: Arc<AtomicBool>, made: Sig) {
        let show = match &self.pending {
            Some(p) if p.0 == key => p.2,
            _ => false,
        };
        let reg = config::reg();
        let wanted = reg.ai_keys.iter().any(|k| k == key) || reg.side_web.iter().any(|k| k == key);
        // als eigenes Fenster offen (z. B. Anmelden, während sie noch lud): keine zweite Kopie andocken
        let detached = self.undocked.contains_key(key);
        let plan = adopt_plan(wanted, !self.stopped && !detached && !self.docked.contains_key(key), made == sig(key));
        if plan != Adopt::Take {
            let _ = wv.close(); // inzwischen geaendert oder entfernt
            if self.pending.as_ref().is_some_and(|p| p.0 == key) {
                self.pending = None;
            }
            if plan == Adopt::Reopen {
                if self.pending.is_none() {
                    self.open(key, show);
                } else if !self.queue.iter().any(|k| k == key) {
                    self.queue.insert(0, key.into()); // gerade laedt eine andere App: danach (nur eine auf einmal)
                }
            }
            return;
        }
        if hwnd != 0 {
            w32::hide(hwnd);
        }
        self.docked.insert(key.into(), Entry::new(wv, hwnd, loaded, offline));
        self.pending = None;
        if show {
            self.current = Some(key.into());
        }
        if is_side(key) && self.rect_of(key).is_some() {
            self.slide = Some((key.into(), Instant::now(), -40.0));
            self.start_slide_timer();
        }
        self.layout();
        after(400, |d| d.layout());
        if !self.queue.is_empty() {
            after(30, |d| d.tick()); // naechste App gleich starten
        }
        if show {
            let k = key.to_string();
            after(500, move |d| d.focus_web(&k));
        } else {
            // Eine im Hintergrund geladene Ansicht wird für WebView2 zum „aktiven Fenster“ ihres Profils. Erweiterungen
            // wie Bitwarden zeigen ihr Menü im Passwortfeld nur im aktiven Fenster – also der sichtbaren App den
            // Fokus zurückgeben (mehrmals, weil die neue Ansicht ihn erst beim Laden der Seite an sich zieht).
            for ms in [300u64, 1500, 4000] {
                after(ms, |d| d.refocus_current());
            }
        }
        self.notify(false);
    }

    fn focus_foreign(&mut self, key: &str) {
        if self.current.as_deref() != Some(key) {
            return;
        }
        self.focus_spot = Some(Spot::Foreign(key.into()));
        self.give_foreign(key);
    }

    /// Tastatur an ein eingebettetes Programm; war es versteckt, muss es zusätzlich innen wieder aufwachen
    fn give_foreign(&mut self, key: &str) {
        let main = MAIN_HWND.load(Ordering::Relaxed);
        let Some(f) = self.foreign.get_mut(key) else { return };
        crate::embed::focus(f.s.hwnd);
        if f.stale && f.shown && crate::embed::wake(f.s.hwnd, main) {
            f.stale = false;
        }
    }

    /// Wo liegt der Tastaturfokus? Some = an einer sinnvollen Stelle (Dashboard-Seite, sichtbare Web-App,
    /// gezeigte Desktop-App), None = verloren (Hauptfenster selbst, verstecktes Fenster, versteckte App).
    #[cfg(windows)]
    fn spot_of(&self, focus: isize) -> Option<Spot> {
        let inside = |c: isize| c != 0 && (focus == c || w32f::is_child(c, focus));
        if !w32f::visible(focus) {
            return None;
        }
        let dash = DASH_HWND.load(Ordering::Relaxed);
        if inside(dash) {
            return Some(Spot::Dash);
        }
        for (k, e) in &self.docked {
            if inside(e.hwnd) {
                return e.visible.then(|| Spot::Web(k.clone()));
            }
        }
        for (k, f) in &self.foreign {
            if inside(f.s.hwnd) {
                return f.shown.then(|| Spot::Foreign(k.clone()));
            }
        }
        if focus == MAIN_HWND.load(Ordering::Relaxed) {
            return None; // nach Alt+Tab/Wiederherstellen setzt Windows den Fokus auf das Hauptfenster selbst
        }
        Some(Spot::Dash) // etwas Unbekanntes im Fenster (Menü o. Ä.): nicht eingreifen
    }

    /// Fokus-Wächter (im Takt, nach dem Aktivieren des Fensters und nach Klicks): ist das Dashboard vorne, die
    /// Tastatur aber an keiner sinnvollen Stelle, bekommt sie die zuletzt benutzte bzw. die gezeigte App zurück.
    /// Sonst kann man klicken, aber nicht tippen – die Tasten gingen an ein verstecktes Fenster.
    fn focus_guard(&mut self) {
        #[cfg(windows)]
        {
            let main = MAIN_HWND.load(Ordering::Relaxed);
            if main == 0 || self.stopped || w32f::foreground() != main {
                return;
            }
            let focus = w32f::focus_of(main);
            if let Some(s) = self.spot_of(focus) {
                if let Spot::Foreign(k) = &s {
                    if self.foreign.get(k).is_some_and(|f| f.stale) {
                        self.give_foreign(k);
                    }
                }
                self.focus_spot = Some(s);
                return;
            }
            if self.focus_fixed.is_some_and(|t| t.elapsed() < Duration::from_millis(900)) {
                return; // nicht gegen eine App ankämpfen, die den Fokus immer wieder wegnimmt
            }
            self.focus_fixed = Some(Instant::now());
            let to = self.restore_focus();
            crate::config::log(
                "INFO",
                "dock::focus_guard",
                &format!("Tastaturfokus lag verloren ({}) – zurück an {to:?}", w32f::describe(focus)),
            );
        }
    }

    /// Tastatur an die zuletzt benutzte Stelle zurück (falls noch sichtbar), sonst an die gezeigte App, sonst an
    /// die Dashboard-Seite
    #[cfg(windows)]
    fn restore_focus(&mut self) -> Spot {
        let ok = |d: &Dock, s: &Spot| match s {
            Spot::Dash => true,
            Spot::Web(k) => d.docked.get(k).is_some_and(|e| e.visible),
            Spot::Foreign(k) => d.foreign.get(k).is_some_and(|f| f.shown),
        };
        let cur = self.current.clone().unwrap_or_default();
        let to = [self.focus_spot.clone(), Some(Spot::Web(cur.clone())), Some(Spot::Foreign(cur))]
            .into_iter()
            .flatten()
            .find(|s| ok(self, s))
            .unwrap_or(Spot::Dash);
        match &to {
            Spot::Web(k) => {
                if let Some(e) = self.docked.get(k) {
                    give_focus(e.hwnd, &e.wv);
                }
            }
            Spot::Foreign(k) => {
                self.give_foreign(k);
            }
            Spot::Dash => {
                if let Some(m) = &self.main {
                    give_focus(DASH_HWND.load(Ordering::Relaxed), m);
                }
            }
        }
        self.focus_spot = Some(to.clone());
        to
    }

    /// Fenster und Sichtbarkeit einer Stelle (Dashboard-Seite: None)
    #[cfg(windows)]
    fn shown_hwnd(&self, s: &Spot) -> Option<isize> {
        match s {
            Spot::Dash => None,
            Spot::Web(k) => self.docked.get(k).filter(|e| e.visible).map(|e| e.hwnd),
            Spot::Foreign(k) => self.foreign.get(k).filter(|f| f.shown).map(|f| f.s.hwnd),
        }
        .filter(|h| *h != 0)
    }

    /// Klick ins Hauptfenster (Bildschirmpixel): liegt dort eine sichtbare App, die Tastatur aber woanders, bekommt
    /// diese App sie – sonst ginge der Klick an die App, das Tippen aber an die Dashboard-Seite. Eingebettete
    /// Programme (Discord, Spotify) brauchen das immer: als Kindfenster holen sie sich beim Klick keinen Fokus.
    #[cfg(windows)]
    fn clicked(&mut self, x: i32, y: i32) {
        let hit = self
            .foreign
            .keys()
            .map(|k| Spot::Foreign(k.clone()))
            .chain(self.docked.keys().map(|k| Spot::Web(k.clone())))
            .find(|s| self.shown_hwnd(s).is_some_and(|h| w32f::contains(h, x, y)));
        // erst nach dem Klick prüfen: Web-Apps holen sich den Fokus normalerweise selbst
        if let Some(s) = hit {
            // der Klick setzt den inneren Fokus der App selbst
            if let Some(f) = if let Spot::Foreign(k) = &s { self.foreign.get_mut(k) } else { None } {
                f.stale = false;
            }
            after(60, move |d| d.move_focus(s, "Klick"));
        }
    }

    /// Ohne Klick zurück ins Dashboard (Alt+Tab, Taskleiste): Windows/Tauri legen die Tastatur auf die
    /// Dashboard-Seite. Lag sie beim Verlassen in einer App, die noch zu sehen ist, gehört sie wieder dorthin.
    #[cfg(windows)]
    fn returned(&mut self) {
        if let Some(s) = self.focus_left.take() {
            self.move_focus(s, "Zurück");
        }
    }

    #[cfg(windows)]
    fn move_focus(&mut self, to: Spot, why: &str) {
        let main = MAIN_HWND.load(Ordering::Relaxed);
        let Some(h) = self.shown_hwnd(&to) else { return };
        let focus = w32f::focus_of(main);
        if self.stopped || w32f::foreground() != main || focus == h || w32f::is_child(h, focus) {
            return;
        }
        self.focus_spot = Some(to);
        let to = self.restore_focus();
        crate::config::log("INFO", "dock::move_focus", &format!("{why}: Tastatur lag woanders ({}) – jetzt {to:?}", w32f::describe(focus)));
    }

    /// sichtbare Web-App wieder zum aktiven Fenster ihres Profils machen – nicht, wenn gerade im Dashboard selbst
    /// (Einstellungen, Suchfeld …) oder in einer sichtbaren Seitenleisten-Seite getippt wird
    fn refocus_current(&self) {
        let Some(cur) = self.current.as_deref() else { return };
        let Some(e) = self.docked.get(cur) else { return };
        let others: Vec<isize> = self.docked.iter().filter(|(k, x)| k.as_str() != cur && x.visible).map(|(_, x)| x.hwnd).collect();
        if !e.visible || typing_elsewhere(&others) {
            return;
        }
        let _ = e.wv.set_focus();
    }

    /// Apps nacheinander im Hintergrund laden; To Do und der gewaehlte Arbeitsbereich zuerst
    pub fn autostart(&mut self, keys: Vec<String>) {
        let waiting = self.pending.as_ref().map(|p| p.0.clone());
        let ws = self.workspace.clone().unwrap_or_default();
        let mut keys = crate::util::dedupe(keys);
        keys.sort_by_key(|k| if is_side(k) { 0 } else if ws.contains(k) { 1 } else { 2 });
        self.queue = keys.into_iter().filter(|k| !self.docked.contains_key(k) && Some(k) != waiting.as_ref()).collect();
        self.notify(false);
    }

    fn finish_reveal(&mut self, key: &str, prev: Option<String>) {
        if self.reveal.as_ref().is_some_and(|r| r.0 == key) {
            self.reveal = None;
            if self.current.as_deref() == Some(key) {
                self.start_slide(key, prev.as_deref());
            }
            self.layout();
        }
    }

    /// Arbeitsbereich gewechselt: dessen Apps wecken und (preload) fehlende als Naechstes laden
    pub fn set_workspace(&mut self, keys: Vec<String>, preload: bool) {
        self.workspace = Some(keys.iter().cloned().collect());
        for k in &keys {
            self.set_asleep(k, false);
        }
        if preload {
            let waiting = self.pending.as_ref().map(|p| p.0.clone());
            // nur Apps mit „Beim Start laden“ vorladen (außer in den Einstellungen steht „alle“) – der Rest lädt beim ersten Klick
            let reg = config::reg();
            let all = crate::system::preload_all();
            let front: Vec<String> = keys.iter()
                .filter(|k| all || reg.autostart_keys.contains(k))
                .filter(|k| !self.docked.contains_key(*k) && Some(*k) != waiting.as_ref()).cloned().collect();
            let rest: Vec<String> = self.queue.iter().filter(|k| !front.contains(k)).cloned().collect();
            let mut q: Vec<String> = rest.iter().filter(|k| is_side(k)).cloned().collect();
            q.extend(front);
            q.extend(rest.into_iter().filter(|k| !is_side(k)));
            self.queue = q;
        }
        self.notify(false);
    }

    pub fn reload(&mut self, key: Option<&str>) {
        let k = key.map(String::from).or_else(|| self.current.clone());
        if let Some(e) = k.as_ref().and_then(|k| self.docked.get_mut(k)) {
            e.loaded.store(false, Ordering::Relaxed);
            e.was_loaded = false;
            e.fixes.clear(); // von Hand neu geladen: automatische Versuche wieder erlauben
            webapps::hard_reload(&e.wv); // ohne Cache, wie Strg+Umschalt+R
            self.notify(false);
        }
    }

    pub fn set_rect(&mut self, name: &str, r: (f64, f64, f64, f64)) {
        let side = is_side(name);
        let was = side && self.rect_of(name).is_some();
        if side {
            self.rect_side.insert(name.into(), r);
        } else {
            self.rect_ai = Some(r);
        }
        if side && !was && self.rect_of(name).is_some() && self.docked.contains_key(name) {
            self.slide = Some((name.into(), Instant::now(), -40.0)); // gleitet von links herein
            self.start_slide_timer();
        }
        if side
            && config::reg().side_web.iter().any(|k| k == name)
            && self.rect_of(name).is_some()
            && !self.docked.contains_key(name)
            && self.pending.as_ref().is_none_or(|p| p.0 != name)
            && !self.queue.iter().any(|k| k == name)
        {
            self.queue.insert(0, name.into()); // sichtbare Ansicht links zuerst laden
        }
        self.layout();
    }

    fn start_slide(&mut self, key: &str, prev: Option<&str>) {
        let Some(prev) = prev.filter(|p| *p != key) else { return };
        if self.rect_ai.is_none() {
            return;
        }
        let order = config::reg().ai_keys.clone();
        let (a, b) = (order.iter().position(|k| k == key), order.iter().position(|k| k == prev));
        let d = if matches!((a, b), (Some(a), Some(b)) if a > b) { 1.0 } else { -1.0 };
        self.slide = Some((key.into(), Instant::now(), d * 56.0));
        self.start_slide_timer();
    }

    fn start_slide_timer(&mut self) {
        if self.sliding {
            return;
        }
        self.sliding = true;
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_millis(16));
            let (tx, rx) = std::sync::mpsc::channel();
            with_dock(move |d| {
                let _ = tx.send(d.slide_tick());
            });
            if !rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false) {
                break;
            }
        });
    }

    fn slide_offset(&self, key: &str) -> f64 {
        match &self.slide {
            Some((k, t, off)) if k == key => {
                let p = t.elapsed().as_secs_f64() / SLIDE_S;
                if p < 1.0 { off * (1.0 - p).powi(3) } else { 0.0 }
            }
            _ => 0.0,
        }
    }

    /// ein Schritt der Gleit-Animation; false = fertig
    fn slide_tick(&mut self) -> bool {
        let done = match &self.slide {
            Some((k, t, _)) => {
                !(self.docked.contains_key(k) || self.foreign.contains_key(k)) || self.rect_of(k).is_none() || t.elapsed().as_secs_f64() >= SLIDE_S
            }
            None => true,
        };
        if done {
            self.slide = None;
            self.sliding = false;
            self.layout();
            return false;
        }
        self.layout();
        true
    }

    pub fn layout(&mut self) {
        let now = Instant::now();
        let lv = self.leaving.clone().filter(|l| now < l.1 && self.rect_ai.is_some());
        if lv.is_none() {
            self.leaving = None;
        }
        let keys: Vec<String> = self.docked.keys().cloned().collect();
        for k in keys {
            match self.rect_of(&k) {
                Some(r) => {
                    self.hidden_since.remove(&k);
                    self.set_asleep(&k, false);
                    let behind = self.reveal.as_ref().is_some_and(|x| x.0 == k) && lv.is_some();
                    let below = if behind { lv.as_ref().and_then(|l| self.docked.get(&l.0)).map(|e| e.hwnd) } else { None };
                    let off = if behind { 0.0 } else { self.slide_offset(&k) };
                    let pos = ((r.0 + off).round() as i32, r.1.round() as i32, r.2.round() as i32, r.3.round() as i32);
                    let Some(e) = self.docked.get_mut(&k) else { continue };
                    if e.placed != Some(pos) {
                        e.placed = Some(pos);
                        let _ = e.wv.set_bounds(tauri::Rect {
                            position: LogicalPosition::new(pos.0 as f64, pos.1 as f64).into(),
                            size: LogicalSize::new(pos.2 as f64, pos.3 as f64).into(),
                        });
                    }
                    // Reihenfolge nur bei Bedarf aendern (frueher bei jedem Schritt -> unnoetige Fensteraufrufe)
                    if !e.visible || behind || (below.is_none() && !e.on_top) {
                        let newly = !e.visible;
                        e.visible = true;
                        e.on_top = below.is_none();
                        if e.hwnd != 0 {
                            w32::show(e.hwnd, below);
                        } else {
                            let _ = e.wv.show();
                        }
                        if newly && e.loaded.load(Ordering::Relaxed) {
                            e.check_at = Some(now + Duration::from_millis(2500)); // gerade gezeigt: zeigt sie etwas?
                        }
                    }
                }
                None if lv.as_ref().is_some_and(|l| l.0 == k) => {} // liegt noch unter der neuen App, verschwindet gleich
                None => {
                    self.hidden_since.entry(k.clone()).or_insert(now);
                    if let Some(e) = self.docked.get_mut(&k) {
                        if e.visible {
                            e.visible = false;
                            e.on_top = false;
                            if e.hwnd != 0 {
                                w32::hide(e.hwnd);
                            } else {
                                let _ = e.wv.hide();
                            }
                        }
                    }
                }
            }
        }
        self.layout_foreign();
    }

    // -----------------------------------------------------------
    // Desktop-Apps im Dashboard (fremde Fenster, embed.rs)
    // -----------------------------------------------------------
    /// Tab angeklickt: Fenster suchen (App ggf. starten) und einhängen bzw. das eingehängte zeigen
    fn open_foreign(&mut self, key: &str) {
        self.failed.remove(key);
        let main = MAIN_HWND.load(Ordering::Relaxed);
        if let Some(f) = self.foreign.get_mut(key) {
            if crate::embed::alive(f.s.hwnd, main) {
                if f.closed {
                    // App hat ihr Fenster selbst geschlossen: über ihre Startadresse wieder öffnen lassen
                    f.closed = false;
                    if let Some(u) = config::reg().desktop.get(key) {
                        crate::system::launch(u);
                    }
                }
                let k = key.to_string();
                after(150, move |d| d.focus_foreign(&k));
                return;
            }
            self.foreign.remove(key);
        }
        if !self.grabbing.insert(key.into()) {
            return; // wird schon gesucht
        }
        let reg = config::reg();
        let (Some(dir), Some(uri)) = (reg.desk_dir.get(key).cloned(), reg.desktop.get(key).cloned()) else {
            self.grabbing.remove(key);
            return;
        };
        let k = key.to_string();
        std::thread::spawn(move || {
            // Hauptfenster = größenveränderbar; Startbilder (z. B. Discords Update-Fenster) zählen nicht – die
            // verschwinden gleich wieder, eingehängt sah das aus wie „App beendet“
            let mut hwnd = crate::embed::find_window(&dir, true);
            if hwnd.is_none() {
                // nicht offen (oder minimiert/im Infobereich): starten bzw. nach vorne holen lassen, auf das Fenster warten
                crate::system::launch(&uri);
                let until = Instant::now() + Duration::from_secs(45);
                while hwnd.is_none() && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(400));
                    hwnd = crate::embed::find_window(&dir, true);
                }
                if hwnd.is_some() {
                    std::thread::sleep(Duration::from_millis(800)); // kurz warten, dann das größte Fenster nehmen
                    hwnd = crate::embed::find_window(&dir, true).or(hwnd);
                } else {
                    hwnd = crate::embed::find_window(&dir, false); // App ohne größenveränderbares Fenster
                }
            }
            with_dock(move |d| d.adopt_foreign(&k, hwnd));
        });
    }

    fn adopt_foreign(&mut self, key: &str, hwnd: Option<isize>) {
        self.grabbing.remove(key);
        if self.stopped || !config::reg().desk_dir.contains_key(key) || self.foreign.contains_key(key) {
            self.notify(false);
            return;
        }
        let main = MAIN_HWND.load(Ordering::Relaxed);
        let taken = hwnd.is_some_and(|h| self.foreign.values().any(|f| f.s.hwnd == h)); // gehört schon einer anderen App
        let dir = config::reg().desk_dir.get(key).cloned().unwrap_or_default();
        match hwnd.filter(|_| !taken).and_then(|h| crate::embed::grab(h, main, &dir)) {
            Some(s) => {
                crate::log_info!("Desktop-App {key} ins Dashboard eingebettet");
                self.foreign.insert(key.into(), Foreign { s, placed: None, shown: false, closed: false, stale: true });
                if self.current.as_deref() == Some(key) && self.slide.is_none() && self.rect_ai.is_some() {
                    self.slide = Some((key.into(), Instant::now(), 56.0)); // gerade gefunden: von rechts hereingleiten
                    self.start_slide_timer();
                }
                self.layout();
                if self.current.as_deref() == Some(key) {
                    let k = key.to_string();
                    after(200, move |d| d.focus_foreign(&k));
                }
            }
            None => {
                crate::log_warn!("Desktop-App {key}: kein Fenster gefunden oder nicht einbettbar");
                self.failed.insert(key.into());
            }
        }
        self.notify(false);
    }

    /// eingebettete Fenster über die App-Fläche legen bzw. verstecken (Fläche in logischen Pixeln -> Bildschirmpixel)
    fn layout_foreign(&mut self) {
        if self.foreign.is_empty() {
            return;
        }
        let sf = app().get_window("main").and_then(|w| w.scale_factor().ok()).unwrap_or(1.0);
        let keys: Vec<String> = self.foreign.keys().cloned().collect();
        for k in keys {
            let r = self.rect_of(&k);
            let off = self.slide_offset(&k);
            let Some(f) = self.foreign.get_mut(&k) else { continue };
            match r.filter(|_| !f.closed) {
                Some(r) => {
                    let pos = (((r.0 + off) * sf).round() as i32, (r.1 * sf).round() as i32, (r.2 * sf).round() as i32, (r.3 * sf).round() as i32);
                    if !f.shown || f.placed != Some(pos) {
                        crate::embed::place(f.s.hwnd, pos);
                        f.placed = Some(pos);
                        f.shown = true;
                    }
                }
                None => {
                    if f.shown {
                        crate::embed::hide(f.s.hwnd);
                        f.shown = false;
                        f.stale = true;
                    }
                }
            }
        }
    }

    /// im Takt: beendete Apps austragen, selbst versteckte merken, verschobene zurücksetzen
    fn tick_foreign(&mut self) {
        if self.foreign.is_empty() {
            return;
        }
        let main = MAIN_HWND.load(Ordering::Relaxed);
        let gone: Vec<String> = self.foreign.iter().filter(|(_, f)| !crate::embed::alive(f.s.hwnd, main)).map(|(k, _)| k.clone()).collect();
        let mut changed = !gone.is_empty();
        for k in gone {
            self.foreign.remove(&k);
            crate::log_info!("Desktop-App {k} wurde beendet");
        }
        for f in self.foreign.values_mut() {
            if !f.shown {
                // versteckt, aber die App zeigt sich selbst wieder (z. B. Discord/Spotify fertig geladen nach dem
                // Einzug beim Start, oder über den Infobereich geöffnet): wieder verstecken und neu anordnen –
                // sonst läge sie an ihrer alten Stelle frei über dem Dashboard
                if crate::embed::self_visible(f.s.hwnd) {
                    crate::embed::hide(f.s.hwnd);
                    f.closed = false;
                    changed = true;
                    // hat sich die App dabei selbst den Fokus genommen, läge die Tastatur jetzt im versteckten Fenster
                    after(80, |d| d.focus_guard());
                }
                continue;
            }
            if !crate::embed::self_visible(f.s.hwnd) {
                f.closed = true; // z. B. „Schließen“ der App = in den Infobereich
                f.shown = false;
                f.stale = true;
                changed = true;
            } else if crate::embed::rect(f.s.hwnd, main) != f.placed {
                f.placed = None; // App hat sich verschoben/maximiert -> zurück an ihren Platz
                changed = true;
            }
        }
        if changed {
            self.layout();
            self.notify(false);
        }
    }

    /// eingebettete Fenster zurückgeben (nicht mehr gewünscht bzw. beim Beenden)
    fn release_foreign(&mut self, keep: impl Fn(&str) -> bool) {
        let drop: Vec<String> = self.foreign.keys().filter(|k| !keep(k)).cloned().collect();
        for k in drop {
            if let Some(f) = self.foreign.remove(&k) {
                crate::embed::release(&f.s, false);
            }
        }
    }

    /// Dashboard nicht benutzt (minimiert bzw. lange ohne Fokus): alles Web sparsam und in die Auslagerungsdatei
    fn idle_check(&mut self, now: Instant) {
        let after = crate::system::idle_secs();
        let win = app().get_window("main");
        let mini = win.as_ref().and_then(|w| w.is_minimized().ok()).unwrap_or(false);
        let used = !mini && win.as_ref().and_then(|w| w.is_focused().ok()).unwrap_or(true);
        if used {
            self.unused_since = None;
        } else if self.unused_since.is_none() {
            self.unused_since = Some(now);
        }
        let idle = after > 0 && ((after == 1 && mini) || (after > 1 && self.unused_since.is_some_and(|t| now.duration_since(t).as_secs() >= after)));
        if idle == self.idle {
            return;
        }
        self.idle = idle;
        crate::log_info!("Dashboard {}: Web-Apps {}", if idle { "nicht benutzt" } else { "wieder benutzt" }, if idle { "ausgelagert" } else { "normal" });
        for (k, e) in &self.docked {
            if !self.asleep.contains(k) {
                webapps::set_sleep(&e.wv, idle, false); // gezeigte Seiten nicht einfrieren, nur sparsam
            }
        }
        if idle {
            let mut seen = HashSet::new();
            let reg = crate::config::reg();
            for (k, e) in &self.docked {
                if seen.insert(reg.profiles.get(k).cloned().unwrap_or_default()) {
                    webapps::trim(&e.wv); // ein Aufruf je Profil (eigener Browser-Prozess)
                }
            }
        }
    }

    fn set_asleep(&mut self, key: &str, asleep: bool) {
        if asleep != self.asleep.contains(key) {
            if let Some(e) = self.docked.get(key) {
                webapps::set_sleep(&e.wv, asleep, asleep && crate::system::freeze());
                if asleep {
                    self.asleep.insert(key.into());
                } else {
                    self.asleep.remove(key);
                }
            }
        }
    }

    pub fn tick(&mut self) {
        if self.stopped {
            return;
        }
        self.tick_foreign();
        self.focus_guard();
        let gone: Vec<String> = self.docked.iter().filter(|(_, e)| app().get_webview(e.wv.label()).is_none()).map(|(k, _)| k.clone()).collect();
        for k in gone {
            self.docked.remove(&k);
            if self.current.as_deref() == Some(k.as_str()) {
                self.current = None;
            }
        }
        self.undocked.retain(|_, (_, w)| app().get_window(w).is_some());
        self.asleep.retain(|k| self.docked.contains_key(k));
        self.hidden_since.retain(|k, _| self.docked.contains_key(k));
        let now = Instant::now();
        let sleep_after = crate::system::sleep_secs(); // Einstellungen → Dashboard (0 = nie)
        let keep_page = crate::system::keep_page();
        let sleepers: Vec<String> = self
            .docked
            .iter()
            .filter(|(k, e)| {
                // im Arbeitsspeicher bleibt die gezeigte Seite bzw. der Arbeitsbereich; der Rest schläft nach der eingestellten Zeit
                sleep_after > 0
                    && !is_side(k)
                    && (if keep_page { self.current.as_deref() != Some(k.as_str()) } else { self.workspace.as_ref().is_some_and(|w| !w.contains(*k)) })
                    && self.hidden_since.get(*k).is_some_and(|t| now.duration_since(*t) > Duration::from_secs(sleep_after))
                    && e.loaded.load(Ordering::Relaxed)
            })
            .map(|(k, _)| k.clone())
            .collect();
        for k in sleepers {
            self.set_asleep(&k, true);
        }
        self.idle_check(now);
        self.schedule_checks(now);
        self.net_check(now);
        if let Some((key, until, _)) = &self.pending {
            if Instant::now() > *until {
                crate::log_warn!("App {key} hat sich nicht rechtzeitig gemeldet");
                self.pending = None;
            }
        } else if !self.queue.is_empty() && crate::net::known() && !crate::net::offline() {
            let k = self.queue.remove(0);
            self.open(&k, false);
        }
        self.notify(true);
    }

    /// Apps, die ohne Netz geladen wurden (Fehlerseite): alle 15 s pruefen, ob ihre Seite wieder erreichbar ist,
    /// und sie dann neu laden. Schlafende Apps erst nach dem Wecken.
    fn net_check(&mut self, now: Instant) {
        if crate::net::offline() || self.net_busy || self.net_at.is_some_and(|t| now.duration_since(t) < Duration::from_secs(15)) {
            return;
        }
        let reg = config::reg();
        let Some(url) = self
            .docked
            .iter()
            .filter(|(k, e)| e.offline.load(Ordering::Relaxed) && !self.asleep.contains(*k))
            .find_map(|(k, _)| reg.urls.get(k).filter(|u| u.starts_with("http")).cloned())
        else {
            return;
        };
        self.net_at = Some(now);
        self.net_busy = true;
        std::thread::spawn(move || {
            let ok = crate::util::reachable(&url);
            with_dock(move |d| {
                d.net_busy = false;
                if ok {
                    d.reload_offline();
                }
            });
        });
    }

    /// Apps mit Fehlerseite (ohne Netz geladen) neu laden
    fn reload_offline(&mut self) {
        let mut n = 0;
        for (k, e) in self.docked.iter_mut() {
            if e.offline.load(Ordering::Relaxed) && !self.asleep.contains(k) {
                e.offline.store(false, Ordering::Relaxed);
                e.loaded.store(false, Ordering::Relaxed);
                e.was_loaded = false;
                let _ = e.wv.reload();
                n += 1;
            }
        }
        if n > 0 {
            crate::log_info!("Netz wieder da - {n} App(s) neu geladen");
        }
        self.notify(false);
    }

    /// Sichtbare Ansichten auf leere Anzeige pruefen: kurz nach dem Laden bzw. Zeigen und danach alle 45 s
    fn schedule_checks(&mut self, now: Instant) {
        if !crate::system::auto_fix() {
            return; // in den Einstellungen abgeschaltet
        }
        // Fenster minimiert oder versteckt: Vorschaubilder waeren leer -> nicht pruefen
        let shown = app()
            .get_window("main")
            .map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
            .unwrap_or(false);
        let mut due = Vec::new();
        let mut hung = Vec::new();
        for (k, e) in self.docked.iter_mut() {
            let l = e.loaded.load(Ordering::Relaxed);
            if l && !e.was_loaded {
                e.check_at = Some(now + Duration::from_secs(4)); // fertig geladen: gleich einmal ansehen
            }
            e.was_loaded = l;
            if e.checking {
                // Seite liefert kein Bild (Renderer haengt) -> wie leer behandeln
                if e.last_check.is_some_and(|t| now.duration_since(t) > Duration::from_secs(12)) {
                    e.checking = false;
                    hung.push((k.clone(), e.wv.label().to_string()));
                }
                continue;
            }
            if !l || !e.visible || !shown {
                continue;
            }
            if e.check_at.is_none() && e.last_check.is_none_or(|t| now.duration_since(t) > Duration::from_secs(45)) {
                e.check_at = Some(now);
            }
            if e.check_at.is_some_and(|t| now >= t) {
                e.check_at = None;
                e.checking = true;
                e.last_check = Some(now);
                due.push((k.clone(), e.wv.clone()));
            }
        }
        for (k, label) in hung {
            if let Some(e) = self.docked.get_mut(&k) {
                e.checking = true; // blank_result setzt es zurueck
                e.nudged = true; // haengt: gleich hart neu laden
            }
            self.blank_result(&k, &label, Some(true));
        }
        if !shown {
            return;
        }
        for (k, wv) in due {
            let label = wv.label().to_string();
            webapps::check_blank(&wv, move |blank| {
                with_dock(move |d| d.blank_result(&k, &label, blank));
            });
        }
    }

    /// Ergebnis der Pruefung: leer -> erst neu zeichnen lassen, beim zweiten Mal hart neu laden
    fn blank_result(&mut self, key: &str, label: &str, blank: Option<bool>) {
        let Some(e) = self.docked.get_mut(key).filter(|e| e.wv.label() == label) else { return };
        e.checking = false;
        // kein Bild auswertbar (z. B. Fenster gerade minimiert): lieber nichts tun; echtes Haengen faengt schedule_checks ab
        let blank = blank.unwrap_or(false);
        if !blank || !e.visible {
            e.nudged = false;
            return;
        }
        if !e.nudged {
            // manchmal zeichnet WebView2 nach dem Zeigen nicht neu -> Groesse kurz aendern, gleich nochmal pruefen
            e.nudged = true;
            crate::log_info!("{key} wirkt leer - neu zeichnen, dann nochmal pruefen");
            if let Some(p) = e.placed {
                let _ = e.wv.set_bounds(tauri::Rect {
                    position: LogicalPosition::new(p.0 as f64, p.1 as f64).into(),
                    size: LogicalSize::new((p.2 - 1).max(1) as f64, p.3 as f64).into(),
                });
                e.placed = None; // naechstes layout() setzt die richtige Groesse
            }
            e.check_at = Some(Instant::now() + Duration::from_millis(1500));
            after(60, |d| d.layout());
            return;
        }
        e.nudged = false;
        let now = Instant::now();
        e.fixes.retain(|t| now.duration_since(*t) < Duration::from_secs(600));
        if e.fixes.len() >= MAX_FIXES {
            crate::log_warn!("{key} zeigt weiterhin nichts an - kein weiterer automatischer Neustart");
            e.last_check = Some(now + Duration::from_secs(300)); // eine Weile in Ruhe lassen
            return;
        }
        e.fixes.push(now);
        crate::log_info!("{key} zeigt nichts an - wird neu geladen (Strg+Umschalt+R)");
        e.loaded.store(false, Ordering::Relaxed);
        e.was_loaded = false;
        webapps::hard_reload(&e.wv);
        self.notify(false);
    }

    /// Status an die Seite melden (Tabs zeigen: geladen / laedt), nur bei Aenderung oder alle ~3 s
    fn notify(&mut self, from_tick: bool) {
        let loading = self.pending.as_ref().map(|p| p.0.clone()).filter(|k| !is_side(k));
        let mut docked: Vec<&String> = self.docked.keys().collect();
        docked.sort();
        let mut loaded: Vec<&String> = self.docked.iter().filter(|(_, e)| e.loaded.load(Ordering::Relaxed)).map(|(k, _)| k).collect();
        loaded.sort();
        let mut undocked: Vec<&String> = self.undocked.keys().chain(self.redocking.keys()).collect();
        undocked.sort();
        let mut foreign: Vec<&String> = self.foreign.iter().filter(|(_, f)| !f.closed).map(|(k, _)| k).collect();
        foreign.sort();
        let mut grabbing: Vec<&String> = self.grabbing.iter().collect();
        grabbing.sort();
        let mut failed: Vec<&String> = self.failed.iter().collect();
        failed.sort();
        let mut offline: Vec<&String> = self.docked.iter().filter(|(_, e)| e.offline.load(Ordering::Relaxed)).map(|(k, _)| k).collect();
        offline.sort();
        let st = json!({"docked": docked, "current": self.current, "loaded": loaded, "loading": loading, "undocked": undocked,
                        "foreign": foreign, "grabbing": grabbing, "failed": failed, "offline": offline, "online": crate::net::json(),
                        "queue": self.queue.iter().filter(|k| !is_side(k)).collect::<Vec<_>>()});
        let js = st.to_string();
        if from_tick {
            self.n += 1;
        }
        if js == self.last_notify && (!self.n.is_multiple_of(10) || !from_tick) {
            return;
        }
        self.last_notify = js.clone();
        if let Some(m) = &self.main {
            let _ = m.eval(format!("window.onAiDock&&window.onAiDock({js})"));
        }
    }

    /// Gerade gezeigte App als eigenes Fenster loesen. Das Fenster bekommt eine eigene, frisch geladene Ansicht
    /// (gleiches Anmelde-Profil, aktuelle Adresse); die angedockte wird geschlossen. Bewusst KEIN Umhaengen per
    /// reparent: Tauri haelt dabei eine Sperre der Ansicht, bis der Hauptthread fertig ist - griff der Hauptthread
    /// gleichzeitig auf dieselbe Ansicht zu (Leer-Pruefung, Lage), hing das ganze Dashboard.
    pub fn undock(&mut self) {
        if let Some(k) = self.current.clone().filter(|k| self.foreign.contains_key(k)) {
            // eingebettete Desktop-App: Fenster zurückgeben und nach vorne holen
            self.current = None;
            if let Some(f) = self.foreign.remove(&k) {
                crate::embed::release(&f.s, true);
            }
            self.layout();
            self.notify(false);
            return;
        }
        let Some(k) = self.current.take() else { return };
        self.detach(k, false);
    }

    /// Anmelden in großem Fenster: App oder Seitenleisten-Seite (To Do, Notizen, Kalender) vorübergehend als
    /// eigenes, ausreichend großes Fenster öffnen – in der schmalen Seitenleiste passen Anmeldeseiten oft nicht.
    /// Gleiches Profil, also bleibt die Anmeldung danach im Dashboard. Schließen holt sie zurück.
    pub fn signin(&mut self, k: String) {
        if let Some((_, w)) = self.undocked.get(&k) {
            if let Some(w) = app().get_window(w) {
                let _ = w.set_focus();
            }
            return;
        }
        if self.current.as_deref() == Some(k.as_str()) {
            self.current = None;
        }
        self.queue.retain(|x| x != &k);
        self.detach(k, true);
    }

    /// Angedockte Ansicht schließen und die App frisch in einem eigenen Fenster öffnen (gleiches Profil).
    /// `signin`: auch wenn sie noch nicht geladen ist (dann aus der gespeicherten Adresse), Titel „Anmelden“.
    fn detach(&mut self, k: String, signin: bool) {
        self.set_asleep(&k, false);
        let e = self.docked.remove(&k);
        if e.is_none() && !signin {
            return;
        }
        self.asleep.remove(&k);
        self.hidden_since.remove(&k);
        let was_loaded = e.is_some();
        let url = e.as_ref().and_then(|e| e.wv.url().ok()).filter(|u| matches!(u.scheme(), "http" | "https"))
            .or_else(|| config::reg().urls.get(&k).and_then(|u| webapps::web_url(u)));
        if let Some(e) = e {
            let _ = e.wv.close();
        }
        let Some(url) = url else {
            self.layout();
            self.notify(false);
            return;
        };
        if signin && !was_loaded && !is_side(&k) {
            self.signin_only.insert(k.clone());
        }
        let n = webapps::next_n();
        let (wlabel, vlabel) = (format!("undock-{n}"), format!("u-{k}-{n}"));
        self.undocked.insert(k.clone(), (vlabel.clone(), wlabel.clone()));
        let title = if signin {
            txf!("programm.anmeldenFensterSchliessen", name = title_of(&k))
        } else {
            txf!("programm.schliessenHoltAppIns", name = title_of(&k))
        };
        let profile = webapps::web_profile(&k);
        std::thread::spawn(move || {
            let res = (|| -> tauri::Result<()> {
                let win = tauri::window::WindowBuilder::new(app(), &wlabel)
                    .title(title)
                    .inner_size(1100.0, 820.0)
                    .min_inner_size(300.0, 300.0)
                    .center()
                    .theme(Some(tauri::Theme::Dark))
                    .build()?;
                let kk = k.clone();
                win.on_window_event(move |ev| {
                    if let tauri::WindowEvent::Destroyed = ev {
                        let k = kk.clone();
                        with_dock(move |d| d.come_back(&k));
                    }
                });
                let b = webapps::build(&vlabel, webapps::Opts { url, profile, compact: false, store: false });
                let (target, started) = (b.target.clone(), b.started.clone());
                win.add_child(b.builder.auto_resize(), LogicalPosition::new(0.0, 0.0), tauri::LogicalSize::new(1100.0, 820.0))?;
                webapps::watchdog(vlabel, target, started);
                let _ = win.set_focus();
                Ok(())
            })();
            if let Err(err) = res {
                crate::log_warn!("App {k} nicht als Fenster geloest: {err}");
                if let Some(w) = app().get_window(&wlabel) {
                    let _ = w.destroy();
                }
                with_dock(move |d| d.come_back(&k));
            }
        });
        self.layout();
        self.notify(false);
    }

    /// Geloeste App wieder ins Dashboard holen: Fenster schliessen, die App wird im Dashboard frisch geladen
    /// (Anmeldung bleibt, sie liegt im Profilordner). `show` = danach zeigen (Tab angeklickt), sonst nur im
    /// Hintergrund vorladen (Fenster geschlossen).
    fn redock(&mut self, key: &str, show: bool) {
        let Some((_, wlabel)) = self.undocked.remove(key) else { return };
        self.signin_only.remove(key);
        let k = key.to_string();
        self.redocking.insert(k.clone(), show);
        std::thread::spawn(move || {
            if let Some(w) = app().get_window(&wlabel) {
                let _ = w.destroy(); // loest Destroyed aus -> come_back findet nichts mehr und tut nichts
            }
            with_dock(move |d| d.redocked(&k));
        });
    }

    fn redocked(&mut self, key: &str) {
        let show = self.redocking.remove(key).unwrap_or(false);
        if self.stopped {
            return;
        }
        self.open(key, show);
        self.notify(false);
    }

    /// Fenster einer geloesten App geschlossen: zurueck ins Dashboard, ohne die gerade gezeigte App zu wechseln
    fn come_back(&mut self, key: &str) {
        if !self.undocked.contains_key(key) {
            return;
        }
        if self.stopped {
            self.undocked.remove(key);
            return;
        }
        if self.signin_only.remove(key) {
            // nur zum Anmelden geöffnet: nicht nachladen – lädt beim nächsten Klick mit der neuen Anmeldung
            if let Some((_, w)) = self.undocked.remove(key) {
                std::thread::spawn(move || {
                    if let Some(w) = app().get_window(&w) {
                        let _ = w.destroy();
                    }
                });
            }
            self.notify(false);
            return;
        }
        self.redock(key, false);
    }
    /// Einstellungen oder Erweiterungen geaendert: entfernte Apps schliessen, geaenderte neu starten,
    /// die gerade gezeigte App danach wieder zeigen
    pub fn apps_changed(&mut self) {
        let reg = config::reg();
        let mut keys: HashSet<String> = reg.ai_keys.iter().cloned().collect();
        keys.extend(reg.side_web.iter().cloned());
        let shown = self.current.clone();
        let emb: HashSet<String> = reg.desk_dir.keys().cloned().collect();
        self.release_foreign(|k| emb.contains(k)); // nicht mehr „im Dashboard“ -> Fenster zurückgeben
        self.failed.retain(|k| emb.contains(k));
        // geloeste Fenster entfernter oder geaenderter Apps schliessen (werden bei Bedarf neu geladen)
        let gone: Vec<String> = self.undocked.keys().filter(|k| !keys.contains(*k) || self.sigs.get(*k) != Some(&sig(k))).cloned().collect();
        for k in gone {
            if let Some((_, wlabel)) = self.undocked.remove(&k) {
                std::thread::spawn(move || {
                    if let Some(w) = app().get_window(&wlabel) {
                        let _ = w.destroy();
                    }
                });
            }
        }
        let stale: Vec<String> = self.docked.keys().filter(|k| !keys.contains(*k) || self.sigs.get(*k) != Some(&sig(k))).cloned().collect();
        for k in &stale {
            if let Some(e) = self.docked.remove(k) {
                let _ = e.wv.close();
            }
            self.asleep.remove(k);
            if self.current.as_ref() == Some(k) {
                self.current = None;
            }
        }
        self.queue.retain(|k| keys.contains(k));
        if self.pending.as_ref().is_some_and(|p| !keys.contains(&p.0)) {
            self.pending = None;
        }
        let mut list: Vec<String> = reg.side_web.clone();
        if crate::settings::autostart_enabled() {
            list.extend(reg.autostart_keys.iter().cloned());
        }
        self.autostart(list);
        if let Some(s) = shown.filter(|s| stale.contains(s) && keys.contains(s)) {
            self.open(&s, true);
        }
        self.notify(false);
    }

    /// Vollbild ein/aus (entprellt: F11 kann ueber Seite und Hotkey gleichzeitig ankommen)
    pub fn toggle_fs(&mut self) {
        if self.fs_at.is_some_and(|t| t.elapsed() < Duration::from_millis(400)) {
            return;
        }
        self.fs_at = Some(Instant::now());
        let Some(win) = app().get_window("main") else { return };
        if win.is_fullscreen().unwrap_or(false) {
            let _ = win.set_fullscreen(false);
            if self.max_before_fs {
                let _ = win.maximize();
            }
        } else {
            self.max_before_fs = win.is_maximized().unwrap_or(false);
            let _ = win.set_fullscreen(true);
        }
        for ms in [0, 120, 450] {
            after(ms, |d| d.push_fs_state());
        }
    }

    /// Seite ueber den Vollbild-Zustand informieren und die Flaechen neu messen lassen
    pub fn push_fs_state(&mut self) {
        let fs = app().get_window("main").and_then(|w| w.is_fullscreen().ok()).unwrap_or(false);
        if let Some(m) = &self.main {
            let _ = m.eval(format!("window.onFs&&window.onFs({fs});window.aioRelayout&&window.aioRelayout()"));
        }
    }
}

// ---------------------------------------------------------------
// Aufrufe von aussen
// ---------------------------------------------------------------
pub fn apps_changed() {
    if is_embedded() {
        with_dock(|d| d.apps_changed());
    }
}

/// Dashboard-Seite ist da: Zustand anlegen, Takt (300 ms) starten
pub fn init(main: Webview) {
    // Fenster der Dashboard-Seite gleich ermitteln (für den Fokus-Wächter); with_webview braucht den Hauptthread
    let m2 = main.clone();
    std::thread::spawn(move || DASH_HWND.store(container_hwnd(&m2), Ordering::Relaxed));
    #[cfg(windows)]
    watch_clicks(MAIN_HWND.load(Ordering::Relaxed));
    DOCK.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Dock::default).main = Some(main);
    EMBEDDED.store(true, Ordering::Relaxed);
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(300));
        with_dock(|d| d.tick());
    });
    // Apps beim Start im Hintergrund laden (To Do zuerst)
    after(1500, |d| {
        let reg = config::reg();
        let mut list: Vec<String> = reg.side_web.clone();
        if crate::settings::autostart_enabled() {
            list.extend(reg.autostart_keys.iter().cloned());
        }
        d.autostart(list);
    });
    // eingebettete Desktop-Apps mit „Beim Start laden“: wie Web-Apps gleich einziehen (laufende holen, sonst starten).
    // Nur beim Start – nach dem Speichern der Einstellungen würde es sonst eine selbst beendete App wieder starten.
    after(2500, |d| {
        if !crate::settings::autostart_enabled() {
            return;
        }
        let reg = config::reg();
        let keys: Vec<String> = reg.apps.iter()
            .filter(|a| a["start"] == serde_json::Value::Bool(true))
            .map(|a| a["key"].as_str().unwrap_or_default().to_string())
            .filter(|k| reg.desk_dir.contains_key(k))
            .collect();
        for k in keys {
            if !d.foreign.contains_key(&k) && !d.grabbing.contains(&k) {
                d.open_foreign(&k);
            }
        }
    });
}

/// Offene Ansichten mit dem Datenordner ihres Anmelde-Profils; "ui" = die Dashboard-Seite selbst
pub fn live_views() -> Vec<(String, Webview)> {
    let (tx, rx) = std::sync::mpsc::channel();
    with_dock(move |d| {
        let mut v: Vec<(String, Webview)> = d.docked.iter().map(|(k, e)| (webapps::web_profile(k), e.wv.clone())).collect();
        v.extend(d.undocked.iter().filter_map(|(k, (v, _))| Some((webapps::web_profile(k), app().get_webview(v)?))));
        if let Some(m) = &d.main {
            v.push(("ui".into(), m.clone()));
        }
        let _ = tx.send(v);
    });
    rx.recv_timeout(Duration::from_secs(3)).unwrap_or_default()
}

/// JavaScript in der Dashboard-Seite ausführen (z. B. „sofort neu abfragen“); verworfen, solange sie nicht da ist
pub fn page_js(js: String) {
    with_dock(move |d| {
        if let Some(m) = &d.main {
            let _ = m.eval(js);
        }
    });
}

/// Offene Ansichten nach Datenordner gruppiert: (Ordner, App-Namen, eine Ansicht des Ordners); "ui" = Dashboard-Seite.
/// Für die Arbeitsspeicher-Anzeige: alle Ansichten eines Ordners teilen sich dieselben Browser-Prozesse.
pub fn views_by_profile() -> Vec<(String, Vec<String>, Webview)> {
    let (tx, rx) = std::sync::mpsc::channel();
    with_dock(move |d| {
        let reg = config::reg();
        let title = |k: &str| reg.titles.get(k).cloned().unwrap_or_else(|| k.to_string());
        let mut out: Vec<(String, Vec<String>, Webview)> = Vec::new();
        let mut add = |dir: String, name: String, wv: Webview| match out.iter_mut().find(|x| x.0 == dir) {
            Some(x) => x.1.push(name),
            None => out.push((dir, vec![name], wv)),
        };
        let mut keys: Vec<&String> = d.docked.keys().collect();
        keys.sort();
        for k in keys {
            add(webapps::web_profile(k), title(k), d.docked[k].wv.clone());
        }
        for (k, (v, _)) in &d.undocked {
            if let Some(wv) = app().get_webview(v) {
                add(webapps::web_profile(k), title(k), wv);
            }
        }
        if let Some(m) = &d.main {
            out.push(("ui".into(), Vec::new(), m.clone()));
        }
        let _ = tx.send(out);
    });
    rx.recv_timeout(Duration::from_secs(3)).unwrap_or_default()
}

/// Alle offenen Apps eines Profils (oder aller Profile) neu laden, z. B. nach dem Loeschen der Cookies
pub fn reload_profile(profile: Option<String>) {
    with_dock(move |d| {
        let keys: Vec<String> = d.docked.keys().filter(|k| profile.as_ref().is_none_or(|p| &webapps::web_profile(k) == p)).cloned().collect();
        for k in keys {
            d.reload(Some(&k));
        }
    });
}

/// Dashboard nach vorne holen (Klick auf eine Benachrichtigung)
#[cfg_attr(test, allow(dead_code))]
pub fn to_front() {
    with_dock(|_| {
        if let Some(w) = app().get_window("main") {
            if w.is_minimized().unwrap_or(false) {
                let _ = w.unminimize();
            }
            let _ = w.set_focus();
        }
    });
}

/// Beim Beenden: nichts mehr nachladen
pub fn stop() {
    if let Some(d) = DOCK.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        d.stopped = true;
        d.queue.clear();
        d.pending = None;
        d.release_foreign(|_| false); // eingebettete Desktop-Apps bekommen ihr Fenster zurück
    }
}

/// Seiten-Meldungen fuer Flaechen kommen schnell hintereinander; alte Meldungen (kleinere Nummer derselben
/// Seite) werden verworfen, sonst koennte ein App-Fenster falsch landen.
static HOLE_SEQ: Mutex<Option<HashMap<String, (String, i64)>>> = Mutex::new(None);

fn hole_is_newer(m: &mut HashMap<String, (String, i64)>, name: &str, sid: &str, seq: Option<i64>) -> bool {
    let Some(seq) = seq else { return true }; // alte Seite ohne Nummer: wie bisher annehmen
    if let Some(last) = m.get(name) {
        if last.0 == sid && seq <= last.1 {
            return false;
        }
    }
    m.insert(name.into(), (sid.into(), seq));
    true
}

fn number(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
    .filter(|f: &f64| f.is_finite())
}

/// /api/ui/* : Signale der Seite an das Fenster
pub fn api_ui(r: &Req, rest: &[&str]) -> Resp {
    if !is_embedded() {
        return status(404, "n/a");
    }
    match rest {
        ["ai", key] => {
            if !config::reg().ai_keys.iter().any(|k| k == key) {
                return status(404, "n/a");
            }
            let k = key.to_string();
            with_dock(move |d| d.open(&k, true));
            status(200, "ok")
        }
        ["workspace"] => {
            let data = r.json();
            let reg = config::reg();
            let keys: Vec<String> = data
                .get("keys")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|k| k.as_str())
                .filter(|k| reg.ai_keys.iter().any(|x| x == k))
                .map(String::from)
                .collect();
            let preload = data.get("preload").is_some_and(crate::util::truthy);
            with_dock(move |d| d.set_workspace(keys, preload));
            status(200, "ok")
        }
        ["hole"] => {
            let data = r.json();
            let vals: Option<Vec<f64>> = ["x", "y", "w", "h"].iter().map(|k| number(data.get(*k)).map(|f| f.round_ties_even())).collect();
            let Some(v) = vals else { return status(400, "bad") };
            let name = data.get("name").and_then(Value::as_str).and_then(|n| SIDE.iter().find(|s| **s == n).copied()).unwrap_or("ai");
            let seq = data.get("seq").and_then(|s| if s.is_boolean() { None } else { s.as_i64() });
            let sid = crate::util::py_str(data.get("sid").unwrap_or(&json!("")));
            // pruefen und weitergeben in einem Schritt -> Reihenfolge bleibt erhalten
            let mut g = HOLE_SEQ.lock().unwrap_or_else(|e| e.into_inner());
            if !hole_is_newer(g.get_or_insert_with(HashMap::new), name, &sid, seq) {
                return status(200, "stale");
            }
            let rect = (v[0], v[1], v[2], v[3]);
            with_dock(move |d| d.set_rect(name, rect));
            status(200, "ok")
        }
        ["fullscreen"] => {
            with_dock(|d| d.toggle_fs());
            status(200, "ok")
        }
        ["reload"] => {
            with_dock(|d| d.reload(None));
            status(200, "ok")
        }
        ["todo_reload"] => {
            with_dock(|d| d.reload(Some("todo")));
            status(200, "ok")
        }
        ["reload", k] if is_side(k) => {
            let k = k.to_string();
            with_dock(move |d| d.reload(Some(&k)));
            status(200, "ok")
        }
        ["undock"] => {
            with_dock(|d| d.undock());
            status(200, "ok")
        }
        // Anmelden im großen Fenster (Einrichtung, Einstellungen): App-Kennung oder todo/notes/cal
        ["signin", k] => {
            let reg = config::reg();
            let ok = reg.ai_keys.iter().any(|x| x == k) && !reg.desk_dir.contains_key(*k) || reg.side_web.iter().any(|x| x == k);
            if !ok {
                return status(404, "unknown");
            }
            let k = k.to_string();
            with_dock(move |d| d.signin(k));
            status(200, "ok")
        }
        // Timer abgelaufen: Taskleisten-Symbol blinken lassen (nur wenn das Fenster nicht vorne ist)
        ["attention"] => {
            with_dock(|_| {
                if let Some(w) = app().get_window("main") {
                    if !w.is_focused().unwrap_or(false) {
                        let _ = w.request_user_attention(Some(tauri::UserAttentionType::Critical));
                    }
                }
            });
            status(200, "ok")
        }
        _ => status(404, "n/a"),
    }
}

/// Browser-Modus (Seite im normalen Browser geoeffnet): App als eigenes Fenster oeffnen bzw. nach vorne holen
pub fn api_open(key: &str) -> Resp {
    match webapps::open_app_window(key) {
        None => status(404, "unknown"),
        Some(true) => status(200, "focused"),
        Some(false) => status(200, "ok"),
    }
}

// ---------------------------------------------------------------
// F11 gehoert dem Dashboard, solange es im Vordergrund ist - auch wenn gerade eine App-Ansicht den
// Tastaturfokus hat (sonst bekaeme die Webseite die Taste)
// ---------------------------------------------------------------
pub fn start_f11_hotkey() {
    #[cfg(windows)]
    std::thread::Builder::new()
        .name("f11".into())
        .spawn(|| {
            use windows::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, MOD_NOREPEAT, VK_F11};
            use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, PeekMessageW, MSG, PM_REMOVE, WM_HOTKEY};
            const ID: i32 = 0xA11;
            let mut on = false;
            let mut n = 0u32;
            loop {
                std::thread::sleep(Duration::from_millis(50));
                n += 1;
                if n.is_multiple_of(5) {
                    let fg = unsafe { GetForegroundWindow() }.0 as isize;
                    let want = fg != 0 && fg == MAIN_HWND.load(Ordering::Relaxed);
                    if want != on {
                        on = if want {
                            unsafe { RegisterHotKey(None, ID, MOD_NOREPEAT, VK_F11.0 as u32) }.is_ok()
                        } else {
                            unsafe {
                                let _ = UnregisterHotKey(None, ID);
                            }
                            false
                        };
                    }
                }
                let mut msg = MSG::default();
                while unsafe { PeekMessageW(&mut msg, None, WM_HOTKEY, WM_HOTKEY, PM_REMOVE) }.as_bool() {
                    if msg.wParam.0 as i32 == ID {
                        with_dock(|d| d.toggle_fs());
                    }
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn geaenderte_app_wird_neu_geoeffnet() {
        // (gewollt, frei = nicht schon angedockt/geloest/beendet, unveraendert)
        assert_eq!(adopt_plan(true, true, true), Adopt::Take);
        assert_eq!(adopt_plan(true, true, false), Adopt::Reopen, "sonst bleibt der Tab leer");
        for same in [true, false] {
            assert_eq!(adopt_plan(false, true, same), Adopt::Drop, "entfernt");
            assert_eq!(adopt_plan(true, false, same), Adopt::Drop, "keine zweite Kopie");
        }
    }
}
