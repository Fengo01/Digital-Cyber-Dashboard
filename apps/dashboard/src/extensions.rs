//! Chrome-Erweiterungen (z. B. Bitwarden) fuer die Web-Apps (WebView2).
//!
//! Installieren: Link oder ID aus dem Chrome Web Store -> die .crx-Datei kommt von Googles Update-Server (HTTPS).
//! Die Datei wird geprueft (CRX3: der Schluessel muss genau zur ID passen UND seine RSA-Signatur ueber Kopfdaten und
//! ZIP muss stimmen – sonst koennte jemand mit dem oeffentlichen Schluessel ein fremdes ZIP unterschieben), sicher entpackt
//! (keine Pfade ausserhalb des Zielordners) und nach %LOCALAPPDATA%\AIODashboard\extensions\<id> gelegt.
//! In manifest.json kommt der oeffentliche Schluessel ("key"): so behaelt die Erweiterung ihre echte ID.
use crate::config;
use crate::server::{status, Req, Resp};
use crate::util::{full, re};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

static EXT_ID: LazyLock<regex::Regex> = LazyLock::new(|| full("[a-p]{32}"));
static EXT_REF: LazyLock<regex::Regex> = LazyLock::new(|| re("(?:^|[^a-p])([a-p]{32})(?:[^a-p]|$)"));
const CRX_URL: &str = "https://clients2.google.com/service/update2/crx?response=redirect&prodversion={ver}\
                       &acceptformat=crx2,crx3&x=id%3D{id}%26installsource%3Dondemand%26uc";
const STORE_URL: &str = "https://chromewebstore.google.com/";
const DOWNLOAD_HOSTS: [&str; 3] = ["google.com", "googleusercontent.com", "gvt1.com"];
const MAX_CRX: usize = 80 * 1024 * 1024;
const MAX_UNPACKED: u64 = 300 * 1024 * 1024;
static LOCK: Mutex<()> = Mutex::new(());

pub fn ext_dir() -> PathBuf {
    config::DATA_DIR.join("extensions")
}

pub struct ExtError(pub String);

fn err<T>(m: &str) -> Result<T, ExtError> {
    Err(ExtError(m.into()))
}

/// Version der WebView2-Laufzeit (Google liefert Erweiterungen nur fuer aktuelle Versionen aus)
fn browser_version() -> String {
    #[cfg(windows)]
    {
        let guid = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
        for (hklm, path) in [(true, format!(r"SOFTWARE\WOW6432Node\{guid}")), (false, format!(r"Software\{guid}"))] {
            if let Some(v) = crate::stats::win::reg_str(hklm, &path, "pv") {
                let ok = full(r"\d+(\.\d+){1,3}").is_match(&v) && v.split('.').next().and_then(|m| m.parse::<u32>().ok()).unwrap_or(0) >= 100;
                if ok {
                    return v;
                }
            }
        }
    }
    "150.0.0.0".into()
}

/// ID aus einem Web-Store-Link oder direkt eingegeben
pub fn ext_id_of(r: &str) -> Option<String> {
    let low = r.trim().to_lowercase();
    EXT_REF.captures(&low).map(|c| c[1].to_string())
}

/// Chrome-ID = die ersten 16 Byte von SHA-256 des Schluessels, Ziffern 0-f als Buchstaben a-p
pub fn id_from_key(der: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(der).iter().take(16).flat_map(|b| [b >> 4, b & 15]).map(|n| (b'a' + n) as char).collect()
}

fn varint(b: &[u8], mut i: usize) -> Result<(u64, usize), ExtError> {
    let (mut n, mut shift) = (0u64, 0u32);
    loop {
        let Some(&c) = b.get(i) else { return err("Defekte Erweiterungsdatei") };
        i += 1;
        n |= ((c & 0x7F) as u64) << shift;
        if c & 0x80 == 0 {
            return Ok((n, i));
        }
        shift += 7;
        if shift > 63 {
            return err("Defekte Erweiterungsdatei");
        }
    }
}

