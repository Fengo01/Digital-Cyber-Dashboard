//! To Do im Dashboard (linker Bereich). Austauschbarer Anbieter, Einstellung in settings.json -> "todo":
//!
//!   mstodo  Microsoft To Do (to-do.live.com) als eigene App angedockt, Standard, keine Einrichtung
//!   ms      Microsoft To Do ueber Microsoft Graph (Anmeldung per Geraetecode, eigene Anwendungs-ID)
//!   google  Google Tasks ueber die Tasks-API (Anmeldung im Browser, Ruecksprung auf 127.0.0.1)
//!   local   lokale Listen, nur auf diesem PC (todo_local.json)
//!   app     eine der Web-Apps aus der App-Liste, angedockt wie die Apps rechts
//!   web     eine beliebige Website, angedockt
//!
//! Anmeldungen (refresh tokens) liegen mit Windows-DPAPI verschluesselt in todo_auth.bin (Microsoft) bzw.
//! todo_google.bin - dieselben Dateien wie bei der Python-Version. Listen und Aufgaben werden pro Anbieter in
//! todo_cache.json zwischengespeichert.
use crate::lang::tx;
use crate::config;
use crate::server::{status, Req, Resp};
use crate::settings;
use crate::trash;
use crate::util::{full, get_str, html_escape, quote, same, token_urlsafe, truthy, HTTP};
use serde_json::{json, Map, Value};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const AUTHORITY: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0"; // nur private Microsoft-Konten
const GRAPH: &str = "https://graph.microsoft.com/v1.0";
const SCOPE: &str = "Tasks.ReadWrite offline_access";
const LOGIN_HOSTS: [&str; 3] = ["microsoft.com", "microsoftonline.com", "live.com"];
const G_AUTH: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const G_TOKEN: &str = "https://oauth2.googleapis.com/token";
const G_API: &str = "https://tasks.googleapis.com/tasks/v1";
const G_SCOPE: &str = "https://www.googleapis.com/auth/tasks";
const NATIVE: [&str; 3] = ["ms", "google", "local"];

static GUID: LazyLock<regex::Regex> = LazyLock::new(|| full("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"));
pub(crate) static GRAPH_ID: LazyLock<regex::Regex> = LazyLock::new(|| full(r"[A-Za-z0-9=_\-]{1,600}"));
static G_CLIENT: LazyLock<regex::Regex> = LazyLock::new(|| full(r"[0-9]{3,30}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com"));
static G_SECRET: LazyLock<regex::Regex> = LazyLock::new(|| full(r"[A-Za-z0-9_\-]{10,80}"));
static APP_ID: LazyLock<regex::Regex> = LazyLock::new(|| full("[a-z0-9]{1,20}"));

fn caps(prov: &str) -> Value {
    match prov {
        "ms" => json!({"important": true, "newList": true, "delList": false, "due": false}),
        "google" => json!({"important": false, "newList": true, "delList": false, "due": false}),
        "local" => json!({"important": true, "newList": true, "delList": true, "due": true}),
        _ => json!({}),
    }
}

fn name_of(prov: &str) -> &'static str {
    match prov {
        "ms" => "Microsoft",
        "google" => "Google",
        _ => "dem Anbieter",
    }
}

pub enum E {
    NotConnected,
    /// keine Verbindung (Netzwerk)
    Offline,
    /// Fehler eines Anbieters (Status, Meldung)
    Api(u16, String),
    Other,
}

impl From<reqwest::Error> for E {
    fn from(e: reqwest::Error) -> E {
        if e.is_decode() { E::Other } else { E::Offline }
    }
}

type R<T> = Result<T, E>;

// ---------------------------------------------------------------
// Verschluesselt speichern (Windows DPAPI: nur dein Windows-Konto kann es wieder lesen)
// ---------------------------------------------------------------
#[cfg(windows)]
fn dpapi(data: &[u8], protect: bool) -> Option<Vec<u8>> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let src = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut dst = CRYPT_INTEGER_BLOB::default();
    let desc: Vec<u16> = "AIO To Do".encode_utf16().chain([0]).collect();
    let ok = unsafe {
        if protect {
            CryptProtectData(&src, windows_core::PCWSTR(desc.as_ptr()), None, None, None, 0x1, &mut dst)
        } else {
            CryptUnprotectData(&src, None, None, None, None, 0x1, &mut dst)
        }
    };
    ok.ok()?;
    let out = unsafe { std::slice::from_raw_parts(dst.pbData, dst.cbData as usize) }.to_vec();
    unsafe {
        let _ = LocalFree(Some(HLOCAL(dst.pbData as *mut _)));
    }
    Some(out)
}

pub fn protect(data: &[u8]) -> Vec<u8> {
    #[cfg(windows)]
    {
        let mut v = b"DPAPI".to_vec();
        v.extend(dpapi(data, true).unwrap_or_default());
        return v;
    }
    #[allow(unreachable_code)]
    [b"PLAIN".as_slice(), data].concat()
}

pub fn unprotect(blob: &[u8]) -> Option<Vec<u8>> {
    #[cfg(windows)]
    {
        return dpapi(blob.strip_prefix(b"DPAPI")?, false);
    }
    #[allow(unreachable_code)]
    blob.strip_prefix(b"PLAIN").map(|b| b.to_vec())
}

// ---------------------------------------------------------------
// Einstellungen (settings.json -> "todo")
// ---------------------------------------------------------------
fn id_or_empty(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).filter(|s| GRAPH_ID.is_match(s)).unwrap_or("").to_string()
}

/// Alle Einstellungen, auch das Google-Geheimnis (geht nie an die Oberflaeche)
fn raw_prefs() -> Map<String, Value> {
    let p = settings::section("todo");
    let s = |k: &str| get_str(&p, k).to_string();
    let mut m = Map::new();
    m.insert("provider".into(), json!(settings::todo_provider(&p)));
    m.insert("clientId".into(), json!(if GUID.is_match(&s("clientId")) { s("clientId") } else { String::new() }));
    m.insert("gClientId".into(), json!(if G_CLIENT.is_match(&s("gClientId")) { s("gClientId") } else { String::new() }));
    m.insert("gSecret".into(), json!(if G_SECRET.is_match(&s("gSecret")) { s("gSecret") } else { String::new() }));
    m.insert("appId".into(), json!(if APP_ID.is_match(&s("appId")) { s("appId") } else { String::new() }));
    m.insert("url".into(), json!(settings::clean_url(&json!(s("url"))).unwrap_or_default()));
    let sm = p.get("startMode").and_then(Value::as_str).filter(|x| *x == "fixed" || *x == "last").unwrap_or("last");
    m.insert("startMode".into(), json!(sm));
    m.insert("startList".into(), json!(id_or_empty(p.get("startList"))));
    m.insert("lastList".into(), json!(id_or_empty(p.get("lastList"))));
    m
}

fn public(mut p: Map<String, Value>) -> Value {
    let set = p.remove("gSecret").is_some_and(|v| truthy(&v));
    p.insert("gSecretSet".into(), json!(set));
    Value::Object(p)
}

pub fn prefs() -> Value {
    public(raw_prefs())
}

fn provider() -> String {
    get_str(&raw_prefs(), "provider").to_string()
}

fn client_id() -> String {
    let p = raw_prefs();
    let c = get_str(&p, "clientId");
    let cid = if c.is_empty() { config::TODO_CLIENT_ID } else { c };
    if GUID.is_match(cid) { cid.to_string() } else { String::new() }
}

fn g_client() -> Option<(String, String)> {
    let p = raw_prefs();
    let (c, s) = (get_str(&p, "gClientId"), get_str(&p, "gSecret"));
    (!c.is_empty() && !s.is_empty()).then(|| (c.to_string(), s.to_string()))
}

