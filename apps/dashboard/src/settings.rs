//! Einstellungen (settings.json, gleiches Format wie die fruehere Python-Version), Apps/Gruppen,
//! /api/apps, /api/order, /api/settings.
use crate::lang::tx;
use crate::config::{self, Registry};
use crate::server::{status, Req, Resp};
use crate::util::{self, dedupe, full, get_str, py_str, str_or_empty, truthy};
use serde_json::{json, Map, Value};
use std::sync::{LazyLock, Mutex};

pub const SETTINGS_SCHEMA: i64 = 3;

static LOCK: Mutex<()> = Mutex::new(());
/// Lesen → Ändern → Schreiben über mehrere Aufrufe (Widget-Feld, Reihenfolge, Import) nacheinander, sonst überschreiben
/// sich zwei gleichzeitige Anfragen gegenseitig. Außen um load_settings/update_settings (nie innerhalb von LOCK nehmen).
static EDIT: Mutex<()> = Mutex::new(());
pub fn edit_lock() -> std::sync::MutexGuard<'static, ()> {
    EDIT.lock().unwrap_or_else(|e| e.into_inner())
}
static REBUILD: Mutex<()> = Mutex::new(());

fn file() -> std::path::PathBuf {
    config::DATA_DIR.join("settings.json")
}

static HEX: LazyLock<regex::Regex> = LazyLock::new(|| full("#[0-9a-fA-F]{6}"));
static PROFILE: LazyLock<regex::Regex> = LazyLock::new(|| full(r"[\w .-]{1,40}"));
static ICON: LazyLock<regex::Regex> = LazyLock::new(|| full("data:image/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+"));
static GID: LazyLock<regex::Regex> = LazyLock::new(|| full("g[0-9a-f]{6}"));
static CUSTOM: LazyLock<regex::Regex> = LazyLock::new(|| full("c[0-9a-f]{8}"));

/// float(v) begrenzt, sonst Standard
fn num(v: Option<&Value>, lo: f64, hi: f64, default: f64) -> f64 {
    let f = match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    match f {
        Some(f) if !f.is_nan() => f.clamp(lo, hi),
        _ => default,
    }
}

pub fn clean_layout(d: &Value) -> Option<Value> {
    let d = d.as_object()?;
    let g: Vec<Value> = match d.get("g") {
        Some(Value::Array(a)) if a.len() == 4 => a.iter().map(|x| util::num(num(Some(x), 0.3, 4.0, 1.0))).collect(),
        _ => vec![json!(1), json!(1), json!(1), json!(1)],
    };
    Some(json!({
        "leftW": util::num(num(d.get("leftW"), 200.0, 4000.0, 420.0)),
        "bottomH": util::num(num(d.get("bottomH"), 80.0, 2000.0, 190.0)),
        "heroH": util::num(num(d.get("heroH"), 0.0, 3000.0, 0.0)),
        "colW": util::num(num(d.get("colW"), 180.0, 2000.0, 320.0)), // Widgets als Spalte (links/rechts)
        "g": g,
    }))
}

/// Letzter gelesener oder geschriebener Stand: gilt weiter, solange die Datei nicht lesbar ist
static LAST: Mutex<Option<Map<String, Value>>> = Mutex::new(None);
fn remember(m: &Map<String, Value>) {
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(m.clone());
}

pub fn load_settings() -> Map<String, Value> {
    try_load().unwrap_or_else(|_| LAST.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default())
}

/// Wie load_settings, aber mit Fehler, wenn die Datei da, aber nicht lesbar ist
pub fn try_load() -> std::io::Result<Map<String, Value>> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let m = read_file()?;
    remember(&m);
    Ok(m)
}

fn read_file() -> std::io::Result<Map<String, Value>> {
    Ok(match config::read_own(&file(), Value::is_object)? {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    })
}

/// Ganze Einstellungen ersetzen (Import einer Sicherung)
pub fn replace_all(data: Map<String, Value>) -> std::io::Result<()> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    write_file(data)
}

fn write_file(data: Map<String, Value>) -> std::io::Result<()> {
    let v = Value::Object(data);
    config::write_atomic(&file(), v.to_string().as_bytes())?;
    if let Value::Object(m) = &v {
        remember(m);
    }
    Ok(())
}

/// Teile der Einstellungen speichern. false = nicht gespeichert (Datei nicht lesbar oder nicht schreibbar);
/// eine unlesbare Datei wird nie durch einen fast leeren Stand ersetzt.
pub fn update_settings(patch: Map<String, Value>) -> bool {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let r = read_file().and_then(|mut data| {
        data.extend(patch);
        data.insert("schema".into(), json!(SETTINGS_SCHEMA));
        write_file(data)
    });
    if let Err(e) = &r {
        crate::log_warn!("Einstellungen nicht gespeichert: {e}");
    }
    r.is_ok()
}

/// Antwort, wenn update_settings nicht speichern konnte
pub fn not_saved() -> Resp {
    Resp::json(500, json!({"status": "error", "message": tx("programm.einstellungenKonntenNicht")}))
}

pub fn patch1(k: &str, v: Value) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert(k.into(), v);
    m
}

pub fn is_custom(key: &str) -> bool {
    CUSTOM.is_match(key)
}

pub fn rgb_of(hex: &str) -> String {
    let h = hex.trim_start_matches('#');
    let c = |i: usize| u8::from_str_radix(h.get(i..i + 2).unwrap_or("0"), 16).unwrap_or(0);
    format!("{} {} {}", c(0), c(2), c(4))
}

/// Adresse pruefen: nur http(s), mit Domain; fehlendes https:// wird ergaenzt. Gibt die Adresse unveraendert zurueck.
pub fn clean_url(raw: &Value) -> Option<String> {
    let s = str_or_empty(raw);
    let u: String = s.trim().chars().take(500).collect();
    if u.is_empty() {
        return None;
    }
    let u = if u.contains("://") { u } else { format!("https://{u}") };
    let pr = url::Url::parse(&u).ok()?;
    let host = pr.host_str().unwrap_or("").trim_matches(|c| c == '[' || c == ']').to_lowercase();
    if !matches!(pr.scheme(), "http" | "https") || host.is_empty() || !(host.contains('.') || host == "localhost") {
        return None;
    }
    Some(u)
}

/// Symbol einer App: "" (Farbpunkt), "favicon" oder ein kleines Bild als data-URI (selbst hochgeladen).
pub fn clean_icon(v: &Value) -> String {
    let v = str_or_empty(v);
    if v == "favicon" || (v.len() <= 90000 && ICON.is_match(&v)) {
        v
    } else {
        String::new()
    }
}

