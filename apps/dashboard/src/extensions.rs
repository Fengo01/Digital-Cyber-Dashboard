//! Chrome-Erweiterungen (z. B. Bitwarden) fuer die Web-Apps (WebView2).
//!
//! Installieren: Link oder ID aus dem Chrome Web Store -> die .crx-Datei kommt von Googles Update-Server (HTTPS).
//! Die Datei wird geprueft (CRX3: der Schluessel muss genau zur ID passen UND seine RSA-Signatur ueber Kopfdaten und
//! ZIP muss stimmen – sonst koennte jemand mit dem oeffentlichen Schluessel ein fremdes ZIP unterschieben), sicher entpackt
//! (keine Pfade ausserhalb des Zielordners) und nach %LOCALAPPDATA%\AIODashboard\extensions\<id> gelegt.
//! In manifest.json kommt der oeffentliche Schluessel ("key"): so behaelt die Erweiterung ihre echte ID.
//!
//! Aktualisieren: `start()` fragt taeglich beim selben Update-Server nach. Eine neue Version wird nur bereitgelegt
//! (ext_neu\<id>.update) und beim naechsten Start getauscht (`apply_updates`, vor allen Ansichten). Verlangt sie neue
//! Rechte, wartet sie auf die Zustimmung (POST /api/ext/update/<id>, gemerkt in ext_neu\<id>.ok fuer genau diese Version).
use crate::lang::tx;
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
/// dieselbe Adresse, nur die Auskunft (XML) ueber die aktuelle Version statt der Datei
const CHECK_URL: &str = "https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion={ver}&acceptformat=crx2,crx3";
const FIRST_CHECK: Duration = Duration::from_secs(120);
const CHECK_EVERY: Duration = Duration::from_secs(24 * 3600);
const RETRY_AFTER: Duration = Duration::from_secs(3600);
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
        let Some(&c) = b.get(i) else { return err(tx("programm.defekteErweiterungsdatei")) };
        i += 1;
        n |= ((c & 0x7F) as u64) << shift;
        if c & 0x80 == 0 {
            return Ok((n, i));
        }
        shift += 7;
        if shift > 63 {
            return err(tx("programm.defekteErweiterungsdatei"));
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
                let end = j.checked_add(ln as usize).filter(|e| *e <= b.len()).ok_or(ExtError(tx("programm.defekteErweiterungsdatei").into()))?;
                out.push((key >> 3, &b[j..end]));
                i = end;
            }
            0 => i = varint(b, i)?.1,
            5 => i += 4,
            1 => i += 8,
            _ => return err(tx("programm.defekteErweiterungsdatei")),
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
        return err(tx("programm.keineChromeErweiterung"));
    }
    let version = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    let hlen = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
    if version != 3 || 12 + hlen > data.len() {
        return err(tx("programm.nichtUnterstuetztes"));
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
        err(tx("programm.signaturHeruntergeladenen"))
    } else {
        err(tx("programm.heruntergeladeneDateiPasst"))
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

/// Arbeitsordner neben extensions\ (gleiches Laufwerk, also umbenennbar): wry uebergibt JEDEN Ordner in extensions\ an
/// WebView2, dort darf nie etwas Halbfertiges liegen. Endungen: "" = wird gerade entpackt, ".alt" = bisherige Fassung
/// waehrend des Tauschs, ".update" = geprueft und bereit, ".ok" = Version, deren neue Rechte bestaetigt sind
fn stage(eid: &str, suffix: &str) -> PathBuf {
    config::DATA_DIR.join("ext_neu").join(format!("{eid}{suffix}"))
}

/// Entpacken und die vorhandene Erweiterung ersetzen; klappt etwas nicht, bleibt die alte unversehrt
fn unpack(zip_bytes: &[u8], key: &[u8], eid: &str) -> Result<(), ExtError> {
    let tmp = stage(eid, "");
    extract(zip_bytes, key, &tmp)?;
    let r = if newer(&version_in(&ext_dir().join(eid)), &version_in(&tmp)) {
        err(tx("programm.installiertBereitsNeuere"))
    } else {
        swap(&tmp, eid)
    };
    if r.is_err() {
        let _ = std::fs::remove_dir_all(&tmp);
    }
    r
}

/// Version laut manifest.json im Ordner, sonst ""
fn version_in(p: &Path) -> String {
    read_json(&p.join("manifest.json")).and_then(|m| m["version"].as_str().map(String::from)).unwrap_or_default()
}

/// Abgebrochener Tausch (z. B. Stromausfall): die beiseitegelegte Fassung zurueck an ihren Platz
fn restore(eid: &str) {
    let (dest, alt) = (ext_dir().join(eid), stage(eid, ".alt"));
    if !dest.exists() && alt.is_dir() {
        let _ = std::fs::rename(&alt, &dest);
    }
}

/// `neu` an den Platz der Erweiterung: alte beiseite, neue hin, bei einem Fehler die alte zurueck. Nur Umbenennen –
/// ist eine Datei der alten gesperrt, scheitert schon der erste Schritt und nichts ist geschehen.
fn swap(neu: &Path, eid: &str) -> Result<(), ExtError> {
    let (dest, alt) = (ext_dir().join(eid), stage(eid, ".alt"));
    let bad = |_| ExtError(tx("programm.vorhandeneErweiterungGerade").into());
    std::fs::create_dir_all(ext_dir()).map_err(|_| ExtError(tx("programm.zielordnerFehlt").into()))?;
    restore(eid);
    let _ = std::fs::remove_dir_all(&alt);
    let had = dest.exists();
    if had {
        std::fs::rename(&dest, &alt).map_err(bad)?;
    }
    if let Err(e) = std::fs::rename(neu, &dest) {
        if had {
            let _ = std::fs::rename(&alt, &dest);
        }
        return Err(bad(e));
    }
    let _ = std::fs::remove_dir_all(&alt);
    Ok(())
}

/// ZIP sicher nach `tmp` entpacken und den Schluessel in manifest.json eintragen
fn extract(zip_bytes: &[u8], key: &[u8], tmp: &Path) -> Result<(), ExtError> {
    let _ = std::fs::remove_dir_all(tmp);
    std::fs::create_dir_all(tmp).map_err(|_| ExtError(tx("programm.zielordnerFehlt").into()))?;
    let run = || -> Result<(), ExtError> {
        let bad = || ExtError(tx("programm.erweiterungKonnteNicht").into());
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).map_err(|_| bad())?;
        let mut total = 0u64;
        for i in 0..z.len() {
            let mut f = z.by_index(i).map_err(|_| bad())?;
            let Some(rel) = f.enclosed_name() else { return err(tx("programm.unzulaessigerPfadErweiterung")) };
            let target = tmp.join(rel);
            total += f.size();
            if total > MAX_UNPACKED {
                return err(tx("programm.erweiterungGross"));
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
            Some(_) => return err(tx("programm.erweiterungHatKeinGueltiges")),
            None => return Err(bad()),
        };
        use base64::Engine;
        man.insert("key".into(), json!(base64::engine::general_purpose::STANDARD.encode(key)));
        let mut buf = Vec::new();
        let mut ser = serde_json::Serializer::with_formatter(&mut buf, serde_json::ser::PrettyFormatter::with_indent(b" "));
        serde::Serialize::serialize(&Value::Object(man), &mut ser).map_err(|_| bad())?;
        std::fs::write(&mf, buf).map_err(|_| bad())
    };
    let r = run();
    if r.is_err() {
        let _ = std::fs::remove_dir_all(tmp);
    }
    r
}

/// Anfrage an den Update-Server; {ver} = Version der WebView2-Laufzeit
fn ask(url: &str) -> Result<reqwest::blocking::Response, ExtError> {
    let ver = browser_version();
    crate::util::HTTP
        .get(url.replace("{ver}", &ver))
        .timeout(Duration::from_secs(60))
        .header("User-Agent", format!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/{ver} Safari/537.36"))
        .send()
        .map_err(|_| ExtError("OFFLINE".into()))
}

fn download(eid: &str) -> Result<Vec<u8>, ExtError> {
    let r = ask(&CRX_URL.replace("{id}", eid))?;
    let fu = r.url().clone();
    let host = fu.host_str().unwrap_or("").to_lowercase();
    if fu.scheme() != "https" || !DOWNLOAD_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))) {
        return err(tx("programm.unerwarteteDownloadAdresse"));
    }
    let st = r.status().as_u16();
    if st == 204 || st == 404 {
        return err(tx("programm.dieseErweiterungGibtChrome"));
    }
    if st >= 400 {
        return err(&txf!("programm.chromeWebStoreFehler", st = st));
    }
    let mut buf = Vec::new();
    r.take(MAX_CRX as u64 + 1).read_to_end(&mut buf).map_err(|_| ExtError("OFFLINE".into()))?;
    if buf.len() > MAX_CRX {
        return err(tx("programm.erweiterungGross"));
    }
    Ok(buf)
}

