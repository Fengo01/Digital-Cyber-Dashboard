//! Netzstatus: Ist das Internet erreichbar? Grundlage fuer „Web-Apps nicht laden, solange offline“,
//! den Hinweis unter dem Wetter und das Neuladen, sobald das Netz zurueck ist.
//! Windows meldet „kein Netz“ sofort (GetNetworkConnectivityHint); meint Windows, es gebe Netz, wird beim Start,
//! nach einem gescheiterten Abruf (`hint`), bei einem Netzwechsel, waehrend offline alle 10 s und sonst alle 60 s
//! mit einem kleinen Abruf nachgeprueft. Scheitert er, entscheidet eine zweite, unabhaengige Adresse ueber HTTPS.
use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering::Relaxed};
use std::time::{Duration, Instant};

/// 0 = noch unbekannt, 1 = online, 2 = offline
static STATE: AtomicU8 = AtomicU8::new(0);
static HINT: AtomicBool = AtomicBool::new(false);
static FORCE: AtomicBool = AtomicBool::new(false);
/// dieselbe Adresse, mit der Windows selbst die Verbindung prueft (liefert nur einen kurzen Text)
const PROBE: &str = "http://www.msftconnecttest.com/connecttest.txt";

const PROBE_TEXT: &str = "Microsoft Connect Test";
/// Gegenprobe (Wetterdienst, den das Dashboard ohnehin nutzt). Ueber HTTPS kann sich die Anmeldeseite eines
/// Gaeste-WLANs nicht dafuer ausgeben: jede Antwort mit gueltigem Zertifikat ist das echte Internet
const PROBE2: &str = "https://api.open-meteo.com/";
const PROBE_TIME: Duration = Duration::from_secs(5);

/// Kommt genau der erwartete Text? (Eine Anmeldeseite antwortet hier auch, aber mit etwas anderem)
fn probe_ok(url: &str) -> bool {
    use std::io::Read;
    let Ok(r) = crate::util::HTTP.get(url).timeout(PROBE_TIME).send() else { return false };
    let mut b = Vec::new();
    r.status().is_success() && r.take(64).read_to_end(&mut b).is_ok() && b.trim_ascii() == PROBE_TEXT.as_bytes()
}

fn check(first: &str, second: &str) -> bool {
    probe_ok(first) || crate::util::HTTP.head(second).timeout(PROBE_TIME).send().is_ok()
}

pub fn offline() -> bool {
    STATE.load(Relaxed) == 2
}

pub fn known() -> bool {
    STATE.load(Relaxed) != 0
}

/// sicher online (nicht nur „noch unbekannt“)
pub fn online() -> bool {
    STATE.load(Relaxed) == 1
}

pub fn json() -> Value {
    match STATE.load(Relaxed) {
        0 => Value::Null,
        1 => true.into(),
        _ => false.into(),
    }
}

/// Ein Abruf ist gescheitert: gleich nachpruefen, ob das Netz weg ist
pub fn hint() {
    HINT.store(true, Relaxed);
}

/// POST /api/net/retry („Erneut versuchen“): sofort pruefen, auf das Ergebnis warten (hoechstens 11 s = beide Proben)
pub fn api_retry() -> crate::server::Resp {
    FORCE.store(true, Relaxed);
    let t = Instant::now();
    while FORCE.load(Relaxed) && t.elapsed() < Duration::from_secs(11) {
        std::thread::sleep(Duration::from_millis(100));
    }
    crate::server::Resp::ok(serde_json::json!({"online": json()}))
}

/// Windows-Einschaetzung: Some(false) = sicher kein Netz, Some(true) = Internet laut Windows, None = unklar
#[allow(non_upper_case_globals)] // Windows-Konstanten heissen so
fn os_says() -> Option<bool> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::NetworkManagement::IpHelper::GetNetworkConnectivityHint;
        use windows::Win32::Networking::WinSock::*;
        let mut h = NL_NETWORK_CONNECTIVITY_HINT::default();
        if GetNetworkConnectivityHint(&mut h).is_err() {
            return None;
        }
        match h.ConnectivityLevel {
            NetworkConnectivityLevelHintNone => Some(false),
            NetworkConnectivityLevelHintInternetAccess | NetworkConnectivityLevelHintConstrainedInternetAccess => Some(true),
            _ => None,
        }
    }
    #[cfg(not(windows))]
    None
}