pub fn autostart_enabled() -> bool {
    match load_settings().get("autostart") {
        None | Some(Value::Null) => config::AI_AUTOSTART,
        Some(v) => truthy(v),
    }
}

/// Apps in Reihenfolge und Gruppen, jeweils als JSON-Objekte
pub type AppConfig = (Vec<Map<String, Value>>, Vec<Map<String, Value>>);

/// (Apps in Reihenfolge, Gruppen) aus den Einstellungen; aeltere Einstellungen werden uebernommen.
pub fn app_config() -> AppConfig {
    app_config_of(&load_settings())
}

fn app_config_of(st: &Map<String, Value>) -> AppConfig {
    let apps: Vec<Value> = match st.get("apps") {
        Some(Value::Array(a)) => a.clone(),
        _ => {
            // Migration (v14/v15: customApps + hiddenApps)
            let hidden: Vec<String> = st.get("hiddenApps").and_then(Value::as_array).map(|a| a.iter().map(py_str).collect()).unwrap_or_default();
            let mut v: Vec<Value> = config::BUILTIN_APPS
                .iter()
                .map(|(k, n, u, c)| json!({"id": k, "name": n, "url": u, "color": c, "groups": [], "hidden": hidden.iter().any(|h| h == k)}))
                .collect();
            for a in st.get("customApps").and_then(Value::as_array).into_iter().flatten() {
                if let Value::Object(m) = a {
                    let mut m = m.clone();
                    m.insert("groups".into(), json!([]));
                    m.insert("hidden".into(), json!(false));
                    v.push(Value::Object(m));
                }
            }
            v
        }
    };
    let mut groups = Vec::new();
    for g in st.get("groups").and_then(Value::as_array).into_iter().flatten() {
        let Some(g) = g.as_object() else { continue };
        if !(g.get("id").is_some_and(truthy) && g.get("name").is_some_and(truthy)) {
            continue;
        }
        let col = str_or_empty(g.get("color").unwrap_or(&Value::Null));
        let order: Vec<Value> = g
            .get("order")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter(|x| x.is_string()).take(config::MAX_APPS).cloned().collect())
            .unwrap_or_default();
        let mut m = Map::new();
        m.insert("id".into(), json!(py_str(&g["id"])));
        m.insert("name".into(), json!(py_str(&g["name"])));
        m.insert("color".into(), json!(if HEX.is_match(&col) { col } else { "#00d2ff".into() }));
        m.insert("order".into(), Value::Array(order));
        groups.push(m);
    }
    let gids: Vec<String> = groups.iter().map(|g| py_str(&g["id"])).collect();
    let mut clean = Vec::new();
    for a in &apps {
        let Some(a) = a.as_object() else { continue };
        let (Some(color), Some(name), Some(url), Some(id)) = (a.get("color"), a.get("name"), a.get("url"), a.get("id")) else { continue };
        let wp = app_mode(a.get("mode")) == "widgets";
        let native = if is_native(app_mode(a.get("mode"))) { clean_native(a) } else { None };
        if !(HEX.is_match(&py_str(color)) && truthy(name) && (wp || native.is_some() || truthy(url)) && truthy(id)) {
            continue;
        }
        let gl: Vec<Value> = match a.get("groups") {
            Some(Value::Array(x)) => x.clone(),
            _ => match a.get("group") {
                Some(g) if truthy(g) => vec![g.clone()],
                _ => vec![],
            },
        };
        let prof_raw = str_or_empty(a.get("profile").unwrap_or(&Value::Null));
        let prof_ok = PROFILE.is_match(if prof_raw.is_empty() { "x" } else { &prof_raw });
        let mut m = Map::new();
        m.insert("id".into(), json!(py_str(id)));
        m.insert("name".into(), json!(py_str(name)));
        m.insert("url".into(), json!(py_str(url)));
        m.insert("color".into(), json!(py_str(color)));
        m.insert("groups".into(), json!(dedupe(gl.iter().map(py_str)).into_iter().filter(|g| gids.contains(g)).collect::<Vec<_>>()));
        m.insert("hidden".into(), json!(a.get("hidden").is_some_and(truthy)));
        m.insert("icon".into(), json!(clean_icon(a.get("icon").unwrap_or(&Value::Null))));
        m.insert("profile".into(), json!(if prof_ok { prof_raw } else { String::new() }));
        m.insert("start".into(), json!(a.get("start") == Some(&Value::Bool(true))));
        m.insert("mode".into(), json!(app_mode(a.get("mode"))));
        if wp {
            m.insert("url".into(), json!(""));
            m.insert("w".into(), clean_board(&json!({"w": a.get("w")}))["w"].clone());
        }
        if let Some((app, exe, pkg)) = native {
            m.insert("url".into(), json!(""));
            m.insert("app".into(), json!(app));
            m.insert("exe".into(), json!(exe));
            m.insert("pkg".into(), json!(pkg));
        }
        clean.push(m);
    }
    (clean, groups)
}

/// Eingestellter To-Do-Anbieter. Standard: lokale Liste ("local", braucht keine Web-Engine); ältere Einstellungen
/// bekommen in `keep_old_defaults` ihr damaliges "mstodo" eingetragen.
/// "ms" (direkt ueber Microsoft Graph) gilt nur mit eingetragener Anwendungs-ID, sonst Microsoft To Do als App.
pub fn todo_provider(p: &Map<String, Value>) -> String {
    let prov = p.get("provider").and_then(Value::as_str).unwrap_or("");
    if !config::TODO_PROVIDERS.contains(&prov) {
        return "local".into();
    }
    if prov == "ms" && !(p.get("clientId").is_some_and(truthy) || !config::TODO_CLIENT_ID.is_empty()) {
        return "mstodo".into();
    }
    prov.into()
}

/// Was links unter "To Do" erscheint -> (eigene Oberflaeche?, Adresse, Profil, Name) fuer App/Website.
pub fn todo_target(cfg: &[Map<String, Value>]) -> (bool, String, String, String) {
    let p = match load_settings().get("todo") {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    };
    let prov = todo_provider(&p);
    if prov == "mstodo" {
        return (false, config::TODO_WEB_URL.into(), String::new(), "To Do".into());
    }
    if prov == "app" {
        if let Some(a) = cfg.iter().find(|a| Some(&a["id"]) == p.get("appId")) {
            return (false, py_str(&a["url"]), py_str(&a["profile"]), py_str(&a["name"]));
        }
    }
    if prov == "web" {
        if let Some(u) = clean_url(p.get("url").unwrap_or(&Value::Null)) {
            let host = url::Url::parse(&u).ok().and_then(|x| x.host_str().map(str::to_lowercase)).unwrap_or_else(|| "To Do".into());
            return (false, u, String::new(), host);
        }
    }
    (true, String::new(), String::new(), String::new())
}