/// (Feldnummer, Wert) eines Protobuf; nur Laengen-Felder
fn fields(b: &[u8]) -> Result<Vec<(u64, &[u8])>, ExtError> {
    let (mut out, mut i) = (Vec::new(), 0usize);
    while i < b.len() {
        let (key, j) = varint(b, i)?;
        i = j;
        match key & 7 {
            2 => {
                let (ln, j) = varint(b, i)?;
                let end = j.checked_add(ln as usize).filter(|e| *e <= b.len()).ok_or(ExtError("Defekte Erweiterungsdatei".into()))?;
                out.push((key >> 3, &b[j..end]));
                i = end;
            }
            0 => i = varint(b, i)?.1,
            5 => i += 4,
            1 => i += 8,
            _ => return err("Defekte Erweiterungsdatei"),
        }
    }
    Ok(out)
}

/// RSA-PKCS#1-v1.5-SHA256-Signatur pruefen (Windows CNG); `spki` = oeffentlicher Schluessel als SubjectPublicKeyInfo (DER)
#[cfg(windows)]
fn rsa_ok(spki: &[u8], msg: &[&[u8]], sig: &[u8]) -> bool {
    use sha2::Digest;
    use windows::Win32::Security::Cryptography::*;
    let mut h = sha2::Sha256::new();
    msg.iter().for_each(|m| h.update(m));
    let hash = h.finalize();
    unsafe {
        let mut size = 0u32;
        if CryptDecodeObjectEx(X509_ASN_ENCODING, X509_PUBLIC_KEY_INFO, spki, 0, None, None, &mut size).is_err() || size == 0 {
            return false;
        }
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        if CryptDecodeObjectEx(X509_ASN_ENCODING, X509_PUBLIC_KEY_INFO, spki, 0, None, Some(buf.as_mut_ptr() as *mut _), &mut size).is_err() {
            return false;
        }
        let info = buf.as_ptr() as *const CERT_PUBLIC_KEY_INFO;
        let mut key = BCRYPT_KEY_HANDLE::default();
        if CryptImportPublicKeyInfoEx2(X509_ASN_ENCODING, info, CRYPT_IMPORT_PUBLIC_KEY_FLAGS(0), None, &mut key).is_err() {
            return false;
        }
        let pad = BCRYPT_PKCS1_PADDING_INFO { pszAlgId: BCRYPT_SHA256_ALGORITHM };
        let st = BCryptVerifySignature(key, Some(&pad as *const _ as *const _), &hash, sig, BCRYPT_PAD_PKCS1);
        let _ = BCryptDestroyKey(key);
        st.0 == 0
    }
}
#[cfg(not(windows))]
fn rsa_ok(_spki: &[u8], _msg: &[&[u8]], _sig: &[u8]) -> bool {
    false
}

/// -> (oeffentlicher Schluessel, ZIP-Daten). Prueft, dass ein RSA-Schluessel der Datei zur ID passt und dass seine
/// Signatur ueber "CRX3 SignedData\0" + Laenge + signed_header_data + ZIP gueltig ist (wie Chrome).
pub fn parse_crx<'a>(data: &'a [u8], want: &str) -> Result<(Vec<u8>, &'a [u8]), ExtError> {
    if data.len() < 12 || &data[..4] != b"Cr24" {
        return err("Das ist keine Chrome-Erweiterung.");
    }
    let version = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    let hlen = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
    if version != 3 || 12 + hlen > data.len() {
        return err("Nicht unterstütztes Erweiterungsformat.");
    }
    let (header, body) = (&data[12..12 + hlen], &data[12 + hlen..]);
    let top = fields(header)?;
    let signed: &[u8] = top.iter().find(|(n, _)| *n == 10000).map(|(_, v)| *v).unwrap_or(&[]);
    let mut found = false;
    for (num, proof) in &top {
        if *num != 2 && *num != 3 {
            continue;
        }
        let f = fields(proof)?;
        let get = |n: u64| f.iter().find(|(k, _)| *k == n).map(|(_, v)| *v);
        let (Some(key), Some(sig)) = (get(1), get(2)) else { continue };
        if id_from_key(key) != want {
            continue;
        }
        found = true;
        // Signatur-Eingabe nach CRX3: Kennung, Laenge der Kopfdaten (u32 LE), Kopfdaten, ZIP
        let len = (signed.len() as u32).to_le_bytes();
        if *num == 2 && rsa_ok(key, &[b"CRX3 SignedData\x00", &len, signed, body], sig) {
            return Ok((key.to_vec(), body));
        }
    }
    if found {
        err("Die Signatur der heruntergeladenen Erweiterung ist ungültig.")
    } else {
        err("Die heruntergeladene Datei passt nicht zur Erweiterungs-ID.")
    }
}

