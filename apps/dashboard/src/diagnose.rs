//! Diagnosepaket zum Weitergeben (GET /api/system/diagnose, Text): Versionen, Hardware, System-Einstellungen, Zahl der
//! Apps, Dateigrößen und das Ende des Protokolls. Aufgenommen wird nur, was hier ausdrücklich steht; das Protokoll geht
//! Zeile für Zeile durch `redact`.
use crate::{config, settings, system, util};
use serde_json::Value;
use std::sync::LazyLock;

const LOG_LINES: usize = 200;
const HIDDEN: &str = "‹…›";

/// Eine Protokollzeile schwärzen: Adressen bis auf den Rechnernamen, E-Mail-Adressen, Benutzer- und Netzwerkpfade,
/// Schlüssel und lange Kennungen, dazu die übergebenen Namen (Benutzer, Rechner, Profile, Gruppen, eigene Apps)
pub fn redact(line: &str, names: &[String]) -> String {
    let s = URL.replace_all(line, |c: &regex::Captures| {
        let host = url::Url::parse(&c[0]).ok().filter(|u| matches!(u.scheme(), "http" | "https")).and_then(|u| u.host_str().map(String::from));
        format!("{}://{}…", &c[1], host.map(|h| h + "/").unwrap_or_default())
    });
    let s = BARE_URL.replace_all(&s, "${1}${2}/…");
    let s = MAIL.replace_all(&s, "‹E-Mail›");
    let s = user_paths(&s);
    let s = PROFILE.replace_all(&s, "web\\…"); // auch Profile, die nicht mehr in der Liste stehen
    let s = UNC.replace_all(&s, "${1}‹Netzwerkpfad›");
    let s = SECRET.replace_all(&s, format!("$1={HIDDEN}"));
    let mut s = TOKEN.replace_all(&s, |c: &regex::Captures| {
        let t = &c[0];
        if t.len() >= 40 || t.bytes().any(|b| b.is_ascii_digit()) { HIDDEN.to_string() } else { t.to_string() }
    }).into_owned();
    let mut names: Vec<&str> = names.iter().map(|n| n.trim()).filter(|n| !n.is_empty()).collect();
    names.sort_by_key(|n| std::cmp::Reverse(n.len())); // „Anna Beispiel“ vor „Anna“
    for n in names {
        // kurze Namen nur als ganzes Wort, sonst blieben von „Alarm“ bei „Al“ nur Reste
        let e = regex::escape(n);
        let p = if n.chars().count() < 4 { format!(r"(?i)\b{e}\b") } else { format!("(?i){e}") };
        if let Ok(x) = regex::Regex::new(&p) {
            s = x.replace_all(&s, HIDDEN).into_owned();
        }
    }
    s
}

/// Benutzerpfade schwärzen. Die Zeile wird vor jedem Laufwerk geteilt: `USER_PATH` reicht wegen der Leerzeichen in
/// Ordnernamen bis zum nächsten Doppelpunkt und nähme sonst den Buchstaben eines zweiten Pfads mit, der dann stehen bliebe.
fn user_paths(s: &str) -> String {
    let mut cuts = vec![0];
    cuts.extend(DRIVE.find_iter(s).map(|m| m.start()));
    cuts.push(s.len());
    let hide = |c: &regex::Captures| {
        let rest = c.get(1).map_or("", |m| m.as_str());
        let keep = rest.trim_start_matches(['\\', '/']).to_lowercase().starts_with("appdata");
        format!("%USERPROFILE%{}", if keep || rest.is_empty() { rest } else { "\\…" })
    };
    cuts.windows(2).map(|w| USER_PATH.replace_all(&s[w[0]..w[1]], hide).into_owned()).collect()
}

