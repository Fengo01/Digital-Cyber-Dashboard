//! Spotify/Windows-Medien (GSMTC), Cover und Lyrics (LRCLIB).
use crate::lang::tx;
use crate::server::{status, Req, Resp};
use crate::util::{re, HTTP};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

#[derive(Clone)]
pub struct State {
    title: String,
    artist: String,
    /// zweite Zeile der Anzeige: Künstler, sonst was der Player stattdessen meldet
    line: String,
    has_session: bool,
    playing: bool,
    pos: f64,
    pos_ts: f64,
    dur: f64,
    hold_until: f64,
    track_id: u64,
    cover: Vec<u8>,
    cover_mime: &'static str,
    cover_version: u64,
    lyrics: Vec<Value>,
    lyrics_synced: bool,
    lyrics_version: u64,
    lyrics_status: &'static str,
}

static STATE: Mutex<State> = Mutex::new(State {
    title: String::new(),
    artist: String::new(),
    line: String::new(),
    has_session: false,
    playing: false,
    pos: 0.0,
    pos_ts: 0.0,
    dur: 0.0,
    hold_until: 0.0,
    track_id: 0,
    cover: Vec::new(),
    cover_mime: "image/jpeg",
    cover_version: 0,
    lyrics: Vec::new(),
    lyrics_synced: true,
    lyrics_version: 0,
    lyrics_status: "idle",
});

fn st() -> std::sync::MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Ist die Windows-Mediensteuerung (GSMTC) verfuegbar?
static AVAILABLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(cfg!(windows));

// ---------------------------------------------------------------
// LYRICS
// ---------------------------------------------------------------
static TAG_RE: LazyLock<regex::Regex> = LazyLock::new(|| re(r"\[(\d+):(\d+(?:[.:]\d+)?)\]"));
static HTML_TAG: LazyLock<regex::Regex> = LazyLock::new(|| re(r"<[^>]*>"));
static TITLE_NOISE: LazyLock<regex::Regex> = LazyLock::new(|| {
    re(r"(?i)\s*[\(\[][^)\]]*\b(feat\.?|ft\.?|with|remaster(ed)?|live|version|edit|mix|mono|stereo)\b[^)\]]*[\)\]]|\s+-\s+(\d{4}\s+)?(remaster(ed)?|live|single version|radio edit|mono|stereo|mix)\b.*$")
});

fn lines_of(t: &str) -> impl Iterator<Item = &str> {
    t.split(['\n', '\r'])
}

pub fn parse_lrc_lines(lrc: &str) -> Vec<Value> {
    let mut out: Vec<(f64, String)> = Vec::new();
    for line in lines_of(lrc) {
        let tags: Vec<(String, String)> = TAG_RE.captures_iter(line).map(|c| (c[1].to_string(), c[2].to_string())).collect();
        if tags.is_empty() {
            continue;
        }
        let text = HTML_TAG.replace_all(&TAG_RE.replace_all(line, ""), "").trim().to_string();
        if text.is_empty() {
            continue;
        }
        for (m, s) in tags {
            let t = m.parse::<f64>().unwrap_or(0.0) * 60.0 + s.replace(':', ".").parse::<f64>().unwrap_or(0.0);
            out.push((t, text.clone()));
        }
    }
    out.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    out.into_iter().map(|(t, x)| json!({"time": t, "text": x})).collect()
}

pub fn parse_plain_lines(text: &str) -> Vec<Value> {
    lines_of(text).map(str::trim).filter(|t| !t.is_empty()).map(|t| json!({"time": null, "text": t})).collect()
}

pub fn clean_title(title: &str) -> String {
    let c = TITLE_NOISE.replace_all(title, "").trim().to_string();
    if c.is_empty() { title.to_string() } else { c }
}

const LRCLIB: &str = "https://lrclib.net";
/// Pausen vor den Wiederholungen nach einem Netzfehler
const LYRIC_RETRY: [Duration; 3] = [Duration::from_secs(5), Duration::from_secs(15), Duration::from_secs(60)];

/// (synchronisiert, unsynchronisiert)
type Found = (Option<String>, Option<String>);

