//! Installierte Windows-Apps (alles, was im Startmenü unter „Alle Apps“ steht: klassische Programme und Store-Apps).
//! Quelle ist der Shell-Ordner `shell:AppsFolder`; gestartet wird immer über `shell:AppsFolder\<ID>` (system::launch),
//! eingebettet über den Programmpfad (klassische Programme) bzw. den Paketordner (Store-Apps), siehe embed.rs.
#![cfg_attr(not(windows), allow(dead_code, unused_variables))]
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone)]
pub struct App {
    /// Kennung im AppsFolder (AUMID bei Store-Apps, sonst Pfad/Verknüpfungs-ID)
    pub id: String,
    pub name: String,
    /// klassisches Programm: Pfad der .exe (zum Wiederfinden des Fensters)
    pub exe: String,
    /// Store-App: Paketordner
    pub pkg: String,
}

impl App {
    pub fn json(&self) -> Value {
        json!({"id": self.id, "name": self.name, "exe": self.exe, "pkg": self.pkg, "store": !self.pkg.is_empty()})
    }
}

static CACHE: Mutex<Option<(Instant, Arc<Vec<App>>)>> = Mutex::new(None);

/// Liste der installierten Apps (60 s zwischengespeichert, sortiert nach Name)
pub fn list() -> Arc<Vec<App>> {
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((t, l)) = c.as_ref() {
        if t.elapsed() < Duration::from_secs(60) {
            return l.clone();
        }
    }
    let l = Arc::new(enumerate());
    *c = Some((Instant::now(), l.clone()));
    l
}

/// Gibt es diese App (noch)? Schützt `system::launch` davor, beliebige Shell-Ziele zu öffnen.
pub fn known(id: &str) -> bool {
    list().iter().any(|a| a.id == id)
}

/// unsinnige Einträge (Deinstallation, Hilfe, Webseiten-Verknüpfungen) weglassen
fn wanted(name: &str, exe: &str) -> bool {
    let n = name.to_lowercase();
    let bad = ["uninstall", "deinstall", "entfernen", "readme", "liesmich", "hilfe", "help", "documentation", "dokumentation", "website", "release notes"];
    if bad.iter().any(|b| n.contains(b)) {
        return false;
    }
    // Verknüpfungen auf Dateien, die kein Programm sind (z. B. .url, .pdf, .chm)
    exe.is_empty() || exe.to_lowercase().ends_with(".exe")
}

#[cfg(windows)]
fn enumerate() -> Vec<App> {
    std::thread::Builder::new().name("apps-folder".into()).spawn(enumerate_sta).ok().and_then(|t| t.join().ok()).unwrap_or_default()
}

#[cfg(windows)]
fn enumerate_sta() -> Vec<App> {
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::*;
    use windows_core::GUID;
    // System.Link.TargetParsingPath, System.AppUserModel.PackageInstallPath
    const LINK_TARGET: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0xb9b4b3fc_2b51_4a42_b5d8_324146afcf25), pid: 2 };
    const PKG_PATH: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3), pid: 15 };
    let mut out = Vec::new();
    unsafe {
        let co = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let r = (|| -> windows_core::Result<()> {
            let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
            let en: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
            // Next() kann bei einzelnen Einträgen scheitern (kaputte Verknüpfung): überspringen statt abbrechen
            let mut fails = 0;
            for _ in 0..4000 {
                let mut one = [None];
                let mut got = 0u32;
                let r = en.Next(&mut one, Some(&mut got));
                if r.is_err() {
                    fails += 1;
                    if fails > 50 {
                        break;
                    }
                    continue;
                }
                if got == 0 {
                    break;
                }
                let Some(it) = one[0].take() else { break };
                let take = |p: windows_core::PWSTR| {
                    let s = p.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(p.0 as _));
                    s
                };
                let name = it.GetDisplayName(SIGDN_NORMALDISPLAY).map(take).unwrap_or_default();
                let id = it.GetDisplayName(SIGDN_PARENTRELATIVEPARSING).map(take).unwrap_or_default();
                if name.is_empty() || id.is_empty() || out.len() >= 1500 {
                    continue;
                }
                let (mut exe, mut pkg) = (String::new(), String::new());
                if let Ok(i2) = windows_core::Interface::cast::<IShellItem2>(&it) {
                    exe = i2.GetString(&LINK_TARGET).map(take).unwrap_or_default();
                    pkg = i2.GetString(&PKG_PATH).map(take).unwrap_or_default();
                }
                // klassisches Programm ohne Verknüpfung: die ID ist selbst ein Pfad
                if exe.is_empty() && pkg.is_empty() && id.to_lowercase().ends_with(".exe") && std::path::Path::new(&id).is_absolute() {
                    exe = id.clone();
                }
                if wanted(&name, &exe) {
                    out.push(App { id, name, exe, pkg });
                }
            }
            Ok(())
        })();
        if let Err(e) = r {
            crate::config::log("WARNING", "native::enumerate", &format!("Installierte Apps nicht lesbar: {e}"));
        }
        if co {
            CoUninitialize();
        }
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out.dedup_by(|a, b| a.id == b.id);
    out
}

