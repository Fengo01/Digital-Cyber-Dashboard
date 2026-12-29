//! Windows-Benachrichtigungen (Toasts) und Erinnerungen an eigene Termine.
//!
//! POST /api/ui/notify {title, text, tag} zeigt einen Toast; ein Klick darauf holt das Dashboard nach vorne. Gleicher `tag`
//! ersetzt die vorige Meldung. Antwort: "ok", "off" (in Windows abgeschaltet), 400 "bad", 429 "limit", 500 "error".
//!
//! Erinnerungen: alle 15 s wird cal_local.json angesehen (`remind` = Minuten vor Beginn, fehlt = keine). War der Rechner
//! aus oder im Ruhezustand, wird bis zu 60 min nachgeholt. Was erledigt ist, steht in reminders.json – jede Erinnerung
//! kommt nur einmal, auch nach einem Neustart.
use crate::lang::tx;
use crate::config;
use crate::server::{status, Req, Resp};
use serde_json::{json, Map, Value};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Kennung des Dashboards fuer Windows (Taskleiste, Benachrichtigungen)
pub const AUMID: &str = "AIO.Cyber.Dashboard";
const MAX_TITLE: usize = 100;
const MAX_TEXT: usize = 300;
/// hoechstens so viele Meldungen der Seite je Zeitraum
const LIMIT: (usize, Duration) = (6, Duration::from_secs(60));

const TICK: Duration = Duration::from_secs(15);
/// so lange wird Verpasstes nachgeholt (Sekunden)
const CATCH_UP: i64 = 3600;
/// mehr auf einmal werden zu einer Meldung zusammengefasst
const MAX_AT_ONCE: usize = 5;
const DAY: i64 = 86400;

// ---------------------------------------------------------------
// TOAST
// ---------------------------------------------------------------
/// Zeichen, die in XML nicht vorkommen duerfen, entfernen und kuerzen
fn clean(s: &str, max: usize) -> String {
    let ok = |c: &char| !(c.is_control() && *c != '\n') && !matches!(c, '\u{fffe}' | '\u{ffff}');
    let s: String = s.replace("\r\n", "\n").trim().chars().filter(ok).collect();
    if s.chars().count() <= max { s } else { s.chars().take(max - 1).chain(['…']).collect() }
}

fn toast_xml(title: &str, text: &str) -> String {
    let line = |s: String| if s.is_empty() { s } else { format!("<text>{}</text>", crate::util::html_escape(&s)) };
    format!(
        "<toast launch=\"dashboard\"><visual><binding template=\"ToastGeneric\">{}{}</binding></visual></toast>",
        line(clean(title, MAX_TITLE)),
        line(clean(text, MAX_TEXT))
    )
}

/// Windows erlaubt fuer die Kennung hoechstens 64 Zeichen
fn clean_tag(t: &str) -> String {
    t.chars().filter(|c| c.is_ascii_alphanumeric() || "_-.".contains(*c)).take(64).collect()
}

#[derive(Debug, PartialEq)]
enum Shown {
    #[cfg_attr(test, allow(dead_code))]
    Yes,
    /// Benachrichtigungen sind in Windows abgeschaltet
    Off,
}

#[cfg(all(windows, not(test)))]
mod toast {
    use super::*;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{NotificationSetting, ToastNotification, ToastNotificationManager};
    use windows_core::HSTRING;

    /// Der Klick kommt nur an, solange es das Objekt noch gibt
    static KEEP: Mutex<VecDeque<ToastNotification>> = Mutex::new(VecDeque::new());

