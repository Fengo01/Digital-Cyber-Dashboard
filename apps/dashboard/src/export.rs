//! Eigene Daten in offenen Formaten (reine Funktionen, Text rein, Text raus): Termine als iCalendar (RFC 5545),
//! Notizen als Markdown, Aufgaben als CSV für deutsches Excel.
use crate::lang::tx;
use crate::util;
use serde_json::Value;

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}

/// Termine -> iCalendar; `stamp` = Zeitpunkt des Exports (UTC, JJJJMMTTThhmmssZ). Uhrzeiten ohne Zeitzone: es gilt,
/// wie im Dashboard, die Ortszeit.
pub fn ics(events: &[Value], stamp: &str) -> String {
    let mut out = String::new();
    let mut line = |l: String| {
        out += &fold(&l);
        out += "\r\n";
    };
    for l in ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Digital Cyber Dashboard//Termine//DE", "CALSCALE:GREGORIAN"] {
        line(l.into());
    }
    for (i, e) in events.iter().enumerate() {
        let Some(from) = when(s(e, "start")) else { continue };
        let to = when(s(e, "end")).filter(|t| *t >= from);
        let id: String = s(e, "id").chars().filter(|c| c.is_ascii_alphanumeric() || "-_".contains(*c)).collect();
        line("BEGIN:VEVENT".into());
        line(format!("UID:{}@digital-cyber-dashboard", if id.is_empty() { format!("termin-{i}") } else { id }));
        line(format!("DTSTAMP:{stamp}"));
        line(format!("SUMMARY:{}", escape(s(e, "title"))));
        if !s(e, "note").is_empty() {
            line(format!("DESCRIPTION:{}", escape(s(e, "note"))));
        }
        match from {
            (day, None) => {
                line(format!("DTSTART;VALUE=DATE:{}", date(day)));
                line(format!("DTEND;VALUE=DATE:{}", date(to.map_or(day, |t| t.0) + 1))); // Ende ist der Tag danach
            }
            (day, Some(time)) => {
                line(format!("DTSTART:{}T{time:04}00", date(day)));
                if let Some((d, t)) = to.filter(|t| *t > from) {
                    line(format!("DTEND:{}T{:04}00", date(d), t.unwrap_or(0)));
                }
            }
        }
        if let Some(f) = ["daily", "weekly", "monthly", "yearly"].iter().find(|f| **f == s(e, "repeat")) {
            line(format!("RRULE:FREQ={}", f.to_uppercase()));
        }
        if let Some(min) = e["remind"].as_u64() {
            for l in ["BEGIN:VALARM".into(), "ACTION:DISPLAY".into(), format!("DESCRIPTION:{}", escape(s(e, "title"))), format!("TRIGGER:-PT{min}M"), "END:VALARM".into()] {
                line(l);
            }
        }
        line("END:VEVENT".into());
    }
    line("END:VCALENDAR".into());
    out
}

