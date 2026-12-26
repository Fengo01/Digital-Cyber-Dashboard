//! Desktop-Apps im Dashboard: das Hauptfenster einer installierten App (z. B. Spotify) wird als Kindfenster in das
//! Dashboard-Fenster gehängt (SetParent), ohne Rahmen genau über die App-Fläche gelegt und beim Wechsel versteckt.
//! Beim Lösen (⧉), beim Umstellen auf „eigenes Fenster“ und beim Beenden bekommt die App ihr Fenster mit den alten
//! Stilen und der alten Lage zurück. Gefunden wird das Fenster über den Programmordner der App (aus der
//! Windows-Verknüpfung ihres Adress-Schemas, system::desktop_dir).
//! Achtung: wird das Dashboard hart beendet (Taskmanager, taskkill /f), zerstört Windows das eingehängte Fenster mit.
#![cfg_attr(not(windows), allow(dead_code, unused_variables))]
use std::path::Path;

/// Zustand des Fensters vor dem Einhängen
pub struct Saved {
    pub hwnd: isize,
    parent: isize,
    style: isize,
    exstyle: isize,
    #[cfg(windows)]
    placement: windows::Win32::UI::WindowsAndMessaging::WINDOWPLACEMENT,
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::collections::HashMap;
    use windows::core::{BOOL, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows::Win32::UI::WindowsAndMessaging::*;

    fn h(x: isize) -> HWND {
        HWND(x as *mut _)
    }

    fn exe_of(pid: u32) -> Option<String> {
        unsafe {
            let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut n = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(p, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut n).is_ok();
            let _ = CloseHandle(p);
            ok.then(|| String::from_utf16_lossy(&buf[..n as usize]))
        }
    }

    fn in_dir(pid: u32, dir: &str) -> bool {
        exe_of(pid).is_some_and(|e| e.to_lowercase().starts_with(dir))
    }

    fn dir_key(dir: &Path) -> String {
        let mut d = dir.to_string_lossy().to_lowercase();
        // ein einzelnes Programm (z. B. aus dem Windows-Ordner) statt eines Programmordners: genau diese .exe
        if !d.ends_with('\\') && !d.ends_with(".exe") {
            d.push('\\');
        }
        d
    }

    struct Find {
        dir: String,
        me: u32,
        seen: HashMap<u32, bool>,
        best: Option<(isize, i64)>,
        /// nur Fenster, deren Groesse man aendern kann (Hauptfenster; Startbilder wie Discords Updater nicht)
        main_only: bool,
    }

    unsafe extern "system" fn each(w: HWND, l: LPARAM) -> BOOL {
        let c = unsafe { &mut *(l.0 as *mut Find) };
        unsafe {
            let ex = GetWindowLongPtrW(w, GWL_EXSTYLE);
            if c.main_only && GetWindowLongPtrW(w, GWL_STYLE) & WS_THICKFRAME.0 as isize == 0 {
                return BOOL(1);
            }
            if !IsWindowVisible(w).as_bool() || GetWindow(w, GW_OWNER).is_ok_and(|o| !o.is_invalid()) || ex & WS_EX_TOOLWINDOW.0 as isize != 0 {
                return BOOL(1);
            }
            let mut r = RECT::default();
            if GetWindowRect(w, &mut r).is_err() {
                return BOOL(1);
            }
            if IsIconic(w).as_bool() {
                // minimiert ist das Fenster nur ein kleiner Streifen (z. B. Discord 160×28): die normale Größe zählt,
                // grab() stellt es beim Einhängen wieder her
                let mut p = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
                if GetWindowPlacement(w, &mut p).is_ok() {
                    r = p.rcNormalPosition;
                }
            }
            let (bw, bh) = ((r.right - r.left) as i64, (r.bottom - r.top) as i64);
            if bw < 300 || bh < 200 {
                return BOOL(1);
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(w, Some(&mut pid));
            if pid == 0 || pid == c.me {
                return BOOL(1);
            }
            let dir = c.dir.clone();
            let ours = *c.seen.entry(pid).or_insert_with(|| in_dir(pid, &dir));
            if ours && c.best.is_none_or(|b| bw * bh > b.1) {
                c.best = Some((w.0 as isize, bw * bh));
            }
        }
        BOOL(1)
    }

    /// größtes sichtbares Hauptfenster eines Programms aus diesem Ordner; `main_only` = nur größenveränderbare
    pub fn find_window(dir: &Path, main_only: bool) -> Option<isize> {
        let mut c = Find { dir: dir_key(dir), me: std::process::id(), seen: HashMap::new(), best: None, main_only };
        unsafe {
            let _ = EnumWindows(Some(each), LPARAM(&mut c as *mut Find as isize));
        }
        c.best.map(|b| b.0)
    }

    const FRAME: WINDOW_STYLE = WINDOW_STYLE(WS_POPUP.0 | WS_CAPTION.0 | WS_THICKFRAME.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0);
    const FRAME_EX: WINDOW_EX_STYLE =
        WINDOW_EX_STYLE(WS_EX_APPWINDOW.0 | WS_EX_WINDOWEDGE.0 | WS_EX_CLIENTEDGE.0 | WS_EX_DLGMODALFRAME.0 | WS_EX_STATICEDGE.0 | WS_EX_TOPMOST.0);

    /// Fenster ohne Rahmen als (verstecktes) Kind des Dashboard-Fensters einhängen. Vorher noch einmal prüfen, ob
    /// es (seit der Suche im Hintergrund) noch ein sichtbares, eigenständiges Fenster eines Programms aus `dir` ist –
    /// sonst könnte eine inzwischen neu vergebene Fensternummer ein fremdes Programm treffen.
    pub fn grab(x: isize, parent: isize, dir: &Path) -> Option<Saved> {
        unsafe {
            let w = h(x);
            if !IsWindow(Some(w)).as_bool() || parent == 0 || !IsWindowVisible(w).as_bool() || IsHungAppWindow(w).as_bool() {
                return None;
            }
            if GetAncestor(w, GA_PARENT) != GetDesktopWindow() || GetWindow(w, GW_OWNER).is_ok_and(|o| !o.is_invalid()) {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(w, Some(&mut pid));
            if pid == 0 || pid == std::process::id() || !in_dir(pid, &dir_key(dir)) {
                return None;
            }
            let mut placement = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
            GetWindowPlacement(w, &mut placement).ok()?;
            let style = GetWindowLongPtrW(w, GWL_STYLE);
            let exstyle = GetWindowLongPtrW(w, GWL_EXSTYLE);
            if IsZoomed(w).as_bool() || IsIconic(w).as_bool() {
                let _ = ShowWindow(w, SW_RESTORE);
            }
            let _ = ShowWindow(w, SW_HIDE);
            SetWindowLongPtrW(w, GWL_STYLE, (style & !(FRAME.0 as isize)) | (WS_CHILD.0 | WS_CLIPSIBLINGS.0) as isize);
            SetWindowLongPtrW(w, GWL_EXSTYLE, exstyle & !(FRAME_EX.0 as isize));
            let _ = SetParent(w, Some(h(parent)));
            let s = Saved { hwnd: x, parent, style, exstyle, placement };
            if GetParent(w).ok().map(|p| p.0 as isize) != Some(parent) {
                restore(&s, false); // ließ sich nicht einhängen (z. B. App läuft mit Administratorrechten)
                return None;
            }
            let _ = SetWindowPos(w, None, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
            Some(s)
        }
    }

    /// Fenster zurückgeben: wieder eigenständig, alte Stile und Lage; `front` = nach vorne holen.
    /// Nur wenn es noch bei uns hängt – eine fremde Fenster-Nummer (Fenster längst zu) wird nie angefasst.
    pub fn release(s: &Saved, front: bool) {
        if alive(s.hwnd, s.parent) {
            restore(s, front);
        }
    }

    fn restore(s: &Saved, front: bool) {
        unsafe {
            let w = h(s.hwnd);
            if !IsWindow(Some(w)).as_bool() {
                return;
            }
            let _ = ShowWindow(w, SW_HIDE);
            let _ = SetParent(w, None);
            SetWindowLongPtrW(w, GWL_STYLE, s.style & !(WS_VISIBLE.0 as isize));
            SetWindowLongPtrW(w, GWL_EXSTYLE, s.exstyle);
            let mut p = s.placement;
            if p.showCmd == SW_SHOWMINIMIZED.0 as u32 || p.showCmd == SW_MINIMIZE.0 as u32 || p.showCmd == SW_HIDE.0 as u32 {
                p.showCmd = SW_SHOWNORMAL.0 as u32;
            }
            let _ = SetWindowPlacement(w, &p);
            let _ = SetWindowPos(w, None, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED);
            let _ = ShowWindow(w, if p.showCmd == SW_SHOWMAXIMIZED.0 as u32 { SW_SHOWMAXIMIZED } else { SW_SHOW });
            if front {
                let _ = SetForegroundWindow(w);
            }
        }
    }

    /// in Bildschirmpixeln relativ zum Dashboard-Fenster zeigen (ganz oben). Asynchron: das Fenster gehört einem
    /// anderen Prozess – hängt die App, darf der Hauptthread des Dashboards nicht auf ihre Antwort warten.
    pub fn place(x: isize, r: (i32, i32, i32, i32)) {
        unsafe {
            let w = h(x);
            if IsIconic(w).as_bool() || IsZoomed(w).as_bool() {
                let _ = ShowWindowAsync(w, SW_RESTORE); // eigener Minimieren-/Maximieren-Knopf der App
            }
            let _ = SetWindowPos(w, Some(HWND_TOP), r.0, r.1, r.2, r.3, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
        }
    }

    pub fn hide(x: isize) {
        unsafe {
            let _ = ShowWindowAsync(h(x), SW_HIDE);
        }
    }

    /// noch da und noch bei uns eingehängt?
    pub fn alive(x: isize, parent: isize) -> bool {
        unsafe { IsWindow(Some(h(x))).as_bool() && GetParent(h(x)).ok().map(|p| p.0 as isize) == Some(parent) }
    }

    /// eigener Sichtbar-Schalter des Fensters (unabhängig davon, ob das Dashboard minimiert ist)
    pub fn self_visible(x: isize) -> bool {
        unsafe { GetWindowLongPtrW(h(x), GWL_STYLE) & WS_VISIBLE.0 as isize != 0 }
    }

    /// Lage relativ zum Dashboard-Fenster; None = minimiert/maximiert
    pub fn rect(x: isize, parent: isize) -> Option<(i32, i32, i32, i32)> {
        unsafe {
            let w = h(x);
            if IsIconic(w).as_bool() || IsZoomed(w).as_bool() {
                return None;
            }
            let mut r = RECT::default();
            GetWindowRect(w, &mut r).ok()?;
            let mut p = POINT { x: r.left, y: r.top };
            let _ = ScreenToClient(h(parent), &mut p);
            Some((p.x, p.y, r.right - r.left, r.bottom - r.top))
        }
    }

    pub fn focus(x: isize) {
        unsafe {
            if IsHungAppWindow(h(x)).as_bool() {
                return;
            }
            let _ = SetFocus(Some(h(x)));
        }
    }

    /// Chromium/Electron (Discord, Spotify …) verliert beim Verstecken seinen inneren Fokus und setzt ihn erst mit
    /// WM_ACTIVATE wieder. Als Kindfenster bekommt es diese Meldung nie und beachtet sie auch nicht – SetFocus allein
    /// reicht dann nicht: das Fenster hat den Fokus, verwirft aber alle Tasten bis zum nächsten Klick. Deshalb kurz
    /// ohne WS_CHILD melden. Dabei kann sich das Fenster nach vorne setzen: danach wieder das Dashboard aktivieren.
    /// false = nicht möglich (Dashboard nicht vorne), später noch einmal versuchen.
    pub fn wake(x: isize, main: isize) -> bool {
        unsafe {
            let w = h(x);
            if GetForegroundWindow() != h(main) || IsHungAppWindow(w).as_bool() || !alive(x, main) {
                return false;
            }
            let mut b = [0u16; 32];
            let n = GetClassNameW(w, &mut b).max(0) as usize;
            if !String::from_utf16_lossy(&b[..n]).starts_with("Chrome_WidgetWin_") {
                return true; // andere Programme brauchen das nicht
            }
            let child = WS_CHILD.0 as isize;
            SetWindowLongPtrW(w, GWL_STYLE, GetWindowLongPtrW(w, GWL_STYLE) & !child);
            for a in [WA_INACTIVE, WA_ACTIVE] {
                let _ = SendMessageTimeoutW(w, WM_ACTIVATE, WPARAM(a as usize), LPARAM(0), SMTO_ABORTIFHUNG, 250, None);
            }
            SetWindowLongPtrW(w, GWL_STYLE, GetWindowLongPtrW(w, GWL_STYLE) | child);
            if GetForegroundWindow() == w {
                let _ = SetForegroundWindow(h(main));
            }
            let _ = SetFocus(Some(w));
            true
        }
    }
}

#[cfg(windows)]
pub use imp::*;

#[cfg(not(windows))]
mod imp_none {
    use super::*;
    pub fn find_window(_d: &Path, _m: bool) -> Option<isize> {
        None
    }
    pub fn grab(_x: isize, _p: isize, _d: &Path) -> Option<Saved> {
        None
    }
    pub fn release(_s: &Saved, _f: bool) {}
    pub fn place(_x: isize, _r: (i32, i32, i32, i32)) {}
    pub fn hide(_x: isize) {}
    pub fn alive(_x: isize, _p: isize) -> bool {
        false
    }
    pub fn self_visible(_x: isize) -> bool {
        false
    }
    pub fn rect(_x: isize, _p: isize) -> Option<(i32, i32, i32, i32)> {
        None
    }
    pub fn focus(_x: isize) {}
    pub fn wake(_x: isize, _m: isize) -> bool {
        true
    }
}
#[cfg(not(windows))]
pub use imp_none::*;
