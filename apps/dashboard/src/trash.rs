//! Papierkorb: gelöschte lokale Notizen, Termine, Aufgaben und Aufgabenlisten (trash.json im Datenordner),
//! höchstens 30 Tage, 300 Einträge und 4 MB; die ältesten fallen zuerst weg.
//!
//! Reihenfolge der Sperren: erst die des Speichers (side::STORE ODER todo::LOCAL_LOCK, nie beide), dann LOCK hier.
//! Wer LOCK hält, nimmt keine andere Sperre mehr.
use crate::lang::tx;
use crate::config;
use crate::server::{status, Req, Resp};
use serde_json::{json, Value};
use std::sync::{Mutex, MutexGuard};

const DAY_MS: i64 = 86_400_000;
const KEEP_MS: i64 = 30 * DAY_MS;
const MAX_ITEMS: usize = 300;
const MAX_BYTES: usize = 4 * 1024 * 1024;

static LOCK: Mutex<()> = Mutex::new(());
fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Was in den Papierkorb soll; list = Liste, aus der eine Aufgabe stammt
pub struct Entry<'a> {
    pub kind: &'a str,
    pub title: String,
    pub list: Option<String>,
    pub data: Value,
}

fn file() -> std::path::PathBuf {
    config::DATA_DIR.join("trash.json")
}

fn now_ms() -> i64 {
    (config::now() * 1000.0) as i64
}

/// Einträge (neueste zuerst) auf Alter, Anzahl und Größe begrenzen
fn trim(items: &mut Vec<Value>, now: i64) {
    items.retain(|x| now - x["deleted"].as_i64().unwrap_or(0) <= KEEP_MS);
    items.truncate(MAX_ITEMS);
    let mut size = r#"{"items":[]}"#.len();
    let fit = items.iter().take_while(|x| {
        size += x.to_string().len() + 1;
        size <= MAX_BYTES
    }).count();
    items.truncate(fit);
}

/// Err = gerade nicht lesbar, dann nichts speichern
fn load() -> std::io::Result<Vec<Value>> {
    let v = config::read_own(&file(), |v| v["items"].is_array())?;
    let mut items = v.and_then(|mut v| v["items"].as_array_mut().map(std::mem::take)).unwrap_or_default();
    items.retain(|x| x["id"].is_string() && x["data"].is_object());
    trim(&mut items, now_ms());
    Ok(items)
}

fn save(items: &[Value]) -> std::io::Result<()> {
    config::write_atomic(&file(), json!({ "items": items }).to_string().as_bytes())
}

/// Vor dem Löschen aufrufen (mit gehaltener Speicher-Sperre) -> Kennung im Papierkorb.
/// Err = nicht geschrieben: der Aufrufer darf NICHT löschen. Ok(None) = allein schon größer als der ganze Papierkorb.
pub fn put(e: Entry) -> std::io::Result<Option<String>> {
    let _g = lock();
    let mut items = load()?;
    let id = format!("p{}", config::token_hex(8));
    let title: String = e.title.trim().chars().take(200).collect();
    let new = json!({"id": id, "kind": e.kind, "title": title, "deleted": now_ms(), "list": e.list, "data": e.data});
    if new.to_string().len() + 16 > MAX_BYTES {
        crate::log_warn!("Zu groß für den Papierkorb ({})", e.kind);
        return Ok(None);
    }
    items.insert(0, new);
    trim(&mut items, now_ms());
    save(&items)?;
    Ok(Some(id))
}

/// Das Löschen nach `put` ist gescheitert: Eintrag wieder herausnehmen
pub fn undo_put(id: Option<&str>) {
    let _g = lock();
    if let (Some(id), Ok(mut items)) = (id, load()) {
        items.retain(|x| x["id"] != id);
        let _ = save(&items);
    }
}

pub fn not_written() -> &'static str {
    tx("programm.papierkorbNichtGeschrieben")
}

fn error(msg: &str) -> Resp {
    Resp::json(500, json!({"status": "error", "message": msg}))
}

fn unreadable() -> Resp {
    error(tx("programm.papierkorbGeradeNichtLesbar"))
}

