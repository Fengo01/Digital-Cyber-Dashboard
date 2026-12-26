//! Linker Bereich (Aufgaben, Notizen, Kalender, Lyrics) und Darstellung (Uhr, Wetter, Graphen, Oberflaeche).
//! Dazu lokale Notizen und Termine, Kalender-Abos (ICS), Schriftarten-Liste und Ortssuche fuers Wetter.
//!
//! settings.json: "side" = {panes, notes{provider,...}, cal{provider,...}}, "look" = {clock, weather, graphs, ui}.
//! Lokale Daten: notes_local.json, cal_local.json (beide im Datenordner).
use crate::config;
use crate::server::{status, Req, Resp};
use crate::settings::{self, patch1};
use crate::util::{self, py_str, truthy};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

pub const PANES: [&str; 5] = ["todo", "notes", "cal", "clock", "lyrics"];
const NOTES_PROVIDERS: [&str; 6] = ["local", "keep", "onenote", "sticky", "app", "web"];
const CAL_PROVIDERS: [&str; 5] = ["local", "google", "outlook", "app", "web"];
const CAL_VIEWS: [&str; 4] = ["day", "week", "month", "agenda"];
const MAX_NOTES: usize = 500;
const MAX_EVENTS: usize = 3000;
const MAX_ICS: usize = 8;
/// Was in einem Platz des Widget-Bereichs stehen kann
pub const WIDGETS: [&str; 12] = ["cpu", "gpu", "ram", "net", "disks", "weather", "agenda", "clocks", "timer", "aclock", "uclock", "none"];

// ---------------------------------------------------------------
// Pruefhelfer (alles, was von der Seite kommt, wird begrenzt und bereinigt)
// ---------------------------------------------------------------
fn text(v: &Value, k: &str, max: usize, def: &str) -> String {
    match v.get(k) {
        Some(Value::String(s)) => s.chars().filter(|c| !c.is_control() || *c == '\n' || *c == '\t').take(max).collect(),
        _ => def.into(),
    }
}
fn line(v: &Value, k: &str, max: usize, def: &str) -> String {
    text(v, k, max, def).replace(['\n', '\t'], " ").trim().to_string()
}
fn flag(v: &Value, k: &str, def: bool) -> bool {
    v.get(k).map(truthy).unwrap_or(def)
}
fn number(v: &Value, k: &str, lo: f64, hi: f64, def: f64) -> f64 {
    let f = match v.get(k) {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse().ok(),
        _ => None,
    };
    f.filter(|f| f.is_finite()).map(|f| f.clamp(lo, hi)).unwrap_or(def)
}
fn pick(v: &Value, k: &str, opts: &[&str], def: &str) -> String {
    v.get(k).and_then(Value::as_str).filter(|s| opts.contains(s)).unwrap_or(def).to_string()
}
static HEX: LazyLock<regex::Regex> = LazyLock::new(|| util::full("#[0-9a-fA-F]{6}"));
fn hex(v: &Value, k: &str, def: &str) -> String {
    v.get(k).and_then(Value::as_str).filter(|s| HEX.is_match(s)).map(str::to_lowercase).unwrap_or_else(|| def.into())
}
static PROFILE: LazyLock<regex::Regex> = LazyLock::new(|| util::full(r"[\w .-]{0,40}"));
fn profile(v: &Value) -> String {
    let p = line(v, "profile", 40, "");
    if PROFILE.is_match(&p) { p } else { String::new() }
}
/// Schriftname fuer CSS: nur Buchstaben, Ziffern, Leerzeichen und - _ .
static FONT: LazyLock<regex::Regex> = LazyLock::new(|| util::full(r"[\p{L}\p{N} ._-]{0,60}"));
fn font(v: &Value, k: &str) -> String {
    let f = line(v, k, 60, "");
    if FONT.is_match(&f) { f } else { String::new() }
}
static TZ: LazyLock<regex::Regex> = LazyLock::new(|| util::full(r"[A-Za-z0-9_+/-]{0,64}"));
fn tz(v: &Value, k: &str) -> String {
    let t = line(v, k, 64, "");
    if TZ.is_match(&t) { t } else { String::new() }
}
fn obj<'a>(v: &'a Value, k: &str) -> &'a Value {
    static NULL: Value = Value::Null;
    v.get(k).filter(|x| x.is_object()).unwrap_or(&NULL)
}
fn url_of(v: &Value, k: &str) -> String {
    settings::clean_url(v.get(k).unwrap_or(&Value::Null)).unwrap_or_default()
}