/// LRCLIB: kostenlos, ohne Schluessel. Err = nicht zu klaeren (Netz- oder Serverfehler), also kein "gibt es nicht"
fn lrclib(base: &str, title: &str, artist: &str, dur: f64) -> Result<Found, ()> {
    let ua = "AIODashboard/7 (personal dashboard)";
    let s = |v: &Value| v.as_str().filter(|x| !x.is_empty()).map(String::from);
    let mut q = vec![("track_name", title.to_string()), ("artist_name", artist.to_string())];
    if dur > 0.0 {
        q.push(("duration", (crate::util::round_half_even(dur) as i64).to_string()));
    }
    // Ok(Null) = der Server sagt klar "nicht vorhanden" (4xx ausser Drosselung)
    let ask = |path: &str, q: &[(&str, String)]| -> Result<Value, ()> {
        let r = HTTP.get(format!("{base}{path}")).query(q).header("User-Agent", ua).timeout(Duration::from_secs(6)).send().map_err(|_| ())?;
        match r.status().as_u16() {
            200 => r.json().map_err(|_| ()),
            408 | 429 | 500.. => Err(()),
            _ => Ok(Value::Null),
        }
    };
    let first = ask("/api/get", &q);
    if let Ok(j) = &first {
        let (a, b) = (s(&j["syncedLyrics"]), s(&j["plainLyrics"]));
        if a.is_some() || b.is_some() {
            return Ok((a, b));
        }
    }
    let found = ask("/api/search", &q[..2])?;
    let items = found.as_array().map(Vec::as_slice).unwrap_or_default();
    for it in items {
        if let Some(x) = s(&it["syncedLyrics"]) {
            return Ok((Some(x), s(&it["plainLyrics"])));
        }
    }
    for it in items {
        if let Some(x) = s(&it["plainLyrics"]) {
            return Ok((None, Some(x)));
        }
    }
    first.map(|_| (None, None))
}

fn find_lyrics(base: &str, title: &str, artist: &str, dur: f64) -> Result<(Vec<Value>, bool), ()> {
    let (synced, plain) = lrclib(base, &clean_title(title), artist, dur)?;
    let lines = parse_lrc_lines(synced.as_deref().unwrap_or(""));
    if !lines.is_empty() {
        return Ok((lines, true));
    }
    Ok((parse_plain_lines(plain.as_deref().unwrap_or("")), false))
}

/// `f` nach einem Fehler mit den Pausen `waits` wiederholen; None = inzwischen nicht mehr gefragt (`alive`)
fn with_retries<T>(waits: &[Duration], alive: impl Fn() -> bool, mut f: impl FnMut() -> Result<T, ()>) -> Option<Result<T, ()>> {
    let mut r = f();
    for w in waits {
        if r.is_ok() {
            break;
        }
        std::thread::sleep(*w);
        if !alive() {
            return None;
        }
        r = f();
    }
    Some(r)
}

/// (Titel, Kuenstler) -> (Zeilen, synchron); nur Treffer, hoechstens 64
type LyricHit = ((String, String), (Vec<Value>, bool));
static LYRIC_CACHE: Mutex<VecDeque<LyricHit>> = Mutex::new(VecDeque::new());

/// Lyrics-Treffer auf der Platte (lyrics_cache.json, hoechstens 300 Lieder): auch offline und nach einem Neustart da
static LYRIC_DISK: std::sync::LazyLock<Mutex<VecDeque<Value>>> = std::sync::LazyLock::new(|| {
    let v = std::fs::read(lyric_file()).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    Mutex::new(v.and_then(|v| v.as_array().cloned()).unwrap_or_default().into())
});

fn lyric_file() -> std::path::PathBuf {
    crate::config::DATA_DIR.join("lyrics_cache.json")
}

fn lyric_disk_get(key: &(String, String)) -> Option<(Vec<Value>, bool)> {
    let d = LYRIC_DISK.lock().unwrap_or_else(|e| e.into_inner());
    d.iter()
        .find(|e| e["t"].as_str() == Some(key.0.as_str()) && e["a"].as_str() == Some(key.1.as_str()))
        .and_then(|e| Some((e["lines"].as_array()?.clone(), e["synced"].as_bool().unwrap_or(false))))
}