pub fn install(r: &str) -> Result<Value, ExtError> {
    let Some(eid) = ext_id_of(r) else { return err(tx("programm.linkAusChromeWebStore32")) };
    let data = download(&eid)?;
    let (key, body) = parse_crx(&data, &eid)?;
    {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        unpack(body, &key, &eid)?;
        drop_update(&eid); // selbst neu installiert: die bereitgelegte Version ist damit ueberholt
    }
    crate::log_info!("Erweiterung installiert: {eid}");
    info(&eid).ok_or(ExtError(tx("programm.erweiterungKonnteNicht").into()))
}

pub fn remove(eid: &str) -> Result<(), ExtError> {
    if !EXT_ID.is_match(eid) {
        return err(tx("programm.unbekannteErweiterung"));
    }
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    drop_update(eid);
    let _ = std::fs::remove_dir_all(stage(eid, ".alt"));
    let _ = std::fs::remove_dir_all(ext_dir().join(eid));
    Ok(())
}

// ---------------------------------------------------------------
// AKTUALISIERUNGEN
// ---------------------------------------------------------------
/// Chrome-Version: 1 bis 4 Zahlen, fehlende zaehlen als 0
fn version(v: &str) -> Option<[u32; 4]> {
    let mut out = [0u32; 4];
    let parts: Vec<&str> = v.split('.').collect();
    if parts.len() > 4 {
        return None;
    }
    for (o, p) in out.iter_mut().zip(parts) {
        *o = p.parse().ok()?;
    }
    Some(out)
}