// ---------------------------------------------------------------
// Schluessel (gemeinsam fuer Microsoft und Google)
// ---------------------------------------------------------------
#[derive(Clone)]
struct Flow {
    device_code: String,
    code: String,
    uri: String,
    interval: u64,
    until: f64,
    state: String,
    verifier: String,
    redirect: String,
    id: u64,
}

struct Tok {
    access: Option<String>,
    exp: f64,
    refresh: Option<String>,
    loaded: bool,
    flow: Option<Flow>,
    error: Option<String>,
}

const EMPTY: Tok = Tok { access: None, exp: 0.0, refresh: None, loaded: false, flow: None, error: None };
static MS: Mutex<Tok> = Mutex::new(EMPTY);
static GG: Mutex<Tok> = Mutex::new(EMPTY);
static FLOW_N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
static CACHE_LOCK: Mutex<()> = Mutex::new(());
/// Sperre der lokalen Listen; kommt vor der des Papierkorbs (Reihenfolge: trash.rs)
pub(crate) static LOCAL_LOCK: Mutex<()> = Mutex::new(());

fn tok(prov: &str) -> std::sync::MutexGuard<'static, Tok> {
    (if prov == "google" { &GG } else { &MS }).lock().unwrap_or_else(|e| e.into_inner())
}

fn tok_file(prov: &str) -> std::path::PathBuf {
    config::DATA_DIR.join(if prov == "google" { "todo_google.bin" } else { "todo_auth.bin" })
}

fn load_tok(t: &mut Tok, prov: &str) {
    if t.loaded {
        return;
    }
    t.loaded = true;
    if let Ok(b) = std::fs::read(tok_file(prov)) {
        match unprotect(&b).and_then(|d| String::from_utf8(d).ok()) {
            Some(s) if !s.is_empty() => t.refresh = Some(s),
            Some(_) => {}
            None => crate::log_warn!("To-Do-Anmeldung ({prov}) konnte nicht gelesen werden - bitte neu verbinden"),
        }
    }
}

fn save_tok(t: &mut Tok, prov: &str, j: &Value) {
    t.access = j["access_token"].as_str().map(String::from);
    t.exp = config::now() + (j["expires_in"].as_f64().unwrap_or(3600.0) as i64).max(60) as f64 - 120.0;
    if let Some(r) = j["refresh_token"].as_str().filter(|r| !r.is_empty()) {
        // Microsoft tauscht ihn bei jeder Erneuerung aus, Google nicht
        t.refresh = Some(r.to_string());
        let _ = config::write_atomic(&tok_file(prov), &protect(r.as_bytes()));
    }
}

fn forget(prov: &str) {
    {
        let mut t = tok(prov);
        *t = Tok { loaded: true, ..EMPTY };
        let _ = std::fs::remove_file(tok_file(prov));
    }
    cache_drop(prov);
}

fn connected(prov: &str) -> bool {
    if prov == "local" {
        return true;
    }
    let mut t = tok(prov);
    load_tok(&mut t, prov);
    t.refresh.is_some()
}

fn post_form(url: &str, form: &[(&str, &str)]) -> R<Value> {
    let r = HTTP.post(url).timeout(Duration::from_secs(15)).form(form).send()?;
    let b = r.bytes()?;
    Ok(if b.is_empty() { json!({}) } else { serde_json::from_slice(&b).map_err(|_| E::Other)? })
}

fn access_token(prov: &str, force: bool) -> R<String> {
    let mut t = tok(prov);
    load_tok(&mut t, prov);
    if !force {
        if let Some(a) = t.access.clone().filter(|_| t.exp > config::now()) {
            return Ok(a);
        }
    }
    let refresh = t.refresh.clone().ok_or(E::NotConnected)?;
    let j = if prov == "google" {
        let (cid, sec) = g_client().ok_or(E::NotConnected)?;
        post_form(G_TOKEN, &[("grant_type", "refresh_token"), ("client_id", &cid), ("client_secret", &sec), ("refresh_token", &refresh)])?
    } else {
        let cid = client_id();
        if cid.is_empty() {
            return Err(E::NotConnected);
        }
        post_form(&format!("{AUTHORITY}/token"), &[("grant_type", "refresh_token"), ("client_id", &cid), ("refresh_token", &refresh), ("scope", SCOPE)])?
    };
    if j.get("access_token").is_none() {
        let err = j["error"].as_str().unwrap_or("");
        let fatal: &[&str] = if prov == "google" {
            &["invalid_grant", "unauthorized_client", "invalid_client"]
        } else {
            &["invalid_grant", "interaction_required", "unauthorized_client", "invalid_client"]
        };
        if fatal.contains(&err) {
            crate::log_warn!("To-Do-Anmeldung ({prov}) abgelaufen/abgelehnt ({err}) - bitte neu verbinden");
            drop(t);
            forget(prov);
            return Err(E::NotConnected);
        }
        let who = if prov == "google" { "Google" } else { "Microsoft" };
        return Err(E::Api(502, j["error_description"].as_str().map(String::from).unwrap_or_else(|| txf!("programm.anmeldungBeiFehlgeschlagen", who = who))));
    }
    save_tok(&mut t, prov, &j);
    t.access.clone().ok_or(E::Other)
}

// ---------------------------------------------------------------
// Microsoft: Anmeldung per Geraetecode
// ---------------------------------------------------------------
fn poll_device(cid: String, flow: Flow) {
    let mut interval = flow.interval;
    while config::now() < flow.until {
        std::thread::sleep(Duration::from_secs(interval));
        if MS.lock().unwrap_or_else(|e| e.into_inner()).flow.as_ref().map(|f| f.id) != Some(flow.id) {
            return; // abgebrochen oder neu gestartet
        }
        let Ok(j) = post_form(
            &format!("{AUTHORITY}/token"),
            &[("grant_type", "urn:ietf:params:oauth:grant-type:device_code"), ("client_id", &cid), ("device_code", &flow.device_code)],
        ) else {
            continue;
        };
        let err = j["error"].as_str().unwrap_or("");
        let mut t = tok("ms");
        if t.flow.as_ref().map(|f| f.id) != Some(flow.id) {
            return;
        }
        if j.get("access_token").is_some() {
            save_tok(&mut t, "ms", &j);
            t.flow = None;
            t.error = None;
            crate::log_info!("To Do verbunden");
            return;
        }
        if err == "authorization_pending" {
            continue;
        }
        if err == "slow_down" {
            interval += 5;
            continue;
        }
        t.flow = None;
        t.error = Some(match err {
            "authorization_declined" => tx("programm.anmeldungWurdeAbgelehnt").into(),
            "expired_token" => tx("programm.codeAbgelaufenNochEinmal").into(),
            _ => j["error_description"].as_str().unwrap_or(tx("programm.anmeldungFehlgeschlagen")).to_string(),
        });
        return;
    }
    let mut t = tok("ms");
    if t.flow.as_ref().map(|f| f.id) == Some(flow.id) {
        t.flow = None;
        t.error = Some(tx("programm.codeAbgelaufenNochEinmal").into());
    }
}

fn start_login() -> R<Flow> {
    let cid = client_id();
    if cid.is_empty() {
        return Err(E::NotConnected);
    }
    let j = post_form(&format!("{AUTHORITY}/devicecode"), &[("client_id", &cid), ("scope", SCOPE)])?;
    let Some(dc) = j["device_code"].as_str() else {
        return Err(E::Api(502, j["error_description"].as_str().unwrap_or(tx("programm.microsoftHatKeinen")).into()));
    };
    let uri = j["verification_uri"].as_str().filter(|s| !s.is_empty()).unwrap_or("https://www.microsoft.com/link").to_string();
    let pu = url::Url::parse(&uri).ok();
    let host = pu.as_ref().and_then(|u| u.host_str()).unwrap_or("").to_lowercase();
    if pu.as_ref().map(|u| u.scheme()) != Some("https") || !LOGIN_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))) {
        return Err(E::Api(502, tx("programm.unerwarteteAnmeldeadresse").into()));
    }
    let flow = Flow {
        device_code: dc.into(),
        code: crate::util::py_str(&j["user_code"]).replace("None", ""),
        uri: uri.clone(),
        interval: (j["interval"].as_u64().unwrap_or(5)).max(2),
        until: config::now() + j["expires_in"].as_f64().unwrap_or(900.0),
        state: String::new(),
        verifier: String::new(),
        redirect: String::new(),
        id: FLOW_N.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
    };
    {
        let mut t = tok("ms");
        t.flow = Some(flow.clone());
        t.error = None;
    }
    let f2 = flow.clone();
    std::thread::spawn(move || poll_device(cid, f2));
    crate::util::open_external(&uri);
    Ok(flow)
}