fn set(on: bool) {
    let new = if on { 1 } else { 2 };
    let old = STATE.swap(new, Relaxed);
    if old == new {
        return;
    }
    if on {
        crate::log_info!("Internet erreichbar");
        if old == 2 {
            crate::weather::refresh_soon();
        }
    } else {
        crate::log_info!("Kein Internet - Web-Apps warten, bis es wieder da ist");
    }
    crate::dock::net_changed(on);
}

pub fn start() {
    // Windows weiss schon: kein Netz -> sofort offline (dann startet keine App erst)
    if os_says() == Some(false) {
        STATE.store(2, Relaxed);
    }
    std::thread::Builder::new()
        .name("net".into())
        .spawn(|| {
            let mut last: Option<Instant> = None;
            let mut os_before = os_says();
            loop {
                let force = FORCE.load(Relaxed);
                let hint = HINT.swap(false, Relaxed);
                let since = |s: u64| last.is_none_or(|t| t.elapsed() > Duration::from_secs(s));
                let os = os_says();
                let changed = os != os_before; // Netzwechsel (Kabel, WLAN, VPN): gleich nachpruefen
                os_before = os;
                if os == Some(false) && !force {
                    set(false);
                } else {
                    let st = STATE.load(Relaxed);
                    // offline bzw. Windows unsicher (z. B. WLAN ohne Internet): alle 10 s; online: alle 60 s ein kleiner Abruf
                    let every = if st == 2 || os.is_none() { 10 } else { 60 };
                    if st == 0 || force || changed || (hint && since(3)) || since(every) {
                        last = Some(Instant::now());
                        set(check(PROBE, PROBE2));
                    }
                }
                FORCE.store(false, Relaxed);
                for _ in 0..10 {
                    std::thread::sleep(Duration::from_millis(100));
                    if FORCE.load(Relaxed) {
                        break;
                    }
                }
            }
        })
        .ok();
}

/// Kleiner Server fuer Tests: n-te Verbindung bekommt die n-te Antwort (danach immer die letzte), "" = ohne Antwort
/// schliessen -> (Adresse, Zahl der Anfragen)
#[cfg(test)]
pub(crate) fn test_server(answers: Vec<String>) -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    use std::io::{BufRead, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    let n = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = n.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { continue };
            let i = count.fetch_add(1, Relaxed);
            let mut lines = std::io::BufReader::new(s.try_clone().unwrap()).lines();
            while lines.next().is_some_and(|l| l.is_ok_and(|l| !l.is_empty())) {}
            let _ = s.write_all(answers[i.min(answers.len() - 1)].as_bytes());
        }
    });
    (url, n)
}

#[cfg(test)]
pub(crate) fn test_answer(status: &str, body: &str) -> String {
    format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zweite_adresse_nur_bei_fehlschlag() {
        let (ok, _) = test_server(vec![test_answer("200 OK", PROBE_TEXT)]);
        let (dead, _) = test_server(vec![String::new()]);
        let (second, asked) = test_server(vec![test_answer("404 Not Found", "{}")]);
        assert!(check(&ok, &second));
        assert_eq!(asked.load(Relaxed), 0);
        assert!(check(&dead, &second), "nur die erste Adresse ist gestoert");
        assert_eq!(asked.load(Relaxed), 1);
        assert!(!check(&dead, &dead));
    }

    #[test]
    fn anmeldeseite_im_gaeste_wlan_ist_kein_internet() {
        // die Anmeldeseite antwortet statt der echten Adresse; bei HTTPS scheitert sie am Zertifikat
        let (portal, _) = test_server(vec![test_answer("200 OK", "<html>Bitte anmelden</html>")]);
        let (dead, _) = test_server(vec![String::new()]);
        assert!(!check(&portal, &dead));
        let (moved, _) = test_server(vec![format!("HTTP/1.1 302 Found\r\nLocation: {portal}/login\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")]);
        assert!(!check(&moved, &dead));
    }
}