    /// Name und Symbol fuer Windows eintragen – ohne das erscheinen Toasts nur mit passender Startmenue-Verknuepfung.
    /// Einmal pro Start (das Logo kann sich geaendert haben), nie in Testinstanzen.
    fn register() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        if std::env::var_os("AIO_INSTANCE").is_some() {
            return;
        }
        ONCE.call_once(|| {
            let key = format!("Software\\Classes\\AppUserModelId\\{AUMID}");
            let mut ok = set(&key, "DisplayName", config::APP_NAME);
            let icon = config::DATA_DIR.join("notify_icon.png");
            if icon_png().is_some_and(|p| config::write_atomic(&icon, &p).is_ok()) {
                ok &= set(&key, "IconUri", &icon.to_string_lossy());
            }
            if !ok {
                crate::log_warn!("Benachrichtigungen konnten nicht in Windows eingetragen werden");
            }
        });
    }

    fn set(key: &str, name: &str, value: &str) -> bool {
        use windows::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
        let v: Vec<u16> = value.encode_utf16().chain([0]).collect();
        // legt den Schluessel an, falls er fehlt
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &HSTRING::from(key), &HSTRING::from(name), REG_SZ.0, Some(v.as_ptr() as *const _), (v.len() * 2) as u32) }.is_ok()
    }

    fn icon_png() -> Option<Vec<u8>> {
        const N: u32 = 128;
        let mut out = Vec::new();
        let mut e = png::Encoder::new(&mut out, N, N);
        e.set_color(png::ColorType::Rgba);
        e.set_depth(png::BitDepth::Eight);
        e.write_header().ok()?.write_image_data(&crate::pages::logo_rgba(N)?).ok()?;
        Some(out)
    }

    pub fn show(title: &str, text: &str, tag: &str) -> windows_core::Result<Shown> {
        register();
        let doc = XmlDocument::new()?;
        doc.LoadXml(&HSTRING::from(toast_xml(title, text)))?;
        let t = ToastNotification::CreateToastNotification(&doc)?;
        let tag = clean_tag(tag);
        if !tag.is_empty() {
            t.SetTag(&HSTRING::from(tag))?;
        }
        t.Activated(&TypedEventHandler::new(|_, _| {
            crate::dock::to_front();
            Ok(())
        }))?;
        let n = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID))?;
        // vor dem allerersten Toast kennt Windows das Programm noch nicht und antwortet mit einem Fehler
        if n.Setting().is_ok_and(|s| s != NotificationSetting::Enabled) {
            return Ok(Shown::Off);
        }
        n.Show(&t)?;
        let mut k = KEEP.lock().unwrap_or_else(|e| e.into_inner());
        k.push_back(t);
        if k.len() > 20 {
            k.pop_front();
        }
        Ok(Shown::Yes)
    }
}

/// None = Windows hat die Meldung nicht angenommen
fn show(title: &str, text: &str, tag: &str) -> Option<Shown> {
    #[cfg(all(windows, not(test)))]
    return toast::show(title, text, tag).inspect_err(|e| crate::log_warn!("Benachrichtigung nicht gezeigt: {e}")).ok();
    #[allow(unreachable_code)]
    {
        let _ = (toast_xml(title, text), clean_tag(tag)); // Tests zeigen nichts an
        Some(Shown::Off)
    }
}

/// Darf jetzt noch eine Meldung? (gleitender Zeitraum)
fn allow(seen: &mut VecDeque<Instant>, now: Instant) -> bool {
    while seen.front().is_some_and(|t| now.duration_since(*t) >= LIMIT.1) {
        seen.pop_front();
    }
    if seen.len() >= LIMIT.0 {
        return false;
    }
    seen.push_back(now);
    true
}

/// POST /api/ui/notify {title, text, tag}
pub fn api(r: &Req) -> Resp {
    static SEEN: Mutex<VecDeque<Instant>> = Mutex::new(VecDeque::new());
    let b = r.json();
    let get = |k: &str| b.get(k).and_then(Value::as_str).unwrap_or("");
    let (title, text) = (clean(get("title"), MAX_TITLE), clean(get("text"), MAX_TEXT));
    if title.is_empty() && text.is_empty() {
        return status(400, "bad");
    }
    if !allow(&mut SEEN.lock().unwrap_or_else(|e| e.into_inner()), Instant::now()) {
        return status(429, "limit");
    }
    match show(&title, &text, get("tag")) {
        Some(Shown::Yes) => status(200, "ok"),
        Some(Shown::Off) => status(200, "off"),
        None => status(500, "error"),
    }
}