/// In eine Liste zurücklegen: alte id, falls frei, sonst eine neue. Liegt genau dieser Eintrag schon dort
/// (Absturz nach dem Zurückschreiben), wird er nicht verdoppelt. -> (Eintrag, muss noch eingefügt werden?)
pub fn fit_in(items: &[Value], mut data: Value, new_id: impl Fn() -> String) -> (Value, bool) {
    if items.contains(&data) {
        return (data, false);
    }
    while items.iter().any(|x| x["id"] == data["id"]) {
        data["id"] = json!(new_id());
    }
    (data, true)
}

fn restore(id: &str) -> Resp {
    // erst nur nachsehen, welcher Speicher gebraucht wird: dessen Sperre kommt vor LOCK
    let kind = {
        let _g = lock();
        let Ok(items) = load() else { return unreadable() };
        let Some(x) = items.into_iter().find(|x| x["id"] == id) else { return status(404, "unknown") };
        x["kind"].as_str().unwrap_or_default().to_string()
    };
    let store = if kind == "note" || kind == "event" { &crate::side::STORE } else { &crate::todo::LOCAL_LOCK };
    let _s = store.lock().unwrap_or_else(|e| e.into_inner());
    let _g = lock();
    let Ok(mut items) = load() else { return unreadable() };
    let Some(i) = items.iter().position(|x| x["id"] == id) else { return status(404, "unknown") };
    let data = items[i]["data"].clone();
    let back = match kind.as_str() {
        "note" | "event" => crate::side::put_back(&kind, data),
        "task" => crate::todo::put_back_task(items[i]["list"].as_str().unwrap_or_default(), data),
        "list" => crate::todo::put_back_list(data),
        _ => return status(400, "bad"),
    };
    let mut out = match back {
        Ok(v) => v,
        Err(e) => return e,
    };
    items.remove(i);
    if save(&items).is_err() {
        crate::log_warn!("Wiederhergestellt, aber noch im Papierkorb"); // erneutes Zurückholen verdoppelt nichts
    }
    out["status"] = json!("ok");
    out["kind"] = json!(kind);
    Resp::ok(out)
}

fn list() -> Resp {
    let _g = lock();
    let Ok(items) = load() else { return unreadable() };
    let out: Vec<Value> = items.iter().map(|x| json!({"id": x["id"], "kind": x["kind"], "title": x["title"], "deleted": x["deleted"]})).collect();
    Resp::ok(json!({ "items": out }))
}

/// endgültig löschen: einen Eintrag oder alles
fn remove(id: Option<&str>) -> Resp {
    let _g = lock();
    let Ok(mut items) = load() else { return unreadable() };
    let n = items.len();
    items.retain(|x| id.is_some_and(|i| x["id"] != i));
    if id.is_some() && items.len() == n {
        return status(404, "unknown");
    }
    if save(&items).is_err() {
        return error(tx("programm.papierkorbKonnteNicht"));
    }
    status(200, "ok")
}