static URL: LazyLock<regex::Regex> = LazyLock::new(|| util::re(r#"(?i)\b([a-z][a-z0-9+.-]*)://[^\s"'<>„“”‚‘’]*"#));
/// Adresse ohne „https://“, aber mit Pfad
static BARE_URL: LazyLock<regex::Regex> = LazyLock::new(|| util::re(r#"(?i)(^|[\s"'(=])((?:[a-z0-9-]+\.)+[a-z]{2,})/[^\s"'<>„“”‚‘’]+"#));
static MAIL: LazyLock<regex::Regex> = LazyLock::new(|| util::re(r"(?i)[\p{L}0-9._+-]+(?:@|%40)[\p{L}0-9-]+(?:\.[\p{L}0-9-]+)+"));
/// Anfang eines Pfads mit Laufwerk
static DRIVE: LazyLock<regex::Regex> = LazyLock::new(|| util::re(r"(?i)\b[a-z]:[\\/]"));
static USER_PATH: LazyLock<regex::Regex> = LazyLock::new(|| util::re(r#"(?i)[a-z]:[\\/]+users[\\/]+[^\\/:*?"<>|\r\n]+((?:[\\/]+[^\\/:*?"<>|\r\n]*)*)"#));
/// Ordner eines Anmelde-Profils (heißt wie das Profil)
static PROFILE: LazyLock<regex::Regex> = LazyLock::new(|| util::re(r"(?i)\bweb\\[A-Za-z0-9_-]+"));
static UNC: LazyLock<regex::Regex> = LazyLock::new(|| util::re(r#"(^|[\s"'(=])\\\\[^\s\\"]+\\[^\s"]*"#));
static SECRET: LazyLock<regex::Regex> = LazyLock::new(|| util::re(r"(?i)\b(bearer|token|secret|passwor[dt]|passwd|api.?key)\b\s*[=:]?\s*[^\s‹=:]\S*"));
static TOKEN: LazyLock<regex::Regex> = LazyLock::new(|| util::re("[A-Za-z0-9_+/=%~-]{24,}"));

fn log_tail(log: &str, names: &[String]) -> String {
    let all: Vec<&str> = log.lines().collect();
    all[all.len().saturating_sub(LOG_LINES)..].iter().map(|l| redact(l, names) + "\n").collect()
}

/// Was im Protokoll sonst noch auf die Person schließen ließe: selbst vergebene Namen, Ort, Benutzer, Rechner
fn own_names() -> Vec<String> {
    let mut v: Vec<String> = ["USERNAME", "COMPUTERNAME", "USERDOMAIN"].iter().filter_map(|k| std::env::var(k).ok()).collect();
    if let Some(home) = std::env::var_os("USERPROFILE") {
        v.extend(std::path::Path::new(&home).file_name().map(|n| n.to_string_lossy().to_string()));
    }
    let (apps, groups) = settings::app_config();
    let text = |x: &Value| x.as_str().unwrap_or_default().to_string();
    v.extend(groups.iter().map(|g| text(&g["name"])));
    v.extend(apps.iter().filter(|a| !config::BUILTIN_APPS.iter().any(|b| a["name"] == b.1)).map(|a| text(&a["name"])));
    v.extend(settings::profile_list().iter().flat_map(|p| [text(&p["name"]), text(&p["dir"])]));
    v.push(text(&crate::side::look()["weather"]["city"]));
    v
}

fn windows_version() -> String {
    #[cfg(windows)]
    {
        let r = |n: &str| crate::stats::win::reg_str(true, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", n).unwrap_or_default();
        let build = r("CurrentBuildNumber");
        // der Name in der Registry heißt auch unter Windows 11 noch „Windows 10“
        let name = if build.parse::<u32>().is_ok_and(|b| b >= 22000) { "Windows 11" } else { "Windows 10" };
        return format!("{name} {} (Build {build}.{})", r("DisplayVersion"), r("UBR"));
    }
    #[allow(unreachable_code)]
    String::new()
}

pub fn report() -> String {
    use std::fmt::Write;
    let mut o = String::new();
    let mut line = |s: String| {
        let _ = writeln!(o, "{s}");
    };
    line(format!("{} {} – Diagnose vom {}", config::APP_NAME, crate::update::VERSION, &config::now_str()[..19]));
    line("Namen, Adressen und Pfade im Protokoll sind geschwärzt. Bitte vor dem Weitergeben trotzdem durchsehen.".into());
    line("\n== Versionen ==".into());
    line(format!("Windows: {}", windows_version()));
    line(format!("WebView2: {}", tauri::webview_version().unwrap_or_else(|_| "nicht gefunden".into())));
    line("\n== Hardware ==".into());
    line(format!("Prozessor: {}", *crate::hw::CPU));
    line(format!("Arbeitsspeicher: {}", crate::hw::RAM.as_deref().unwrap_or("unbekannt")));
    for g in crate::hw::GPUS.iter() {
        line(format!("Grafik: {} ({} MB)", g.name, g.vram / 1_048_576));
    }
    line("\n== Einstellungen (System) ==".into());
    for (k, v) in system::prefs().as_object().into_iter().flatten() {
        line(format!("{k}: {v}"));
    }
    line("\n== Apps ==".into());
    let (apps, groups) = settings::app_config();
    for m in ["web", "desktop", "desktopw", "app", "appw", "widgets"] {
        line(format!("{m}: {}", apps.iter().filter(|a| a["mode"] == m).count()));
    }
    line(format!("davon ausgeblendet: {}, Gruppen: {}", apps.iter().filter(|a| a["hidden"] == true).count(), groups.len()));
    line("\n== Dateien ==".into());
    for f in system::DATA_FILES {
        if let Ok(m) = std::fs::metadata(config::DATA_DIR.join(f)) {
            line(format!("{f}: {} Byte", m.len()));
        }
    }
    let b = crate::backup::list(&config::DATA_DIR);
    line(format!("Sicherungen: {} ({} Byte)", b.len(), b.iter().map(|i| i.size).sum::<u64>()));
    line(format!("\n== Protokoll (letzte {LOG_LINES} Zeilen) =="));
    let read = |f: &str| std::fs::read(config::DATA_DIR.join(f)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    o + &log_tail(&(read("dashboard.log.1") + &read("dashboard.log")), &own_names())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(s: &str) -> String {
        redact(s, &["Erika Muster".into(), "Erika".into(), "PC-ERIKA".into(), "Verein".into(), "Al".into()])
    }

    #[test]
    fn schwaerzt_persoenliches() {
        for (from, to) in [
            ("GET https://user:pw@example.com:8443/a/b?token=abc#x fehlt", "GET https://example.com/… fehlt"),
            ("error for url (http://127.0.0.1:5003/)", "error for url (http://127.0.0.1/…"),
            ("Start mit geheim://konto/123 und www.example.org/privat?x=1", "Start mit geheim://… und www.example.org/…"),
            ("webcal://example.com/kal.ics", "webcal://…"),
            ("Konto erika.m+x@mail.example.com, erika%40example.com", "Konto ‹E-Mail›, ‹E-Mail›"),
            (r"C:\Users\Erika Muster\AppData\Local\AIODashboard\settings.json ist nicht lesbar", r"%USERPROFILE%\AppData\Local\AIODashboard\settings.json ist nicht lesbar"),
            (r#"Datei "c:/Users/erika/Documents/Geheim Projekt/a.txt" fehlt"#, r#"Datei "%USERPROFILE%\…" fehlt"#),
            (r#""C:\\Users\\Erika Muster\\Desktop\\x.lnk""#, r#""%USERPROFILE%\…""#),
            // zweiter Pfad in derselben Zeile, Benutzerordner in Kurzform (steht nicht in den Namen)
            (r"C:\Users\XY1234~1\AppData\Local\a.json ist beschaedigt - Kopie in C:\Users\XY1234~1\AppData\Local\a.bak", r"%USERPROFILE%\AppData\Local\a.json ist beschaedigt - Kopie in %USERPROFILE%\AppData\Local\a.bak"),
            (r"C:\Users\XY1234~1\Desktop\a.txt nach D:/Users/XY1234~1/Privat/a.txt", r"%USERPROFILE%\…%USERPROFILE%\…"),
            (r"Ziel \\server\freigabe\Ordner weg", r"Ziel ‹Netzwerkpfad› weg"),
            ("erika auf pc-erika im VEREIN", "‹…› auf ‹…› im ‹…›"),
            (r"unvollstaendig, noch da: logo.svg, web\Schule, web\Arbeit_2", r"unvollstaendig, noch da: logo.svg, web\…, web\…"),
            ("Al Alarm egal", "‹…› Alarm egal"),
            ("Bearer: abc123 Passwort=kurz! token: x", "Bearer=‹…› Passwort=‹…› token=‹…›"),
            ("id AQMkADAwATM3ZmYAZS1kNGUzLTI4 Ende", "id ‹…› Ende"),
            ("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0", "‹…›.‹…›"),
        ] {
            assert_eq!(r(from), to, "{from}");
        }
    }

    #[test]
    fn laesst_nuetzliches_stehen() {
        for s in [
            "2026-01-02 08:00:00,123 WARNING App c12ab34cd konnte nicht geladen werden: 0x80070005",
            r"2026-01-02 08:00:00,123 ERROR Absturz bei dashboard\src\dock.rs:12:5 (Thread http-req): index out of bounds",
            "Installierte Apps nicht lesbar: Zugriff verweigert (os error 5)",
            "Intel-Grafik, aber keine ControlLib.dll gefunden – Werte über Windows-Zähler",
        ] {
            assert_eq!(r(s), s);
        }
    }

    #[test]
    fn schwaerzen_zweimal_aendert_nichts_mehr() {
        let a = r(r"C:\Users\Erika Muster\x https://example.com/a erika@example.com");
        assert_eq!(r(&a), a);
    }

    #[test]
    fn bericht_nennt_keine_eigenen_pfade() {
        let t = report();
        for want in ["Windows 1", "== Hardware", "updCheck: ", "web: ", "== Protokoll"] {
            assert!(t.contains(want), "{want} fehlt:\n{t}");
        }
        assert!(!t.contains(&config::DATA_DIR.display().to_string()));
    }

    #[test]
    fn letzte_zeilen() {
        let t: String = (0..500).map(|i| format!("Zeile {i} Erika\n")).collect();
        let l = log_tail(&t, &["Erika".into()]);
        assert_eq!((l.lines().count(), l.lines().next(), l.lines().last()), (200, Some("Zeile 300 ‹…›"), Some("Zeile 499 ‹…›")));
    }
}