/// Registry neu aufbauen und in einem Schritt austauschen.
pub fn rebuild_apps() {
    let _r = REBUILD.lock().unwrap_or_else(|e| e.into_inner()); // zwei gleichzeitige Neuaufbauten: nie den älteren zuletzt
    crate::webapps::set_profile_dirs(&profile_list()); // Profilname -> Datenordner (vor allem anderen)
    let (cfg, _groups) = app_config();
    let mut r = Registry::default();
    for a in cfg.iter().filter(|a| !truthy(&a["hidden"])) {
        let key = py_str(&a["id"]);
        // Desktop-App gewuenscht und installiert -> wird ueber Windows gestartet statt angedockt
        // "desktop" = im Dashboard eingebettet, "desktopw" = eigenes Fenster
        // "app"/"appw" = Windows-App vom Gerät (Start über shell:AppsFolder, Fenster über Programm-/Paketordner)
        let native = is_native(a["mode"].as_str().unwrap_or(""));
        let desk = if native {
            Some((py_str(&a["name"]), format!("shell:AppsFolder\\{}", py_str(&a["app"])), py_str(&a["name"])))
        } else {
            (a["mode"] == "desktop" || a["mode"] == "desktopw").then(|| crate::system::desktop_for(&py_str(&a["url"]))).flatten()
        };
        if let Some((_, uri, _)) = &desk {
            r.desktop.insert(key.clone(), uri.clone());
        }
        let embed = desk.is_some() && (a["mode"] == "desktop" || a["mode"] == "app");
        let dir = if native {
            crate::native::embed_target(&py_str(&a["exe"]), &py_str(&a["pkg"]))
        } else {
            embed.then(|| crate::system::desktop_dir(&py_str(&a["url"]))).flatten()
        };
        if let Some(dir) = dir.filter(|_| embed) {
            r.desk_dir.insert(key.clone(), dir);
        }
        r.apps.push(json!({
            "key": key, "name": a["name"], "url": a["url"], "color": rgb_of(&py_str(&a["color"])), "hex": a["color"],
            "groups": a["groups"], "icon": a["icon"], "profile": a["profile"], "start": a["start"],
            "desktop": desk.map(|d| d.2).unwrap_or_default(),
            "embed": r.desk_dir.contains_key(&key),
            "widgets": if a["mode"] == "widgets" { a["w"].clone() } else { Value::Null },
        }));
    }
    let (native, turl, tprof, tname) = todo_target(&cfg);
    r.urls.insert("todo".into(), if turl.is_empty() { config::TODO_WEB_URL.into() } else { turl });
    r.titles.insert("todo".into(), if tname.is_empty() { "To Do".into() } else { tname });
    r.profiles.insert("todo".into(), tprof);
    // linker Bereich: angedockt wird nur, was dort eingeschaltet ist und eine Website ist
    let mut sd = crate::side::side();
    // Seitenleisten-Bereiche, die in einem Widget-Feld liegen, gelten als benutzt (z. B. To Do angedockt)
    let on_board: Vec<Value> = boards().as_object().into_iter().flat_map(|m| m.values()).chain(r.apps.iter().map(|a| &a["widgets"]).collect::<Vec<_>>())
        .flat_map(|b| b["w"].as_array().or(b.as_array()).cloned().unwrap_or_default())
        .filter_map(|x| x["t"].as_str().filter(|t| BOARD_PANES.contains(t)).map(|t| json!(t))).collect();
    if let Some(a) = sd["panes"].as_array_mut() {
        on_board.into_iter().for_each(|t| if !a.contains(&t) { a.push(t) });
    }
    let panes: Vec<&str> = sd["panes"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if !native && panes.contains(&"todo") {
        r.side_web.push("todo".into());
    }
    for (key, u, prof, title) in crate::side::side_targets(&cfg, &sd) {
        r.urls.insert(key.clone(), u);
        r.profiles.insert(key.clone(), prof);
        r.titles.insert(key.clone(), title);
        r.side_web.push(key);
    }
    for a in &r.apps.clone() {
        let key = py_str(&a["key"]);
        let desk = r.desktop.contains_key(&key) || a["widgets"].is_array();   // Desktop-App/Widget-Seite: nichts andocken
        if !desk {
            r.urls.insert(key.clone(), py_str(&a["url"])); // ohne Adresse wird nichts angedockt
        }
        r.profiles.insert(key.clone(), py_str(&a["profile"]));
        if a["start"] == Value::Bool(true) && !desk {
            r.autostart_keys.push(key.clone());
        }
        r.titles.insert(key.clone(), py_str(&a["name"]));
        r.ai_keys.push(key);
    }
    r.todo_native = native;
    config::set_reg(r);
}

/// Einstellungen aus aelteren Versionen einmalig ins aktuelle Format schreiben (Schema-Version).
/// Die Fenstergroesse der Python-Version (Qt-Format) wird in das neue Format uebernommen.
pub fn migrate_settings() {
    if !file().exists() {
        // neue Installation: gleich als „neue Standards“ markieren, sonst hielte keep_old_defaults sie später für alt;
        // setupDone = false -> beim ersten Öffnen erscheint die Einrichtung (ältere Einstellungen haben den Schlüssel nicht)
        let mut p = Map::new();
        p.insert("defaults".into(), json!(DEFAULTS_VERSION));
        p.insert("setupDone".into(), json!(false));
        p.insert("update".into(), json!({"seen": crate::update::VERSION})); // nichts „Neues“ bei der ersten Installation
        update_settings(p);
        return;
    }
    if try_load().is_err() {
        return; // gerade nicht lesbar: nichts umstellen, sonst würden Standard-Apps die eigenen ersetzen
    }
    migrate_edge_profiles();
    let st = load_settings();
    if let Some(Value::String(geo)) = st.get("window") {
        let w = qt_geometry(geo).unwrap_or(Value::Null);
        update_settings(patch1("window", w));
    }
    keep_old_defaults();
    let st = load_settings();
    if st.get("schema") == Some(&json!(SETTINGS_SCHEMA)) && st.get("apps").is_some_and(Value::is_array) {
        return;
    }
    let (apps, groups) = app_config_of(&st);
    let mut p = Map::new();
    p.insert("apps".into(), json!(apps));
    p.insert("groups".into(), json!(groups));
    update_settings(p);
}

/// Seit 2026-12-09 sind neue Installationen sparsam: Apps laden erst beim Öffnen ("start" fehlt = aus) und To Do
/// ist die lokale Liste statt einer Webseite. Bestehende Einstellungen behalten das alte Verhalten – fehlende Werte
/// werden einmalig mit dem früheren Standard eingetragen.
const DEFAULTS_VERSION: u64 = 2;

fn keep_old_defaults() {
    let _e = edit_lock();
    let st = load_settings();
    if st.get("defaults").and_then(Value::as_u64).unwrap_or(0) >= DEFAULTS_VERSION {
        return;
    }
    let mut p = Map::new();
    p.insert("defaults".into(), json!(DEFAULTS_VERSION));
    if let Some(Value::Array(apps)) = st.get("apps") {
        if apps.iter().any(|a| a.is_object() && a.get("start").is_none()) {
            let apps: Vec<Value> = apps.iter().cloned().map(|mut a| {
                if let Value::Object(m) = &mut a {
                    m.entry("start").or_insert(json!(true));
                }
                a
            }).collect();
            p.insert("apps".into(), json!(apps));
        }
    }
    let todo = st.get("todo").and_then(Value::as_object).cloned().unwrap_or_default();
    if todo.get("provider").is_none() {
        let mut t = todo;
        t.insert("provider".into(), json!("mstodo"));
        p.insert("todo".into(), Value::Object(t));
    }
    update_settings(p);
}

/// Aus der allerersten Version stammen Anmelde-Profile mit den Ordnernamen von Microsoft Edge ("Profile 1" …).
/// Das Dashboard hat laengst eigene Datenordner; einmalig eigene Namen geben: den Namen der Gruppe, die alle Apps
/// des Profils teilen (z. B. "Schule"), sonst "Profil N". Der Datenordner wird mit umbenannt -> Anmeldungen bleiben.
fn migrate_edge_profiles() {
    let st = load_settings();
    let legacy = crate::util::full(r"Profile \d+");
    let apps: Vec<Value> = st.get("apps").and_then(Value::as_array).cloned().unwrap_or_default();
    let groups: Vec<Value> = st.get("groups").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut olds: Vec<String> = Vec::new();
    collect_profiles(&Value::Object(st.clone()), &mut olds);
    olds.retain(|p| legacy.is_match(p));
    olds.sort();
    olds.dedup();
    if olds.is_empty() {
        return;
    }
    let mut map: Vec<(String, String)> = Vec::new();
    let taken = |n: &str, map: &Vec<(String, String)>| {
        let d = crate::webapps::profile_dir_name(n);
        d == "Default" || map.iter().any(|(_, x)| crate::webapps::profile_dir_name(x) == d) || config::DATA_DIR.join("web").join(&d).exists()
    };
    for old in &olds {
        let users: Vec<&Value> = apps.iter().filter(|a| a["profile"].as_str() == Some(old.as_str())).collect();
        let mut common: Option<Vec<String>> = None;
        for a in &users {
            let g: Vec<String> = a["groups"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect();
            common = Some(match common {
                None => g,
                Some(c) => c.into_iter().filter(|x| g.contains(x)).collect(),
            });
        }
        let gname = common
            .unwrap_or_default()
            .iter()
            .find_map(|id| groups.iter().find(|g| g["id"].as_str() == Some(id.as_str())).and_then(|g| g["name"].as_str()).map(String::from))
            .map(|n| n.chars().filter(|c| c.is_alphanumeric() || " ._-".contains(*c)).collect::<String>().trim().chars().take(30).collect::<String>())
            .filter(|n| !n.is_empty());
        let num = old.trim_start_matches("Profile ").to_string();
        let mut new = gname.filter(|n| !taken(n, &map)).unwrap_or_else(|| txf!("programm.profil", num = num));
        let mut i = 2;
        while taken(&new, &map) {
            new = txf!("programm.profil2", num = num, i = i);
            i += 1;
        }
        map.push((old.clone(), new));
    }
    let web = config::DATA_DIR.join("web");
    for (old, new) in &map {
        let (a, b) = (web.join(crate::webapps::profile_dir_name(old)), web.join(crate::webapps::profile_dir_name(new)));
        if a.exists() && !b.exists() && std::fs::rename(&a, &b).is_err() {
            crate::log_warn!("Profilordner {} liess sich nicht umbenennen - Profil bleibt vorerst", a.display());
            return; // naechster Start versucht es nochmal, nichts halb umstellen
        }
        crate::log_info!("Anmelde-Profil \"{old}\" (Edge-Name) heisst jetzt \"{new}\"");
    }
    let mut v = Value::Object(st);
    rename_profiles(&mut v, &map);
    if let Value::Object(m) = v {
        let mut p = Map::new();
        for (k, x) in m {
            p.insert(k, x);
        }
        update_settings(p);
    }
}

fn collect_profiles(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                match x {
                    Value::String(s) if k == "profile" => out.push(s.clone()),
                    _ => collect_profiles(x, out),
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|x| collect_profiles(x, out)),
        _ => {}
    }
}

fn rename_profiles(v: &mut Value, map: &[(String, String)]) {
    match v {
        Value::Object(m) => {
            for (k, x) in m.iter_mut() {
                if k == "profile" {
                    if let Some(n) = x.as_str().and_then(|s| map.iter().find(|(o, _)| o == s)).map(|(_, n)| n.clone()) {
                        *x = Value::String(n);
                        continue;
                    }
                }
                rename_profiles(x, map);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| rename_profiles(x, map)),
        _ => {}
    }
}

/// QWidget::saveGeometry (Base64) -> {"x","y","w","h","max"} (Bildschirmpunkte, ohne Rahmen)
pub fn qt_geometry(b64: &str) -> Option<Value> {
    use base64::Engine;
    let b = base64::engine::general_purpose::STANDARD.decode(b64.trim()).ok()?;
    let i32_at = |o: usize| b.get(o..o + 4).map(|s| i32::from_be_bytes([s[0], s[1], s[2], s[3]]));
    if b.len() < 46 || u32::from_be_bytes([b[0], b[1], b[2], b[3]]) != 0x1D9D0CB {
        return None;
    }
    // Magie(4) Version(2+2) Rahmen(16) normale Geometrie(16) Bildschirm(4) maximiert(1) Vollbild(1)
    let (l, t, r, btm) = (i32_at(24)?, i32_at(28)?, i32_at(32)?, i32_at(36)?);
    let max = b.get(44).copied().unwrap_or(0) != 0;
    let (w, h) = (r - l + 1, btm - t + 1);
    if w < 200 || h < 150 {
        return None;
    }
    Some(json!({"x": l, "y": t, "w": w, "h": h, "max": max}))
}

/// Gruppenliste aus dem Menue pruefen -> (Gruppen, gueltige IDs)
pub fn clean_groups(raw: &Value) -> (Vec<Value>, Vec<String>) {
    let mut groups = Vec::new();
    let mut gseen: Vec<String> = Vec::new();
    for g in raw.as_array().into_iter().flatten().take(config::MAX_GROUPS) {
        let Some(g) = g.as_object() else { continue };
        let name: String = str_or_empty(g.get("name").unwrap_or(&Value::Null)).trim().chars().take(20).collect();
        if name.is_empty() {
            continue;
        }
        let mut gid = str_or_empty(g.get("id").unwrap_or(&Value::Null));
        if !GID.is_match(&gid) || gseen.contains(&gid) {
            gid = format!("g{}", config::token_hex(3));
        }
        gseen.push(gid.clone());
        let gcol = str_or_empty(g.get("color").unwrap_or(&Value::Null));
        let order: Vec<String> = g
            .get("order")
            .and_then(Value::as_array)
            .map(|a| a.iter().take(config::MAX_APPS).filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        groups.push(json!({"id": gid, "name": name, "color": if HEX.is_match(&gcol) { gcol.to_lowercase() } else { "#00d2ff".into() },
                           "order": dedupe(order)}));
    }
    (groups, gseen)
}

/// App-Liste aus dem Menue pruefen (Name, Adresse, Farbe, Gruppen, Symbol)
pub fn clean_apps(raw: &Value, gseen: &[String]) -> Vec<Value> {
    let mut apps = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for a in raw.as_array().into_iter().flatten().take(config::MAX_APPS) {
        let Some(a) = a.as_object() else { continue };
        let name: String = str_or_empty(a.get("name").unwrap_or(&Value::Null)).trim().chars().take(24).collect();
        let mode = app_mode(a.get("mode"));
        let native = if is_native(mode) { clean_native(a) } else { None };
        if is_native(mode) && native.is_none() {
            continue;
        }
        let url = if mode == "widgets" || is_native(mode) { Some(String::new()) } else { clean_url(a.get("url").unwrap_or(&Value::Null)) };
        let (false, Some(url)) = (name.is_empty(), url) else { continue };
        let mut color = str_or_empty(a.get("color").unwrap_or(&Value::Null));
        if !HEX.is_match(&color) {
            color = "#00d2ff".into();
        }
        let mut prof = str_or_empty(a.get("profile").unwrap_or(&Value::Null));
        if !PROFILE.is_match(&prof) {
            prof = String::new();
        }
        let mut aid = str_or_empty(a.get("id").unwrap_or(&Value::Null));
        if !(config::builtin_url(&aid).is_some() || is_custom(&aid)) || seen.contains(&aid) {
            aid = format!("c{}", config::token_hex(4));
        }
        seen.push(aid.clone());
        let gl: Vec<String> = a.get("groups").and_then(Value::as_array).map(|x| x.iter().map(py_str).collect()).unwrap_or_default();
        apps.push(json!({
            "id": aid, "name": name, "url": url, "color": color.to_lowercase(),
            "groups": dedupe(gl).into_iter().filter(|g| gseen.contains(g)).collect::<Vec<_>>(),
            "hidden": a.get("hidden").is_some_and(truthy), "icon": clean_icon(a.get("icon").unwrap_or(&Value::Null)), "profile": prof,
            "start": a.get("start") == Some(&Value::Bool(true)), "mode": mode,
            "w": if mode == "widgets" { clean_board(&json!({"w": a.get("w")}))["w"].clone() } else { Value::Null },
        }));
        if let (Some((app, exe, pkg)), Some(o)) = (native, apps.last_mut().and_then(Value::as_object_mut)) {
            o.insert("app".into(), json!(app));
            o.insert("exe".into(), json!(exe));
            o.insert("pkg".into(), json!(pkg));
        }
    }
    apps
}

/// "web" (im Dashboard), "desktop" (installierte Desktop-App, falls vorhanden) oder "widgets" (Widget-Seite)
fn app_mode(v: Option<&Value>) -> &'static str {
    match v.and_then(Value::as_str) {
        Some("desktop") => "desktop",
        Some("desktopw") => "desktopw",
        Some("widgets") => "widgets",
        Some("app") => "app",
        Some("appw") => "appw",
        _ => "web",
    }
}

/// Windows-App vom Gerät ("app" = im Dashboard, "appw" = eigenes Fenster)?
pub fn is_native(mode: &str) -> bool {
    mode == "app" || mode == "appw"
}

/// Felder einer Windows-App (Kennung im Startmenü, Programm, Paketordner) prüfen; None = unbrauchbar
fn clean_native(a: &Map<String, Value>) -> Option<(String, String, String)> {
    let f = |k: &str| -> Option<String> {
        let s = str_or_empty(a.get(k).unwrap_or(&Value::Null));
        (s.chars().count() <= 512 && !s.chars().any(char::is_control)).then_some(s)
    };
    let app = f("app")?;
    (!app.trim().is_empty()).then_some((app, f("exe")?, f("pkg")?))
}

// ---------------------------------------------------------------
// ANMELDE-PROFILE: [{name, color, dir}]. "dir" = Datenordner unter web\, bleibt beim Umbenennen gleich.
// ---------------------------------------------------------------
const PROFILE_COLORS: [&str; 8] = ["#00d2ff", "#a855f7", "#19c37d", "#ff9f1c", "#ff5d8f", "#facc15", "#2dd4bf", "#7c8cff"];
static DIRNAME: LazyLock<regex::Regex> = LazyLock::new(|| full("[A-Za-z0-9_-]{1,40}"));

fn push_profile(out: &mut Vec<Value>, name: &str, color: Option<&str>, dir: Option<&str>) {
    let name: String = name.trim().chars().take(30).collect();
    if name.is_empty() || !PROFILE.is_match(&name) || name.eq_ignore_ascii_case("standard") || out.len() >= 20 {
        return;
    }
    if out.iter().any(|p| p["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(&name))) {
        return;
    }
    let used = |d: &str| d.eq_ignore_ascii_case("Default") || out.iter().any(|p| p["dir"].as_str().is_some_and(|x| x.eq_ignore_ascii_case(d)));
    let dir = match dir.filter(|d| DIRNAME.is_match(d) && !used(d)) {
        Some(d) => d.to_string(),
        None => {
            let base = crate::webapps::sanitize_dir(&name);
            let base = if base.eq_ignore_ascii_case("Default") { "Profil".to_string() } else { base };
            let mut d = base.clone();
            let mut n = 2;
            while used(&d) {
                d = format!("{base}_{n}");
                n += 1;
            }
            d
        }
    };
    let color = color.filter(|c| HEX.is_match(c)).map(str::to_lowercase).unwrap_or_else(|| PROFILE_COLORS[out.len() % PROFILE_COLORS.len()].into());
    out.push(json!({"name": name, "color": color, "dir": dir}));
}

/// Profil-Liste pruefen; Profile, die Apps nutzen, aber fehlen, werden ergaenzt
pub fn clean_profiles(raw: &Value, apps: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for p in raw.as_array().into_iter().flatten() {
        push_profile(&mut out, &py_str(&p["name"]), p["color"].as_str(), p["dir"].as_str());
    }
    for a in apps {
        push_profile(&mut out, &py_str(&a["profile"]), None, None);
    }
    out
}

/// Gespeicherte Profil-Liste; bei alten Einstellungen aus den vorhandenen Ordnern und den Apps erstellt
pub fn profile_list() -> Vec<Value> {
    let st = load_settings();
    let apps: Vec<Value> = st.get("apps").and_then(Value::as_array).cloned().unwrap_or_default();
    if let Some(Value::Array(_)) = st.get("profiles") {
        return clean_profiles(&st["profiles"], &apps);
    }
    let mut out = Vec::new();
    for n in crate::webapps::discovered_profiles() {
        let dir = crate::webapps::sanitize_dir(&n);
        push_profile(&mut out, &n, None, Some(&dir));
    }
    for a in &apps {
        push_profile(&mut out, &py_str(&a["profile"]), None, None);
    }
    out
}

/// Gemerkte Logos (hochgeladen): [{data, host}] - Vorschlaege beim Logo-Wechsel
pub(crate) fn clean_logos(raw: &Value) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for l in raw.as_array().into_iter().flatten() {
        let data = clean_icon(&l["data"]);
        if !data.starts_with("data:") || out.iter().any(|x| x["data"] == data.as_str()) {
            continue;
        }
        let host: String = py_str(&l["host"]).chars().filter(|c| c.is_ascii_alphanumeric() || ".-".contains(*c)).take(100).collect();
        out.push(json!({"data": data, "host": host.to_lowercase()}));
        if out.len() >= 60 {
            break;
        }
    }
    out
}

/// Einstellungsmenue: Apps, Gruppen, Profile, Logos, Autostart
pub fn api_apps(r: &Req) -> Resp {
    let data = r.json();
    let (mut groups, gseen) = clean_groups(data.get("groups").unwrap_or(&Value::Null));
    let apps = clean_apps(data.get("apps").unwrap_or(&Value::Null), &gseen);
    let profiles = clean_profiles(data.get("profiles").unwrap_or(&Value::Null), &apps);
    let logos = clean_logos(data.get("logos").unwrap_or(&Value::Null));
    let ids: Vec<String> = apps.iter().map(|a| py_str(&a["id"])).collect();
    for g in &mut groups {
        let order: Vec<Value> = g["order"].as_array().cloned().unwrap_or_default().into_iter().filter(|k| ids.contains(&py_str(k))).collect();
        g["order"] = Value::Array(order);
    }
    let mut p = Map::new();
    p.insert("apps".into(), json!(apps));
    p.insert("groups".into(), json!(groups));
    p.insert("profiles".into(), json!(profiles));
    p.insert("logos".into(), json!(logos));
    p.insert("autostart".into(), json!(data.get("autostart").map(truthy).unwrap_or(true)));
    let _e = edit_lock();
    let Ok(st) = try_load() else { return not_saved() };
    if st.contains_key("boards") {
        p.insert("boards".into(), Value::Object(kept_boards(&st, &gseen, 0))); // Felder gelöschter Gruppen gehen mit
    }
    if !update_settings(p) {
        return not_saved();
    }
    rebuild_apps();
    crate::dock::apps_changed();
    status(200, "ok")
}

/// Widget-Feld im großen Bereich je Arbeitsbereich (Gruppen-ID oder "all"): {w: [{t, w (Spalten 1–4), h (Zeilen 1–3)}], web}
const BOARD_TYPES: [&str; 11] = ["clock", "timer", "weather", "agenda", "graphs", "disks", "media", "notes", "todo", "cal", "lyrics"];
const BOARD_PANES: [&str; 4] = ["todo", "notes", "cal", "lyrics"];
fn clean_board(b: &Value) -> Value {
    let mut seen = Vec::new();
    let w: Vec<Value> = b["w"].as_array().into_iter().flatten().take(12).filter_map(|x| {
        let t = x["t"].as_str().filter(|t| BOARD_TYPES.contains(t) && !seen.contains(t))?;
        seen.push(t);
        let n = |k: &str, max: u64| x[k].as_u64().unwrap_or(1).clamp(1, max);
        Some(json!({"t": t, "w": n("w", 4), "h": n("h", 3)}))
    }).collect();
    json!({"w": w, "web": b.get("web").map(truthy).unwrap_or(true)})
}
fn group_ids(st: &Map<String, Value>) -> Vec<String> {
    st.get("groups").and_then(Value::as_array).into_iter().flatten().filter_map(|g| g["id"].as_str().map(String::from)).collect()
}
/// Gespeicherte Widget-Felder für "all" und `gids`, dazu die neuesten `extra` Felder noch unbekannter Gruppen
fn kept_boards(st: &Map<String, Value>, gids: &[String], extra: usize) -> Map<String, Value> {
    let known = |k: &String| k == "all" || gids.contains(k);
    let all: Vec<(&String, &Value)> = st.get("boards").and_then(Value::as_object).into_iter().flatten().filter(|(k, _)| known(k) || GID.is_match(k)).collect();
    let mut skip = all.iter().filter(|(k, _)| !known(k)).count().saturating_sub(extra);
    all.into_iter().filter(|(k, _)| known(k) || skip == 0 || { skip -= 1; false }).map(|(k, v)| (k.clone(), clean_board(v))).collect()
}
/// alle Widget-Felder (nur für vorhandene Gruppen und "all")
pub fn boards() -> Value {
    let s = load_settings();
    Value::Object(kept_boards(&s, &group_ids(&s), 0))
}
pub fn api_board(r: &Req) -> Resp {
    let data = Value::Object(r.json());
    let _e = edit_lock();
    if let Some(id) = data["app"].as_str() {
        let st = load_settings();
        let mut apps: Vec<Value> = st.get("apps").and_then(Value::as_array).cloned().unwrap_or_default();
        let Some(a) = apps.iter_mut().find(|a| a["id"] == id && a["mode"] == "widgets") else { return status(404, "unbekannt") };
        a["w"] = clean_board(&data)["w"].clone();
        let mut p = Map::new();
        p.insert("apps".into(), Value::Array(apps));
        if !update_settings(p) {
            return not_saved();
        }
        rebuild_apps();
        crate::dock::apps_changed();
        return status(200, "ok");
    }
    let g = data["group"].as_str().unwrap_or_default();
    if g != "all" && !GID.is_match(g) {
        return status(400, "bad");
    }
    // Felder neuer Gruppen kommen oft vor /api/apps an: behalten, aufgeräumt wird erst dort (begrenzt, damit
    // settings.json nicht wächst)
    let Ok(mut st) = try_load() else { return not_saved() };
    let gids = group_ids(&st);
    if let Some(Value::Object(m)) = st.get_mut("boards") {
        m.shift_remove(g); // neu ans Ende: beim Begrenzen fallen die ältesten weg
    }
    let new = usize::from(g != "all" && !gids.iter().any(|x| x == g));
    let mut all = kept_boards(&st, &gids, config::MAX_GROUPS - new);
    all.insert(g.into(), clean_board(&data));
    let mut p = Map::new();
    p.insert("boards".into(), json!(all));
    if !update_settings(p) {
        return not_saved();
    }
    rebuild_apps();
    crate::dock::apps_changed();
    Resp::ok(json!({"boards": all}))
}

/// Reihenfolge per Ziehen: {group: 'all' | Gruppen-ID, keys: [App-IDs in neuer Reihenfolge]}
pub fn api_order(r: &Req) -> Resp {
    let data = r.json();
    let _e = edit_lock();
    let (mut cfg_apps, mut groups) = app_config();
    let ids: Vec<String> = cfg_apps.iter().map(|a| py_str(&a["id"])).collect();
    let keys: Vec<String> = dedupe(
        data.get("keys").and_then(Value::as_array).into_iter().flatten().filter_map(|k| k.as_str().map(String::from)).filter(|k| ids.contains(k)),
    );
    let gid = data.get("group").cloned().unwrap_or(Value::Null);
    if gid == json!("all") {
        // die gezeigten Apps tauschen nur untereinander die Plaetze (Ausgeblendete bleiben stehen)
        let slots: Vec<usize> = cfg_apps.iter().enumerate().filter(|(_, a)| keys.contains(&py_str(&a["id"]))).map(|(i, _)| i).collect();
        let by: Vec<Map<String, Value>> = cfg_apps.clone();
        for (s, k) in slots.into_iter().zip(keys.iter()) {
            if let Some(a) = by.iter().find(|a| &py_str(&a["id"]) == k) {
                cfg_apps[s] = a.clone();
            }
        }
    } else {
        let Some(g) = groups.iter_mut().find(|x| x.get("id") == Some(&gid)) else { return status(404, "unknown") };
        g.insert("order".into(), json!(keys));
    }
    let mut p = Map::new();
    p.insert("apps".into(), json!(cfg_apps));
    p.insert("groups".into(), json!(groups));
    if !update_settings(p) {
        return not_saved();
    }
    rebuild_apps();
    status(200, "ok")
}

/// Wecker, benannte Vorgaben und Optionen der Uhr (der laufende Timer bleibt in der Seite). None = kein Objekt
fn clean_timer(v: &Value) -> Option<Value> {
    static TIME: LazyLock<regex::Regex> = LazyLock::new(|| full("(?:[01][0-9]|2[0-3]):[0-5][0-9]"));
    static ID: LazyLock<regex::Regex> = LazyLock::new(|| full("[a-z0-9]{1,16}"));
    v.as_object()?;
    let text = |x: &Value, n: usize| x.as_str().unwrap_or("").chars().take(n).collect::<String>();
    let ms = |x: &Value| x.as_f64().filter(|n| n.is_finite()).map(|n| n.clamp(1000.0, 360_000_000.0 - 1000.0) as i64);
    let list = |k: &str| v[k].as_array().into_iter().flatten().filter(|x| x["id"].as_str().is_some_and(|i| ID.is_match(i)));
    let alarms: Vec<Value> = list("alarms")
        .filter(|a| a["t"].as_str().is_some_and(|t| TIME.is_match(t)))
        .take(20)
        .map(|a| {
            let mut days: Vec<u64> = a["days"].as_array().into_iter().flatten().filter_map(Value::as_u64).filter(|d| *d < 7).collect();
            days.sort_unstable();
            days.dedup();
            json!({"id": a["id"], "t": a["t"], "label": text(&a["label"], 40), "days": days, "on": a["on"] != false, "last": text(&a["last"], 10)})
        })
        .collect();
    let presets: Vec<Value> = list("presets").filter_map(|p| Some(json!({"id": p["id"], "name": text(&p["name"], 30), "ms": ms(&p["ms"])?}))).take(24).collect();
    let mut out = json!({"alarms": alarms, "presets": presets});
    if let Some(n) = ms(&v["set"]) {
        out["set"] = json!(n);
    }
    let o = &v["opt"];
    let mut opt = Map::new();
    if let Some(s) = o["sound"].as_str().filter(|s| ["chime", "beep", "bell", "digital", "soft", "off"].contains(s)) {
        opt.insert("sound".into(), json!(s));
    }
    if let Some(n) = o["vol"].as_f64() {
        opt.insert("vol".into(), json!(n.clamp(0.0, 1.0)));
    }
    for k in ["loop", "repeat", "flash"] {
        if let Some(b) = o[k].as_bool() {
            opt.insert(k.into(), json!(b));
        }
    }
    out["opt"] = Value::Object(opt);
    Some(out)
}

/// für BOOT; null = noch nie gespeichert (die Seite nimmt dann ihren eigenen Stand)
pub fn timer() -> Value {
    load_settings().get("timer").and_then(clean_timer).unwrap_or(Value::Null)
}

/// Gespeicherte Sprache anwenden (`lang`, fehlt = Deutsch)
pub fn apply_lang() {
    if let Some(l) = load_settings().get("lang").and_then(Value::as_str) {
        crate::lang::set(l);
    }
}

pub fn api_settings(r: &Req) -> Resp {
    let data = r.json();
    let mut patch = Map::new();
    if let Some(l) = data.get("layout").and_then(clean_layout) {
        patch.insert("layout".into(), l);
    }
    if let Some(lp) = data.get("leftPane").and_then(Value::as_str).filter(|s| crate::side::PANES.contains(s) || crate::side::CLOCK_ID.is_match(s)) {
        patch.insert("leftPane".into(), json!(lp));
    }
    if let Some(k) = data.get("aiKey").and_then(Value::as_str).filter(|k| config::reg().ai_keys.iter().any(|x| x == k)) {
        patch.insert("aiKey".into(), json!(k));
    }
    if let Some(g) = data.get("group").and_then(Value::as_str) {
        if g == "all" || app_config().1.iter().any(|x| x.get("id").and_then(Value::as_str) == Some(g)) {
            patch.insert("group".into(), json!(g));
        }
    }
    if let Some(t) = data.get("timer").and_then(clean_timer) {
        patch.insert("timer".into(), t);
    }
    if let Some(Value::Bool(b)) = data.get("setupDone") {
        patch.insert("setupDone".into(), json!(b));
    }
    let lang = data.get("lang").and_then(Value::as_str).filter(|l| crate::lang::exists(l));
    if let Some(l) = lang {
        patch.insert("lang".into(), json!(l));
    }
    if !patch.is_empty() && !update_settings(patch) {
        return not_saved();
    }
    if lang.is_some() {
        apply_lang();
        rebuild_apps(); // Titel der Seitenleisten-Seiten in der neuen Sprache
    }
    status(200, "ok")
}

/// Einstellungen eines Bereichs als Objekt (z. B. "todo")
pub fn section(k: &str) -> Map<String, Value> {
    match load_settings().get(k) {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    }
}

#[allow(dead_code)]
pub fn str_of(m: &Map<String, Value>, k: &str) -> String {
    get_str(m, k).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gesperrte_einstellungen_werden_nicht_ueberschrieben() {
        use std::os::windows::fs::OpenOptionsExt;
        let _t = config::test_lock();
        std::fs::write(file(), r#"{"apps":[{"id":"a"}],"schema":3}"#).unwrap();
        assert!(load_settings().contains_key("apps"));
        let lock = std::fs::OpenOptions::new().read(true).share_mode(4).open(file()).unwrap();
        assert!(load_settings().contains_key("apps"), "der letzte bekannte Stand gilt weiter");
        update_settings(patch1("group", json!("all")));
        drop(lock);
        assert!(load_settings().contains_key("apps"), "Apps verloren");
        update_settings(patch1("group", json!("all")));
        assert!(load_settings().contains_key("group") && load_settings().contains_key("apps"));
    }
}

#[cfg(test)]
mod board_tests {
    use super::*;

    fn post(f: fn(&Req) -> Resp, body: Value) -> u16 {
        f(&Req { method: "POST".into(), path: String::new(), query: Default::default(), host: String::new(), body: body.to_string().into_bytes() }).status
    }
    fn board(g: &str) -> u16 {
        post(api_board, json!({"group": g, "w": [{"t": "clock", "w": 2, "h": 1}], "web": false}))
    }
    fn apps(groups: &[&str]) -> u16 {
        let g: Vec<Value> = groups.iter().map(|g| json!({"id": g, "name": g})).collect();
        post(api_apps, json!({"apps": [], "groups": g}))
    }
    fn stored() -> Vec<String> {
        load_settings().get("boards").and_then(Value::as_object).map(|m| m.keys().cloned().collect()).unwrap_or_default()
    }

    #[test]
    fn felder_neuer_gruppen_ueberleben_jede_reihenfolge() {
        let _t = config::test_lock();
        let _ = std::fs::remove_file(file());
        // beide Felder kommen vor den Gruppen an
        assert_eq!((board("all"), board("g0000a1"), board("g0000a2")), (200, 200, 200));
        assert!(boards().get("g0000a1").is_none(), "unbekannte Gruppe noch nicht an die Seite melden");
        assert_eq!(apps(&["g0000a1", "g0000a2"]), 200);
        assert_eq!(boards()["g0000a1"]["w"][0]["t"], "clock");
        assert_eq!(boards()["g0000a2"]["web"], false);
        // gelöschte Gruppe: Feld geht beim Speichern der Apps mit
        assert_eq!(apps(&["g0000a2"]), 200);
        assert_eq!(stored(), ["all", "g0000a2"]);
        // danach (Reihenfolge andersherum) weiter ein neues Feld
        assert_eq!((apps(&["g0000a2", "g0000a3"]), board("g0000a3")), (200, 200));
        assert_eq!(stored(), ["all", "g0000a2", "g0000a3"]);
    }

    #[test]
    fn verwaiste_felder_bleiben_begrenzt() {
        let _t = config::test_lock();
        let _ = std::fs::remove_file(file());
        apps(&["g00ffff"]);
        board("g00ffff");
        for i in 0..40 {
            assert_eq!(board(&format!("g{i:06x}")), 200);
        }
        let s = stored();
        assert_eq!(s.len(), 1 + config::MAX_GROUPS);
        assert!(s.contains(&"g00ffff".to_string()), "bekannte Gruppe bleibt immer");
        assert!(s.contains(&"g000027".to_string()) && !s.contains(&"g000000".to_string()), "die ältesten gehen zuerst");
    }

    #[test]
    fn wecker_und_vorgaben_werden_gespeichert_und_bereinigt() {
        let _t = config::test_lock();
        let _ = std::fs::remove_file(file());
        assert_eq!(timer(), Value::Null);
        let body = json!({"timer": {"set": 1e12, "run": true, "opt": {"sound": "laut", "vol": 7, "loop": false},
            "alarms": [{"id": "a1", "t": "06:30", "days": [5, 1, 1, 9], "label": "x".repeat(99), "last": "2026-1-5"}, {"id": "a2", "t": "24:00"}, {"id": "<b>", "t": "07:00"}, "x"],
            "presets": [{"id": "p1", "name": "Tee", "ms": 180000}, {"id": "p2", "name": "ohne Dauer"}]}});
        assert_eq!(post(api_settings, body), 200);
        assert_eq!(timer(), json!({"alarms": [{"id": "a1", "t": "06:30", "label": "x".repeat(40), "days": [1, 5], "on": true, "last": "2026-1-5"}],
            "presets": [{"id": "p1", "name": "Tee", "ms": 180000}], "set": 359_999_000, "opt": {"vol": 1.0, "loop": false}}));
        assert_eq!(post(api_settings, json!({"timer": "kaputt"})), 200);
        assert_eq!(timer()["presets"][0]["name"], "Tee", "Unsinn überschreibt nichts");
    }

    #[test]
    fn apps_warten_auf_die_bearbeitungssperre() {
        let _t = config::test_lock();
        let e = edit_lock();
        let h = std::thread::spawn(|| apps(&[]));
        std::thread::sleep(std::time::Duration::from_millis(150));
        assert!(!h.is_finished(), "api_apps muss edit_lock nehmen");
        drop(e);
        assert_eq!(h.join().unwrap(), 200);
    }
}