fn read_json(p: &Path) -> Option<Value> {
    let t = std::fs::read_to_string(p).ok()?;
    serde_json::from_str(t.trim_start_matches('\u{feff}')).ok()
}

fn resolve_name(root: &Path, man: &Value) -> String {
    let name = crate::util::str_or_empty(&man["name"]);
    if let Some(c) = full(r"__MSG_(\w+)__").captures(&name) {
        let key = c[1].to_lowercase();
        let def = crate::util::py_str(&man["default_locale"]);
        for loc in ["de", def.as_str(), "en"] {
            if let Some(Value::Object(msgs)) = read_json(&root.join("_locales").join(loc).join("messages.json")) {
                if let Some((_, v)) = msgs.iter().find(|(k, _)| k.to_lowercase() == key) {
                    let m = crate::util::str_or_empty(&v["message"]);
                    return if m.is_empty() { name.clone() } else { m };
                }
            }
        }
    }
    name
}

/// ZIP sicher entpacken und den Schluessel in manifest.json eintragen
pub fn unpack(zip_bytes: &[u8], key: &[u8], dest: &Path) -> Result<(), ExtError> {
    let tmp = dest.with_file_name(format!("{}.neu", dest.file_name().and_then(|n| n.to_str()).unwrap_or("x")));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|_| ExtError("Zielordner fehlt.".into()))?;
    let run = || -> Result<(), ExtError> {
        let bad = || ExtError("Die Erweiterung konnte nicht entpackt werden.".into());
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).map_err(|_| bad())?;
        let mut total = 0u64;
        for i in 0..z.len() {
            let mut f = z.by_index(i).map_err(|_| bad())?;
            let Some(rel) = f.enclosed_name() else { return err("Unzulässiger Pfad in der Erweiterung.") };
            let target = tmp.join(rel);
            total += f.size();
            if total > MAX_UNPACKED {
                return err("Die Erweiterung ist zu groß.");
            }
            if f.is_dir() {
                std::fs::create_dir_all(&target).map_err(|_| bad())?;
                continue;
            }
            if let Some(d) = target.parent() {
                std::fs::create_dir_all(d).map_err(|_| bad())?;
            }
            let mut out = std::fs::File::create(&target).map_err(|_| bad())?;
            std::io::copy(&mut (&mut f).take(MAX_UNPACKED), &mut out).map_err(|_| bad())?;
        }
        let mf = tmp.join("manifest.json");
        let mut man = match read_json(&mf) {
            Some(Value::Object(m)) if m.contains_key("manifest_version") => m,
            Some(_) => return err("Die Erweiterung hat kein gültiges manifest.json."),
            None => return Err(bad()),
        };
        use base64::Engine;
        man.insert("key".into(), json!(base64::engine::general_purpose::STANDARD.encode(key)));
        let mut buf = Vec::new();
        let mut ser = serde_json::Serializer::with_formatter(&mut buf, serde_json::ser::PrettyFormatter::with_indent(b" "));
        serde::Serialize::serialize(&Value::Object(man), &mut ser).map_err(|_| bad())?;
        std::fs::write(&mf, buf).map_err(|_| bad())?;
        let _ = std::fs::remove_dir_all(dest);
        std::fs::rename(&tmp, dest).map_err(|_| bad())
    };
    let r = run();
    if r.is_err() {
        let _ = std::fs::remove_dir_all(&tmp);
    }
    r
}