// ---------------------------------------------------------------
// Google: Anmeldung im Browser (OAuth fuer Desktop-Apps mit PKCE, Ruecksprung an dieses Dashboard)
// ---------------------------------------------------------------
fn g_start_login(port: u16) -> R<Flow> {
    use base64::Engine;
    use sha2::Digest;
    let (cid, _) = g_client().ok_or(E::NotConnected)?;
    let verifier = token_urlsafe(64);
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()));
    let state = token_urlsafe(24);
    let redirect = format!("http://127.0.0.1:{port}/api/todo/google/callback");
    let q = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("client_id", &cid)
        .append_pair("redirect_uri", &redirect)
        .append_pair("response_type", "code")
        .append_pair("scope", G_SCOPE)
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .finish();
    let uri = format!("{G_AUTH}?{q}");
    let flow = Flow {
        device_code: String::new(),
        code: String::new(),
        uri: uri.clone(),
        interval: 0,
        until: config::now() + 900.0,
        state,
        verifier,
        redirect,
        id: FLOW_N.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
    };
    {
        let mut t = tok("google");
        t.flow = Some(flow.clone());
        t.error = None;
    }
    crate::util::open_external(&uri);
    Ok(flow)
}

/// Ruecksprung von Google: Code gegen Schluessel tauschen -> (ok, Meldung)
fn g_finish_login(r: &Req) -> (bool, String) {
    let flow = tok("google").flow.clone();
    let state = r.arg("state").unwrap_or("");
    let Some(flow) = flow.filter(|f| same(state, &f.state) && config::now() <= f.until) else {
        return (false, tx("programm.dieseAnmeldungUngueltig").into());
    };
    let code = r.arg("code").unwrap_or("");
    if r.arg("error").is_some_and(|e| !e.is_empty()) || code.is_empty() {
        let msg = if r.arg("error") == Some("access_denied") { tx("programm.zugriffWurdeNichtErlaubt") } else { tx("programm.anmeldungFehlgeschlagen") };
        let mut t = tok("google");
        t.flow = None;
        t.error = Some(msg.into());
        return (false, msg.into());
    }
    let (cid, sec) = g_client().unwrap_or_default();
    let j = post_form(
        G_TOKEN,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("client_id", &cid),
            ("client_secret", &sec),
            ("code_verifier", &flow.verifier),
            ("redirect_uri", &flow.redirect),
        ],
    )
    .unwrap_or_else(|_| json!({"error_description": tx("programm.keineVerbindungGoogle")}));
    let mut t = tok("google");
    if j.get("access_token").is_some() && j["refresh_token"].as_str().is_some_and(|s| !s.is_empty()) {
        save_tok(&mut t, "google", &j);
        t.flow = None;
        t.error = None;
        crate::log_info!("Google Tasks verbunden");
        return (true, tx("programm.googleTasksVerbunden").into());
    }
    let msg = j["error_description"].as_str().unwrap_or(tx("programm.googleHatKeinenDauerhaften")).to_string();
    t.flow = None;
    t.error = Some(msg.clone());
    (false, msg)
}

// ---------------------------------------------------------------
// Microsoft Graph / Google Tasks: Anfragen
// ---------------------------------------------------------------
fn api(prov: &str, method: &str, url: &str, query: &[(&str, String)], body: Option<&Value>) -> R<Value> {
    for attempt in 0..2 {
        let t = access_token(prov, attempt == 1)?;
        let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| E::Other)?;
        let mut rq = HTTP.request(m, url).timeout(Duration::from_secs(20)).bearer_auth(t);
        if !query.is_empty() {
            rq = rq.query(query);
        }
        if let Some(b) = body {
            rq = rq.json(b);
        }
        let r = rq.send()?;
        let st = r.status().as_u16();
        if st == 401 && attempt == 0 {
            continue;
        }
        let b = r.bytes()?;
        if st >= 400 {
            let msg = serde_json::from_slice::<Value>(&b).ok().and_then(|j| j["error"]["message"].as_str().map(String::from)).unwrap_or_default();
            let who = if prov == "google" { "Google Tasks" } else { "Microsoft Graph" };
            return Err(E::Api(st, if msg.is_empty() { txf!("programm.fehler", who = who, st = st) } else { msg }));
        }
        return if b.is_empty() { Ok(json!({})) } else { serde_json::from_slice(&b).map_err(|_| E::Other) };
    }
    Err(E::NotConnected)
}

fn graph(method: &str, path: &str, body: Option<&Value>) -> R<Value> {
    let url = if path.starts_with(&format!("{GRAPH}/")) { path.to_string() } else { format!("{GRAPH}{path}") };
    api("ms", method, &url, &[], body)
}

/// Alle Seiten eines Abrufs einsammeln (Graph liefert hoechstens ~100 Eintraege pro Seite)
fn graph_all(path: &str) -> R<Vec<Value>> {
    let (mut out, mut url) = (Vec::new(), path.to_string());
    for _ in 0..10 {
        let j = graph("GET", &url, None)?;
        out.extend(j["value"].as_array().cloned().unwrap_or_default());
        match j["@odata.nextLink"].as_str() {
            Some(n) if n.starts_with(&format!("{GRAPH}/")) => url = n.to_string(),
            _ => break,
        }
    }
    Ok(out)
}

fn p(id: &str) -> String {
    quote(id, "")
}