fn lyric_disk_put(key: &(String, String), h: &(Vec<Value>, bool)) {
    let mut d = LYRIC_DISK.lock().unwrap_or_else(|e| e.into_inner());
    d.retain(|e| !(e["t"].as_str() == Some(key.0.as_str()) && e["a"].as_str() == Some(key.1.as_str())));
    d.push_back(serde_json::json!({"t": key.0, "a": key.1, "lines": h.0, "synced": h.1}));
    while d.len() > 300 {
        d.pop_front();
    }
    let _ = crate::config::write_atomic(&lyric_file(), Value::Array(d.iter().cloned().collect()).to_string().as_bytes());
}

/// Zeile unter dem Titel. Manche Titel (z. B. Podcasts bei Spotify) kommen ohne Künstler; dann der des Albums oder dessen Name.
/// Nur für die Anzeige: die Lyrics-Suche braucht den echten Künstler.
fn second_line(title: &str, names: [String; 3]) -> String {
    names.into_iter().find(|n| !n.trim().is_empty() && n != title).unwrap_or_default()
}

fn fetch_lyrics(track_id: u64, title: String, artist: String, dur: f64) {
    let key = (title.to_lowercase(), artist.to_lowercase());
    let hit = LYRIC_CACHE.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, _)| *k == key).map(|(_, v)| v.clone());
    let hit = hit.or_else(|| lyric_disk_get(&key));
    let (lines, synced) = match hit {
        Some(h) => h,
        None => {
            // solange wiederholt wird, steht auf der Seite weiter "Suche Lyrics"
            let r = with_retries(&LYRIC_RETRY, || st().track_id == track_id, || find_lyrics(LRCLIB, &title, &artist, dur));
            let Some(r) = r else { return };
            if r.is_err() {
                crate::log_info!("Lyrics nicht abrufbar (Netzfehler)");
            }
            let h = r.unwrap_or_default();
            if !h.0.is_empty() {
                lyric_disk_put(&key, &h);
                let mut c = LYRIC_CACHE.lock().unwrap_or_else(|e| e.into_inner());
                c.push_back((key, h.clone()));
                while c.len() > 64 {
                    c.pop_front();
                }
            }
            h
        }
    };
    let mut s = st();
    if s.track_id == track_id {
        s.lyrics_status = if lines.is_empty() { "none" } else { "ok" };
        s.lyrics = lines;
        s.lyrics_synced = synced;
        s.lyrics_version += 1;
    }
}

pub fn sniff_mime(b: &[u8]) -> &'static str {
    if b.starts_with(b"\x89PNG") {
        "image/png"
    } else if b.starts_with(b"GIF8") {
        "image/gif"
    } else if b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        "image/webp"
    } else if b.starts_with(b"BM") {
        "image/bmp"
    } else {
        "image/jpeg"
    }
}

// ---------------------------------------------------------------
// GSMTC (Windows-Mediensteuerung)
// ---------------------------------------------------------------
#[cfg(windows)]
mod gsmtc {
    use super::*;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionMediaProperties as Props, GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Storage::Streams::{DataReader, IInputStream};
    use windows_core::Interface;

    /// Die gerade gewaehlte Sitzung (fuer Befehle aus den Server-Threads). WinRT-Objekte der Mediensteuerung sind
    /// thread-unabhaengig ("agile").
    pub struct Shared(pub Option<Session>);
    unsafe impl Send for Shared {}
    pub static SESSION: Mutex<Shared> = Mutex::new(Shared(None));

    // Ereignisse der Mediensteuerung wecken die Schleife sofort (statt bis zu 0,5 s zu warten).
    // Bits: PROPS = Titel/Cover geändert, PLAY = Wiedergabe/Position, SESS = Sitzungen geändert
    const PROPS: u8 = 1;
    const PLAY: u8 = 2;
    const SESS: u8 = 4;
    static WAKE: (Mutex<u8>, std::sync::Condvar) = (Mutex::new(0), std::sync::Condvar::new());

    fn wake(bits: u8) {
        *WAKE.0.lock().unwrap_or_else(|e| e.into_inner()) |= bits;
        WAKE.1.notify_one();
    }

