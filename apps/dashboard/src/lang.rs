//! Sprachpakete: alle angezeigten Texte stehen in web/lang/<code>/*.json (ein Ordner je Sprache, eine Datei je Bereich).
//! build.rs prüft die Ordner und legt sie in die .exe; ein neuer Ordner reicht für eine neue Sprache.
//! Schlüssel = "<datei>.<name>". Fehlt ein Text in der gewählten Sprache, gilt der deutsche.
//! Oberfläche: `tx()` aus web/lang.js, index.html: `{{schlüssel}}`. Programm: `tx("…")` und `txf!("…", name = wert)`.
use serde_json::{json, Map, Value};
use std::fmt::Display;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::LazyLock;

struct Pack {
    code: &'static str,
    info: Map<String, Value>,
    texts: Map<String, Value>,
}

// PACKS_JSON: [(code, {"info": {...}, "texts": {...}})], Deutsch zuerst
include!(concat!(env!("OUT_DIR"), "/langs.rs"));

static PACKS: LazyLock<Vec<Pack>> = LazyLock::new(|| {
    let part = |v: &mut Value, k: &str| v[k].as_object_mut().map(std::mem::take).unwrap_or_default();
    PACKS_JSON
        .iter()
        .map(|(code, raw)| {
            let mut v: Value = serde_json::from_str(raw).expect("Sprachpaket");
            Pack { code, info: part(&mut v, "info"), texts: part(&mut v, "texts") }
        })
        .collect()
});
/// Stelle der gewählten Sprache in PACKS; 0 = Deutsch
static CUR: AtomicUsize = AtomicUsize::new(0);

fn cur() -> &'static Pack {
    &PACKS[CUR.load(Ordering::Relaxed)]
}

pub fn code() -> &'static str {
    cur().code
}

/// Gewählte Sprache setzen. false = dieses Paket gibt es nicht (es bleibt bei der bisherigen)
pub fn set(code: &str) -> bool {
    let i = PACKS.iter().position(|p| p.code == code);
    if let Some(i) = i {
        CUR.store(i, Ordering::Relaxed);
    }
    i.is_some()
}

pub fn exists(code: &str) -> bool {
    PACKS.iter().any(|p| p.code == code)
}

/// Text zu einem Schlüssel in der gewählten Sprache
pub fn tx(key: &'static str) -> &'static str {
    find(cur(), key).unwrap_or(key)
}

/// Ist `text` in irgendeiner Sprache der Text zu `key`? Für gespeicherte Vorgabenamen
pub fn any(key: &'static str, text: &str) -> bool {
    PACKS.iter().any(|p| find(p, key) == Some(text))
}

fn find(p: &'static Pack, key: &str) -> Option<&'static str> {
    p.texts.get(key).or_else(|| PACKS[0].texts.get(key)).and_then(Value::as_str)
}

/// Text mit Platzhaltern: txf!("programm.fehler", code = 404) ersetzt {code}
macro_rules! txf {
    ($key:literal $(, $name:ident = $value:expr)+ $(,)?) => {
        $crate::lang::fill($crate::lang::tx($key), &[$((stringify!($name), &$value as &dyn std::fmt::Display)),+])
    };
}

pub fn fill(text: &str, vals: &[(&str, &dyn Display)]) -> String {
    replace(text, "{", "}", |k| vals.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string()))
}

/// index.html: {{schlüssel}} durch die Texte der gewählten Sprache ersetzen
pub fn page(html: &str) -> String {
    let p = cur();
    replace(html, "{{", "}}", |k| find(p, k).map(String::from))
}

/// Ein Durchlauf: eingesetzte Werte werden nicht noch einmal ersetzt, Unbekanntes bleibt stehen
fn replace(s: &str, open: &str, close: &str, get: impl Fn(&str) -> Option<String>) -> String {
    let (mut out, mut rest) = (String::with_capacity(s.len()), s);
    while let Some(a) = rest.find(open) {
        out.push_str(&rest[..a]);
        let inner = &rest[a + open.len()..];
        match inner.find(close).and_then(|b| Some((get(&inner[..b])?, b))) {
            Some((v, b)) => {
                out.push_str(&v);
                rest = &inner[b + close.len()..];
            }
            None => {
                out.push_str(open);
                rest = inner;
            }
        }
    }
    out + rest
}

/// Für die Seite (BOOT.lang): gewählte Sprache, alle verfügbaren und die Texte, Lücken deutsch gefüllt
pub fn boot() -> Value {
    let p = cur();
    let mut texts = PACKS[0].texts.clone();
    texts.extend(p.texts.clone());
    let list: Vec<Value> = PACKS.iter().map(|p| json!({"code": p.code, "name": p.info["name"]})).collect();
    json!({"code": p.code, "locale": p.info["locale"], "list": list, "texts": texts})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platzhalter_werden_einmal_ersetzt() {
        assert_eq!(fill("{a} und {b}, {c}", &[("a", &"{b}"), ("b", &2)]), "{b} und 2, {c}");
        assert_eq!(fill("offen {", &[]), "offen {");
    }

    #[test]
    fn deutsch_ist_die_erste_sprache_und_die_seite_ist_vollstaendig() {
        assert_eq!(PACKS[0].code, "de");
        assert!(exists("en") && !exists("xx"));
        let html = page(include_str!("../../../web/index.html"));
        assert!(!html.contains("{{"), "unbekannter Schlüssel in index.html");
        assert!(html.contains("Einstellungen"));
    }

    #[test]
    fn fehlt_ein_text_gilt_der_deutsche() {
        static LEER: LazyLock<Pack> = LazyLock::new(|| Pack { code: "xx", info: Map::new(), texts: Map::new() });
        assert_eq!(find(&LEER, "programm.keineMusik"), Some("Keine Musik"));
        assert_eq!(find(&LEER, "programm.gibtEsNicht"), None);
    }

    #[test]
    fn vorgabename_wird_in_jeder_sprache_erkannt() {
        assert!(any("programm.aufgaben", "Aufgaben") && any("programm.aufgaben", "Tasks"));
        assert!(!any("programm.aufgaben", "Einkauf"));
    }
}