/// nur sicher neuere Versionen (unlesbare zaehlen nie als neuer)
fn newer(new: &str, old: &str) -> bool {
    matches!((version(new), version(old)), (Some(n), Some(o)) if n > o)
}

/// Antwort des Update-Servers -> (ID, Version) aller Erweiterungen, fuer die er eine Datei anbietet
fn parse_updates(xml: &str) -> Vec<(String, String)> {
    static APP: LazyLock<regex::Regex> = LazyLock::new(|| re(r#"^[^>]*\sappid="([a-p]{32})""#));
    static CHECK: LazyLock<regex::Regex> = LazyLock::new(|| re(r"<updatecheck\s[^>]*>"));
    static VERSION: LazyLock<regex::Regex> = LazyLock::new(|| re(r#"\sversion="([\d.]+)""#));
    xml.split("<app")
        .skip(1)
        .filter_map(|a| {
            let id = APP.captures(a)?[1].to_string();
            let c = CHECK.find(a)?.as_str();
            let v = VERSION.captures(c)?[1].to_string();
            (c.contains(r#" status="ok""#) && version(&v).is_some()).then_some((id, v))
        })
        .collect()
}

/// Deckt das Adressmuster `a` das Muster `b` mit ab? (z. B. "<all_urls>" jede Adresse; im Zweifel nein)
fn covers(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let split = |s: &str| {
        let (scheme, rest) = s.split_once("://")?;
        let (host, path) = rest.split_once('/')?;
        Some((scheme.to_string(), host.to_string(), path.to_string()))
    };
    let Some((bs, bh, bp)) = split(b) else { return false };
    let web = matches!(bs.as_str(), "http" | "https" | "*");
    if a == "<all_urls>" {
        return web;
    }
    let Some((as_, ah, ap)) = split(a) else { return false };
    let host = ah == "*" || ah == bh || ah.strip_prefix("*.").is_some_and(|d| bh == d || bh.ends_with(&format!(".{d}")));
    (as_ == bs || as_ == "*" && web) && host && (ap == "*" || ap == bp)
}

/// Rechte, die `new` gegenueber `old` zusaetzlich verlangt: permissions, host_permissions, die Seiten der Inhaltsskripte
/// (auch solche, die bisher ausgenommen waren), Entwicklerwerkzeuge und wer die Erweiterung ansprechen darf. (WebView2 fragt beim Laden nicht nach.)
fn new_rights(old: &Value, new: &Value) -> Vec<String> {
    let list = |v: &Value| v.as_array().into_iter().flatten().map(crate::util::py_str).collect::<Vec<_>>();
    let api = |m: &Value| [list(&m["permissions"]), list(&m["host_permissions"])].concat();
    let pages = |m: &Value| m["content_scripts"].as_array().into_iter().flatten().flat_map(|c| list(&c["matches"])).collect::<Vec<_>>();
    let have = api(old);
    let have_pages = [have.clone(), pages(old)].concat();
    let add = api(new).into_iter().filter(|p| !have.iter().any(|h| covers(h, p)));
    let add = add.chain(pages(new).into_iter().filter(|p| !have_pages.iter().any(|h| covers(h, p))));
    // Ausnahmen (exclude_matches), die ein Skript fuer dieselben Seiten hatte und die jetzt fehlen
    let scripts = |m: &Value| m["content_scripts"].as_array().cloned().unwrap_or_default();
    let out = |c: &Value, x: &str| list(&c["exclude_matches"]).iter().any(|e| covers(e, x));
    let mut freed = Vec::new();
    for o in scripts(old) {
        for x in list(&o["exclude_matches"]) {
            let on = |c: &Value| list(&c["matches"]).iter().any(|m| list(&o["matches"]).contains(m));
            let had = have.iter().any(|h| covers(h, &x)) || scripts(old).iter().any(|c| on(c) && !out(c, &x));
            if !had && scripts(new).iter().any(|c| on(c) && !out(c, &x)) {
                freed.push(x);
            }
        }
    }
    let tools = (new.get("devtools_page").is_some() && old.get("devtools_page").is_none()).then(|| "devtools_page".to_string());
    // ohne Angabe duerfen alle Erweiterungen, aber keine Seiten die Erweiterung ansprechen
    let from = |m: &Value| match m.get("externally_connectable") {
        Some(e) => [list(&e["matches"]), list(&e["ids"])].concat(),
        None => vec!["*".into()],
    };
    let known = from(old);
    let talk = from(new).into_iter().filter(|p| !known.iter().any(|h| covers(h, p) || h == "*" && !p.contains("://"))).map(|p| format!("externally_connectable: {p}"));
    crate::util::dedupe(add.chain(freed).chain(tools).chain(talk))
}

fn drop_update(eid: &str) {
    let _ = std::fs::remove_dir_all(stage(eid, ".update"));
    let _ = std::fs::remove_file(stage(eid, ".ok"));
}

/// Bereitgelegte neuere Version -> {version, state: "bereit" | "rechte", neu: [zusaetzliche Rechte]}
fn update_of(eid: &str, man: &Value) -> Option<Value> {
    let new = read_json(&stage(eid, ".update").join("manifest.json"))?;
    let v = new["version"].as_str()?;
    if !newer(v, man["version"].as_str()?) {
        return None;
    }
    let add = new_rights(man, &new);
    let ok = add.is_empty() || std::fs::read_to_string(stage(eid, ".ok")).is_ok_and(|t| t == v);
    Some(json!({"version": v, "state": if ok { "bereit" } else { "rechte" }, "neu": add}))
}

/// Gepruefte Datei bereitlegen (nur, wenn sie wirklich neuer als die installierte ist)
fn stage_update(zip_bytes: &[u8], key: &[u8], eid: &str) -> Result<(), ExtError> {
    let (tmp, up) = (stage(eid, ""), stage(eid, ".update"));
    extract(zip_bytes, key, &tmp)?;
    let r = if !newer(&version_in(&tmp), &version_in(&ext_dir().join(eid))) {
        err(tx("programm.angeboteneVersionNichtNeuer"))
    } else {
        drop_update(eid);
        std::fs::rename(&tmp, &up).map_err(|_| ExtError(tx("programm.neueVersionKonnteNicht").into()))
    };
    if r.is_err() {
        let _ = std::fs::remove_dir_all(&tmp);
    }
    r
}

/// Beim Update-Server nachfragen und neue Versionen bereitlegen. Gesendet werden nur die IDs (keine Versionen).
fn check_updates() -> Result<(), ExtError> {
    let have = installed();
    if have.is_empty() {
        return Ok(());
    }
    let url = have.iter().filter_map(|x| x["id"].as_str()).fold(CHECK_URL.to_string(), |u, id| format!("{u}&x=id%3D{id}%26uc"));
    let r = ask(&url)?;
    if !r.status().is_success() {
        return err(&txf!("programm.chromeWebStoreFehler2", code = r.status().as_u16()));
    }
    let mut xml = String::new();
    r.take(1 << 20).read_to_string(&mut xml).map_err(|_| ExtError("OFFLINE".into()))?;
    let (mut found, mut failed) = (false, None);
    for (id, v) in parse_updates(&xml) {
        let Some(x) = have.iter().find(|x| x["id"] == id.as_str()) else { continue };
        let known = x["update"]["version"].as_str().or(x["version"].as_str()).unwrap_or("");
        if !newer(&v, known) {
            continue;
        }
        let run = || -> Result<(), ExtError> {
            let data = download(&id)?;
            let (key, body) = parse_crx(&data, &id)?;
            let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
            stage_update(body, &key, &id) // inzwischen entfernt: ohne installierte Version ist nichts "neuer"
        };
        match run() {
            Ok(()) => {
                crate::config::log("INFO", &format!("ext-update-{id}"), &format!("Neue Version einer Erweiterung liegt bereit: {id} {v}"));
                found = true;
            }
            Err(e) => failed = Some(e),
        }
    }
    if found {
        crate::dock::page_js("window.onExtUpdate&&window.onExtUpdate()".into());
    }
    failed.map_or(Ok(()), Err)
}

/// Regelmaessig nach neuen Versionen sehen (Testinstanzen nicht)
pub fn start() {
    if std::env::var_os("AIO_INSTANCE").is_some() {
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(FIRST_CHECK);
        loop {
            let r = if crate::net::offline() { err("OFFLINE") } else { check_updates() };
            if let Err(e) = &r {
                crate::log_info!("Erweiterungen nicht (vollstaendig) auf Updates geprueft: {}", e.0);
            }
            // frueher noch einmal nur ohne Netz: sonst wuerde dieselbe unbrauchbare Datei stuendlich geladen
            std::thread::sleep(if r.is_err_and(|e| e.0 == "OFFLINE") { RETRY_AFTER } else { CHECK_EVERY });
        }
    });
}

/// Bereite Version einer Erweiterung einsetzen (ohne ausstehende Rechte) -> neue Version
fn apply_one(eid: &str) -> Option<String> {
    let up = update_of(eid, &read_json(&ext_dir().join(eid).join("manifest.json"))?)?;
    if up["state"] != "bereit" {
        return None;
    }
    // die WebView2-Prozesse der vorigen Instanz geben Dateien evtl. erst kurz nach dem Ende frei
    for n in 0..5 {
        if n > 0 {
            std::thread::sleep(Duration::from_millis(300));
        }
        if swap(&stage(eid, ".update"), eid).is_ok() {
            drop_update(eid);
            return up["version"].as_str().map(String::from);
        }
    }
    crate::log_warn!("Erweiterung {eid} ist gesperrt - neue Version folgt beim naechsten Start");
    None
}

/// Liess sich die alte Fassung noch nicht zurueckholen? Dann ist `<id>.alt` die einzige Kopie und bleibt liegen
fn only_copy(id: &str) -> bool {
    ext_dir().is_dir() && !ext_dir().join(id).exists() && stage(id, ".alt").is_dir()
}

/// Beim Start, vor allen Ansichten: abgebrochenen Tausch zuruecknehmen, bereite Versionen einsetzen, Reste entfernen
pub fn apply_updates() {
    if std::env::var_os("AIO_INSTANCE").is_some() {
        return;
    }
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let names = |d: PathBuf| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect::<Vec<_>>();
    let root = config::DATA_DIR.join("ext_neu");
    if ext_dir().is_dir() {
        // fehlt extensions\ ganz, wurde alles zurueckgesetzt: dann nichts zurueckholen
        for id in names(root.clone()).iter().filter_map(|n| n.strip_suffix(".alt")).filter(|id| EXT_ID.is_match(id)) {
            restore(id);
        }
        for n in names(ext_dir()) {
            if n.strip_suffix(".neu").is_some_and(|id| EXT_ID.is_match(id)) {
                let _ = std::fs::remove_dir_all(ext_dir().join(&n)); // Rest frueherer Versionen
            } else if EXT_ID.is_match(&n) {
                if let Some(v) = apply_one(&n) {
                    crate::config::log("INFO", &format!("ext-apply-{n}"), &format!("Erweiterung aktualisiert: {n} {v}"));
                }
            }
        }
    }
    for n in names(root.clone()) {
        let id = n.split('.').next().unwrap_or("");
        let waiting = (n.ends_with(".update") || n.ends_with(".ok")) && info(id).is_some_and(|x| x.get("update").is_some());
        if EXT_ID.is_match(id) && !waiting && !only_copy(id) {
            let p = root.join(&n);
            let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
        }
    }
}

/// POST /api/ext/update/<id> {ok: true, version?}: neue Rechte bestaetigen; getauscht wird beim naechsten Start
fn api_update(eid: &str, body: &serde_json::Map<String, Value>) -> Resp {
    let bad = |code: u16, m: &str| Resp::json(code, json!({"status": "error", "message": m}));
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let x = if EXT_ID.is_match(eid) { info(eid) } else { None };
    let Some(v) = x.as_ref().and_then(|x| x["update"]["version"].as_str()) else { return bad(404, tx("programm.dieseErweiterungLiegtKein")) };
    if body.get("ok") != Some(&Value::Bool(true)) {
        return bad(400, tx("programm.zustimmungFehlt"));
    }
    if body.get("version").and_then(Value::as_str).is_some_and(|w| w != v) {
        return bad(409, tx("programm.inzwischenLiegtAndereVersion"));
    }
    if config::write_atomic(&stage(eid, ".ok"), v.as_bytes()).is_err() {
        return bad(500, tx("programm.zustimmungKonnteNicht"));
    }
    Resp::ok(json!({"status": "ok", "extension": info(eid)}))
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
    let mut x = json!({"id": eid, "name": if name.is_empty() { eid.to_string() } else { name },
                       "version": crate::util::str_or_empty(&man["version"]), "popup": popup});
    if let Some(u) = update_of(eid, &man) {
        x["update"] = u;
    }
    Some(x)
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
        return Resp::json(503, json!({"status": "offline", "message": tx("programm.keineVerbindungChromeWeb")}));
    }
    Resp::json(400, json!({"status": "error", "message": e.0}))
}

/// Installation ueber den Knopf im Store-Fenster -> (ok, Meldung fuer den Knopf)
pub fn install_from_store(eid: &str) -> (bool, String) {
    match install(eid) {
        Ok(x) => {
            crate::dock::apps_changed();
            (true, txf!("programm.installiertAppsLadenKurzNeu", name = x["name"].as_str().unwrap_or(tx("programm.erweiterung"))))
        }
        Err(e) if e.0 == "OFFLINE" => (false, tx("programm.keineVerbindungChromeWeb").into()),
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
        ("POST", ["update", eid]) => api_update(eid, &r.json()),
        ("POST", [eid, "open"]) => {
            // Fenster der Erweiterung (Popup) im Profil der App `app` oeffnen; ist es schon offen, nach vorne holen
            let x = if EXT_ID.is_match(eid) { info(eid) } else { None };
            let Some(x) = x.filter(|x| x["popup"].as_str().is_some_and(|p| !p.is_empty())) else {
                return Resp::json(404, json!({"status": "error", "message": tx("programm.dieseErweiterungHatKein")}));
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
    use super::*;
    use std::io::Write;

    pub fn zip_of(files: &[(&str, &str)]) -> Vec<u8> {
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (n, t) in files {
            z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(t.as_bytes()).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    /// Erweiterung mit `manifest` (ohne manifest_version) und einer Skriptdatei als Dateien
    fn ext_zip(manifest: &str, script: &str) -> Vec<u8> {
        zip_of(&[("manifest.json", &format!("{{\"manifest_version\":3,{manifest}}}")), ("js/a.js", script), ("z.js", script)])
    }

    fn eid(c: char) -> String {
        std::iter::repeat_n(c, 32).collect()
    }

    /// Datei so oeffnen, dass niemand sie loeschen oder ihren Ordner verschieben kann
    fn hold(p: &Path) -> std::fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).share_mode(1).open(p).unwrap()
    }

    #[test]
    fn gesperrte_erweiterung_bleibt_ganz() {
        let id = eid('b');
        let dest = ext_dir().join(&id);
        assert!(unpack(&ext_zip(r#""name":"T","version":"1.0""#, "alt"), b"k", &id).is_ok());
        let f = hold(&dest.join("z.js")); // wird als letzte geloescht;
        assert!(unpack(&ext_zip(r#""name":"T","version":"2.0""#, "neu"), b"k", &id).is_err());
        drop(f);
        let x = info(&id).expect("manifest.json der alten Fassung fehlt");
        assert_eq!((x["version"].as_str(), std::fs::read_to_string(dest.join("js/a.js")).unwrap().as_str()), (Some("1.0"), "alt"));
        // danach klappt es, und neben den Erweiterungen liegt nichts herum (wry gibt jeden Ordner an WebView2)
        assert!(unpack(&ext_zip(r#""name":"T","version":"2.0""#, "neu"), b"k", &id).is_ok());
        assert_eq!(info(&id).unwrap()["version"], "2.0");
        assert!(!stage(&id, "").exists() && !stage(&id, ".alt").exists());
        for e in std::fs::read_dir(ext_dir()).unwrap().flatten() {
            assert!(EXT_ID.is_match(&e.file_name().to_string_lossy()), "{:?}", e.file_name());
        }
    }

    #[test]
    fn abgebrochener_tausch_wird_zurueckgenommen() {
        let id = eid('c');
        assert!(unpack(&ext_zip(r#""name":"T","version":"1.0""#, "alt"), b"k", &id).is_ok());
        std::fs::rename(ext_dir().join(&id), stage(&id, ".alt")).unwrap(); // so sieht es nach einem Absturz mitten im Tausch aus
        assert!(only_copy(&id), "die letzte Kopie darf das Aufraeumen nicht loeschen");
        restore(&id);
        assert!(!only_copy(&id));
        assert_eq!(info(&id).unwrap()["version"], "1.0");
    }

    #[test]
    fn versionen_mit_vier_teilen() {
        assert!(newer("1.0.0.10", "1.0.0.9") && newer("2026.10", "2026.9.9.9") && newer("1.0.0.1", "1"));
        assert!(!newer("1.0", "1.0.0.0") && !newer("1.9", "1.10") && !newer("", "1") && !newer("2.x", "1") && !newer("1.2.3.4.5", "1"));
    }

    #[test]
    fn antwort_des_update_servers() {
        // Aufbau wie von clients2.google.com (response=updatecheck), Adressen gekuerzt
        let (a, b, c, d) = (eid('a'), eid('b'), eid('c'), eid('d'));
        let xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0" server="prod"><daystart elapsed_days="7296" elapsed_seconds="56891"/><app appid="{a}" status="error-unknownApplication"/><app appid="{b}" cohort="1::" cohortname="" status="ok"><updatecheck _esbAllowlist="true" codebase="https://example.com/x.crx" protected="0" size="9422984" status="ok" version="2026.1223.54"/></app><app appid="{c}" cohort="1::" cohortname="" status="ok"><updatecheck _esbAllowlist="true" status="noupdate"/></app><app appid="{d}" status="ok"><updatecheck status="ok" version="1.2.3.4.5"/></app></gupdate>"#
        );
        assert_eq!(parse_updates(&xml), vec![(b, "2026.1223.54".to_string())]);
        assert!(parse_updates("<html>Anmelden</html>").is_empty());
    }

    #[test]
    fn neue_rechte_werden_erkannt() {
        let old = json!({"permissions": ["storage", "https://a.example/*"], "content_scripts": [{"matches": ["https://*.b.example/*"]}]});
        let same = json!({"permissions": ["storage"], "host_permissions": ["https://a.example/*"], "content_scripts": [{"matches": ["https://x.b.example/*", "https://a.example/*"]}]});
        assert!(new_rights(&old, &same).is_empty());
        let more = json!({"permissions": ["storage", "tabs"], "host_permissions": ["https://x.b.example/*"], "content_scripts": [{"matches": ["*://*/*"]}]});
        assert_eq!(new_rights(&old, &more), ["tabs", "https://x.b.example/*", "*://*/*"]);
        // wer schon alles darf, bekommt durch eine einzelne Seite nichts dazu
        let all = json!({"host_permissions": ["<all_urls>"]});
        assert!(new_rights(&all, &json!({"host_permissions": ["https://a.example/*"], "content_scripts": [{"matches": ["*://*/*"]}]})).is_empty());
        assert_eq!(new_rights(&all, &json!({"host_permissions": ["file:///*"]})), ["file:///*"]);
        assert!(!covers("https://*.b.example/*", "https://bb.example/*") && !covers("https://a.example/*", "http://a.example/*"));
    }

    #[test]
    fn weitere_wege_zu_mehr_rechten() {
        let s = |m: &str, x: &[&str]| json!({"matches": [m], "exclude_matches": x});
        let old = json!({"content_scripts": [s("*://*/*", &["https://bank.example/*"])], "externally_connectable": {"matches": ["https://a.example/*"], "ids": []}});
        assert!(new_rights(&old, &old).is_empty());
        let mut new = old.clone();
        new["devtools_page"] = json!("d.html");
        new["content_scripts"][0]["exclude_matches"] = json!([]);
        new["externally_connectable"]["matches"] = json!(["https://a.example/*", "https://b.example/*"]);
        assert_eq!(new_rights(&old, &new), ["https://bank.example/*", "devtools_page", "externally_connectable: https://b.example/*"]);
        // weiter gefasste Ausnahme oder ganz entferntes Skript: nichts kommt dazu
        new = old.clone();
        new["content_scripts"][0]["exclude_matches"] = json!(["https://*.bank.example/*"]);
        assert!(new_rights(&old, &new).is_empty());
        new["content_scripts"] = json!([]);
        assert!(new_rights(&old, &new).is_empty());
    }

    #[test]
    fn update_wird_erst_beim_start_getauscht() {
        let id = eid('d');
        assert!(unpack(&ext_zip(r#""name":"T","version":"1.10""#, "alt"), b"k", &id).is_ok());
        let old = ext_zip(r#""name":"T","version":"1.9""#, "aelter");
        assert!(stage_update(&old, b"k", &id).is_err() && unpack(&old, b"k", &id).is_err(), "nie zurueck");
        assert!(info(&id).unwrap().get("update").is_none());
        assert!(stage_update(&ext_zip(r#""name":"T","version":"1.11""#, "neu"), b"k", &id).is_ok());
        let x = info(&id).unwrap();
        assert_eq!((&x["version"], &x["update"]), (&json!("1.10"), &json!({"version": "1.11", "state": "bereit", "neu": []})));
        assert_eq!(apply_one(&id).as_deref(), Some("1.11"));
        let x = info(&id).unwrap();
        assert!(x["version"] == "1.11" && x.get("update").is_none() && !stage(&id, ".update").exists());
    }

    #[test]
    fn gesperrtes_update_bleibt_fuer_den_naechsten_start() {
        let id = eid('e');
        assert!(unpack(&ext_zip(r#""name":"T","version":"1""#, "alt"), b"k", &id).is_ok());
        assert!(stage_update(&ext_zip(r#""name":"T","version":"2""#, "neu"), b"k", &id).is_ok());
        let f = hold(&ext_dir().join(&id).join("z.js"));
        assert_eq!(apply_one(&id), None);
        drop(f);
        assert_eq!(info(&id).unwrap()["version"], "1");
        assert_eq!(apply_one(&id).as_deref(), Some("2"));
    }

    #[test]
    fn neue_rechte_brauchen_zustimmung() {
        let id = eid('f');
        let post = |b: Value| api_update(&id, b.as_object().unwrap()).status;
        assert!(unpack(&ext_zip(r#""name":"T","version":"1""#, "alt"), b"k", &id).is_ok());
        assert_eq!(post(json!({"ok": true})), 404);
        let v2 = ext_zip(r#""name":"T","version":"2","permissions":["tabs"]"#, "neu");
        assert!(stage_update(&v2, b"k", &id).is_ok());
        assert_eq!(info(&id).unwrap()["update"], json!({"version": "2", "state": "rechte", "neu": ["tabs"]}));
        assert_eq!(apply_one(&id), None);
        assert_eq!((post(json!({})), post(json!({"ok": true, "version": "3"}))), (400, 409));
        assert_eq!(post(json!({"ok": true, "version": "2"})), 200);
        assert_eq!(info(&id).unwrap()["update"]["state"], "bereit");
        // die Zustimmung gilt nur fuer diese Version
        assert!(stage_update(&ext_zip(r#""name":"T","version":"3","permissions":["tabs","history"]"#, "neu"), b"k", &id).is_ok());
        assert_eq!(info(&id).unwrap()["update"]["state"], "rechte");
        assert_eq!(post(json!({"ok": true})), 200);
        assert_eq!(apply_one(&id).as_deref(), Some("3"));
    }

    /// echte Abfrage samt Pruefung, ohne Nutzerdaten: CRX_ID=<oeffentliche Erweiterung> cargo test update_real -- --ignored
    #[test]
    #[ignore]
    fn update_real() {
        let id = std::env::var("CRX_ID").unwrap();
        assert!(unpack(&ext_zip(r#""name":"T","version":"0.1""#, "alt"), b"k", &id).is_ok());
        assert!(check_updates().is_ok());
        let u = info(&id).unwrap()["update"].clone();
        println!("{u}");
        assert_eq!(u["state"], "rechte");
    }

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
