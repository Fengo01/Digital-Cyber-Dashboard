//! Kleine Helfer: Python-artige Wahrheitswerte, Kodierungen, HTTP-Client, Zeit.
use serde_json::{Map, Value};
use std::sync::LazyLock;
use std::time::Duration;

/// bool(x) in Python
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0).unwrap_or(true),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

/// str(x) in Python (fuer Zahlen/Texte; Listen/Objekte als JSON)
pub fn py_str(v: &Value) -> String {
    match v {
        Value::Null => "None".into(),
        Value::Bool(b) => if *b { "True".into() } else { "False".into() },
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        other => other.to_string(),
    }
}

/// str(x or "") in Python
pub fn str_or_empty(v: &Value) -> String {
    if truthy(v) { py_str(v) } else { String::new() }
}

/// Text-Wert eines Feldes oder "" (wie `p.get(k) if isinstance(p.get(k), str) else ""`)
pub fn get_str<'a>(m: &'a Map<String, Value>, k: &str) -> &'a str {
    m.get(k).and_then(Value::as_str).unwrap_or("")
}

pub fn re(p: &str) -> regex::Regex {
    regex::Regex::new(p).expect("Regex")
}

/// re.fullmatch: Muster muss den ganzen Text abdecken
pub fn full(p: &str) -> regex::Regex {
    re(&format!("^(?:{p})$"))
}

/// urllib.parse.quote(s, safe=...)
pub fn quote(s: &str, safe: &str) -> String {
    let mut o = String::new();
    for b in s.bytes() {
        let c = b as char;
        if c.is_ascii_alphanumeric() || "_.-~".contains(c) || safe.contains(c) {
            o.push(c);
        } else {
            o.push_str(&format!("%{b:02X}"));
        }
    }
    o
}

pub fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#x27;")
}

/// secrets.token_urlsafe(n)
pub fn token_urlsafe(n: usize) -> String {
    use base64::Engine;
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).expect("Zufallszahlen von Windows");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

/// round() in Python (bei .5 zur geraden Zahl)
pub fn round_half_even(x: f64) -> f64 {
    x.round_ties_even()
}

/// round(x, n) in Python
pub fn round_to(x: f64, n: i32) -> f64 {
    let k = 10f64.powi(n);
    (x * k).round_ties_even() / k
}

/// JSON-Zahl fuer gerundete Werte (ganze Zahlen ohne ".0", wie Python int/float)
pub fn num(x: f64) -> Value {
    serde_json::Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
}

/// Gemeinsamer HTTP-Client (TLS ueber Windows, Weiterleitungen erlaubt)
pub static HTTP: LazyLock<reqwest::blocking::Client> = LazyLock::new(|| {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .expect("HTTP-Client")
});

/// Antwortet die Adresse ueberhaupt? (irgendeine HTTP-Antwort, auch 4xx = Netz ist da)
pub fn reachable(url: &str) -> bool {
    HTTP.head(url).timeout(Duration::from_secs(6)).send().is_ok()
}

/// Windows-Programm mit vollem Pfad (z. B. "System32\\WindowsPowerShell\\v1.0\\powershell.exe"), damit nie eine
/// gleichnamige Datei aus dem Programmordner oder dem Arbeitsverzeichnis startet
pub fn win_exe(rel: &str) -> std::path::PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    std::path::Path::new(&root).join(rel)
}

/// Adresse im Standardbrowser oeffnen: nur http/https, neu zusammengesetzt und per ShellExecute (keine Befehlszeile –
/// explorer.exe trennt seine Argumente selbst an Kommas, eine Adresse aus einer Web-App koennte so ein zweites Ziel
/// mitbringen)
pub fn open_external(url: &str) {
    let Ok(u) = url::Url::parse(url) else { return };
    if u.scheme() != "https" && u.scheme() != "http" || u.host_str().is_none_or(|h| h.is_empty()) {
        return;
    }
    let s = u.to_string();
    std::thread::spawn(move || crate::system::launch(&s));
}

/// Tage seit 1970 -> (Jahr, Monat, Tag) (H. Hinnant)
pub fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, doy - (153 * mp + 2) / 5 + 1)
}

/// (Jahr, Monat, Tag) -> Tage seit 1970 (Umkehrung)
pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

/// UTC-Zeit wie datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
pub fn utc_iso_micro() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let secs = d.as_secs() as i64;
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let (y, m, day) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{day:02}T{:02}:{:02}:{:02}.{:06}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60,
        d.subsec_micros()
    )
}

/// Reihenfolge erhaltend doppelte entfernen (dict.fromkeys)
pub fn dedupe(v: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for x in v {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

/// Konstante Laufzeit beim Vergleich (secrets.compare_digest)
pub fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}
