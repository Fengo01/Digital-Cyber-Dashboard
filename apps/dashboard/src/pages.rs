//! Startseite, statische Dateien, Logo. Die Oberflaeche (web/) steckt beim Bauen in der .exe.
use crate::config;
use crate::server::{Req, Resp};
use crate::util::{html_escape, token_urlsafe};
use serde_json::{json, Value};

const INDEX: &str = include_str!("../../../web/index.html");
macro_rules! gz {
    ($f:literal) => { include_bytes!(concat!(env!("OUT_DIR"), "/", $f, ".gz")) as &[u8] };
}
pub const LOGO: &str = include_str!("../../../web/logo.svg");

/// JS/CSS liegen gzip-komprimiert in der .exe (build.rs) und gehen so an WebView2
pub fn static_file(name: &str) -> Resp {
    let body = match name {
        "theme.css" => gz!("theme.css"),
        "app.css" => gz!("app.css"),
        "motion.js" => gz!("motion.js"),
        "app.js" => gz!("app.js"),
        "todo.js" => gz!("todo.js"),
        "side.js" => gz!("side.js"),
        "widgets.js" => gz!("widgets.js"),
        "board.js" => gz!("board.js"),
        "system.js" => gz!("system.js"),
        "setup.js" => gz!("setup.js"),   // Einrichtung: nur beim ersten Start oder auf Wunsch nachgeladen
        _ => return Resp::not_found(),
    };
    let ctype = if name.ends_with(".css") { "text/css; charset=utf-8" } else { "text/javascript; charset=utf-8" };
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

pub fn index(r: &Req) -> Resp {
    let nonce = token_urlsafe(16);
    let st = crate::settings::load_settings();
    let reg = config::reg();
    let (apps, groups) = crate::settings::app_config();
    let look = crate::side::look();
    let mut s = serde_json::Map::new();
    for k in ["layout", "leftPane", "aiKey", "group"] {
        if let Some(v) = st.get(k) {
            s.insert(k.into(), v.clone());
        }
    }
    let boot = json!({
        "embedded": r.arg("embedded") == Some("1") && crate::dock::is_embedded(),
        "autostart": crate::settings::autostart_enabled(),
        "setup": st.get("setupDone") == Some(&Value::Bool(false)),   // Neuinstallation: Einrichtung zeigen
        "preloadAll": crate::system::preload_all(),   // Arbeitsbereich-Wechsel: alle Apps vorladen statt nur „Beim Start laden“
        "profiles": crate::webapps::web_profiles(),
        "apps": reg.apps,
        "extensions": crate::extensions::installed(),
        "cfg": {"apps": apps, "groups": groups, "profiles": crate::settings::profile_list(),
                "logos": st.get("logos").cloned().unwrap_or_else(|| json!([])),
                "builtin": config::BUILTIN_APPS.iter().map(|(k, n, u, c)| json!({"id": k, "name": n, "url": u, "color": c})).collect::<Vec<Value>>()},
        "settings": s,
        "todoNative": reg.todo_native,
        "todo": crate::todo::prefs(),
        "side": crate::side::side(),
        "boards": crate::settings::boards(),   // Widget-Felder im großen Bereich je Arbeitsbereich
        "sideWeb": reg.side_web.clone(), // Bereiche, die wirklich als Webseite angedockt werden
        "look": look,
        "hw": crate::hw::info(),   // erkannte Hardware: Namen der Graphen, Grafikkarten zur Auswahl
        "webApp": true,
        "news": crate::update::has_news(),   // nach einem Update: Änderungen zeigen (system.js)
    });
    // BOOT zuletzt einsetzen: steht darin (App-Name o. Ä.) zufällig "__CITY__"/"__NONCE__", wird es nicht ersetzt
    let page = INDEX
        .replace("__NONCE__", &nonce)
        .replace("__CITY__", &html_escape(look["weather"]["city"].as_str().unwrap_or(config::CITY)))
        .replace("__BOOT__", &boot.to_string().replace('<', "\\u003c"));
    Resp::text(200, "text/html; charset=utf-8", page)
        .header("Cache-Control", "no-store")
        .header(
            "Content-Security-Policy",
            &format!(
                "default-src 'none'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; \
                 img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
            ),
        )
}