// ---------------------------------------------------------------
// LINKER BEREICH
// ---------------------------------------------------------------
/// Uhr-Reiter der Seitenleiste: {id ("clock" oder k…), name, parts ⊆ CLOCK_PARTS}; keine zwei mit denselben Teilen
const CLOCK_PARTS: [&str; 4] = ["clock", "timer", "watch", "alarm"];
pub static CLOCK_ID: LazyLock<regex::Regex> = LazyLock::new(|| util::full("clock|k[0-9a-z]{1,12}"));
fn clean_clocks(raw: &Value) -> Vec<Value> {
    let Some(list) = raw.get("clocks").and_then(Value::as_array) else {
        return vec![json!({"id": "clock", "name": "", "parts": CLOCK_PARTS})];
    };
    let (mut ids, mut combos, mut out) = (Vec::new(), Vec::new(), Vec::new());
    for c in list.iter().take(8) {
        let Some(id) = c.get("id").and_then(Value::as_str).filter(|i| CLOCK_ID.is_match(i) && !ids.contains(i)) else { continue };
        let has = |p: &&str| c["parts"].as_array().is_some_and(|a| a.iter().any(|x| x == *p));
        let parts: Vec<&str> = CLOCK_PARTS.iter().copied().filter(|p| has(p)).collect();
        if parts.is_empty() || combos.contains(&parts) {
            continue;
        }
        ids.push(id);
        out.push(json!({"id": id, "name": line(c, "name", 24, ""), "parts": parts}));
        combos.push(parts);
    }
    out
}

pub fn clean_side(raw: &Value) -> Value {
    let clocks = clean_clocks(raw);
    let ok = |p: &str| (PANES.contains(&p) && p != "clock") || clocks.iter().any(|c| c["id"] == p);
    let panes: Vec<String> = util::dedupe(
        raw.get("panes").and_then(Value::as_array).into_iter().flatten().filter_map(|p| p.as_str()).filter(|p| ok(p)).map(String::from),
    );
    let panes = if panes.is_empty() { vec!["todo".to_string(), "lyrics".to_string()] } else { panes };
    let n = obj(raw, "notes");
    let c = obj(raw, "cal");
    let ics: Vec<Value> = c
        .get("ics")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|x| {
            let u = line(x, "url", 1000, "");
            let u = if let Some(rest) = u.strip_prefix("webcal://") { format!("https://{rest}") } else { u };
            let ok = url::Url::parse(&u).ok().is_some_and(|p| matches!(p.scheme(), "https" | "http") && p.host_str().is_some());
            ok.then(|| json!({"name": line(x, "name", 40, "Kalender"), "url": u, "color": hex(x, "color", "#38bdf8")}))
        })
        .take(MAX_ICS)
        .collect();
    json!({
        "panes": panes,
        "clocks": clocks,
        "notes": {"provider": pick(n, "provider", &NOTES_PROVIDERS, "local"), "url": url_of(n, "url"),
                  "appId": line(n, "appId", 20, ""), "profile": profile(n)},
        "cal": {"provider": pick(c, "provider", &CAL_PROVIDERS, "local"), "view": pick(c, "view", &CAL_VIEWS, "week"),
                "account": pick(c, "account", &["personal", "work"], "personal"), "weekStart": number(c, "weekStart", 0.0, 1.0, 1.0) as i64,
                "kw": flag(c, "kw", true), "url": url_of(c, "url"), "appId": line(c, "appId", 20, ""), "profile": profile(c), "ics": ics},
    })
}