fn s(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

fn list_out(x: &Value) -> Value {
    let kind = x["wellknownListName"].as_str().filter(|k| !k.is_empty()).unwrap_or("none");
    json!({"id": s(&x["id"]), "name": s(&x["displayName"]), "kind": kind})
}

fn task_out(t: &Value) -> Value {
    let due = s(&t["dueDateTime"]["dateTime"]);
    let steps = t["checklistItems"].as_array().cloned().unwrap_or_default();
    let body = s(&t["body"]["content"]);
    json!({
        "id": s(&t["id"]), "title": s(&t["title"]), "done": t["status"] == "completed",
        "important": t["importance"] == "high", "due": due.chars().take(10).collect::<String>(),
        "reminder": truthy(&t["isReminderOn"]), "note": !body.trim().is_empty(),
        "steps": [steps.iter().filter(|x| truthy(&x["isChecked"])).count(), steps.len()],
        "created": s(&t["createdDateTime"]), "completed": s(&t["completedDateTime"]["dateTime"]),
    })
}

fn sort_lists(mut items: Vec<Value>) -> Vec<Value> {
    let ord = |k: &Value| match k.as_str() {
        Some("defaultList") => 0,
        Some("flaggedEmails") => 2,
        _ => 1,
    };
    items.sort_by_key(|x| ord(&x["kind"]));
    items
}

/// Offene Aufgaben: neueste oben; erledigte: zuletzt erledigte oben, hoechstens 50
fn sort_tasks(items: Vec<Value>) -> Vec<Value> {
    let mut open: Vec<Value> = items.iter().filter(|t| t["done"] != true).cloned().collect();
    let mut done: Vec<Value> = items.iter().filter(|t| t["done"] == true).cloned().collect();
    open.sort_by(|a, b| s(&b["created"]).cmp(&s(&a["created"])));
    done.sort_by(|a, b| s(&b["completed"]).cmp(&s(&a["completed"])));
    done.truncate(50);
    open.extend(done);
    open
}

fn ms_lists() -> R<Vec<Value>> {
    Ok(sort_lists(graph_all("/me/todo/lists")?.iter().map(list_out).collect()))
}

fn ms_tasks(lid: &str) -> R<Vec<Value>> {
    let raw = match graph_all(&format!("/me/todo/lists/{}/tasks?$top=100&$expand=checklistItems", p(lid))) {
        Err(E::Api(400, _)) => graph_all(&format!("/me/todo/lists/{}/tasks?$top=100", p(lid)))?, // falls $expand nicht geht
        x => x?,
    };
    Ok(sort_tasks(raw.iter().map(task_out).collect()))
}

fn ms_add(lid: &str, title: &str, important: bool) -> R<Value> {
    let mut body = json!({"title": title});
    if important {
        body["importance"] = json!("high");
    }
    Ok(task_out(&graph("POST", &format!("/me/todo/lists/{}/tasks", p(lid)), Some(&body))?))
}

fn ms_patch(lid: &str, tid: &str, ch: &Map<String, Value>) -> R<Value> {
    let mut body = Map::new();
    if let Some(t) = ch.get("title") {
        body.insert("title".into(), t.clone());
    }
    if let Some(d) = ch.get("done") {
        body.insert("status".into(), json!(if d == true { "completed" } else { "notStarted" }));
    }
    if let Some(i) = ch.get("important") {
        body.insert("importance".into(), json!(if i == true { "high" } else { "normal" }));
    }
    Ok(task_out(&graph("PATCH", &format!("/me/todo/lists/{}/tasks/{}", p(lid), p(tid)), Some(&Value::Object(body)))?))
}

fn ms_delete(lid: &str, tid: &str) -> R<()> {
    graph("DELETE", &format!("/me/todo/lists/{}/tasks/{}", p(lid), p(tid)), None).map(|_| ())
}

fn ms_new_list(name: &str) -> R<Value> {
    Ok(list_out(&graph("POST", "/me/todo/lists", Some(&json!({"displayName": name})))?))
}

fn gapi(method: &str, path: &str, query: &[(&str, String)], body: Option<&Value>) -> R<Value> {
    api("google", method, &format!("{G_API}{path}"), query, body)
}

fn gapi_all(path: &str, params: &[(&str, String)]) -> R<Vec<Value>> {
    let (mut out, mut token): (Vec<Value>, Option<String>) = (Vec::new(), None);
    for _ in 0..10 {
        let mut q = params.to_vec();
        if let Some(t) = &token {
            q.push(("pageToken", t.clone()));
        }
        let j = gapi("GET", path, &q, None)?;
        out.extend(j["items"].as_array().cloned().unwrap_or_default());
        token = j["nextPageToken"].as_str().filter(|t| !t.is_empty()).map(String::from);
        if token.is_none() {
            break;
        }
    }
    Ok(out)
}

fn g_task_out(t: &Value, children: &[Value]) -> Value {
    json!({
        "id": s(&t["id"]), "title": s(&t["title"]), "done": t["status"] == "completed",
        "important": false, "due": s(&t["due"]).chars().take(10).collect::<String>(), "reminder": false,
        "note": !s(&t["notes"]).trim().is_empty(),
        "steps": [children.iter().filter(|c| c["status"] == "completed").count(), children.len()],
        "created": s(&t["position"]), "completed": s(&t["completed"]),
    })
}

fn g_lists() -> R<Vec<Value>> {
    let items = gapi_all("/users/@me/lists", &[("maxResults", "100".into())])?;
    // die erste Liste ist bei Google die Standardliste
    Ok(items.iter().enumerate().map(|(i, x)| json!({"id": s(&x["id"]), "name": s(&x["title"]), "kind": if i == 0 { "defaultList" } else { "none" }})).collect())
}

fn g_tasks(lid: &str) -> R<Vec<Value>> {
    let raw = gapi_all(
        &format!("/lists/{}/tasks", p(lid)),
        &[("maxResults", "100".into()), ("showCompleted", "true".into()), ("showHidden", "true".into())],
    )?;
    let kids = |id: &Value| -> Vec<Value> { raw.iter().filter(|t| truthy(&t["parent"]) && &t["parent"] == id).cloned().collect() };
    let out: Vec<Value> = raw.iter().filter(|t| !truthy(&t["parent"]) && !truthy(&t["deleted"])).map(|t| g_task_out(t, &kids(&t["id"]))).collect();
    let mut open: Vec<Value> = out.iter().filter(|t| t["done"] != true).cloned().collect();
    let mut done: Vec<Value> = out.iter().filter(|t| t["done"] == true).cloned().collect();
    open.sort_by(|a, b| s(&a["created"]).cmp(&s(&b["created"]))); // Google-Reihenfolge
    done.sort_by(|a, b| s(&b["completed"]).cmp(&s(&a["completed"])));
    done.truncate(50);
    open.extend(done);
    Ok(open)
}

fn g_add(lid: &str, title: &str) -> R<Value> {
    Ok(g_task_out(&gapi("POST", &format!("/lists/{}/tasks", p(lid)), &[], Some(&json!({"title": title})))?, &[]))
}

fn g_patch(lid: &str, tid: &str, ch: &Map<String, Value>) -> R<Value> {
    let mut body = Map::new();
    if let Some(t) = ch.get("title") {
        body.insert("title".into(), t.clone());
    }
    if let Some(d) = ch.get("done") {
        if d == true {
            body.insert("status".into(), json!("completed"));
        } else {
            body.insert("status".into(), json!("needsAction"));
            body.insert("completed".into(), Value::Null);
        }
    }
    if body.is_empty() {
        return Err(E::Api(400, tx("programm.googleTasksKenntKeine").into()));
    }
    Ok(g_task_out(&gapi("PATCH", &format!("/lists/{}/tasks/{}", p(lid), p(tid)), &[], Some(&Value::Object(body)))?, &[]))
}

fn g_delete(lid: &str, tid: &str) -> R<()> {
    gapi("DELETE", &format!("/lists/{}/tasks/{}", p(lid), p(tid)), &[], None).map(|_| ())
}

fn g_new_list(name: &str) -> R<Value> {
    let x = gapi("POST", "/users/@me/lists", &[], Some(&json!({"title": name})))?;
    Ok(json!({"id": s(&x["id"]), "name": s(&x["title"]), "kind": "none"}))
}

// ---------------------------------------------------------------
// Lokale Listen (nur auf diesem PC)
// ---------------------------------------------------------------
fn local_file() -> std::path::PathBuf {
    config::DATA_DIR.join("todo_local.json")
}

/// Angezeigter Name einer lokalen Liste. Der vorgegebene Name der Standardliste folgt der Sprache, auch wenn er in einer anderen gespeichert wurde
pub(crate) fn list_name(x: &Value) -> &str {
    let n = x["name"].as_str().unwrap_or("");
    if x["kind"] == "defaultList" && crate::lang::any("programm.aufgaben", n) { tx("programm.aufgaben") } else { n }
}

fn local_load() -> R<Vec<Value>> {
    let ok_id = |v: &Value| GRAPH_ID.is_match(&crate::util::py_str(&v["id"]));
    let d = config::read_own(&local_file(), |v| v["lists"].is_array())
        .map_err(|_| E::Api(500, tx("programm.aufgabenDateiGeradeNicht").into()))?;
    let mut lists: Vec<Value> = d.and_then(|d| d["lists"].as_array().cloned()).unwrap_or_default().into_iter().filter(|x| x.is_object() && ok_id(x)).collect();
    if !lists.iter().any(|x| x["kind"] == "defaultList") {
        lists.insert(0, json!({"id": "default", "name": tx("programm.aufgaben"), "kind": "defaultList", "tasks": []}));
    }
    for x in &mut lists {
        x["name"] = json!(list_name(x));
        let tasks: Vec<Value> = x["tasks"].as_array().cloned().unwrap_or_default().into_iter().filter(|t| t.is_object() && ok_id(t)).collect();
        x["tasks"] = Value::Array(tasks);
    }
    Ok(lists)
}

fn local_save(lists: &[Value]) -> R<()> {
    let mut buf = Vec::new();
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, serde_json::ser::PrettyFormatter::with_indent(b" "));
    serde::Serialize::serialize(&json!({"lists": lists}), &mut ser).map_err(|_| E::Other)?;
    config::write_atomic(&local_file(), &buf).map_err(|_| E::Other)
}