/// "JJJJ-MM-TT" oder "JJJJ-MM-TTThh:mm" -> (Tage seit 1970, hhmm); None = gibt es nicht
fn when(t: &str) -> Option<(i64, Option<u32>)> {
    let (d, time) = t.split_once('T').map_or((t, None), |(d, t)| (d, Some(t)));
    let mut p = d.splitn(3, '-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (p.next()??, p.next()??, p.next()??);
    let n = util::days_from_civil(y, m, day);
    if !(0..=9999).contains(&y) || util::civil_from_days(n) != (y, m, day) {
        return None;
    }
    let Some(time) = time else { return Some((n, None)) };
    let (h, min) = time.split_once(':')?;
    let (h, min): (u32, u32) = (h.parse().ok()?, min.parse().ok()?);
    (h < 24 && min < 60).then_some((n, Some(h * 100 + min)))
}

fn date(day: i64) -> String {
    let (y, m, d) = util::civil_from_days(day);
    format!("{y:04}{m:02}{d:02}")
}

/// Text in iCalendar: \ ; , und Zeilenumbrüche maskieren, andere Steuerzeichen weglassen
fn escape(t: &str) -> String {
    let t = t.replace("\r\n", "\n").replace('\\', "\\\\").replace(';', "\\;").replace(',', "\\,").replace('\n', "\\n");
    t.chars().filter(|c| !c.is_control()).collect()
}

/// Zeile nach höchstens 75 Bytes umbrechen (Folgezeilen beginnen mit einem Leerzeichen), nie mitten in einem Zeichen
fn fold(line: &str) -> String {
    let (mut out, mut len) = (String::with_capacity(line.len()), 0);
    for c in line.chars() {
        if len + c.len_utf8() > 75 {
            out += "\r\n ";
            len = 1;
        }
        out.push(c);
        len += c.len_utf8();
    }
    out
}

/// Notizen -> Markdown, der Text bleibt unverändert
pub fn md(notes: &[Value]) -> String {
    let mut out = format!("# {}\n", tx("programm.notizen"));
    for n in notes {
        let title = s(n, "title").split_whitespace().collect::<Vec<_>>().join(" ");
        out += &format!("\n## {}\n", if title.is_empty() { tx("programm.ohneTitel") } else { &title });
        let changed = n["updated"].as_i64().filter(|t| *t > 0).map(|t| {
            let (y, m, d) = util::civil_from_days(t.div_euclid(86_400_000));
            txf!("programm.geaendertAm", datum = format!("{y:04}-{m:02}-{d:02}"))
        });
        let info: Vec<String> = (n["pinned"] == true).then(|| tx("programm.angeheftet").to_string()).into_iter().chain(changed).collect();
        if !info.is_empty() {
            out += &format!("\n*{}*\n", info.join(", "));
        }
        let text = s(n, "text").trim_end();
        if !text.is_empty() {
            out += &format!("\n{text}\n");
        }
    }
    out
}

/// Aufgabenlisten -> CSV mit Semikolon, BOM und CRLF
pub fn csv(lists: &[Value]) -> String {
    let mut out = format!("\u{feff}{}\r\n", tx("programm.csvKopf"));
    let yes = |v: &Value| if util::truthy(v) { tx("programm.ja") } else { tx("programm.nein") };
    for l in lists {
        for t in l["tasks"].as_array().into_iter().flatten() {
            let day = |k: &str| s(t, k).chars().take(10).collect::<String>();
            let row = [crate::todo::list_name(l), s(t, "title"), yes(&t["done"]), yes(&t["important"]), &day("due"), &day("created"), &day("completed"), s(t, "note")];
            out += &row.map(cell).join(";");
            out += "\r\n";
        }
    }
    out
}

/// Zelle: was Excel als Formel ausführen würde, bekommt ein Hochkomma davor; dann nach CSV-Regeln in Anführungszeichen
fn cell(t: &str) -> String {
    let t = if t.trim_start().starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠']) { format!("'{t}") } else { t.to_string() };
    if t.contains([';', '"', '\n', '\r']) { format!("\"{}\"", t.replace('"', "\"\"")) } else { t }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Zeilenumbrüche zurücknehmen
    fn unfold(t: &str) -> String {
        t.replace("\r\n ", "")
    }

    #[test]
    fn termine() {
        let t = ics(
            &[
                json!({"id": "e1", "title": "Arzt; Müller, \\ 1", "start": "2026-01-02T10:00", "end": "2026-01-02T11:30", "note": "Zeile 1\nZeile 2", "repeat": "weekly", "remind": 15}),
                json!({"id": "e2", "title": "Urlaub", "start": "2026-02-27", "end": "2026-02-28", "allDay": true, "repeat": "none"}),
                json!({"id": "e3", "title": "Tag", "start": "2028-02-28", "end": "", "repeat": "yearly"}),
                json!({"id": "e4", "title": "Ende davor", "start": "2026-01-02T10:00", "end": "2026-01-01T10:00", "repeat": "quatsch"}),
                json!({"id": "e5", "title": "Datum gibt es nicht", "start": "2026-02-30"}),
                json!({"id": "e6\r\nX-BOESE:1", "title": "a\r\nEND:VCALENDAR", "start": "2026-01-02T25:00"}),
                json!({"id": "e7\r\nX-BOESE:1", "title": "a\r\nEND:VCALENDAR", "start": "2026-01-02"}),
            ],
            "20260101T120000Z",
        );
        assert!(!t.replace("\r\n", "").contains(['\r', '\n']), "nur CRLF");
        let u = unfold(&t);
        assert!(u.starts_with("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:") && u.ends_with("END:VCALENDAR\r\n"));
        let has = |l: &str| assert!(u.contains(&format!("\r\n{l}\r\n")), "{l} fehlt:\n{u}");
        has("SUMMARY:Arzt\\; Müller\\, \\\\ 1");
        has("DESCRIPTION:Zeile 1\\nZeile 2");
        has("DTSTART:20260102T100000\r\nDTEND:20260102T113000\r\nRRULE:FREQ=WEEKLY");
        has("BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Arzt\\; Müller\\, \\\\ 1\r\nTRIGGER:-PT15M\r\nEND:VALARM");
        has("DTSTART;VALUE=DATE:20260227\r\nDTEND;VALUE=DATE:20260301"); // Ende ist ausschließend
        has("DTSTART;VALUE=DATE:20280228\r\nDTEND;VALUE=DATE:20280229\r\nRRULE:FREQ=YEARLY");
        has("DTSTAMP:20260101T120000Z");
        assert_eq!(u.matches("BEGIN:VEVENT").count(), 5, "ungültige Daten fehlen");
        assert_eq!((u.matches("DTEND").count(), u.matches("RRULE").count(), u.matches("BEGIN:VALARM").count()), (4, 2, 1));
        assert_eq!((u.matches("\r\nEND:VCALENDAR").count(), u.matches("\r\nX-BOESE").count()), (1, 0));
    }

    #[test]
    fn umbruch_zerreisst_keine_zeichen() {
        for text in ["ä".repeat(200), "😀".repeat(100), "a".repeat(75), "a".repeat(76), format!("a{}", "€".repeat(99)), String::new()] {
            let f = fold(&text);
            assert!(f.split("\r\n").all(|l| l.len() <= 75), "{f}");
            assert_eq!(unfold(&f), text);
        }
        assert!(!fold(&"a".repeat(75)).contains('\n') && fold(&"a".repeat(76)).contains("\r\n a"));
    }

    #[test]
    fn notizen() {
        let t = md(&[
            json!({"title": "Einkauf", "text": "- Milch\n- *Brot*\n", "pinned": true, "updated": 1767355200000i64}),
            json!({"title": "", "text": "nur Text"}),
        ]);
        assert_eq!(t, "# Notizen\n\n## Einkauf\n\n*angeheftet, geändert am 2026-01-02*\n\n- Milch\n- *Brot*\n\n## Ohne Titel\n\nnur Text\n");
        assert_eq!(md(&[]), "# Notizen\n");
    }

    #[test]
    fn aufgaben() {
        let t = csv(&[
            json!({"name": "Privat", "tasks": [
                {"title": "Brot; \"gutes\"", "done": true, "important": false, "due": "2026-01-02", "created": "2026-01-01T08:00:00.000000Z", "completed": "2026-01-02T09:00:00.000000Z", "note": "a\nb"},
                {"title": "=HYPERLINK(\"x\")", "done": false, "important": true},
            ]}),
            json!({"name": "+Liste", "tasks": [{"title": " @SUM(1)"}, {"title": "-3 Grad"}, {"title": "\t=1"}, {"title": "a=b"}, {"title": "＝1"}]}),
            json!({"name": "leer"}),
            json!({"name": "Tasks", "kind": "defaultList", "tasks": [{"title": "Name folgt der Sprache"}]}),
        ]);
        let want = [
            "\u{feff}Liste;Aufgabe;Erledigt;Wichtig;Fällig;Erstellt;Erledigt am;Notiz",
            "Privat;\"Brot; \"\"gutes\"\"\";ja;nein;2026-01-02;2026-01-01;2026-01-02;\"a\nb\"",
            "Privat;\"'=HYPERLINK(\"\"x\"\")\";nein;ja;;;;",
            "'+Liste;' @SUM(1);nein;nein;;;;",
            "'+Liste;'-3 Grad;nein;nein;;;;",
            "'+Liste;'\t=1;nein;nein;;;;",
            "'+Liste;a=b;nein;nein;;;;",
            "'+Liste;'＝1;nein;nein;;;;",
            "Aufgaben;Name folgt der Sprache;nein;nein;;;;",
            "",
        ];
        assert_eq!(t, want.join("\r\n"));
    }
}