pub fn side() -> Value {
    clean_side(settings::load_settings().get("side").unwrap_or(&Value::Null))
}

/// Ansichten links, die als Website angedockt werden: (Schluessel, Adresse, Profil, Titel)
pub fn side_targets(cfg: &[Map<String, Value>], sd: &Value) -> Vec<(String, String, String, String)> {
    let mut out = Vec::new();
    let panes: Vec<&str> = sd["panes"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let app = |id: &Value| cfg.iter().find(|a| Some(&a["id"]) == Some(id)).map(|a| (py_str(&a["url"]), py_str(&a["profile"]), py_str(&a["name"])));
    let host = |u: &str| url::Url::parse(u).ok().and_then(|x| x.host_str().map(|h| h.trim_start_matches("www.").to_lowercase())).unwrap_or_default();
    if panes.contains(&"notes") {
        let n = &sd["notes"];
        let p = py_str(&n["profile"]);
        let t = match n["provider"].as_str().unwrap_or("") {
            "keep" => Some(("https://keep.google.com/".to_string(), p, "Google Notizen".to_string())),
            "onenote" => Some(("https://www.onenote.com/notebooks".to_string(), p, "OneNote".to_string())),
            "sticky" => Some(("https://www.onenote.com/stickynotes".to_string(), p, "Kurznotizen".to_string())),
            "app" => app(&n["appId"]),
            "web" => n["url"].as_str().filter(|u| !u.is_empty()).map(|u| (u.to_string(), p, host(u))),
            _ => None,
        };
        if let Some((u, p, t)) = t {
            out.push(("notes".into(), u, p, t));
        }
    }
    if panes.contains(&"cal") {
        let c = &sd["cal"];
        let p = py_str(&c["profile"]);
        let view = c["view"].as_str().unwrap_or("week");
        let t = match c["provider"].as_str().unwrap_or("") {
            "google" => Some((format!("https://calendar.google.com/calendar/r/{view}"), p, "Google Kalender".to_string())),
            "outlook" => {
                let v = match view { "day" => "day", "month" => "month", "agenda" => "day", _ => "week" };
                let u = if c["account"] == "work" {
                    format!("https://outlook.office.com/calendar/view/{v}")
                } else {
                    format!("https://outlook.live.com/calendar/0/view/{v}")
                };
                Some((u, p, "Outlook Kalender".to_string()))
            }
            "app" => app(&c["appId"]),
            "web" => c["url"].as_str().filter(|u| !u.is_empty()).map(|u| (u.to_string(), p, host(u))),
            _ => None,
        };
        if let Some((u, p, t)) = t {
            out.push(("cal".into(), u, p, t));
        }
    }
    out
}

// ---------------------------------------------------------------
// DARSTELLUNG
// ---------------------------------------------------------------
/// Eigener Graphen-Name oder "" (= automatisch). Alte Standardnamen aus frueheren Versionen zaehlen als automatisch.
fn auto_name(g: &Value, k: &str) -> String {
    const OLD: [&str; 4] = ["CPU · Ryzen 5 5600X", "GPU · RX 9060 XT", "RAM · DDR4-3200", "Netzwerk"];
    let v = line(g, k, 40, "");
    if OLD.contains(&v.as_str()) { String::new() } else { v }
}

/// vier Widget-Plaetze (unbekannt = "none", mindestens einer belegt)
fn slot_list(v: Option<&Value>) -> Vec<String> {
    let mut slots: Vec<String> = v
        .and_then(Value::as_array)
        .map(|a| a.iter().take(4).map(|s| s.as_str().filter(|s| WIDGETS.contains(s)).unwrap_or("none").to_string()).collect())
        .unwrap_or_else(|| ["cpu", "gpu", "ram", "net"].map(String::from).to_vec());
    slots.resize(4, "none".into());
    if slots.iter().all(|s| s == "none") {
        slots[0] = "cpu".into();
    }
    slots
}

pub fn clean_look(raw: &Value) -> Value {
    let c = obj(raw, "clock");
    let w = obj(raw, "weather");
    let g = obj(raw, "graphs");
    let u = obj(raw, "ui");
    let l = obj(raw, "layout");
    let wd = obj(raw, "widgets");
    // frueher: Graphen ein/aus -> jetzt "Widgets: aus"
    let wpos_def = if g.get("show") == Some(&Value::Bool(false)) { "off" } else { "bottom" };
    let slots = slot_list(wd.get("slots"));
    // Widget-Sets: benannte Belegungen zum Durchschalten; das aktive Set uebernimmt immer die aktuelle Belegung
    let mut active = line(wd, "set", 16, "");
    let mut sets: Vec<Value> = Vec::new();
    for x in wd.get("sets").and_then(Value::as_array).into_iter().flatten() {
        let id = line(x, "id", 16, "");
        if sets.len() >= 8 || id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) || sets.iter().any(|o| o["id"] == id.as_str()) {
            continue;
        }
        let sl = if id == active { slots.clone() } else { slot_list(x.get("slots")) };
        sets.push(json!({"id": id, "name": line(x, "name", 24, "Set"), "color": hex(x, "color", "#00d2ff"), "slots": sl}));
    }
    if !sets.iter().any(|o| o["id"] == active.as_str()) {
        active.clear();
    }
    let clocks: Vec<Value> = match wd.get("clocks").and_then(Value::as_array) {
        Some(a) => a.iter().take(3).map(|c| json!({"tz": tz(c, "tz"), "label": line(c, "label", 24, "")})).filter(|c| c["tz"] != "").collect(),
        None => vec![
            json!({"tz": "America/New_York", "label": "New York"}),
            json!({"tz": "Europe/London", "label": "London"}),
            json!({"tz": "Asia/Tokyo", "label": "Tokio"}),
        ],
    };
    // Was ein Klick auf ein Widget tut: "std" = Standard der Art, sonst eine der verwandten Ansichten oder "none".
    // Bei den Graphen ist der Standard selbst waehlbar (graphs: Details des Graphen oder alle Graphen gross).
    let ck = obj(wd, "click");
    let g4 = &["std", "detail", "all", "none"];
    let click = json!({
        "graphs": pick(ck, "graphs", &["detail", "all", "none"], "detail"),
        "cpu": pick(ck, "cpu", g4, "std"), "gpu": pick(ck, "gpu", g4, "std"), "ram": pick(ck, "ram", g4, "std"), "net": pick(ck, "net", g4, "std"),
        "clock": pick(ck, "clock", &["std", "cal", "none"], "std"),
        "weather": pick(ck, "weather", &["std", "none"], "std"),
        "clocks": pick(ck, "clocks", &["std", "none"], "std"),
        "disks": pick(ck, "disks", &["std", "all", "none"], "std"),
        "agenda": pick(ck, "agenda", &["std", "big", "none"], "std"),
        "timer": pick(ck, "timer", &["std", "none"], "std"),
        "aclock": pick(ck, "aclock", &["std", "none"], "std"),
    });
    // Grosse Ansichten (Klick auf Widgets, dort ✎): was jeweils zu sehen ist
    let b = obj(raw, "big");
    let (bc, bw, bg, bd, ba) = (obj(b, "clock"), obj(b, "weather"), obj(b, "graphs"), obj(b, "disks"), obj(b, "agenda"));
    // zones fehlt/null = wie bisher (zweite Zeitzone der Uhr + Weltuhr-Widget), sonst eigene Liste
    let zones = bc.get("zones").and_then(Value::as_array).map(|a| {
        Value::from(a.iter().map(|c| json!({"tz": tz(c, "tz"), "label": line(c, "label", 24, "")})).filter(|c| c["tz"] != "").take(8).collect::<Vec<_>>())
    }).unwrap_or(Value::Null);
    const GR: [&str; 4] = ["cpu", "gpu", "ram", "net"];
    let mut show: Vec<&str> = GR.iter().copied().filter(|k| bg.get("show").and_then(Value::as_array).is_none_or(|a| a.iter().any(|x| x == *k))).collect();
    if show.is_empty() {
        show = GR.to_vec();
    }
    let hide: Vec<String> = bd.get("hide").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).take(26).map(|s| s.chars().take(8).collect()).collect()).unwrap_or_default();
    let days = number(ba, "days", 7.0, 90.0, 60.0).round();
    let big = json!({
        "clock": {"analog": flag(bc, "analog", true), "secs": flag(bc, "secs", true), "date": flag(bc, "date", true), "info": flag(bc, "info", true),
                  "progress": flag(bc, "progress", true), "sun": flag(bc, "sun", true), "timer": flag(bc, "timer", true), "world": flag(bc, "world", true), "zones": zones},
        "weather": {"stats": flag(bw, "stats", true), "chart": flag(bw, "chart", true), "hours": flag(bw, "hours", true), "days": number(bw, "days", 0.0, 7.0, 7.0).round()},
        "graphs": {"show": show},
        "disks": {"hide": hide},
        "agenda": {"days": days},
    });
    json!({
        "big": big,
        "layout": {"side": pick(l, "side", &["left", "right"], "left"), "widgets": pick(l, "widgets", &["bottom", "top", "left", "right", "off"], wpos_def)},
        "widgets": {"slots": slots, "sets": sets, "set": active, "clocks": clocks, "click": click},
        "clock": {
            "tz": tz(c, "tz"), "h12": flag(c, "h12", false), "secs": flag(c, "secs", true), "date": flag(c, "date", true),
            "weekday": flag(c, "weekday", true), "kw": flag(c, "kw", true), "dateFmt": pick(c, "dateFmt", &["long", "short", "numeric"], "long"),
            "font": font(c, "font"), "weight": (number(c, "weight", 100.0, 900.0, 800.0) / 100.0).round() * 100.0,
            "style": pick(c, "style", &["accent", "white", "custom", "gradient"], "accent"), "color": hex(c, "color", "#00d2ff"),
            "color2": hex(c, "color2", "#a855f7"), "size": number(c, "size", 0.5, 1.6, 1.0), "glow": flag(c, "glow", true),
            "italic": flag(c, "italic", false), "spacing": number(c, "spacing", -0.1, 0.3, -0.02), "blink": flag(c, "blink", false),
            "tz2": tz(c, "tz2"), "tz2Label": line(c, "tz2Label", 24, ""),
        },
        "weather": {
            "show": flag(w, "show", true), "city": line(w, "city", 60, config::CITY),
            "lat": number(w, "lat", -90.0, 90.0, config::LAT), "lon": number(w, "lon", -180.0, 180.0, config::LON),
            "unit": pick(w, "unit", &["C", "F"], "C"),
        },
        "graphs": {
            // leer = automatisch erkannter Name (hw.rs); die frueher fest eingetragenen Namen gelten als "automatisch"
            "cpu": auto_name(g, "cpu"), "gpu": auto_name(g, "gpu"), "ram": auto_name(g, "ram"), "net": auto_name(g, "net"),
            "gpuSel": line(g, "gpuSel", 60, ""), "nicSel": line(g, "nicSel", 200, ""), "netUnit": pick(g, "netUnit", &["Mbit", "MB"], config::NET_UNIT),
            "fps": number(g, "fps", 10.0, 60.0, 30.0).round(), "smooth": flag(g, "smooth", true), "fill": flag(g, "fill", true),
            "show": flag(g, "show", true),
        },
        "ui": {
            "bgAnim": flag(u, "bgAnim", true), "motion": flag(u, "motion", true), "accent": pick(u, "accent", &["cover", "fixed"], "cover"),
            "accentColor": hex(u, "accentColor", "#00d2ff"), "font": font(u, "font"), "radius": number(u, "radius", 4.0, 24.0, 16.0).round(),
            "glass": number(u, "glass", 0.3, 1.0, 0.8), "lyricsLead": number(u, "lyricsLead", -2.0, 2.0, 0.25),
            "player": flag(u, "player", true), "speed": (number(u, "speed", 0.25, 3.0, 1.0) * 20.0).round() / 20.0,
        },
    })
}