fn local_list<'a>(lists: &'a mut [Value], lid: &str) -> R<&'a mut Value> {
    lists.iter_mut().find(|x| x["id"] == lid).ok_or_else(|| E::Api(404, tx("programm.dieseListeGibtNicht").into()))
}

fn local_out(t: &Value) -> Value {
    let st = |k: &str| match &t[k] {
        Value::Null => String::new(),
        v => crate::util::py_str(v),
    };
    json!({
        "id": t["id"], "title": st("title"), "done": truthy(&t["done"]), "important": truthy(&t["important"]),
        "due": crate::util::str_or_empty(&t["due"]).chars().take(10).collect::<String>(), "reminder": false,
        "note": truthy(&t["note"]), "steps": [0, 0], "created": st("created"), "completed": st("completed"),
    })
}

fn local_lists() -> R<Vec<Value>> {
    let _g = LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    Ok(local_load()?.iter().map(|x| json!({"id": x["id"], "name": s(&x["name"]), "kind": x["kind"].as_str().unwrap_or("none")})).collect())
}

fn local_tasks(lid: &str) -> R<Vec<Value>> {
    let _g = LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut d = local_load()?;
    let l = local_list(&mut d, lid)?;
    Ok(sort_tasks(l["tasks"].as_array().cloned().unwrap_or_default().iter().map(local_out).collect()))
}

fn local_add(lid: &str, title: &str, important: bool, due: &str) -> R<Value> {
    let _g = LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut d = local_load()?;
    let t = json!({"id": format!("t{}", config::token_hex(8)), "title": title, "done": false, "important": important, "due": due,
                   "created": crate::util::utc_iso_micro(), "completed": ""});
    local_list(&mut d, lid)?["tasks"].as_array_mut().ok_or(E::Other)?.push(t.clone());
    local_save(&d)?;
    Ok(local_out(&t))
}

fn local_patch(lid: &str, tid: &str, ch: &Map<String, Value>) -> R<Value> {
    let _g = LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut d = local_load()?;
    let l = local_list(&mut d, lid)?;
    let t = l["tasks"].as_array_mut().ok_or(E::Other)?.iter_mut().find(|t| t["id"] == tid).ok_or_else(|| E::Api(404, tx("programm.dieseAufgabeGibtNicht").into()))?;
    for k in ["title", "done", "important", "due"] {
        if let Some(v) = ch.get(k) {
            t[k] = v.clone();
        }
    }
    if let Some(done) = ch.get("done") {
        t["completed"] = json!(if done == true { crate::util::utc_iso_micro() } else { String::new() });
    }
    let out = local_out(t);
    local_save(&d)?;
    Ok(out)
}

fn local_delete(lid: &str, tid: &str) -> R<Option<String>> {
    let _g = LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut d = local_load()?;
    let tasks = local_list(&mut d, lid)?["tasks"].as_array_mut().ok_or(E::Other)?;
    let Some(i) = tasks.iter().position(|t| t["id"] == tid) else { return Ok(None) };
    let t = tasks.remove(i);
    trash_then_save(trash::Entry { kind: "task", title: s(&t["title"]), list: Some(lid.into()), data: t }, &d)
}

fn local_new_list(name: &str) -> R<Value> {
    let _g = LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut d = local_load()?;
    let id = format!("l{}", config::token_hex(8));
    d.push(json!({"id": id, "name": name, "kind": "none", "tasks": []}));
    local_save(&d)?;
    Ok(json!({"id": id, "name": name, "kind": "none"}))
}

fn local_delete_list(lid: &str) -> R<Option<String>> {
    let _g = LOCAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut d = local_load()?;
    if local_list(&mut d, lid)?["kind"] == "defaultList" {
        return Err(E::Api(400, tx("programm.standardlisteKannNicht").into()));
    }
    let i = d.iter().position(|x| x["id"] == lid).ok_or(E::Other)?;
    let l = d.remove(i);
    trash_then_save(trash::Entry { kind: "list", title: s(&l["name"]), list: None, data: l }, &d)
}

/// Erst in den Papierkorb, dann ohne den Eintrag speichern -> Kennung im Papierkorb
fn trash_then_save(e: trash::Entry, rest: &[Value]) -> R<Option<String>> {
    let id = trash::put(e).map_err(|_| E::Api(500, trash::not_written().into()))?;
    if let Err(e) = local_save(rest) {
        trash::undo_put(id.as_deref());
        return Err(e);
    }
    Ok(id)
}

/// Aufgabe aus dem Papierkorb zurücklegen, ohne ihre Liste in die Standardliste; LOCAL_LOCK hält der Aufrufer
pub(crate) fn put_back_task(lid: &str, data: Value) -> Result<Value, Resp> {
    let back = || -> R<Value> {
        let mut d = local_load()?;
        let i = d.iter().position(|x| x["id"] == lid).or_else(|| d.iter().position(|x| x["kind"] == "defaultList")).ok_or(E::Other)?;
        let tasks = d[i]["tasks"].as_array_mut().ok_or(E::Other)?;
        let (t, new) = trash::fit_in(tasks, data, || format!("t{}", config::token_hex(8)));
        let out = json!({"item": local_out(&t), "list": d[i]["id"]});
        if new {
            d[i]["tasks"].as_array_mut().ok_or(E::Other)?.push(t);
            local_save(&d)?;
        }
        Ok(out)
    };
    back().map_err(|e| fail(e, "local"))
}

/// Ganze Liste samt Aufgaben zurücklegen; LOCAL_LOCK hält der Aufrufer
pub(crate) fn put_back_list(data: Value) -> Result<Value, Resp> {
    let back = || -> R<Value> {
        let mut d = local_load()?;
        let (l, new) = trash::fit_in(&d, data, || format!("l{}", config::token_hex(8)));
        let out = json!({"item": {"id": l["id"], "name": s(&l["name"]), "kind": "none"}});
        if new {
            d.push(l);
            local_save(&d)?;
        }
        Ok(out)
    };
    back().map_err(|e| fail(e, "local"))
}

// ---------------------------------------------------------------
// Zwischenspeicher (pro Anbieter)
// ---------------------------------------------------------------
fn cache_file() -> std::path::PathBuf {
    config::DATA_DIR.join("todo_cache.json")
}