fn download(eid: &str) -> Result<Vec<u8>, ExtError> {
    let ver = browser_version();
    let url = CRX_URL.replace("{ver}", &ver).replace("{id}", eid);
    let r = crate::util::HTTP
        .get(&url)
        .timeout(Duration::from_secs(60))
        .header("User-Agent", format!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/{ver} Safari/537.36"))
        .send()
        .map_err(|_| ExtError("OFFLINE".into()))?;
    let fu = r.url().clone();
    let host = fu.host_str().unwrap_or("").to_lowercase();
    if fu.scheme() != "https" || !DOWNLOAD_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))) {
        return err("Unerwartete Download-Adresse.");
    }
    let st = r.status().as_u16();
    if st == 204 || st == 404 {
        return err("Diese Erweiterung gibt es im Chrome Web Store nicht.");
    }
    if st >= 400 {
        return err(&format!("Chrome Web Store: Fehler {st}"));
    }
    let mut buf = Vec::new();
    r.take(MAX_CRX as u64 + 1).read_to_end(&mut buf).map_err(|_| ExtError("OFFLINE".into()))?;
    if buf.len() > MAX_CRX {
        return err("Die Erweiterung ist zu groß.");
    }
    Ok(buf)
}

pub fn install(r: &str) -> Result<Value, ExtError> {
    let Some(eid) = ext_id_of(r) else { return err("Bitte einen Link aus dem Chrome Web Store oder die 32-stellige ID eingeben.") };
    let data = download(&eid)?;
    let (key, body) = parse_crx(&data, &eid)?;
    {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = std::fs::create_dir_all(ext_dir());
        unpack(body, &key, &ext_dir().join(&eid))?;
    }
    crate::log_info!("Erweiterung installiert: {eid}");
    info(&eid).ok_or(ExtError("Die Erweiterung konnte nicht entpackt werden.".into()))
}

pub fn remove(eid: &str) -> Result<(), ExtError> {
    if !EXT_ID.is_match(eid) {
        return err("Unbekannte Erweiterung.");
    }
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _ = std::fs::remove_dir_all(ext_dir().join(eid));
    Ok(())
}

pub fn info(eid: &str) -> Option<Value> {
    let root = ext_dir().join(eid);
    let man = read_json(&root.join("manifest.json"))?;
    let act = if man["action"].is_object() { &man["action"] } else { &man["browser_action"] };
    let mut popup = crate::util::str_or_empty(&act["default_popup"]).trim_start_matches('/').to_string();
    if !full(r"[\w./-]{1,200}").is_match(&popup) || popup.contains("..") {
        popup = String::new();
    }
    let name = resolve_name(&root, &man);
    Some(json!({"id": eid, "name": if name.is_empty() { eid.to_string() } else { name },
                "version": crate::util::str_or_empty(&man["version"]), "popup": popup}))
}

pub fn installed() -> Vec<Value> {
    let Ok(rd) = std::fs::read_dir(ext_dir()) else { return vec![] };
    let mut names: Vec<String> = rd
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| EXT_ID.is_match(n))
        .collect();
    names.sort();
    names.iter().filter_map(|n| info(n)).collect()
}

/// Aendert sich, wenn Erweiterungen dazukommen oder wegfallen -> Web-Apps laden neu
pub fn signature() -> String {
    installed().iter().map(|x| format!("{}@{}", x["id"].as_str().unwrap_or(""), x["version"].as_str().unwrap_or(""))).collect::<Vec<_>>().join(",")
}

