//! Netzstatus: Ist das Internet erreichbar? Grundlage fuer „Web-Apps nicht laden, solange offline“,
//! den Hinweis unter dem Wetter und das Neuladen, sobald das Netz zurueck ist.
//! Windows meldet „kein Netz“ sofort (GetNetworkConnectivityHint); meint Windows, es gebe Netz, wird beim Start,
//! nach einem gescheiterten Abruf (`hint`), bei einem Netzwechsel, waehrend offline alle 10 s und sonst alle 60 s
//! mit einem kleinen Abruf nachgeprueft.
use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering::Relaxed};
use std::time::{Duration, Instant};

/// 0 = noch unbekannt, 1 = online, 2 = offline
static STATE: AtomicU8 = AtomicU8::new(0);
static HINT: AtomicBool = AtomicBool::new(false);
static FORCE: AtomicBool = AtomicBool::new(false);
/// dieselbe Adresse, mit der Windows selbst die Verbindung prueft (liefert nur einen kurzen Text)
const PROBE: &str = "http://www.msftconnecttest.com/connecttest.txt";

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

/// POST /api/net/retry („Erneut versuchen“): sofort pruefen, auf das Ergebnis warten (hoechstens 8 s)
pub fn api_retry() -> crate::server::Resp {
    FORCE.store(true, Relaxed);
    let t = Instant::now();
    while FORCE.load(Relaxed) && t.elapsed() < Duration::from_secs(8) {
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
                        set(crate::util::reachable(PROBE));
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