#[cfg(not(windows))]
fn enumerate() -> Vec<App> {
    Vec::new()
}

/// Symbol einer App als PNG (48 px)
#[cfg(windows)]
pub fn icon_png(id: &str) -> Option<Vec<u8>> {
    if !known(id) {
        return None;
    }
    let id = id.to_string();
    std::thread::Builder::new().name("app-icon".into()).spawn(move || icon_sta(&id)).ok()?.join().ok()?
}

#[cfg(windows)]
fn icon_sta(id: &str) -> Option<Vec<u8>> {
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::*;
    const S: i32 = 48;
    unsafe {
        let co = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let r = (|| -> Option<Vec<u8>> {
            let path: Vec<u16> = format!("shell:AppsFolder\\{id}").encode_utf16().chain([0]).collect();
            let it: IShellItem = SHCreateItemFromParsingName(windows_core::PCWSTR(path.as_ptr()), None).ok()?;
            let f: IShellItemImageFactory = windows_core::Interface::cast(&it).ok()?;
            let bmp = f.GetImage(SIZE { cx: S, cy: S }, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK).ok()?;
            let mut bm = BITMAP::default();
            GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
            let (w, h) = (bm.bmWidth, bm.bmHeight);
            let mut buf = vec![0u8; (w.max(0) * h.max(0) * 4) as usize];
            let mut bi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, ..Default::default() },
                ..Default::default()
            };
            let dc = GetDC(None);
            let n = GetDIBits(dc, bmp, 0, h as u32, Some(buf.as_mut_ptr() as *mut _), &mut bi, DIB_RGB_COLORS);
            ReleaseDC(None, dc);
            let _ = DeleteObject(bmp.into());
            if n == 0 || w <= 0 || h <= 0 || w > 512 || h > 512 {
                return None;
            }
            // BGRA (vormultipliziert) -> RGBA
            for p in buf.as_chunks_mut::<4>().0 {
                let a = p[3] as u32;
                let (b, g, r) = (p[0] as u32, p[1] as u32, p[2] as u32);
                if a > 0 && a < 255 {
                    p[0] = (r * 255 / a).min(255) as u8;
                    p[1] = (g * 255 / a).min(255) as u8;
                    p[2] = (b * 255 / a).min(255) as u8;
                } else {
                    p.swap(0, 2);
                }
            }
            let mut png = Vec::new();
            {
                let mut e = png::Encoder::new(&mut png, w as u32, h as u32);
                e.set_color(png::ColorType::Rgba);
                e.set_depth(png::BitDepth::Eight);
                let mut wr = e.write_header().ok()?;
                wr.write_image_data(&buf).ok()?;
            }
            Some(png)
        })();
        if co {
            CoUninitialize();
        }
        r
    }
}

#[cfg(not(windows))]
pub fn icon_png(_id: &str) -> Option<Vec<u8>> {
    None
}

/// Ordner bzw. Programm, in dem das Fenster der App gesucht wird (für embed.rs). None = nicht einbettbar.
pub fn embed_target(exe: &str, pkg: &str) -> Option<std::path::PathBuf> {
    let win = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()).to_lowercase();
    if !exe.is_empty() {
        let p = std::path::PathBuf::from(exe);
        if !(p.is_absolute() && exe.to_lowercase().ends_with(".exe") && p.components().count() >= 3) {
            return None;
        }
        // Programmordner (Starter wie Discords Update.exe öffnen das eigentliche Programm in einem Unterordner);
        // liegt das Programm in Windows selbst oder direkt in einem Sammelordner: genau dieses Programm
        let dir = p.parent()?;
        let low = dir.to_string_lossy().to_lowercase();
        return Some(if dir.components().count() < 4 || low.starts_with(&win) { p } else { dir.to_path_buf() });
    }
    if !pkg.is_empty() {
        let p = std::path::PathBuf::from(pkg);
        let low = pkg.to_lowercase();
        // Store-Apps ohne eigenes Programm (UWP) laufen im ApplicationFrameHost – deren Fenster lässt sich nicht einbetten
        return (p.is_absolute() && p.components().count() >= 4 && !low.starts_with(&win)).then_some(p);
    }
    None
}