pub fn look() -> Value {
    clean_look(settings::load_settings().get("look").unwrap_or(&Value::Null))
}

// ---------------------------------------------------------------
// LOKALE NOTIZEN UND TERMINE
// ---------------------------------------------------------------
pub(crate) static STORE: Mutex<()> = Mutex::new(());

fn read_items(file: &str, key: &str) -> Vec<Value> {
    std::fs::read(config::DATA_DIR.join(file))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v.get(key).and_then(Value::as_array).cloned())
        .unwrap_or_default()
}

fn write_items(file: &str, key: &str, items: &[Value]) -> bool {
    let data = serde_json::to_vec_pretty(&json!({ key: items })).unwrap_or_default();
    config::write_atomic(&config::DATA_DIR.join(file), &data).is_ok()
}

fn now_ms() -> i64 {
    (config::now() * 1000.0) as i64
}

fn clean_note(v: &Value, old: Option<&Value>) -> Value {
    let base = old.cloned().unwrap_or_else(|| json!({}));
    let get = |k: &str| if v.get(k).is_some() { v } else { &base };
    json!({
        "id": base.get("id").cloned().unwrap_or_else(|| json!(format!("n{}", config::token_hex(5)))),
        "title": line(get("title"), "title", 200, ""),
        "text": text(get("text"), "text", 20000, ""),
        "color": get("color").get("color").and_then(Value::as_str).filter(|s| HEX.is_match(s)).unwrap_or(""),
        "pinned": flag(get("pinned"), "pinned", false),
        "updated": now_ms(),
    })
}

