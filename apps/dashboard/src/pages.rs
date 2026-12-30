//! Startseite, statische Dateien, Logo. Die Oberflaeche (web/) steckt beim Bauen in der .exe.
use crate::config;
use crate::server::{Req, Resp};
use crate::util::{html_escape, token_urlsafe};
use serde_json::{json, Map, Value};

const INDEX: &str = include_str!("../../../web/index.html");
macro_rules! gz {
    ($f:literal) => { include_bytes!(concat!(env!("OUT_DIR"), "/", $f, ".gz")) as &[u8] };
}
pub const LOGO: &str = include_str!("../../../web/logo.svg");

/// JS/CSS liegen gzip-komprimiert in der .exe (build.rs) und gehen so an WebView2
pub fn static_file(name: &str) -> Resp {
    let body = match name {
        "inter.woff2" => gz!("inter.woff2"),   // Schrift der Oberfläche (OFL, siehe DRITTANBIETER.md)
        "theme.css" => gz!("theme.css"),
        "lang.js" => gz!("lang.js"),
        "app.css" => gz!("app.css"),
        "motion.js" => gz!("motion.js"),
        "ui.js" => gz!("ui.js"),
        "quick.js" => gz!("quick.js"),
        "app.js" => gz!("app.js"),
        "todo.js" => gz!("todo.js"),
        "ical.js" => gz!("ical.js"),
        "side.js" => gz!("side.js"),
        "widgets.js" => gz!("widgets.js"),
        "board.js" => gz!("board.js"),
        "system.js" => gz!("system.js"),
        "palette.js" => gz!("palette.js"),
        "setup.js" => gz!("setup.js"),   // Einrichtung: nur beim ersten Start oder auf Wunsch nachgeladen
        "lizenz.txt" => gz!("lizenz.txt"),   // LICENSE und DRITTANBIETER.md: Einstellungen → Über & Lizenz
        "dritte.txt" => gz!("dritte.txt"),
        _ => return Resp::not_found(),
    };
    let ctype = if name.ends_with(".css") { "text/css; charset=utf-8" } else if name.ends_with(".txt") { "text/plain; charset=utf-8" } else if name.ends_with(".woff2") { "font/woff2" } else { "text/javascript; charset=utf-8" };
    Resp::bytes(200, ctype, body.to_vec()).header("Content-Encoding", "gzip").header("Cache-Control", "no-cache")
}

/// Logo: eigene %LOCALAPPDATA%\AIODashboard\logo.svg (falls vorhanden und gueltig), sonst das mitgelieferte.
/// Daraus entstehen Fenster- und Taskleistensymbol und das Symbol im Browser-Tab.
pub fn logo() -> Vec<u8> {
    let own = config::DATA_DIR.join("logo.svg");
    if let Ok(b) = std::fs::read(&own) {
        let head = &b[..b.len().min(4096)];
        if !b.is_empty() && b.len() < 2_000_000 && head.windows(4).any(|w| w == b"<svg") {
            return b;
        }
    }
    LOGO.as_bytes().to_vec()
}

pub fn icon_svg() -> Resp {
    Resp::bytes(200, "image/svg+xml", logo())
        .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
        .header("Cache-Control", "no-cache")
}

/// Logo als RGBA-Bild (Fenstersymbol), None wenn es sich nicht lesen laesst
pub fn logo_rgba(size: u32) -> Option<Vec<u8>> {
    let tree = resvg::usvg::Tree::from_data(&logo(), &resvg::usvg::Options::default())
        .or_else(|_| resvg::usvg::Tree::from_data(LOGO.as_bytes(), &resvg::usvg::Options::default()))
        .ok()?;
    let mut pm = resvg::tiny_skia::Pixmap::new(size, size)?;
    let sz = tree.size();
    let k = size as f32 / sz.width().max(sz.height());
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(k, k), &mut pm.as_mut());
    Some(pm.pixels().iter().flat_map(|p| {
        let c = p.demultiply();
        [c.red(), c.green(), c.blue(), c.alpha()]
    }).collect())
}

/// Aufteilung und zuletzt Gezeigtes für die Seite; unbrauchbare Werte fehlen (dann gelten dort die Standards)
fn ui_settings(st: &Map<String, Value>) -> Map<String, Value> {
    let mut s = Map::new();
    if let Some(l) = st.get("layout").and_then(crate::settings::clean_layout) {
        s.insert("layout".into(), l);
    }
    for k in ["leftPane", "aiKey", "group"] {
        let ok = |v: &&Value| v.as_str().is_some_and(|x| k != "leftPane" || crate::side::PANES.contains(&x) || crate::side::CLOCK_ID.is_match(x));
        if let Some(v) = st.get(k).filter(ok) {
            s.insert(k.into(), v.clone());
        }
    }
    s
}