    /// bis zu `ms` auf ein Ereignis warten; liefert die angesammelten Bits (0 = Zeit abgelaufen)
    fn wait(ms: u64) -> u8 {
        let g = WAKE.0.lock().unwrap_or_else(|e| e.into_inner());
        let (mut g, _) = WAKE.1.wait_timeout_while(g, Duration::from_millis(ms), |b| *b == 0).unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *g)
    }

    /// Ereignisse der gewählten Sitzung: (Sitzung, App-Kennung, Tokens Wiedergabe/Titel/Position)
    struct Sub(Session, String, [i64; 3]);

    impl Sub {
        fn new(s: &Session, id: String) -> windows_core::Result<Sub> {
            use windows::Foundation::TypedEventHandler;
            let a = s.PlaybackInfoChanged(&TypedEventHandler::new(|_, _| { wake(PLAY); Ok(()) }))?;
            let b = s.MediaPropertiesChanged(&TypedEventHandler::new(|_, _| { wake(PROPS); Ok(()) }))?;
            let c = s.TimelinePropertiesChanged(&TypedEventHandler::new(|_, _| { wake(PLAY); Ok(()) }))?;
            Ok(Sub(s.clone(), id, [a, b, c]))
        }
    }

    impl Drop for Sub {
        fn drop(&mut self) {
            let _ = self.0.RemovePlaybackInfoChanged(self.2[0]);
            let _ = self.0.RemoveMediaPropertiesChanged(self.2[1]);
            let _ = self.0.RemoveTimelinePropertiesChanged(self.2[2]);
        }
    }

    /// Die Dashboard-Seite soll sofort neu abfragen (Pause, Titel, Cover)
    fn tell_page() {
        crate::dock::page_js("window.onMedia&&window.onMedia()".into());
    }

    fn pick_session(m: &Manager) -> Option<Session> {
        if let Ok(list) = m.GetSessions() {
            for s in list {
                if s.SourceAppUserModelId().map(|a| a.to_string().to_lowercase().contains("spotify")).unwrap_or(false) {
                    return Some(s);
                }
            }
        }
        m.GetCurrentSession().ok()
    }

    fn read_thumbnail(info: &Props) -> Vec<u8> {
        let run = || -> windows_core::Result<Vec<u8>> {
            let r = info.Thumbnail()?;
            let stream = r.OpenReadAsync()?.join()?;
            let size = stream.Size()?;
            if size == 0 || size > 8 * 1024 * 1024 {
                return Ok(Vec::new());
            }
            let reader = DataReader::CreateDataReader(&stream.cast::<IInputStream>()?)?;
            reader.LoadAsync(size as u32)?.join()?;
            let mut buf = vec![0u8; size as usize];
            reader.ReadBytes(&mut buf)?;
            let _ = reader.Close();
            let _ = stream.Close();
            Ok(buf)
        };
        run().unwrap_or_default()
    }

    /// DateTime (100 ns seit 1601) -> Sekunden seit 1970
    fn unix(ut: i64) -> f64 {
        (ut - 116_444_736_000_000_000) as f64 / 1e7
    }

    pub fn poll() {
        unsafe {
            let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED);
        }
        use windows::Foundation::TypedEventHandler;
        // Manager mit seinen Ereignis-Tokens (Sitzung gewechselt / Sitzungen geändert)
        let mut manager: Option<(Manager, [i64; 2])> = None;
        let mut sub: Option<Sub> = None;
        let mut sub_failed: Option<String> = None; // Player, bei dem das Anmelden der Ereignisse scheiterte
        let mut info: Option<Props> = None;
        let mut n = 0u64;
        let mut bits = PROPS | PLAY;
        // Songwechsel: Zeitpunkt; danach wird das Cover 25 s lang nachgesehen (erst jede Runde, dann alle 2 s) –
        // Spotify tauscht das Bild teils erst Sekunden nach dem Titel
        let mut changed_at: Option<std::time::Instant> = None;
        // Cover des vorigen Titels: Spotify meldet den neuen Titel oft, bevor es das Bild tauscht – dieses alte Bild
        // wird kurz nicht übernommen (sonst blieb manchmal das Cover des vorigen Songs stehen)
        let mut prev_cover: Vec<u8> = Vec::new();
        loop {
            let res = (|| -> windows_core::Result<()> {
                if manager.is_none() {
                    let m = Manager::RequestAsync()?.join()?;
                    let a = m.CurrentSessionChanged(&TypedEventHandler::new(|_, _| { wake(SESS); Ok(()) }))?;
                    let b = m.SessionsChanged(&TypedEventHandler::new(|_, _| { wake(SESS); Ok(()) }))?;
                    manager = Some((m, [a, b]));
                }
                let session = pick_session(&manager.as_ref().expect("Manager").0);
                SESSION.lock().unwrap_or_else(|e| e.into_inner()).0 = session.clone();
                let Some(session) = session else {
                    sub = None;
                    let mut s = st();
                    let was = s.has_session || s.playing;
                    s.has_session = false;
                    s.playing = false;
                    drop(s);
                    if was {
                        tell_page();
                    }
                    return Ok(());
                };
                // auf Ereignisse der gewählten Sitzung hören (neu, sobald ein anderer Player gewählt ist)
                // Klappt das Anmelden der Ereignisse nicht, nicht jede Runde neu versuchen (sonst würde jedes Mal Titel
                // und Cover gelesen) – erst wieder bei einem anderen Player oder geänderten Sitzungen
                let id = session.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default();
                if bits & SESS != 0 {
                    sub_failed = None;
                }
                if sub.as_ref().is_none_or(|s| s.1 != id) && sub_failed.as_deref() != Some(id.as_str()) {
                    sub = None;
                    match Sub::new(&session, id.clone()) {
                        Ok(s) => sub = Some(s),
                        Err(_) => sub_failed = Some(id),
                    }
                    bits |= PROPS;
                }
                // Titel/Cover: sofort bei einem Ereignis, sonst als Rückfall jeden zweiten Durchlauf
                // (solange auf ein Cover gewartet wird, jedes Mal – sonst liest die Wiederholung dieselben alten Daten)
                let props_ev = bits & PROPS != 0;
                let since = changed_at.map(|t| t.elapsed());
                let look = since.is_some_and(|d| d < Duration::from_secs(4) || (d < Duration::from_secs(25) && n.is_multiple_of(4)));
                if info.is_none() || props_ev || n.is_multiple_of(2) || look {
                    info = session.TryGetMediaPropertiesAsync()?.join().ok();
                }
                n += 1;
                let tl = session.GetTimelineProperties()?;
                let playing = session.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing;
                let pos = tl.Position()?.Duration as f64 / 1e7;
                let dur = match (tl.EndTime(), tl.StartTime()) {
                    (Ok(e), Ok(s)) => ((e.Duration - s.Duration) as f64 / 1e7).max(0.0),
                    _ => 0.0,
                };
                let pos_ts = tl.LastUpdatedTime().map(|d| unix(d.UniversalTime)).unwrap_or_else(|_| crate::config::now());
                let title = info.as_ref().and_then(|i| i.Title().ok()).map(|h| h.to_string()).unwrap_or_default();
                let artist = info.as_ref().and_then(|i| i.Artist().ok()).map(|h| h.to_string()).unwrap_or_default();
                let more = |f: fn(&Props) -> windows_core::Result<windows_core::HSTRING>| info.as_ref().and_then(|i| f(i).ok()).map(|h| h.to_string()).unwrap_or_default();
                let line = second_line(&title, [artist.clone(), more(Props::AlbumArtist), more(Props::AlbumTitle)]);
                let mut start_fetch = None;
                let mut visible = false; // etwas, das man sieht, hat sich geändert -> Seite sofort fragen lassen
                {
                    let mut s = st();
                    visible |= s.playing != playing || s.title != title || s.artist != artist || s.line != line || s.has_session == title.is_empty();
                    let changed = (title.as_str(), artist.as_str()) != (s.title.as_str(), s.artist.as_str());
                    s.title = title.clone();
                    s.artist = artist.clone();
                    s.line = line;
                    s.has_session = !title.is_empty();
                    s.playing = playing;
                    s.dur = dur;
                    if crate::config::now() >= s.hold_until {
                        s.pos = pos;
                        s.pos_ts = pos_ts;
                    }
                    if changed && !title.is_empty() {
                        s.track_id += 1;
                        s.lyrics = Vec::new();
                        s.lyrics_status = "loading";
                        prev_cover = std::mem::take(&mut s.cover);
                        s.lyrics_version += 1;
                        s.cover_version += 1;
                        start_fetch = Some(s.track_id);
                        changed_at = Some(std::time::Instant::now());
                    }
                }
                if let Some(id) = start_fetch {
                    let (t, a) = (title.clone(), artist.clone());
                    std::thread::spawn(move || fetch_lyrics(id, t, a, dur));
                }
                if look || start_fetch.is_some() || props_ev {
                    if let Some(i) = &info {
                        let data = read_thumbnail(i);
                        // noch das alte Bild: die ersten 3 s abwarten; danach gilt es (gleiches Album = gleiches Cover).
                        // Tauscht Spotify es spaeter doch noch (meldet es per Ereignis), wird es sofort ersetzt.
                        let since = changed_at.map(|t| t.elapsed());
                        let stale = !prev_cover.is_empty() && data == prev_cover && since.is_none_or(|d| d < Duration::from_secs(3));
                        if !data.is_empty() && !stale {
                            let mut s = st();
                            if data != s.cover {
                                s.cover_mime = sniff_mime(&data);
                                s.cover = data;
                                s.cover_version += 1;
                                visible = true;
                            }
                        }
                    }
                }
                if visible {
                    tell_page();
                }
                Ok(())
            })();
            if res.is_err() {
                sub = None;
                if let Some((m, t)) = manager.take() {
                    let _ = m.RemoveCurrentSessionChanged(t[0]);
                    let _ = m.RemoveSessionsChanged(t[1]);
                }
                info = None;
                SESSION.lock().unwrap_or_else(|e| e.into_inner()).0 = None;
            }
            // auf das nächste Ereignis warten (Pause, Titel, Cover, anderer Player), spätestens nach 0,5 s weiter
            bits = wait(500);
            // Spotify schickt bei einem Songwechsel mehrere Ereignisse kurz hintereinander: kurz sammeln
            if bits != 0 {
                std::thread::sleep(Duration::from_millis(40));
                bits |= wait(0);
            }
        }
    }

    /// Befehl direkt an die Sitzung (False = keine Sitzung -> Medientaste)
    pub fn command(action: &str, arg: f64) -> bool {
        let Some(s) = SESSION.lock().unwrap_or_else(|e| e.into_inner()).0.clone() else { return false };
        let _ = match action {
            "playpause" => s.TryTogglePlayPauseAsync().map(|_| ()),
            "next" => s.TrySkipNextAsync().map(|_| ()),
            "prev" => s.TrySkipPreviousAsync().map(|_| ()),
            "seek" => s.TryChangePlaybackPositionAsync((arg * 10_000_000.0) as i64).map(|_| ()),
            _ => Ok(()),
        };
        true
    }

    pub fn media_key(vk: u8) {
        use windows::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP};
        unsafe {
            keybd_event(vk, 0, KEYEVENTF_EXTENDEDKEY, 0);
            keybd_event(vk, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, 0);
        }
    }
}