static DATE: LazyLock<regex::Regex> = LazyLock::new(|| util::full(r"\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?"));

fn clean_event(v: &Value, old: Option<&Value>) -> Option<Value> {
    let base = old.cloned().unwrap_or_else(|| json!({}));
    let get = |k: &str| if v.get(k).is_some() { v } else { &base };
    let title = line(get("title"), "title", 200, "");
    let start = line(get("start"), "start", 16, "");
    let end = line(get("end"), "end", 16, "");
    if title.is_empty() || !DATE.is_match(&start) || (!end.is_empty() && !DATE.is_match(&end)) {
        return None;
    }
    Some(json!({
        "id": base.get("id").cloned().unwrap_or_else(|| json!(format!("e{}", config::token_hex(5)))),
        "title": title, "start": start, "end": end,
        "allDay": !start.contains('T'),
        "color": hex(get("color"), "color", "#00d2ff"),
        "note": text(get("note"), "note", 2000, ""),
        "repeat": pick(get("repeat"), "repeat", &["none", "daily", "weekly", "monthly", "yearly"], "none"),
    }))
}

/// GET/POST /api/notes, PATCH/DELETE /api/notes/<id> (ebenso /api/cal/events)
fn store_route(r: &Req, rest: &[&str], file: &str, key: &str, max: usize, clean: fn(&Value, Option<&Value>) -> Option<Value>) -> Resp {
    let _g = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let mut items = read_items(file, key);
    let body = Value::Object(r.json());
    match (r.method.as_str(), rest) {
        ("GET", []) => Resp::ok(json!({ key: items })),
        ("POST", []) => {
            if items.len() >= max {
                return status(400, "full");
            }
            let Some(it) = clean(&body, None) else { return status(400, "bad") };
            items.insert(0, it.clone());
            if write_items(file, key, &items) { Resp::ok(json!({"item": it})) } else { status(500, "error") }
        }
        ("PATCH", [id]) => {
            let Some(i) = items.iter().position(|x| x["id"] == json!(id)) else { return status(404, "unknown") };
            let Some(it) = clean(&body, Some(&items[i])) else { return status(400, "bad") };
            items[i] = it.clone();
            if write_items(file, key, &items) { Resp::ok(json!({"item": it})) } else { status(500, "error") }
        }
        ("DELETE", [id]) => {
            items.retain(|x| x["id"] != json!(id));
            if write_items(file, key, &items) { status(200, "ok") } else { status(500, "error") }
        }
        _ => status(405, "n/a"),
    }
}

