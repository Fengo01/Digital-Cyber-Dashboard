//! Automatische Sicherungen in DATA_DIR\backups: je Tag eine Datei (JJJJ-MM-TT.json), dazu welche mit Anlass
//! (JJJJ-MM-TT_hhmmssmmm_<anlass>.json, z. B. vor einem Import). Gleiches Format wie die Sicherung zum Herunterladen.
//! Aufgehoben werden 7 tägliche, 4 wöchentliche und die letzten 5 mit Anlass. Aufgeräumt wird nur nach einer
//! gelungenen Sicherung eines heilen Stands – leere oder beschädigte Daten verdrängen nie eine gute.
//!
//! GET  /api/system/backups                -> {items: [{name, time (ms), size, reason}]}, neueste zuerst
//! POST /api/system/backups                -> jetzt sichern
//! POST /api/system/backups/restore {name} -> einspielen (derselbe Weg wie der Import)
use crate::lang::tx;
use crate::config;
use crate::util;
use serde_json::{json, Map, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const DAILY: usize = 7;
const WEEKLY: usize = 4;
const WITH_REASON: usize = 5;
const FIRST: Duration = Duration::from_secs(60);
const EVERY: Duration = Duration::from_secs(3600);

/// Warum gesichert wird (Teil des Dateinamens)
pub const DAY: &str = "taeglich";
pub const MANUAL: &str = "manuell";
pub const IMPORT: &str = "vor-import";
pub const RESET: &str = "vor-reset";
pub const UPDATE: &str = "vor-update";

static NAME: LazyLock<regex::Regex> = LazyLock::new(|| util::full(r"(\d{4}-\d{2}-\d{2})(?:_\d{9}_(manuell|vor-import|vor-reset|vor-update))?\.json"));
/// nur eine Sicherung zur selben Zeit
static ONE: Mutex<()> = Mutex::new(());

pub struct Item {
    pub name: String,
    /// Änderungszeit in ms seit 1970
    pub time: u64,
    pub size: u64,
    pub reason: String,
}

pub struct State {
    pub data: Value,
    /// eine Datei war beschädigt (config::read_own hat eine Kopie beiseitegelegt) und fehlt deshalb in `data`
    pub damaged: bool,
}

/// Einstellungen, eigene Notizen, Termine und lokale Aufgaben (ohne Anmeldungen und ohne Schlüssel).
/// Fehler, wenn eine Datei nicht lesbar ist: lieber keine Sicherung als eine unbemerkt unvollständige.
pub fn state(data_dir: &Path) -> std::io::Result<State> {
    let mut damaged = false;
    let mut read = |file: &str, list: Option<&str>| -> std::io::Result<Value> {
        let p = data_dir.join(file);
        let there = p.exists();
        let v = config::read_own(&p, |v| list.map_or(v.is_object(), |k| v[k].is_array()))?;
        damaged |= there && v.is_none();
        Ok(v.unwrap_or(Value::Null))
    };
    let mut st = read("settings.json", None)?;
    let (notes, events, todo) = (read("notes_local.json", Some("notes"))?, read("cal_local.json", Some("events"))?, read("todo_local.json", Some("lists"))?);
    if let Some(Value::Object(t)) = st.get_mut("todo") {
        t.remove("gSecret");
    }
    if st.is_null() {
        st = json!({});
    }
    let data = json!({
        "kind": "digital-cyber-dashboard-backup", "version": 1, "created": util::utc_iso_micro(),
        "settings": st, "notes": notes, "events": events, "todoLocal": todo,
    });
    Ok(State { data, damaged })
}

/// Schlüssel, die schon eine frische Installation von selbst anlegt (settings::migrate_settings, Fensterlage)
const OWN_KEYS: [&str; 5] = ["defaults", "setupDone", "update", "schema", "window"];

/// Nichts Eigenes in Einstellungen, Notizen, Terminen und Aufgaben: das ist kein Stand, den jemand zurückhaben will
fn empty(d: &Value) -> bool {
    let none = |v: &Value| v.as_array().is_none_or(Vec::is_empty);
    let blank = |v: &Value| v.is_null() || v.as_array().is_some_and(Vec::is_empty) || v.as_object().is_some_and(Map::is_empty);
    d["settings"].as_object().into_iter().flatten().all(|(k, v)| OWN_KEYS.contains(&k.as_str()) || blank(v))
        && none(&d["notes"]["notes"])
        && none(&d["events"]["events"])
        && d["todoLocal"]["lists"].as_array().into_iter().flatten().all(|l| none(&l["tasks"]))
}

fn folder(data_dir: &Path) -> PathBuf {
    data_dir.join("backups")
}

/// Vorhandene Sicherungen, neueste zuerst (nur Dateien mit eigenem Namensmuster)
pub fn list(data_dir: &Path) -> Vec<Item> {
    let mut v: Vec<Item> = Vec::new();
    for e in std::fs::read_dir(folder(data_dir)).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some(reason) = NAME.captures(&name).map(|c| c.get(2).map_or(DAY, |r| r.as_str()).to_string()) else { continue };
        let Some(m) = e.metadata().ok().filter(|m| m.is_file()) else { continue };
        let time = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        v.push(Item { name, time, size: m.len(), reason });
    }
    v.sort_by(|a, b| (b.time, &b.name).cmp(&(a.time, &a.name)));
    v
}