fn page_with(nonce: &str, city: &str, boot: &str) -> String {
    crate::lang::page(INDEX)
        .replace("__LANG__", crate::lang::code())
        .replace("__VERSION__", crate::update::VERSION)
        .replace("__NONCE__", nonce)
        .replace("__CITY__", city)
        .replace("__BOOT__", boot)
}

pub fn index(r: &Req) -> Resp {
    let nonce = token_urlsafe(16);
    let st = crate::settings::load_settings();
    let reg = config::reg();
    let (apps, groups) = crate::settings::app_config();
    let look = crate::side::look();
    let s = ui_settings(&st);
    let boot = json!({
        "embedded": r.arg("embedded") == Some("1") && crate::dock::is_embedded(),
        "autostart": crate::settings::autostart_enabled(),
        "setup": st.get("setupDone") == Some(&Value::Bool(false)),   // Neuinstallation: Einrichtung zeigen
        "preloadAll": crate::system::preload_all(),   // Arbeitsbereich-Wechsel: alle Apps vorladen statt nur „Beim Start laden“
        "profiles": crate::webapps::web_profiles(),
        "apps": reg.apps,
        "extensions": crate::extensions::installed(),
        "cfg": {"apps": apps, "groups": groups, "profiles": crate::settings::profile_list(),
                "logos": crate::settings::clean_logos(st.get("logos").unwrap_or(&Value::Null)),
                "builtin": config::BUILTIN_APPS.iter().map(|(k, n, u, c)| json!({"id": k, "name": n, "url": u, "color": c})).collect::<Vec<Value>>()},
        "settings": s,
        "todoNative": reg.todo_native,
        "todo": crate::todo::prefs(),
        "side": crate::side::side(),
        "timer": crate::settings::timer(),   // Wecker, Vorgaben, Optionen; null = noch nie gespeichert
        "boards": crate::settings::boards(),   // Widget-Felder im großen Bereich je Arbeitsbereich
        "sideWeb": reg.side_web.clone(), // Bereiche, die wirklich als Webseite angedockt werden
        "look": look,
        "lang": crate::lang::boot(),   // gewählte Sprache mit allen Texten (web/lang.js)
        "hw": crate::hw::info(),   // erkannte Hardware: Namen der Graphen, Grafikkarten zur Auswahl
        "webApp": true,
        "news": crate::update::has_news(),   // nach einem Update: Änderungen zeigen (system.js)
    });
    // BOOT zuletzt einsetzen: steht darin (App-Name o. Ä.) zufällig "__CITY__"/"__NONCE__", wird es nicht ersetzt
    let page = page_with(&nonce, &html_escape(look["weather"]["city"].as_str().unwrap_or(config::CITY)), &boot.to_string().replace('<', "\\u003c"));
    Resp::text(200, "text/html; charset=utf-8", page)
        .header("Cache-Control", "no-store")
        .header(
            "Content-Security-Policy",
            &format!(
                "default-src 'none'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; \
                 img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
            ),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kaputte_aufteilung_kommt_nicht_auf_die_seite() {
        let ui = |v: Value| Value::Object(ui_settings(v.as_object().unwrap()));
        assert_eq!(ui(json!({"layout": "x", "leftPane": 5, "aiKey": [], "group": null})), json!({}));
        let l = ui(json!({"layout": {"leftW": "breit", "g": null}, "leftPane": "notes", "aiKey": "claude", "group": "all"}));
        assert_eq!(l["layout"]["g"].as_array().unwrap().len(), 4);
        assert!(l["layout"]["leftW"].is_number() && l["layout"]["colW"].is_number());
        assert_eq!((&l["leftPane"], &l["aiKey"], &l["group"]), (&json!("notes"), &json!("claude"), &json!("all")));
        assert_eq!(ui(json!({"leftPane": "<b>"})), json!({}));
        assert_eq!(ui(json!({"leftPane": "k1a"})), json!({"leftPane": "k1a"}));
    }

    #[test]
    fn lizenztexte_stecken_im_programm() {
        let text = |n: &str| {
            let r = static_file(n);
            assert_eq!(r.ctype, "text/plain; charset=utf-8", "{n}");
            let mut s = String::new();
            std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(&r.body[..]), &mut s).unwrap();
            s
        };
        assert_eq!(text("lizenz.txt"), include_str!("../../../LICENSE").replace("\r\n", "\n"));
        assert!(text("lizenz.txt").trim_start().starts_with("GNU AFFERO GENERAL PUBLIC LICENSE"));
        assert_eq!(text("dritte.txt"), include_str!("../../../DRITTANBIETER.md").replace("\r\n", "\n"));
        let page = page_with("n", "Berlin", "{}");
        assert!(page.contains(&format!("Digital Cyber Dashboard {}", crate::update::VERSION)) && page.contains("AGPL-3.0-only"));
        assert!(page.contains(&format!("https://github.com/{}/tree/v{}", crate::update::REPO, crate::update::VERSION)));
        assert!(!page.contains("__VERSION__"));
    }
}