// ---------------------------------------------------------------
// KALENDER-ABOS (ICS): werden hier abgeholt (die Seite darf nur mit dem eigenen Server sprechen), 15 min gemerkt
// ---------------------------------------------------------------
static ICS_CACHE: LazyLock<Mutex<HashMap<String, (Instant, String)>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Letzter Stand eines Abos auf der Platte (ics_cache\<Pruefsumme der Adresse>.ics): ohne Netz wird er gezeigt
fn ics_file(u: &str) -> std::path::PathBuf {
    let h = u.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3)); // FNV-1a
    config::DATA_DIR.join("ics_cache").join(format!("{h:016x}.ics"))
}

/// ohne Netz: letzten bekannten Stand liefern (Speicher, sonst Platte), sonst den Fehler
fn ics_stale(u: &str, err: Resp) -> Resp {
    let mem = ICS_CACHE.lock().unwrap_or_else(|e| e.into_inner()).get(u).map(|(_, b)| b.clone());
    match mem.or_else(|| std::fs::read_to_string(ics_file(u)).ok()) {
        Some(b) => Resp::text(200, "text/plain; charset=utf-8", b).header("X-Stale", "1"),
        None => err,
    }
}

fn ics(i: usize, fresh: bool) -> Resp {
    let sd = side();
    let Some(u) = sd["cal"]["ics"].as_array().and_then(|a| a.get(i)).and_then(|x| x["url"].as_str()).map(String::from) else {
        return status(404, "unknown");
    };
    if !fresh {
        if let Some((t, body)) = ICS_CACHE.lock().unwrap_or_else(|e| e.into_inner()).get(&u) {
            if t.elapsed() < Duration::from_secs(900) {
                return Resp::text(200, "text/plain; charset=utf-8", body.clone());
            }
        }
    }
    let res = util::HTTP.get(&u).timeout(Duration::from_secs(15)).send();
    match res {
        Ok(r) if r.status().is_success() => {
            // höchstens 8 MB lesen (nicht erst alles in den Speicher und dann prüfen)
            let mut b = Vec::new();
            if std::io::Read::read_to_end(&mut std::io::Read::take(r, 8_000_001), &mut b).is_err() {
                return ics_stale(&u, status(502, "offline"));
            }
            if b.len() > 8_000_000 {
                return status(413, "too big");
            }
            let s = String::from_utf8_lossy(&b).to_string();
            if !s.contains("BEGIN:VCALENDAR") {
                return status(422, "no calendar");
            }
            let f = ics_file(&u);
            let _ = std::fs::create_dir_all(f.parent().unwrap_or(&config::DATA_DIR));
            let _ = config::write_atomic(&f, s.as_bytes());
            ICS_CACHE.lock().unwrap_or_else(|e| e.into_inner()).insert(u, (Instant::now(), s.clone()));
            Resp::text(200, "text/plain; charset=utf-8", s)
        }
        Ok(r) => {
            crate::log_debug!("Kalender-Abo {i}: HTTP {}", r.status());
            ics_stale(&u, status(502, "http"))
        }
        Err(_) => ics_stale(&u, status(502, "offline")),
    }
}