fn cache_read() -> Map<String, Value> {
    std::fs::read(cache_file()).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

fn cache_get(prov: &str) -> Value {
    cache_read().get(prov).filter(|c| c.is_object()).cloned().unwrap_or_else(|| json!({}))
}

fn cache_write(d: Map<String, Value>) {
    let _ = config::write_atomic(&cache_file(), Value::Object(d).to_string().as_bytes());
}

fn cache_put(prov: &str, lid: Option<&str>, value: &[Value]) {
    let _g = CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut d = cache_read();
    let c = d.entry(prov.to_string()).or_insert_with(|| json!({}));
    if !c.is_object() {
        *c = json!({});
    }
    match lid {
        None => c["lists"] = json!(value),
        Some(l) => {
            if !c["tasks"].is_object() {
                c["tasks"] = json!({});
            }
            c["tasks"][l] = json!(value);
        }
    }
    cache_write(d);
}

fn cache_drop(prov: &str) {
    let _g = CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut d = cache_read();
    if d.remove(prov).is_some() {
        cache_write(d);
    }
}

// ---------------------------------------------------------------
// Aufgaben je Anbieter
// ---------------------------------------------------------------
fn op_lists(prov: &str) -> R<Vec<Value>> {
    match prov {
        "ms" => ms_lists(),
        "google" => g_lists(),
        _ => local_lists(),
    }
}
fn op_tasks(prov: &str, lid: &str) -> R<Vec<Value>> {
    match prov {
        "ms" => ms_tasks(lid),
        "google" => g_tasks(lid),
        _ => local_tasks(lid),
    }
}
fn op_add(prov: &str, lid: &str, title: &str, imp: bool, due: &str) -> R<Value> {
    match prov {
        "ms" => ms_add(lid, title, imp),
        "google" => g_add(lid, title),
        _ => local_add(lid, title, imp, due),
    }
}
fn op_patch(prov: &str, lid: &str, tid: &str, ch: &Map<String, Value>) -> R<Value> {
    match prov {
        "ms" => ms_patch(lid, tid, ch),
        "google" => g_patch(lid, tid, ch),
        _ => local_patch(lid, tid, ch),
    }
}
/// -> Kennung im Papierkorb (nur lokale Aufgaben)
fn op_delete(prov: &str, lid: &str, tid: &str) -> R<Option<String>> {
    match prov {
        "ms" => ms_delete(lid, tid).map(|()| None),
        "google" => g_delete(lid, tid).map(|()| None),
        _ => local_delete(lid, tid),
    }
}
fn op_new_list(prov: &str, name: &str) -> R<Value> {
    match prov {
        "ms" => ms_new_list(name),
        "google" => g_new_list(name),
        _ => local_new_list(name),
    }
}

// ---------------------------------------------------------------
// HTTP-Schnittstelle fuer die Oberflaeche
// ---------------------------------------------------------------
fn fail(e: E, prov: &str) -> Resp {
    match e {
        E::NotConnected => status(401, "auth"),
        E::Offline => Resp::json(503, json!({"status": "offline", "message": txf!("programm.keineVerbindung", name = name_of(prov))})),
        E::Api(code, msg) => Resp::json(if code == 400 || code == 404 || prov == "local" { code } else { 502 }, json!({"status": "error", "message": msg})),
        E::Other => {
            crate::log_warn!("To-Do-Fehler");
            Resp::json(500, json!({"status": "error", "message": tx("programm.unerwarteterFehler")}))
        }
    }
}

/// Anbieter dieser Anfrage: ?p=... (Einstellungsfenster) oder der eingestellte
fn which(r: &Req) -> String {
    match r.arg("p") {
        Some(p) if config::TODO_PROVIDERS.contains(&p) => p.into(),
        _ => provider(),
    }
}

/// echtes Datum JJJJ-MM-TT?
fn is_date(d: &str) -> bool {
    static DATE: LazyLock<regex::Regex> = LazyLock::new(|| full("[0-9]{4}-[0-9]{2}-[0-9]{2}"));
    if !DATE.is_match(d) {
        return false;
    }
    let n = |r: std::ops::Range<usize>| d[r].parse::<u32>().unwrap_or(0);
    let (y, m, day) = (n(0..4), n(5..7), n(8..10));
    let last = match m {
        2 if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    y > 0 && (1..=last).contains(&day)
}

/// Fälligkeit einer Anfrage: None = nicht angegeben, "" = löschen (null oder leer), sonst geprüftes Datum
fn due_of(d: &Map<String, Value>, prov: &str) -> Result<Option<String>, Resp> {
    let bad = |m: &str| Err(Resp::json(400, json!({"status": "bad", "message": m})));
    match d.get("due") {
        None => Ok(None),
        Some(_) if caps(prov)["due"] != true => bad(tx("programm.faelligkeitenGehenBeiLokalen")),
        Some(Value::Null) => Ok(Some(String::new())),
        Some(Value::String(x)) if x.is_empty() || is_date(x) => Ok(Some(x.clone())),
        Some(_) => bad(tx("programm.faelligkeitsdatumUngueltig")),
    }
}

fn native_or_409() -> Result<String, Resp> {
    let prov = provider();
    if !NATIVE.contains(&prov.as_str()) {
        return Err(Resp::json(409, json!({"status": "embedded", "message": tx("programm.toDoZeigtGeradeAppWebsite")})));
    }
    Ok(prov)
}

fn state_of(prov: &str) -> Map<String, Value> {
    let configured = match prov {
        "ms" => !client_id().is_empty(),
        "google" => g_client().is_some(),
        _ => {
            let mut m = Map::new();
            m.insert("configured".into(), json!(prov == "local" || !config::reg().todo_native));
            m.insert("connected".into(), json!(true));
            m.insert("error".into(), Value::Null);
            m.insert("flow".into(), Value::Null);
            return m;
        }
    };
    let (flow, err) = {
        let mut t = tok(prov);
        // Google meldet einen Abbruch im Browser nicht zurück (bei Microsoft räumt poll_device selbst auf)
        if prov == "google" && t.flow.as_ref().is_some_and(|f| config::now() > f.until) {
            t.flow = None;
            t.error = Some(tx("programm.anmeldungAbgelaufenNoch").into());
        }
        (t.flow.clone(), t.error.clone())
    };
    let mut m = Map::new();
    m.insert("configured".into(), json!(configured));
    m.insert("connected".into(), json!(connected(prov)));
    m.insert("error".into(), json!(err));
    m.insert("flow".into(), flow.map(|f| json!({"code": f.code, "uri": f.uri})).unwrap_or(Value::Null));
    m
}

fn api_prefs(r: &Req) -> Resp {
    let data = r.json();
    let edit = settings::edit_lock(); // nur bis zum Speichern, nie über Netzaufrufe (forget wartet evtl. auf eine Anfrage)
    let mut p = raw_prefs();
    let old = p.clone();
    let bad = |m: &str| Resp::json(400, json!({"status": "bad", "message": m}));
    let sv = |k: &str| crate::util::str_or_empty(data.get(k).unwrap_or(&Value::Null)).trim().to_string();
    if data.contains_key("clientId") {
        let cid = sv("clientId");
        if !cid.is_empty() && !GUID.is_match(&cid) {
            return bad(tx("programm.keineGueltigeAnwendungsId"));
        }
        p.insert("clientId".into(), json!(cid));
    }
    if data.contains_key("gClientId") {
        let gid = sv("gClientId");
        if !gid.is_empty() && !G_CLIENT.is_match(&gid) {
            return bad(tx("programm.keineGueltigeGoogleClientId"));
        }
        p.insert("gClientId".into(), json!(gid));
    }
    if data.get("gSecret").is_some_and(truthy) {
        // leer = unveraendert lassen
        let sec = sv("gSecret");
        if !G_SECRET.is_match(&sec) {
            return bad(tx("programm.googleClientgeheimnisSieht"));
        }
        p.insert("gSecret".into(), json!(sec));
    }
    if let Some(pv) = data.get("provider") {
        match pv.as_str().filter(|x| config::TODO_PROVIDERS.contains(x)) {
            Some(x) => {
                p.insert("provider".into(), json!(x));
            }
            None => return bad(tx("programm.unbekannterAnbieter")),
        }
    }
    if data.contains_key("appId") {
        let aid = crate::util::str_or_empty(&data["appId"]);
        if !aid.is_empty() && !settings::app_config().0.iter().any(|a| a.get("id").and_then(Value::as_str) == Some(&aid)) {
            return bad(tx("programm.dieseAppGibtNicht"));
        }
        p.insert("appId".into(), json!(aid));
    }
    if data.contains_key("url") {
        let raw = &data["url"];
        let u = if truthy(raw) { settings::clean_url(raw).unwrap_or_default() } else { String::new() };
        if truthy(raw) && u.is_empty() {
            return bad(tx("programm.adresseUngueltigHttpHttps"));
        }
        p.insert("url".into(), json!(u));
    }
    let prov = get_str(&p, "provider").to_string();
    if prov == "ms" && get_str(&p, "clientId").is_empty() && config::TODO_CLIENT_ID.is_empty() {
        return bad(tx("programm.direktAnwendungsIdEintragen"));
    }
    if prov == "app" && get_str(&p, "appId").is_empty() {
        return bad(tx("programm.appAuswaehlen"));
    }
    if prov == "web" && get_str(&p, "url").is_empty() {
        return bad(tx("programm.adresseEintragen"));
    }
    if let Some(sm) = data.get("startMode").and_then(Value::as_str).filter(|x| *x == "fixed" || *x == "last") {
        p.insert("startMode".into(), json!(sm));
    }
    for k in ["startList", "lastList"] {
        if let Some(v) = data.get(k).and_then(Value::as_str) {
            if v.is_empty() || GRAPH_ID.is_match(v) {
                p.insert(k.into(), json!(v));
            }
        }
    }
    if p["provider"] != old["provider"] && !data.contains_key("startList") {
        p.insert("startList".into(), json!("")); // Listen-IDs gelten nur beim jeweiligen Anbieter
        p.insert("lastList".into(), json!(""));
    } else if p["provider"] != old["provider"] {
        p.insert("lastList".into(), json!(""));
    }
    if !settings::update_settings(settings::patch1("todo", Value::Object(p.clone()))) {
        return settings::not_saved();
    }
    drop(edit);
    // andere App-Registrierung -> alte Anmeldung gilt nicht mehr (erst jetzt: abgelehnte Änderungen melden nicht ab)
    for (k, prov) in [("clientId", "ms"), ("gClientId", "google")] {
        if p[k] != old[k] {
            forget(prov);
        }
    }
    if ["provider", "appId", "url"].iter().any(|k| p[*k] != old[*k]) {
        settings::rebuild_apps(); // angedockte App/Website fuer den To-Do-Bereich
    }
    Resp::ok(json!({"status": "ok", "prefs": public(p)}))
}

fn callback(r: &Req) -> Resp {
    let (ok, msg) = g_finish_login(r);
    let page = format!(
        "<!DOCTYPE html><html lang={}><meta charset=utf-8><title>{}</title>\
         <body style='background:#0b0d11;color:#eef2f8;font:16px Segoe UI,sans-serif;display:grid;place-items:center;\
         height:100vh;margin:0;text-align:center'><div><h2>{}{}</h2><p style='color:#8b98ad'>{}</p></div></body></html>",
        crate::lang::code(),
        config::APP_NAME,
        if ok { "✓ " } else { "" },
        html_escape(&msg),
        if ok { tx("programm.kannstDiesesFenster") } else { tx("programm.kannstDiesesFenster2") }
    );
    Resp::text(200, "text/html; charset=utf-8", page).header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
}

pub fn route(r: &Req, rest: &[&str]) -> Resp {
    let m = r.method.as_str();
    let get = m == "GET" || m == "HEAD";
    match (m, rest) {
        (_, ["state"]) if get => {
            let prov = which(r);
            let mut st = state_of(&prov);
            st.insert("provider".into(), json!(prov));
            st.insert("active".into(), json!(provider()));
            st.insert("caps".into(), caps(&prov));
            st.insert("prefs".into(), prefs());
            Resp::ok(Value::Object(st))
        }
        ("POST", ["connect"]) => {
            let prov = which(r);
            let res = match prov.as_str() {
                "google" => g_start_login(r.port()).map(|f| json!({"status": "ok", "code": "", "uri": f.uri})),
                "ms" => start_login().map(|f| json!({"status": "ok", "code": f.code, "uri": f.uri})),
                _ => return status(400, "bad"),
            };
            match res {
                Ok(v) => Resp::ok(v),
                Err(e) => fail(e, &prov),
            }
        }
        (_, ["google", "callback"]) if get => callback(r),
        ("POST", ["disconnect"]) => {
            let prov = which(r);
            if prov == "ms" || prov == "google" {
                forget(&prov);
            }
            status(200, "ok")
        }
        ("POST", ["prefs"]) => api_prefs(r),
        (_, ["lists"]) if get || m == "POST" => {
            let prov = match native_or_409() {
                Ok(p) => p,
                Err(e) => return e,
            };
            if get && r.arg("cached") == Some("1") {
                return Resp::ok(json!({"status": "ok", "cached": true, "lists": cache_get(&prov)["lists"].as_array().cloned().unwrap_or_default()}));
            }
            if m == "POST" {
                let name: String = crate::util::str_or_empty(r.json().get("name").unwrap_or(&Value::Null)).trim().chars().take(80).collect();
                if name.is_empty() {
                    return status(400, "bad");
                }
                return match op_new_list(&prov, &name) {
                    Ok(l) => Resp::ok(json!({"status": "ok", "list": l})),
                    Err(e) => fail(e, &prov),
                };
            }
            match op_lists(&prov) {
                Ok(items) => {
                    cache_put(&prov, None, &items);
                    Resp::ok(json!({"status": "ok", "lists": items}))
                }
                Err(e) => fail(e, &prov),
            }
        }
        ("DELETE", ["lists", lid]) => {
            let prov = match native_or_409() {
                Ok(p) => p,
                Err(e) => return e,
            };
            if !GRAPH_ID.is_match(lid) || caps(&prov)["delList"] != true {
                return status(400, "bad");
            }
            match local_delete_list(lid) {
                Ok(id) => Resp::ok(json!({"status": "ok", "trash": id})),
                Err(e) => fail(e, &prov),
            }
        }
        (_, ["lists", lid, "tasks"]) if get || m == "POST" => {
            let prov = match native_or_409() {
                Ok(p) => p,
                Err(e) => return e,
            };
            if m == "POST" {
                let data = r.json();
                let title: String = crate::util::str_or_empty(data.get("title").unwrap_or(&Value::Null)).trim().chars().take(255).collect();
                if !GRAPH_ID.is_match(lid) || title.is_empty() {
                    return status(400, "bad");
                }
                let due = match due_of(&data, &prov) {
                    Ok(d) => d.unwrap_or_default(),
                    Err(e) => return e,
                };
                return match op_add(&prov, lid, &title, data.get("important").is_some_and(truthy), &due) {
                    Ok(t) => Resp::ok(json!({"status": "ok", "task": t})),
                    Err(e) => fail(e, &prov),
                };
            }
            if !GRAPH_ID.is_match(lid) {
                return status(400, "bad");
            }
            if r.arg("cached") == Some("1") {
                let t = cache_get(&prov)["tasks"][*lid].as_array().cloned().unwrap_or_default();
                return Resp::ok(json!({"status": "ok", "cached": true, "tasks": t}));
            }
            match op_tasks(&prov, lid) {
                Ok(items) => {
                    cache_put(&prov, Some(lid), &items);
                    Resp::ok(json!({"status": "ok", "tasks": items}))
                }
                Err(e) => fail(e, &prov),
            }
        }
        ("PATCH" | "DELETE", ["lists", lid, "tasks", tid]) => {
            let prov = match native_or_409() {
                Ok(p) => p,
                Err(e) => return e,
            };
            if !(GRAPH_ID.is_match(lid) && GRAPH_ID.is_match(tid)) {
                return status(400, "bad");
            }
            if m == "DELETE" {
                return match op_delete(&prov, lid, tid) {
                    Ok(id) => Resp::ok(json!({"status": "ok", "trash": id})),
                    Err(e) => fail(e, &prov),
                };
            }
            let data = r.json();
            let mut ch = Map::new();
            if let Some(t) = data.get("title").and_then(Value::as_str).filter(|t| !t.trim().is_empty()) {
                ch.insert("title".into(), json!(t.trim().chars().take(255).collect::<String>()));
            }
            for k in ["done", "important"] {
                if let Some(b) = data.get(k).and_then(Value::as_bool) {
                    ch.insert(k.into(), json!(b));
                }
            }
            match due_of(&data, &prov) {
                Ok(Some(d)) => {
                    ch.insert("due".into(), json!(d));
                }
                Ok(None) => {}
                Err(e) => return e,
            }
            if ch.is_empty() {
                return status(400, "bad");
            }
            match op_patch(&prov, lid, tid, &ch) {
                Ok(t) => Resp::ok(json!({"status": "ok", "task": t})),
                Err(e) => fail(e, &prov),
            }
        }
        _ => Resp::not_found(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lokale_aufgaben_gehen_nicht_verloren() {
        use std::os::windows::fs::OpenOptionsExt;
        let _t = config::test_lock();
        std::fs::write(local_file(), r#"{"lists":[{"id":"default","name":"A","kind":"defaultList","tasks":[{"id":"t1","title":"alt"}]}]}"#).unwrap();
        let lock = std::fs::OpenOptions::new().read(true).share_mode(4).open(local_file()).unwrap();
        assert!(local_add("default", "neu", false, "").is_err(), "gesperrte Datei darf nicht als leer gelten");
        drop(lock);
        assert!(std::fs::read_to_string(local_file()).unwrap().contains("alt"));
        // beschaedigt: Kopie behalten, dann leer weiter
        std::fs::write(local_file(), r#"{"lists":[{"id":"default","tasks":[{"title":"wichtig"#).unwrap();
        assert!(local_add("default", "neu", false, "").is_ok());
        assert!(std::fs::read_to_string(config::DATA_DIR.join("todo_local.kaputt.json")).unwrap_or_default().contains("wichtig"));
    }
}

#[cfg(test)]
mod prefs_tests {
    use super::*;

    const A: &str = "11111111-1111-1111-1111-111111111111";
    const B: &str = "22222222-2222-2222-2222-222222222222";

    fn post(body: Value) -> Resp {
        api_prefs(&Req { method: "POST".into(), path: String::new(), query: Default::default(), host: String::new(), body: body.to_string().into_bytes() })
    }
    fn signed_in() {
        let _ = std::fs::remove_file(config::DATA_DIR.join("settings.json"));
        assert!(settings::update_settings(settings::patch1("todo", json!({"provider": "local", "clientId": A}))));
        std::fs::write(tok_file("ms"), protect(b"test")).unwrap();
        *tok("ms") = EMPTY;
        assert!(connected("ms"));
    }

    #[test]
    fn anmeldung_bleibt_wenn_nicht_gespeichert_wird() {
        use std::os::windows::fs::OpenOptionsExt;
        let _t = config::test_lock();
        signed_in();
        assert_eq!(post(json!({"clientId": B, "provider": "gibt-es-nicht"})).status, 400);
        assert!(connected("ms") && tok_file("ms").is_file(), "abgelehnte Änderung darf nicht abmelden");
        let lock = std::fs::OpenOptions::new().read(true).share_mode(1).open(config::DATA_DIR.join("settings.json")).unwrap();
        assert_eq!(post(json!({"clientId": B})).status, 500);
        drop(lock);
        assert!(connected("ms") && tok_file("ms").is_file(), "nicht gespeichert darf nicht abmelden");
        assert_eq!(post(json!({"clientId": A})).status, 200);
        assert!(connected("ms"), "gleiche Kennung: nichts zu tun");
        assert_eq!(post(json!({"clientId": B})).status, 200);
        assert!(!connected("ms") && !tok_file("ms").exists());
    }

    #[test]
    fn einstellungen_warten_auf_die_bearbeitungssperre_aber_abmelden_nicht() {
        let _t = config::test_lock();
        signed_in();
        let e = settings::edit_lock();
        let h = std::thread::spawn(|| post(json!({"lastList": "x"})).status);
        std::thread::sleep(Duration::from_millis(150));
        assert!(!h.is_finished(), "api_prefs muss edit_lock nehmen");
        drop(e);
        assert_eq!(h.join().unwrap(), 200);
        // eine laufende Netzanfrage hält die Schlüssel-Sperre: währenddessen darf edit_lock nicht hängen
        let net = tok("ms");
        let h = std::thread::spawn(|| post(json!({"clientId": B})).status);
        let end = std::time::Instant::now() + Duration::from_secs(5);
        while client_id() != B && std::time::Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(client_id(), B, "gespeichert wird, ohne auf die Netzanfrage zu warten");
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            drop(settings::edit_lock());
            let _ = tx.send(());
        });
        assert!(rx.recv_timeout(Duration::from_secs(2)).is_ok(), "edit_lock hängt an der Netzanfrage");
        drop(net);
        assert_eq!(h.join().unwrap(), 200);
    }

    #[test]
    fn abgelaufene_google_anmeldung_wird_aufgeraeumt() {
        let _t = config::test_lock();
        let flow = |until: f64| Flow { device_code: String::new(), code: String::new(), uri: "https://accounts.google.com/".into(), interval: 0, until,
                                       state: "s".into(), verifier: String::new(), redirect: String::new(), id: 1 };
        *tok("google") = Tok { loaded: true, flow: Some(flow(config::now() + 60.0)), ..EMPTY };
        assert!(state_of("google")["flow"].is_object());
        *tok("google") = Tok { loaded: true, flow: Some(flow(config::now() - 1.0)), ..EMPTY };
        let st = state_of("google");
        assert!(st["flow"].is_null());
        assert!(st["error"].as_str().is_some_and(|e| e.starts_with("Anmeldung abgelaufen")));
        *tok("google") = EMPTY;
    }
}

#[cfg(test)]
mod due_tests {
    use super::*;

    pub(super) fn call(method: &str, rest: &[&str], body: Value) -> (u16, Value) {
        let r = route(&Req { method: method.into(), path: String::new(), query: Default::default(), host: String::new(), body: body.to_string().into_bytes() }, rest);
        (r.status, serde_json::from_slice(&r.body).unwrap_or(Value::Null))
    }
    /// leere lokale Liste als eingestellter Anbieter
    pub(super) fn fresh() {
        let _ = std::fs::remove_file(config::DATA_DIR.join("settings.json"));
        let _ = std::fs::remove_file(local_file());
        assert!(settings::update_settings(settings::patch1("todo", json!({"provider": "local"}))));
    }

    #[test]
    fn faelligkeit_setzen_aendern_loeschen() {
        let _t = config::test_lock();
        fresh();
        let list = ["lists", "default", "tasks"];
        let (st, j) = call("POST", &list, json!({"title": "a", "due": "2028-02-29"}));
        assert_eq!((st, &j["task"]["due"]), (200, &json!("2028-02-29")));
        let id = s(&j["task"]["id"]);
        let one = ["lists", "default", "tasks", &id];
        assert_eq!(call("PATCH", &one, json!({"due": "2027-01-31"})).1["task"]["due"], "2027-01-31");
        assert_eq!(call("PATCH", &one, json!({"done": true})).1["task"]["due"], "2027-01-31", "andere Änderung lässt sie stehen");
        for bad in [json!("2027-02-29"), json!("2027-13-01"), json!("2027-00-10"), json!("2027-1-1"), json!("2027-01-01T10:00"), json!("morgen"), json!(5)] {
            assert_eq!(call("PATCH", &one, json!({"due": bad})).0, 400, "{bad}");
            assert_eq!(call("POST", &list, json!({"title": "b", "due": bad})).0, 400, "{bad}");
        }
        assert_eq!(call("GET", &list, json!({})).1["tasks"][0]["due"], "2027-01-31");
        assert_eq!(call("PATCH", &one, json!({"due": null})).1["task"]["due"], "");
        assert_eq!(call("POST", &list, json!({"title": "ohne"})).1["task"]["due"], "");
    }

    #[test]
    fn faelligkeit_nur_lokal() {
        assert_eq!([caps("local")["due"] == true, caps("ms")["due"] == false, caps("google")["due"] == false], [true; 3]);
        assert!(due_of(json!({"due": "2027-01-01"}).as_object().unwrap(), "ms").is_err());
        assert!(due_of(&Map::new(), "ms").is_ok_and(|d| d.is_none()));
    }
}