/// GET/DELETE /api/trash, DELETE /api/trash/<id>, POST /api/trash/<id>/restore
pub fn route(r: &Req, rest: &[&str]) -> Resp {
    match (r.method.as_str(), rest) {
        ("GET" | "HEAD", []) => list(),
        ("DELETE", []) => remove(None),
        ("DELETE", [id]) => remove(Some(id)),
        ("POST", [id, "restore"]) => restore(id),
        _ => status(405, "n/a"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;

    fn call(method: &str, path: &str, body: Value) -> (u16, Value) {
        let r = Req { method: method.into(), path: String::new(), query: Default::default(), host: String::new(), body: body.to_string().into_bytes() };
        let ps: Vec<&str> = path.split('/').collect();
        let a = match ps[0] {
            "todo" => crate::todo::route(&r, &ps[1..]),
            "trash" => route(&r, &ps[1..]),
            _ => crate::side::route(&r, &ps),
        };
        (a.status, serde_json::from_slice(&a.body).unwrap_or(Value::Null))
    }
    fn post(path: &str, body: Value) -> Value {
        let (st, j) = call("POST", path, body);
        assert_eq!(st, 200, "{path}: {j}");
        j
    }
    fn get(path: &str) -> Value {
        call("GET", path, json!({})).1
    }
    fn fresh() {
        for f in ["trash.json", "notes_local.json", "cal_local.json", "todo_local.json", "settings.json"] {
            let _ = std::fs::remove_file(config::DATA_DIR.join(f));
        }
        assert!(crate::settings::update_settings(crate::settings::patch1("todo", json!({"provider": "local"}))));
    }
    fn len(v: &Value) -> usize {
        v.as_array().map_or(0, Vec::len)
    }
    fn txt(v: &Value) -> String {
        v.as_str().unwrap_or_default().into()
    }

    #[test]
    fn notiz_und_termin_loeschen_und_zurueckholen() {
        let _t = config::test_lock();
        fresh();
        for (path, key, kind, body) in [
            ("notes", "notes", "note", json!({"title": "", "text": "Zeile 1\nZeile 2", "pinned": true})),
            ("cal/events", "events", "event", json!({"title": "Zeile 1", "start": "2027-01-01T10:00", "repeat": "weekly"})),
        ] {
            let it = post(path, body)["item"].clone();
            let (st, j) = call("DELETE", &format!("{path}/{}", txt(&it["id"])), json!({}));
            assert_eq!((st, &j["status"]), (200, &json!("ok")));
            assert_eq!(len(&get(path)[key]), 0);
            let l = get("trash");
            assert_eq!((len(&l["items"]), &l["items"][0]["id"], &l["items"][0]["kind"], &l["items"][0]["title"]), (1, &j["trash"], &json!(kind), &json!("Zeile 1")));
            assert!(l["items"][0]["deleted"].as_i64().is_some_and(|d| d > 0) && l["items"][0].get("data").is_none());
            let back = post(&format!("trash/{}/restore", txt(&j["trash"])), json!({}));
            assert_eq!((&back["kind"], &back["item"]), (&json!(kind), &it));
            assert_eq!(get(path)[key][0], it, "unverändert, mit alter id");
            assert_eq!(len(&get("trash")["items"]), 0);
            assert_eq!(call("POST", &format!("trash/{}/restore", txt(&j["trash"])), json!({})).0, 404);
        }
    }

    #[test]
    fn leere_notiz_und_unbekannte_id_kommen_nicht_hinein() {
        let _t = config::test_lock();
        fresh();
        let id = txt(&post("notes", json!({"title": " ", "text": "\n"}))["item"]["id"]);
        for _ in 0..2 {
            let (st, j) = call("DELETE", &format!("notes/{id}"), json!({}));
            assert_eq!((st, j.get("trash")), (200, Some(&Value::Null)));
        }
        assert_eq!((len(&get("notes")["notes"]), len(&get("trash")["items"])), (0, 0));
    }

    #[test]
    fn belegte_id_wird_ersetzt_und_grenze_gilt() {
        let _t = config::test_lock();
        fresh();
        let it = post("notes", json!({"title": "alt"}))["item"].clone();
        let id = txt(&it["id"]);
        let tid = txt(&call("DELETE", &format!("notes/{id}"), json!({})).1["trash"]);
        let write = |n: Vec<Value>| config::write_atomic(&config::DATA_DIR.join("notes_local.json"), json!({"notes": n}).to_string().as_bytes()).unwrap();
        write((0..crate::side::MAX_NOTES).map(|i| json!({"id": format!("n{i}"), "title": "x"})).collect());
        assert_eq!(call("POST", &format!("trash/{tid}/restore"), json!({})).0, 400, "voll");
        assert_eq!(len(&get("trash")["items"]), 1, "bleibt im Papierkorb");
        write(vec![json!({"id": id, "title": "andere"})]);
        let new = txt(&post(&format!("trash/{tid}/restore"), json!({}))["item"]["id"]);
        assert!(new != id && new.starts_with('n'));
        assert_eq!(len(&get("notes")["notes"]), 2);
        // schon zurückgeschrieben, aber noch im Papierkorb (Absturz dazwischen): nicht verdoppeln
        let e = Entry { kind: "note", title: "alt".into(), list: None, data: it.clone() };
        write(vec![it]);
        let tid = put(e).unwrap().unwrap();
        post(&format!("trash/{tid}/restore"), json!({}));
        assert_eq!((len(&get("notes")["notes"]), len(&get("trash")["items"])), (1, 0));
    }

    #[test]
    fn aufgabe_und_liste() {
        let _t = config::test_lock();
        fresh();
        let lid = txt(&post("todo/lists", json!({"name": "Einkauf"}))["list"]["id"]);
        let tasks = format!("todo/lists/{lid}/tasks");
        let a = post(&tasks, json!({"title": "a", "due": "2027-01-01"}))["task"].clone();
        let b = post(&tasks, json!({"title": "b"}))["task"].clone();
        let del = |t: &Value| txt(&call("DELETE", &format!("{tasks}/{}", txt(&t["id"])), json!({})).1["trash"]);
        // Aufgabe zurück in ihre Liste
        let back = post(&format!("trash/{}/restore", del(&a)), json!({}));
        assert_eq!((&back["kind"], &back["item"], &back["list"]), (&json!("task"), &a, &json!(lid)));
        assert_eq!(len(&get(&tasks)["tasks"]), 2);
        // Liste weg: Aufgabe b landet in der Standardliste, die Liste kommt mit a zurück
        let tb = del(&b);
        let (st, j) = call("DELETE", &format!("todo/lists/{lid}"), json!({}));
        assert_eq!((st, len(&get("todo/lists")["lists"])), (200, 1));
        assert_eq!(get("trash")["items"][0]["title"], "Einkauf");
        assert_eq!(post(&format!("trash/{tb}/restore"), json!({}))["list"], "default");
        assert_eq!(get("todo/lists/default/tasks")["tasks"][0], b);
        let l = post(&format!("trash/{}/restore", txt(&j["trash"])), json!({}));
        assert_eq!((&l["kind"], &l["item"]), (&json!("list"), &json!({"id": lid, "name": "Einkauf", "kind": "none"})));
        assert_eq!(get(&tasks)["tasks"], json!([a]));
        assert_eq!(len(&get("trash")["items"]), 0);
        // unbekannte Aufgabe: wie bisher ok, nichts im Papierkorb
        assert_eq!(call("DELETE", &format!("{tasks}/tgibtsnicht"), json!({})), (200, json!({"status": "ok", "trash": null})));
    }

    #[test]
    fn ohne_papierkorb_wird_nichts_geloescht() {
        let _t = config::test_lock();
        fresh();
        let note = txt(&post("notes", json!({"title": "wichtig"}))["item"]["id"]);
        let lid = txt(&post("todo/lists", json!({"name": "L"}))["list"]["id"]);
        let task = txt(&post(&format!("todo/lists/{lid}/tasks"), json!({"title": "a"}))["task"]["id"]);
        let old = put(Entry { kind: "note", title: "x".into(), list: None, data: json!({"id": "n0", "title": "x"}) }).unwrap().unwrap();
        // share 1: lesbar, aber nicht ersetzbar; share 4: nicht lesbar
        for share in [1, 4] {
            let lock = std::fs::OpenOptions::new().read(true).share_mode(share).open(file()).unwrap();
            for p in [format!("notes/{note}"), format!("todo/lists/{lid}/tasks/{task}"), format!("todo/lists/{lid}"), format!("trash/{old}"), "trash".into()] {
                let (st, j) = call("DELETE", &p, json!({}));
                assert!(st == 500 && j["message"].is_string(), "{p}: {st} {j}");
            }
            drop(lock);
        }
        assert_eq!(len(&get("notes")["notes"]), 1);
        assert_eq!(len(&get(&format!("todo/lists/{lid}/tasks"))["tasks"]), 1);
        assert_eq!(len(&get("trash")["items"]), 1);
    }

    #[test]
    fn gescheitertes_loeschen_oder_zurueckschreiben_laesst_alles_wie_es_war() {
        let _t = config::test_lock();
        fresh();
        let id = txt(&post("notes", json!({"title": "a"}))["item"]["id"]);
        let hold = || std::fs::OpenOptions::new().read(true).share_mode(1).open(config::DATA_DIR.join("notes_local.json")).unwrap();
        let l = hold();
        assert_eq!(call("DELETE", &format!("notes/{id}"), json!({})).0, 500);
        drop(l);
        assert_eq!((len(&get("notes")["notes"]), len(&get("trash")["items"])), (1, 0));
        let tid = txt(&call("DELETE", &format!("notes/{id}"), json!({})).1["trash"]);
        let l = hold();
        assert_eq!(call("POST", &format!("trash/{tid}/restore"), json!({})).0, 500);
        drop(l);
        assert_eq!((len(&get("notes")["notes"]), len(&get("trash")["items"])), (0, 1));
    }

    #[test]
    fn gleichzeitig_loeschen_und_zurueckholen_verklemmt_nicht() {
        let _t = config::test_lock();
        fresh();
        let (tx, rx) = std::sync::mpsc::channel();
        for path in ["notes", "todo/lists/default/tasks", "notes", "todo/lists/default/tasks"] {
            let tx = tx.clone();
            std::thread::spawn(move || {
                for _ in 0..8 {
                    let j = post(path, json!({"title": "a"}));
                    let it = if j["item"].is_object() { &j["item"] } else { &j["task"] };
                    let id = txt(&call("DELETE", &format!("{path}/{}", txt(&it["id"])), json!({})).1["trash"]);
                    post(&format!("trash/{id}/restore"), json!({}));
                }
                let _ = tx.send(());
            });
        }
        for _ in 0..4 {
            rx.recv_timeout(std::time::Duration::from_secs(60)).expect("verklemmt oder gescheitert");
        }
        assert_eq!((len(&get("notes")["notes"]), len(&get("todo/lists/default/tasks")["tasks"]), len(&get("trash")["items"])), (16, 16, 0));
    }

    #[test]
    fn endgueltig_loeschen() {
        let _t = config::test_lock();
        fresh();
        let ids: Vec<String> = (0..3).map(|i| put(Entry { kind: "note", title: i.to_string(), list: None, data: json!({"id": "n1"}) }).unwrap().unwrap()).collect();
        assert_eq!(get("trash")["items"][0]["title"], "2", "neueste zuerst");
        assert_eq!(call("DELETE", &format!("trash/{}", ids[1]), json!({})).0, 200);
        assert_eq!(call("DELETE", &format!("trash/{}", ids[1]), json!({})).0, 404);
        assert_eq!(len(&get("trash")["items"]), 2);
        assert_eq!(call("DELETE", "trash", json!({})).0, 200);
        assert_eq!(len(&get("trash")["items"]), 0);
    }

    #[test]
    fn grenzen_alter_anzahl_groesse() {
        let now = 100 * DAY_MS;
        let e = |i: i64, deleted: i64, n: usize| json!({"id": format!("p{i}"), "kind": "note", "title": "", "deleted": deleted, "data": {"id": "n", "text": "x".repeat(n)}});
        let ids = |v: &[Value]| v.iter().map(|x| txt(&x["id"])).collect::<Vec<_>>();
        let mut v = vec![e(1, now, 1), e(2, now - 30 * DAY_MS, 1), e(3, now - 30 * DAY_MS - 1, 1)];
        trim(&mut v, now);
        assert_eq!(ids(&v), ["p1", "p2"], "30 Tage");
        let mut v: Vec<Value> = (0..400).map(|i| e(i, now, 1)).collect();
        trim(&mut v, now);
        assert_eq!((v.len(), txt(&v[0]["id"])), (MAX_ITEMS, "p0".into()), "die ältesten fallen weg");
        let mut v: Vec<Value> = (0..5).map(|i| e(i, now, 1_000_000)).collect();
        trim(&mut v, now);
        assert_eq!(ids(&v), ["p0", "p1", "p2", "p3"]);
        assert!(json!({ "items": v }).to_string().len() <= MAX_BYTES);
    }

    #[test]
    fn zu_grosses_verdraengt_den_rest_nicht() {
        let _t = config::test_lock();
        fresh();
        put(Entry { kind: "note", title: "a".into(), list: None, data: json!({"id": "n1"}) }).unwrap();
        let big = Entry { kind: "list", title: "b".into(), list: None, data: json!({"id": "l1", "x": "y".repeat(MAX_BYTES)}) };
        assert!(put(big).is_ok_and(|id| id.is_none()));
        assert_eq!(len(&get("trash")["items"]), 1);
    }
}