fn ext_err(e: ExtError) -> Resp {
    if e.0 == "OFFLINE" {
        return Resp::json(503, json!({"status": "offline", "message": "Keine Verbindung zum Chrome Web Store."}));
    }
    Resp::json(400, json!({"status": "error", "message": e.0}))
}

/// Installation ueber den Knopf im Store-Fenster -> (ok, Meldung fuer den Knopf)
pub fn install_from_store(eid: &str) -> (bool, String) {
    match install(eid) {
        Ok(x) => {
            crate::dock::apps_changed();
            (true, format!("{} installiert – die Apps laden kurz neu", x["name"].as_str().unwrap_or("Erweiterung")))
        }
        Err(e) if e.0 == "OFFLINE" => (false, "Keine Verbindung zum Chrome Web Store.".into()),
        Err(e) => (false, e.0),
    }
}

pub fn route(r: &Req, rest: &[&str]) -> Resp {
    let m = r.method.as_str();
    match (m, rest) {
        ("GET" | "HEAD", []) => Resp::ok(json!({"status": "ok", "extensions": installed(), "available": true})),
        ("POST", ["install"]) => {
            let rf = crate::util::str_or_empty(r.json().get("ref").unwrap_or(&Value::Null));
            match install(&rf) {
                Ok(x) => {
                    crate::dock::apps_changed();
                    Resp::ok(json!({"status": "ok", "extension": x}))
                }
                Err(e) => ext_err(e),
            }
        }
        ("POST", ["store"]) => {
            // Chrome Web Store als eigenes Fenster; auf Erweiterungsseiten erscheint "Im Dashboard installieren"
            let q: String = crate::util::str_or_empty(r.json().get("q").unwrap_or(&Value::Null)).trim().chars().take(80).collect();
            let url = format!("{STORE_URL}{}?hl=de", if q.is_empty() { "category/extensions".into() } else { format!("search/{}", crate::util::quote(&q, "")) });
            let ok = crate::webapps::open_store(&url);
            if ok { status(200, "ok") } else { status(500, "error") }
        }
        ("POST", [eid, "open"]) => {
            // Fenster der Erweiterung (Popup) im Profil der App `app` oeffnen; ist es schon offen, nach vorne holen
            let x = if EXT_ID.is_match(eid) { info(eid) } else { None };
            let Some(x) = x.filter(|x| x["popup"].as_str().is_some_and(|p| !p.is_empty())) else {
                return Resp::json(404, json!({"status": "error", "message": "Diese Erweiterung hat kein eigenes Fenster."}));
            };
            let app = crate::util::str_or_empty(r.json().get("app").unwrap_or(&Value::Null));
            let url = format!("chrome-extension://{eid}/{}", x["popup"].as_str().unwrap_or(""));
            match crate::webapps::open_ext_popup(eid, &url, x["name"].as_str().unwrap_or(eid), &app) {
                Some(true) => status(200, "focused"),
                Some(false) => status(200, "ok"),
                None => status(500, "error"),
            }
        }
        ("DELETE", [eid]) => match remove(eid) {
            Ok(()) => {
                crate::dock::apps_changed();
                status(200, "ok")
            }
            Err(e) => ext_err(e),
        },
        _ => Resp::not_found(),
    }
}

#[cfg(test)]
mod tests {
    /// echte CRX pruefen: CRX_TEST=<datei.crx> CRX_ID=<id> cargo test crx_real -- --ignored
    #[test]
    #[ignore]
    fn crx_real() {
        let data = std::fs::read(std::env::var("CRX_TEST").unwrap()).unwrap();
        let id = std::env::var("CRX_ID").unwrap();
        assert!(super::parse_crx(&data, &id).is_ok(), "echte Datei muss gelten");
        let mut bad = data.clone();
        let n = bad.len() - 10;
        bad[n] ^= 1; // ein Bit im ZIP kippen
        assert!(super::parse_crx(&bad, &id).is_err(), "veraenderte Datei darf nicht gelten");
    }
}