// ---------------------------------------------------------------
// SCHRIFTARTEN (installierte Familien aus der Registry) und ORTSSUCHE
// ---------------------------------------------------------------
static FONTS: LazyLock<Vec<String>> = LazyLock::new(installed_fonts);

fn installed_fonts() -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Registry::{RegCloseKey, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
        for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
            let mut h = HKEY::default();
            if RegOpenKeyExW(root, windows_core::w!(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts"), None, KEY_READ, &mut h).is_err() {
                continue;
            }
            for i in 0..5000u32 {
                let mut buf = [0u16; 512];
                let mut len = buf.len() as u32;
                if RegEnumValueW(h, i, Some(windows_core::PWSTR(buf.as_mut_ptr())), &mut len, None, None, None, None).is_err() {
                    break;
                }
                names.push(String::from_utf16_lossy(&buf[..len as usize]));
            }
            let _ = RegCloseKey(h);
        }
    }
    let styles = util::re(
        r"(?i)\s+(bold|italic|oblique|light|semilight|semibold|demibold|black|heavy|medium|thin|extralight|extrabold|ultralight|ultrabold|regular|condensed|semicondensed|narrow|book|roman|variable|display|text|small|fett|kursiv|halbfett|standard|schmal|leicht|mager|schräg)\b.*$",
    );
    let mut fam: Vec<String> = Vec::new();
    for n in names {
        let n = n.split(" (").next().unwrap_or("").to_string();
        for part in n.split(" & ") {
            let f = styles.replace(part.trim(), "").trim().to_string();
            if f.len() >= 2 && FONT.is_match(&f) && !fam.contains(&f) {
                fam.push(f);
            }
        }
    }
    fam.sort_by_key(|s| s.to_lowercase());
    fam
}