pub fn start() {
    #[cfg(windows)]
    std::thread::Builder::new().name("media".into()).spawn(gsmtc::poll).ok();
}

fn vk(action: &str) -> Option<u8> {
    match action {
        "playpause" => Some(0xB3),
        "next" => Some(0xB0),
        "prev" => Some(0xB1),
        _ => None,
    }
}

pub fn api_control(action: &str) -> Resp {
    let Some(code) = vk(action) else { return status(404, "unknown") };
    #[cfg(windows)]
    if !gsmtc::command(action, 0.0) {
        gsmtc::media_key(code);
    }
    let _ = code;
    status(200, "ok")
}

pub fn api_seek(r: &Req) -> Resp {
    let data = r.json();
    let sec = match data.get("pos") {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    };
    let Some(mut sec) = sec.filter(|f| !f.is_nan()) else { return status(400, "bad") };
    {
        let mut s = st();
        let dur = s.dur;
        sec = (if dur > 0.0 { sec.min(dur) } else { sec }).max(0.0);
        s.pos = sec;
        s.pos_ts = crate::config::now();
        s.hold_until = crate::config::now() + 1.2; // alte Positionen vom Player kurz ignorieren
    }
    #[cfg(windows)]
    gsmtc::command("seek", sec);
    status(200, "ok")
}