// ---------------------------------------------------------------
// KALENDERRECHNUNG (Ortszeit als Sekunden seit 1970 ohne Zeitzone; H. Hinnant, days_from_civil)
// ---------------------------------------------------------------
fn days(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + (m <= 2) as i64, m, doy - (153 * mp + 2) / 5 + 1)
}

/// "JJJJ-MM-TT" oder "JJJJ-MM-TThh:mm" -> (Tag, Sekunden im Tag, ganztaegig)
fn parse(s: &str) -> Option<(i64, i64, bool)> {
    let (date, time) = s.split_once('T').map_or((s, None), |(d, t)| (d, Some(t)));
    let mut it = date.splitn(3, '-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (it.next()??, it.next()??, it.next()??);
    if !(0..=9999).contains(&y) || !(1..=12).contains(&m) || civil(days(y, m, d)) != (y, m, d) {
        return None;
    }
    let secs = match time {
        None => 0,
        Some(t) => {
            let (h, mi) = t.split_once(':')?;
            let (h, mi) = (h.parse::<i64>().ok()?, mi.parse::<i64>().ok()?);
            if !(0..24).contains(&h) || !(0..60).contains(&mi) {
                return None;
            }
            h * 3600 + mi * 60
        }
    };
    Some((days(y, m, d), secs, time.is_none()))
}

/// Ortszeit -> Unix-Zeit; `off` = Abstand der Ortszeit zu UTC zu einem Zeitpunkt. Wie in JavaScript: doppelte Stunde
/// (Ende der Sommerzeit) = die erste, fehlende Stunde (Beginn) = eine Stunde spaeter.
fn to_unix(local: i64, off: &impl Fn(i64) -> i64) -> i64 {
    let before = local - off(local - DAY);
    let after = local - off(local + DAY);
    if before + off(before) != local && after + off(after) == local { after } else { before }
}

/// Abstand der Ortszeit zu UTC (Zeitzone von Windows samt Sommerzeit des jeweiligen Jahres)
#[cfg(windows)]
fn offset(t: i64) -> i64 {
    use windows::Win32::Foundation::SYSTEMTIME;
    let (y, m, d) = civil(t.div_euclid(DAY));
    let s = t.rem_euclid(DAY);
    let u = SYSTEMTIME { wYear: y as u16, wMonth: m as u16, wDay: d as u16, wHour: (s / 3600) as u16, wMinute: (s / 60 % 60) as u16, wSecond: (s % 60) as u16, ..Default::default() };
    let mut l = SYSTEMTIME::default();
    if unsafe { windows::Win32::System::Time::SystemTimeToTzSpecificLocalTimeEx(None, &u, &mut l) }.is_err() {
        return 0;
    }
    days(l.wYear as i64, l.wMonth as i64, l.wDay as i64) * DAY + l.wHour as i64 * 3600 + l.wMinute as i64 * 60 + l.wSecond as i64 - t
}
#[cfg(not(windows))]
fn offset(_t: i64) -> i64 {
    0
}

// ---------------------------------------------------------------
// ERINNERUNGEN
// ---------------------------------------------------------------
#[derive(Debug, Clone, PartialEq)]
struct Due {
    /// eindeutig je Termin, Wiederholung und Vorlauf
    key: String,
    id: String,
    title: String,
    all_day: bool,
    /// Beginn als Ortszeit und als Unix-Zeit
    local: i64,
    start: i64,
    due: i64,
}

/// Findet der Termin an diesem Tag statt? Tage, die es im Monat nicht gibt (31., 29. Februar), fallen aus – wie im Kalender.
fn on_day(repeat: &str, first: i64, day: i64) -> bool {
    let ((_, m0, d0), (_, m, d)) = (civil(first), civil(day));
    day == first
        || day > first
            && match repeat {
                "daily" => true,
                "weekly" => (day - first) % 7 == 0,
                "monthly" => d == d0,
                "yearly" => (m, d) == (m0, d0),
                _ => false,
            }
}

/// Alle Erinnerungen, die in den letzten 60 min faellig wurden
fn due(events: &[Value], now: i64, off: &impl Fn(i64) -> i64) -> Vec<Due> {
    let mut out = Vec::new();
    for e in events {
        let Some(remind) = e["remind"].as_i64().filter(|r| (0..=10080).contains(r)) else { continue };
        let Some((first, secs, all_day)) = e["start"].as_str().and_then(parse) else { continue };
        let (id, title) = (e["id"].as_str().unwrap_or(""), e["title"].as_str().unwrap_or(""));
        // Tage, an denen ein passender Beginn liegen kann (mit Reserve fuer Zeitzone und Zeitumstellung)
        let hi = now + remind * 60;
        for day in (hi - CATCH_UP - DAY).div_euclid(DAY)..=(hi + DAY).div_euclid(DAY) {
            if !on_day(e["repeat"].as_str().unwrap_or("none"), first, day) {
                continue;
            }
            let local = day * DAY + secs;
            let start = to_unix(local, off);
            let at = start - remind * 60;
            if now - CATCH_UP < at && at <= now {
                out.push(Due { key: format!("{id}|{local}|{remind}"), id: id.into(), title: title.into(), all_day, local, start, due: at });
            }
        }
    }
    out.sort_by_key(|d| d.start);
    out
}

/// Was jetzt zu zeigen ist. `done` = schon erledigt (Schluessel -> faellig um), `last` = voriger Blick (0 = gerade
/// gestartet). Lag der Zeitpunkt da schon zurueck und hat der Termin begonnen, wurde er nachtraeglich eingetragen: still erledigt.
fn pick(all: Vec<Due>, done: &mut Map<String, Value>, last: i64, now: i64) -> Vec<Due> {
    done.retain(|_, t| t.as_i64().is_some_and(|t| t > now - 2 * CATCH_UP));
    let mut out = Vec::new();
    for d in all {
        if done.contains_key(&d.key) {
            continue;
        }
        if d.due > last || d.start > now {
            out.push(d);
        } else {
            done.insert(d.key, json!(d.due));
        }
    }
    out
}

fn wording(d: &Due, now: i64, off: &impl Fn(i64) -> i64) -> String {
    let day = d.local.div_euclid(DAY);
    let when = match day - (now + off(now)).div_euclid(DAY) {
        0 => tx("programm.heute").to_string(),
        1 => tx("programm.morgen").to_string(),
        -1 => tx("programm.gestern").to_string(),
        _ => {
            let (_, m, dd) = civil(day);
            txf!("programm.amTag", tag = format!("{dd:02}"), monat = format!("{m:02}"))
        }
    };
    if d.all_day {
        return txf!("programm.ganztaegig", when = when);
    }
    let s = d.local.rem_euclid(DAY);
    let hm = txf!("programm.uhrzeit", zeit = format!("{:02}:{:02}", s / 3600, s / 60 % 60));
    match (d.start - now + 59).div_euclid(60) {
        1 => txf!("programm.inEinerMinute", hm = hm),
        m @ 2..60 => txf!("programm.minuten", m = m, hm = hm),
        0 => txf!("programm.jetzt", hm = hm),
        m if m < 0 => txf!("programm.tagSeit", when = when, hm = hm),
        _ => txf!("programm.tagUm", when = when, hm = hm),
    }
}

/// Stand der Datei (geaendert am, Groesse; None = gibt es nicht) und ihre Termine
type Cache = (Option<(std::time::SystemTime, u64)>, Vec<Value>);

/// Eigene Termine, nur bei geaenderter Datei neu gelesen; None = gerade nicht lesbar
fn events(cache: &mut Option<Cache>) -> Option<&[Value]> {
    let stamp = std::fs::metadata(config::DATA_DIR.join("cal_local.json")).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
    if cache.as_ref().is_none_or(|c| c.0 != stamp) {
        let _g = crate::side::STORE.lock().unwrap_or_else(|e| e.into_inner());
        *cache = Some((stamp, crate::side::read_items("cal_local.json", "events").ok()?));
    }
    cache.as_ref().map(|c| c.1.as_slice())
}

/// Takt fuer die Erinnerungen
pub fn start() {
    let run = || {
        let file = config::DATA_DIR.join("reminders.json");
        let (mut cache, mut last) = (None, 0);
        let mut done: Option<Map<String, Value>> = None;
        loop {
            std::thread::sleep(TICK);
            if done.is_none() {
                // nicht lesbar: lieber warten als doppelt erinnern
                done = config::read_own(&file, Value::is_object).ok().map(|v| v.and_then(|v| v.as_object().cloned()).unwrap_or_default());
            }
            let (Some(done), Some(ev)) = (done.as_mut(), events(&mut cache)) else { continue };
            let now = config::now() as i64;
            let old = done.clone();
            let mut list = pick(due(ev, now, &offset), done, last, now);
            last = now;
            let rest = if list.len() > MAX_AT_ONCE { list.split_off(MAX_AT_ONCE - 1) } else { vec![] };
            for d in list {
                if show(&d.title, &wording(&d, now, &offset), &format!("cal-{}", d.id)).is_some() {
                    done.insert(d.key, json!(d.due));
                }
            }
            if !rest.is_empty() && show(&txf!("programm.weitereTermine", n = rest.len()), tx("programm.kalenderNachsehen"), "cal-rest").is_some() {
                done.extend(rest.into_iter().map(|d| (d.key, json!(d.due))));
            }
            if *done != old && config::write_atomic(&file, Value::Object(done.clone()).to_string().as_bytes()).is_err() {
                crate::log_warn!("reminders.json nicht gespeichert");
            }
        }
    };
    std::thread::Builder::new().name("remind".into()).spawn(run).ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Mitteleuropa 2027/2028: Sommerzeit vom letzten Sonntag im Maerz bis zum letzten im Oktober, je 01:00 UTC
    fn cet(t: i64) -> i64 {
        let y = civil(t.div_euclid(DAY)).0;
        let last_sun = |m: i64| {
            let d = days(y, m, 31);
            (d - (d + 4).rem_euclid(7)) * DAY + 3600
        };
        if (last_sun(3)..last_sun(10)).contains(&t) { 7200 } else { 3600 }
    }
    /// Ortszeit -> Unix mit festem Abstand in Stunden
    fn at(s: &str, h: i64) -> i64 {
        let (d, s, _) = parse(s).unwrap();
        d * DAY + s - h * 3600
    }
    fn ev(start: &str, repeat: &str, remind: i64) -> Value {
        json!({"id": "e1", "title": "T", "start": start, "repeat": repeat, "remind": remind})
    }
    /// faellig genau um `now`, eine Sekunde vorher noch nicht?
    fn fires(e: &Value, now: i64) -> bool {
        let f = |n| due(std::slice::from_ref(e), n, &cet).iter().any(|d| d.due == now);
        assert!(!f(now - 1), "zu frueh");
        f(now)
    }

    #[test]
    fn text_wird_maskiert_und_begrenzt() {
        let x = toast_xml("<b>&\"'\u{0}\u{1b}\u{ffff}", &"ä".repeat(1000));
        assert!(x.contains("<text>&lt;b&gt;&amp;&quot;&#x27;</text>"), "{x}");
        assert!(x.contains(&format!("<text>{}…</text>", "ä".repeat(MAX_TEXT - 1))));
        assert_eq!(clean(" a\r\nb\u{7} ", 10), "a\nb");
        // Windows selbst liest es und bekommt den Text unveraendert zurueck (zeigt nichts an)
        let d = windows::Data::Xml::Dom::XmlDocument::new().unwrap();
        d.LoadXml(&windows_core::HSTRING::from(toast_xml("]]> </text><x a='1'>", "&amp; 😀"))).unwrap();
        assert_eq!(d.InnerText().unwrap().to_string(), "]]> </text><x a='1'>&amp; 😀");
        assert_eq!(clean_tag("a b/ä<c>-1"), "abc-1");
        assert_eq!(clean_tag(&"x".repeat(99)).len(), 64);
    }

    #[test]
    fn meldungen_der_seite_sind_begrenzt() {
        let (mut q, t) = (VecDeque::new(), Instant::now());
        assert!((0..LIMIT.0).all(|_| allow(&mut q, t)));
        assert!(!allow(&mut q, t + Duration::from_secs(59)));
        assert!(allow(&mut q, t + Duration::from_secs(60)));
        let post = |b: &str| api(&Req { method: "POST".into(), path: String::new(), query: Default::default(), host: String::new(), body: b.as_bytes().to_vec() }).status;
        assert_eq!((post("{}"), post(r#"{"title":" \n "}"#), post(r#"{"title":"T"}"#)), (400, 400, 200));
    }

    #[test]
    fn einfacher_termin() {
        let e = ev("2027-01-15T14:30", "none", 10);
        assert!(fires(&e, at("2027-01-15T14:20", 1)));
        assert_eq!(due(std::slice::from_ref(&e), at("2027-01-15T15:19", 1), &cet).len(), 1, "bis 60 min nachholen");
        assert!(due(std::slice::from_ref(&e), at("2027-01-15T15:20", 1), &cet).is_empty());
        assert!(due(&[json!({"id": "x", "start": "2027-01-15T14:30"}), ev("2027-01-15T14:30", "none", -1), ev("2027-02-31", "none", 0), ev("kaputt", "daily", 0)], at("2027-01-15T14:30", 1), &cet).is_empty());
        assert!(fires(&ev("2027-01-15T14:30", "none", 10080), at("2027-01-08T14:30", 1)), "eine Woche vorher");
    }

    #[test]
    fn wiederholungen() {
        assert!(fires(&ev("2027-01-15T00:05", "daily", 10), at("2027-01-19T23:55", 1)), "Vorlauf ueber Mitternacht");
        assert!(!fires(&ev("2027-01-15T10:00", "daily", 0), at("2027-01-14T10:00", 1)), "vor dem ersten Mal");
        assert!(fires(&ev("2027-01-15T10:00", "weekly", 0), at("2027-02-05T10:00", 1)));
        assert!(!fires(&ev("2027-01-15T10:00", "weekly", 0), at("2027-02-06T10:00", 1)));
        // Monatsende: am 31. nur in Monaten mit 31 Tagen
        let m = ev("2027-01-31T10:00", "monthly", 0);
        assert!(!fires(&m, at("2027-02-28T10:00", 1)) && !fires(&m, at("2027-03-01T10:00", 1)) && !fires(&m, at("2027-04-30T10:00", 2)));
        assert!(fires(&m, at("2027-03-31T10:00", 2)));
        // 29. Februar: nur in Schaltjahren
        let y = ev("2024-02-29T10:00", "yearly", 1440);
        assert!(!fires(&y, at("2027-02-27T10:00", 1)) && !fires(&y, at("2027-02-28T10:00", 1)));
        assert!(fires(&y, at("2028-02-28T10:00", 1)));
    }

    #[test]
    fn zeitumstellung() {
        // 28.03.2027: 02:00 -> 03:00. Taeglich 10 Uhr bleibt 10 Uhr Ortszeit
        let d = ev("2027-03-20T10:00", "daily", 0);
        assert!(fires(&d, at("2027-03-27T10:00", 1)) && fires(&d, at("2027-03-28T10:00", 2)));
        // 24 h vorher sind 24 Stunden, nicht "gleiche Uhrzeit am Vortag"
        assert!(fires(&ev("2027-03-28T10:00", "none", 1440), at("2027-03-27T09:00", 1)));
        // die Stunde gibt es nicht: eine Stunde spaeter, genau einmal
        assert!(fires(&ev("2027-03-28T02:30", "none", 0), at("2027-03-28T03:30", 2)));
        // 31.10.2027: 02:30 gibt es zweimal, erinnert wird beim ersten Mal
        let o = ev("2027-10-31T02:30", "none", 0);
        assert!(fires(&o, at("2027-10-31T02:30", 2)) && !fires(&o, at("2027-10-31T02:30", 1)));
        assert!(fires(&ev("2027-10-01T10:00", "daily", 0), at("2027-10-31T10:00", 1)));
    }

    #[test]
    fn ganztaegig_zaehlt_ab_mitternacht() {
        let e = ev("2027-07-10", "yearly", 360);
        let now = at("2028-07-09T18:00", 2);
        assert!(fires(&e, now));
        let d = &due(&[e], now, &cet)[0];
        assert!(d.all_day);
        assert_eq!(wording(d, now, &cet), "Morgen, ganztägig");
    }

    #[test]
    fn jede_erinnerung_nur_einmal() {
        let (t, e) = (at("2027-01-15T14:20", 1), [ev("2027-01-15T14:30", "daily", 10)]);
        let mut done = Map::new();
        let p = pick(due(&e, t + 5, &cet), &mut done, t - 10, t + 5);
        assert_eq!(p.len(), 1);
        done.insert(p[0].key.clone(), json!(p[0].due));
        assert!(pick(due(&e, t + 20, &cet), &mut done, t + 5, t + 20).is_empty());
        // Neustart: der Merker kommt aus der Datei
        let mut again = serde_json::from_str(&Value::Object(done.clone()).to_string()).unwrap();
        assert!(pick(due(&e, t + 60, &cet), &mut again, 0, t + 60).is_empty());
        // am naechsten Tag wieder, der alte Merker faellt weg
        assert_eq!(pick(due(&e, t + DAY, &cet), &mut again, t + DAY - 15, t + DAY).len(), 1);
        assert!(again.is_empty());
    }

    #[test]
    fn nachgeholt_aber_nichts_rueckwirkend() {
        let (t, e) = (at("2027-01-15T14:20", 1), [ev("2027-01-15T14:30", "none", 10)]);
        // Rechner schlief: letzter Blick lange vor der Faelligkeit
        assert_eq!(pick(due(&e, t + 1800, &cet), &mut Map::new(), t - 9000, t + 1800).len(), 1);
        // um 14:50 fuer 14:30 eingetragen: keine Meldung, auch nicht nach einem Neustart
        let mut done = Map::new();
        assert!(pick(due(&e, t + 1800, &cet), &mut done, t + 1785, t + 1800).is_empty());
        assert!(pick(due(&e, t + 1900, &cet), &mut done, 0, t + 1900).is_empty());
        // um 14:25 eingetragen, beginnt noch: sofort melden
        assert_eq!(pick(due(&e, t + 300, &cet), &mut Map::new(), t + 285, t + 300).len(), 1);
    }

    #[test]
    fn wortlaut() {
        let e = [ev("2027-01-15T14:30", "none", 10080)];
        let s = at("2027-01-15T14:30", 1);
        let d = &due(&e, s - 10080 * 60, &cet)[0];
        let w = |n: i64| wording(d, s + n, &cet);
        assert_eq!([w(-600), w(-595), w(-60), w(0), w(-7200), w(-DAY), w(-7 * DAY), w(1200)],
                   ["In 10 Minuten, 14:30 Uhr", "In 10 Minuten, 14:30 Uhr", "In 1 Minute, 14:30 Uhr", "Jetzt, 14:30 Uhr", "Heute um 14:30 Uhr", "Morgen um 14:30 Uhr", "Am 15.01. um 14:30 Uhr", "Heute seit 14:30 Uhr"]);
    }

    #[test]
    fn ortszeit_von_windows() {
        // jede Zeitzone: volle Viertelstunden, hoechstens 14 h, und hin und zurueck dasselbe
        for t in [1_800_000_000, 1_815_000_000] {
            let o = offset(t);
            assert!(o % 900 == 0 && o.abs() <= 14 * 3600, "{o}");
            assert_eq!(to_unix(t + o, &offset), t);
        }
        for d in [-1, 0, 59, 60, 11016, 20000, 21243] {
            let (y, m, dd) = civil(d);
            assert_eq!(days(y, m, dd), d);
        }
    }
}