fn geo(q: &str) -> Resp {
    let q: String = q.trim().chars().take(80).collect();
    if q.chars().count() < 2 {
        return Resp::ok(json!({"results": []}));
    }
    let r = util::HTTP
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .timeout(Duration::from_secs(8))
        .query(&[("name", q.as_str()), ("count", "8"), ("language", "de"), ("format", "json")])
        .send();
    let Ok(r) = r else { return status(502, "offline") };
    let j: Value = r.json().unwrap_or(Value::Null);
    let res: Vec<Value> = j["results"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|x| {
            json!({"name": x["name"], "admin": x["admin1"], "country": x["country"], "lat": x["latitude"], "lon": x["longitude"]})
        })
        .collect();
    Resp::ok(json!({ "results": res }))
}

// ---------------------------------------------------------------
// ROUTEN
// ---------------------------------------------------------------
pub fn route(r: &Req, ps: &[&str]) -> Resp {
    let m = r.method.as_str();
    match (m, ps) {
        ("POST", ["side"]) => {
            let data = Value::Object(r.json());
            let sd = clean_side(&data);
            let given = |p: &Value| data["panes"].as_array().is_some_and(|a| a.contains(p));
            if !sd["panes"].as_array().is_some_and(|a| a.iter().any(given)) {
                return Resp::json(400, json!({"status": "bad", "message": "Mindestens ein Bereich muss eingeschaltet sein."}));
            }
            settings::update_settings(patch1("side", sd.clone()));
            settings::rebuild_apps();
            crate::dock::apps_changed();
            Resp::ok(json!({"side": sd}))
        }
        ("POST", ["look"]) => {
            let lk = clean_look(&Value::Object(r.json()));
            settings::update_settings(patch1("look", lk.clone()));
            crate::stats::set_net_unit(lk["graphs"]["netUnit"].as_str() == Some("MB"));
            crate::hw::set_sel(&lk["graphs"]);
            crate::weather::refresh_soon();
            Resp::ok(json!({"look": lk}))
        }
        (_, ["notes", rest @ ..]) => store_route(r, rest, "notes_local.json", "notes", MAX_NOTES, |v, o| Some(clean_note(v, o))),
        (_, ["cal", "events", rest @ ..]) => store_route(r, rest, "cal_local.json", "events", MAX_EVENTS, clean_event),
        ("GET", ["cal", "ics", i]) => i.parse().map(|i| ics(i, r.arg("fresh") == Some("1"))).unwrap_or_else(|_| status(404, "unknown")),
        ("GET", ["fonts"]) => Resp::ok(json!({"fonts": *FONTS})),
        ("GET", ["geo"]) => geo(r.arg("q").unwrap_or("")),
        _ => status(404, "n/a"),
    }
}