pub fn api_media(r: &Req) -> Resp {
    let known: Option<u64> = r.arg("v").and_then(|v| v.trim().parse().ok());
    let s = st().clone();
    let (mut pos, dur) = (s.pos, s.dur);
    if s.playing {
        let elapsed = crate::config::now() - s.pos_ts;
        if 0.0 <= elapsed && elapsed <= if dur > 0.0 { dur } else { 6.0 * 3600.0 } {
            pos += elapsed;
        }
    }
    if dur > 0.0 {
        pos = pos.min(dur);
    }
    let (title, artist) = if !AVAILABLE.load(std::sync::atomic::Ordering::Relaxed) {
        (tx("programm.mediensteuerungFehlt").to_string(), tx("programm.unterWindows").to_string())
    } else if s.has_session && !s.title.is_empty() {
        (s.title.clone(), s.line.clone())
    } else {
        (tx("programm.keineMusik").into(), tx("programm.starteSpotify").into())
    };
    let mut out = json!({
        "title": title, "artist": artist, "position": pos, "duration": dur, "playing": s.playing,
        "has_cover": !s.cover.is_empty(), "cover_version": s.cover_version,
        "lyrics_version": s.lyrics_version, "lyrics_status": s.lyrics_status, "lyrics_synced": s.lyrics_synced,
    });
    if known != Some(s.lyrics_version) {
        out["lyrics"] = Value::Array(s.lyrics.clone());
    }
    Resp::ok(out)
}