/// Welche der Namen nach den Regeln wegfallen
fn surplus(names: &[String]) -> Vec<String> {
    let mut sorted: Vec<&String> = names.iter().collect();
    sorted.sort_by(|a, b| b.cmp(a)); // Datum steht vorne: neueste zuerst
    let (days, other): (Vec<&String>, Vec<&String>) = sorted.into_iter().partition(|n| !n.contains('_'));
    let mut gone: Vec<String> = other.into_iter().skip(WITH_REASON).cloned().collect();
    // hinter den täglichen je Woche (ab Montag) die letzte
    let mut weeks: Vec<i64> = Vec::new();
    for n in days.into_iter().skip(DAILY) {
        let part = |r: std::ops::Range<usize>| n.get(r).and_then(|s| s.parse::<i64>().ok()).unwrap_or(1);
        let week = (util::days_from_civil(part(0..4), part(5..7), part(8..10)) + 3).div_euclid(7);
        if weeks.contains(&week) || weeks.len() >= WEEKLY {
            gone.push(n.clone());
        } else {
            weeks.push(week);
        }
    }
    gone
}

/// Schreiben, bis auf die Platte durchreichen, dann umbenennen: nie eine halbe Sicherung unter echtem Namen
fn write(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    let r = std::fs::File::create(&tmp).and_then(|mut f| {
        f.write_all(data)?;
        f.sync_all()
    });
    let r = r.and_then(|()| std::fs::rename(&tmp, path));
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

fn read(path: &Path) -> Option<Map<String, Value>> {
    match serde_json::from_slice(&std::fs::read(path).ok()?) {
        Ok(Value::Object(m)) => Some(m),
        _ => None,
    }
}

/// Sichern; Ok(None) = es gibt nichts zu sichern, sonst der Name der neuen oder der schon vorhandenen gleichen Datei
/// (`stamp` = Ortszeit wie config::now_str). Der Aufrufer hält settings::edit_lock.
pub fn save(data_dir: &Path, reason: &str, stamp: &str) -> Result<Option<String>, String> {
    let _g = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let st = state(data_dir).map_err(|_| tx("programm.dateiGeradeNichtLesbarWurde").to_string())?;
    if st.damaged && matches!(reason, DAY | MANUAL) {
        return Err(tx("programm.dateiBeschaedigtWurdeNichts").into());
    }
    if empty(&st.data) {
        return Ok(None);
    }
    let dir = folder(data_dir);
    if let Some(last) = list(data_dir).into_iter().next() {
        let same = |old: Map<String, Value>| ["settings", "notes", "events", "todoLocal"].iter().all(|k| old.get(*k) == Some(&st.data[*k]));
        if read(&dir.join(&last.name)).is_some_and(same) {
            return Ok(Some(last.name));
        }
    }
    let day = stamp.get(..10).unwrap_or_default();
    let name = if reason == DAY {
        format!("{day}.json")
    } else {
        let time: String = stamp.chars().skip(10).filter(char::is_ascii_digit).collect();
        format!("{day}_{time}_{reason}.json")
    };
    if !NAME.is_match(&name) {
        return Err(tx("programm.sicherungHatKeinenGueltigen").into());
    }
    std::fs::create_dir_all(&dir).and_then(|()| write(&dir.join(&name), st.data.to_string().as_bytes())).map_err(|e| txf!("programm.sicherungNichtGeschrieben", e = e))?;
    if !st.damaged {
        let names: Vec<String> = list(data_dir).into_iter().map(|i| i.name).collect();
        for n in surplus(&names) {
            let _ = std::fs::remove_file(dir.join(n));
        }
    }
    Ok(Some(name))
}

/// Mit Anlass sichern (Aufrufer hält settings::edit_lock); Fehlschlag steht auch im Protokoll
pub fn before(reason: &str) -> Result<Option<String>, String> {
    let r = save(&config::DATA_DIR, reason, &config::now_str());
    if let Err(e) = &r {
        config::log("WARNING", "backup::before", &format!("Sicherung ({reason}): {e}"));
    }
    r
}

/// Kurz nach dem Start und dann stündlich: fehlt die Sicherung von heute, wird sie angelegt
pub fn start() {
    std::thread::spawn(|| {
        std::thread::sleep(FIRST);
        loop {
            let now = config::now_str();
            let today = folder(&config::DATA_DIR).join(format!("{}.json", &now[..10]));
            if crate::system::backup_on() && !today.exists() {
                let _e = crate::settings::edit_lock();
                let _ = before(DAY);
            }
            std::thread::sleep(EVERY);
        }
    });
}

pub fn json_list() -> Value {
    json!(list(&config::DATA_DIR).iter().map(|i| json!({"name": i.name, "time": i.time, "size": i.size, "reason": i.reason})).collect::<Vec<_>>())
}

/// Inhalt einer Sicherung; der Name muss in der eigenen Ordnerliste stehen
pub fn load(data_dir: &Path, name: &str) -> Result<Map<String, Value>, String> {
    let item = list(data_dir).into_iter().find(|i| i.name == name).ok_or(tx("programm.dieseSicherungGibtNicht"))?;
    read(&folder(data_dir).join(item.name)).ok_or_else(|| tx("programm.dieseSicherungNichtLesbar").into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// eigener Ordner je Test (DATA_DIR teilen sich alle)
    fn tmp(name: &str) -> PathBuf {
        let d = config::DATA_DIR.join(format!("sicherung-{name}"));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn put(d: &Path, file: &str, text: &str) {
        std::fs::write(d.join(file), text).unwrap();
    }
    fn note(d: &Path, title: &str) {
        put(d, "notes_local.json", &json!({"notes": [{"id": "n1", "title": title}]}).to_string());
    }
    fn names(d: &Path) -> Vec<String> {
        let mut v: Vec<String> = list(d).into_iter().map(|i| i.name).collect();
        v.sort();
        v
    }

    #[test]
    fn gleicher_inhalt_nur_einmal_und_ohne_schluessel() {
        let d = tmp("gleich");
        put(&d, "settings.json", r#"{"apps":[{"id":"a"}],"todo":{"provider":"google","gSecret":"geheim"}}"#);
        let a = save(&d, DAY, "2026-01-05 08:00:00,000").unwrap();
        assert_eq!(a.as_deref(), Some("2026-01-05.json"));
        assert_eq!(save(&d, DAY, "2026-01-06 08:00:00,000").unwrap(), a, "unverändert: keine zweite Datei");
        assert_eq!(save(&d, IMPORT, "2026-01-06 08:00:00,000").unwrap(), a);
        let m = load(&d, "2026-01-05.json").unwrap();
        assert_eq!(m["kind"], "digital-cyber-dashboard-backup");
        assert!(!json!(m).to_string().contains("geheim"));
        note(&d, "neu");
        assert_eq!(save(&d, IMPORT, "2026-01-06 08:01:02,345").unwrap().as_deref(), Some("2026-01-06_080102345_vor-import.json"));
        assert_eq!(names(&d).len(), 2);
        assert_eq!(list(&d).iter().filter(|i| i.reason == IMPORT && i.size > 0 && i.time > 0).count(), 1);
    }

    #[test]
    fn schlechter_stand_verdraengt_nichts() {
        let d = tmp("schlecht");
        for i in 1..=7 {
            note(&d, &format!("Stand {i}"));
            save(&d, DAY, &format!("2026-01-{i:02} 08:00:00,000")).unwrap();
        }
        let before = names(&d);
        assert_eq!(before.len(), 7);
        // leer
        std::fs::remove_file(d.join("notes_local.json")).unwrap();
        assert_eq!(save(&d, DAY, "2026-02-01 08:00:00,000"), Ok(None));
        // beschädigt
        put(&d, "notes_local.json", r#"{"notes":[{"id"#);
        assert!(save(&d, DAY, "2026-02-01 08:00:00,000").is_err());
        assert!(save(&d, MANUAL, "2026-02-01 08:00:00,000").is_err());
        assert_eq!(names(&d), before);
        // gesperrt (Lesen nicht erlaubt)
        use std::os::windows::fs::OpenOptionsExt;
        note(&d, "gut");
        let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(d.join("notes_local.json")).unwrap();
        assert!(save(&d, IMPORT, "2026-02-01 08:00:00,000").is_err());
        drop(lock);
        assert_eq!(names(&d), before);
    }

    #[test]
    fn einstellungen_ohne_apps_werden_gesichert() {
        let d = tmp("ohne-apps");
        let own = r#""defaults":2,"setupDone":false,"update":{"seen":"1.1.0"},"window":{"w":1}"#;
        put(&d, "settings.json", &format!("{{{own},\"apps\":[]}}"));
        assert_eq!(save(&d, RESET, "2026-01-05 08:00:00,000"), Ok(None), "frisch installiert: nichts Eigenes");
        put(&d, "settings.json", &format!("{{{own},\"boards\":{{\"all\":{{\"w\":[{{\"t\":\"clock\"}}]}}}}}}"));
        assert!(save(&d, RESET, "2026-01-05 08:00:00,000").unwrap().is_some());
    }

    #[test]
    fn vor_dem_import_wird_auch_der_heile_rest_gesichert() {
        let d = tmp("rest");
        for i in 0..5 {
            note(&d, &format!("Stand {i}"));
            save(&d, IMPORT, &format!("2026-01-01 08:00:0{i},000")).unwrap();
        }
        put(&d, "settings.json", "{kaputt");
        note(&d, "bleibt");
        let n = save(&d, IMPORT, "2026-01-02 08:00:00,000").unwrap().unwrap();
        assert!(json!(load(&d, &n).unwrap()).to_string().contains("bleibt"));
        assert_eq!(names(&d).len(), 6, "ein beschädigter Stand räumt nichts weg");
        // nur Beschädigtes, sonst nichts: die Kopie liegt schon als .kaputt.json daneben, der Import darf weitergehen
        let d = tmp("nur-kaputt");
        put(&d, "settings.json", "{kaputt");
        assert_eq!(save(&d, IMPORT, "2026-01-02 08:00:00,000"), Ok(None));
        assert!(d.join("settings.kaputt.json").is_file());
    }

    #[test]
    fn aufbewahrung() {
        // 60 Tage ab 2026-01-01, dazu 8 mit Anlass
        let day = |i: i64| {
            let (y, m, d) = util::civil_from_days(util::days_from_civil(2026, 1, 1) + i);
            format!("{y:04}-{m:02}-{d:02}")
        };
        let mut all: Vec<String> = (0..60).map(|i| format!("{}.json", day(i))).collect();
        all.extend((0..8).map(|i| format!("2026-01-01_08000{i}000_vor-reset.json")));
        let gone = surplus(&all);
        let kept: Vec<&String> = all.iter().filter(|n| !gone.contains(n)).collect();
        // letzter Tag ist Sonntag, 2026-03-01: 7 tägliche, davor die Sonntage der vier Wochen
        let want = ["2026-02-01", "2026-02-08", "2026-02-15", "2026-02-22", "2026-02-23", "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-02-28", "2026-03-01"];
        assert_eq!(kept[..11], want.map(|w| format!("{w}.json")).iter().collect::<Vec<_>>());
        assert_eq!(kept[11..].len(), 5);
        assert!(kept[11].contains("_080003000_"));
        assert!(surplus(&all[..7]).is_empty());
        // Tag für Tag aufgeräumt kommt dasselbe heraus wie auf einmal
        let mut have: Vec<String> = Vec::new();
        for n in &all[..60] {
            have.push(n.clone());
            let g = surplus(&have);
            have.retain(|x| !g.contains(x));
        }
        assert_eq!(have, want.map(|w| format!("{w}.json")));
    }

    #[test]
    fn nur_eigene_namen() {
        let d = tmp("namen");
        note(&d, "x");
        save(&d, DAY, "2026-01-05 08:00:00,000").unwrap();
        put(&d.join("backups"), "fremd.json", "{}");
        assert_eq!(names(&d), ["2026-01-05.json"]);
        for n in ["fremd.json", "..\\notes_local.json", "../notes_local.json", "2026-01-06.json", "", "2026-01-05.json:x"] {
            assert!(load(&d, n).is_err(), "{n}");
        }
        put(&d.join("backups"), "2026-01-05.json", "");
        assert!(load(&d, "2026-01-05.json").is_err());
    }
}