pub fn api_cover() -> Resp {
    let (data, mime) = {
        let s = st();
        (s.cover.clone(), s.cover_mime)
    };
    if data.is_empty() {
        return Resp::not_found();
    }
    Resp::bytes(200, mime, data).header("Cache-Control", "private, max-age=3600")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::{test_answer, test_server};

    #[test]
    fn ohne_kuenstler_steht_das_album_unter_dem_titel() {
        let line = |a: &str, b: &str, c: &str| second_line("Titel", [a, b, c].map(String::from));
        assert_eq!(line("Wer", "Album-Wer", "Album"), "Wer");
        assert_eq!(line(" ", "Album-Wer", "Album"), "Album-Wer");
        assert_eq!(line("", "", "Podcast"), "Podcast");
        assert_eq!(line("", "", "Titel"), "", "nicht den Titel wiederholen");
    }

    #[test]
    fn netzfehler_heisst_nicht_keine_lyrics() {
        let none = test_answer("404 Not Found", "{}");
        let (url, _) = test_server(vec![none.clone(), test_answer("200 OK", "[]")]);
        assert_eq!(find_lyrics(&url, "Titel", "Wer", 0.0), Ok((vec![], false)), "sicher nicht vorhanden");
        for bad in [String::new(), test_answer("503 Service Unavailable", ""), test_answer("429 Too Many Requests", ""), test_answer("200 OK", "<html>")] {
            let (url, _) = test_server(vec![none.clone(), bad.clone()]);
            assert_eq!(find_lyrics(&url, "Titel", "Wer", 0.0), Err(()), "{bad}");
        }
        // nur die erste Anfrage gestoert, die Suche liefert: Treffer
        let (url, _) = test_server(vec![String::new(), test_answer("200 OK", r#"[{"plainLyrics":"la"}]"#)]);
        assert_eq!(find_lyrics(&url, "Titel", "Wer", 0.0), Ok((vec![json!({"time": null, "text": "la"})], false)));
    }

    #[test]
    fn wiederholt_nur_solange_der_titel_laeuft() {
        let ms = [Duration::from_millis(1); 3];
        // zweimal gestoert (je get und search), dann da
        let (url, n) = test_server(vec![String::new(), String::new(), String::new(), String::new(), test_answer("200 OK", r#"{"syncedLyrics":"[00:01.00]la"}"#)]);
        let r = with_retries(&ms, || true, || find_lyrics(&url, "Titel", "Wer", 0.0));
        assert_eq!(r, Some(Ok((vec![json!({"time": 1.0, "text": "la"})], true))));
        assert_eq!(n.load(std::sync::atomic::Ordering::Relaxed), 5);
        let mut tries = 0;
        assert_eq!(with_retries(&ms, || true, || { tries += 1; Err::<(), ()>(()) }), Some(Err(())));
        assert_eq!(tries, 4);
        let mut tries = 0;
        assert_eq!(with_retries(&ms, || false, || { tries += 1; Err::<(), ()>(()) }), None);
        assert_eq!(tries, 1);
    }
}
