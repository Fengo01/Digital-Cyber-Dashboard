//! Wetter (Open-Meteo, im Hintergrund alle 10 min aktualisiert)
use crate::config;
use std::sync::Mutex;

pub static TEXT: Mutex<String> = Mutex::new(String::new());
/// Zeitpunkt (Unix-Sekunden) des letzten gelungenen Abrufs; letzter Versuch gescheitert?
static AT: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
static STALE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn cache_file() -> std::path::PathBuf {
    config::DATA_DIR.join("weather_cache.json")
}

fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Beim Start: letzten Stand laden (gilt nur fuer denselben Ort und dieselbe Einheit, hoechstens 7 Tage alt),
/// damit ohne Netz nicht „--°C“ dasteht
fn load_cache() {
    let Some(c) = std::fs::read(cache_file()).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()) else { return };
    let w = crate::side::look()["weather"].clone();
    let (lat, lon) = (w["lat"].as_f64().unwrap_or(config::LAT), w["lon"].as_f64().unwrap_or(config::LON));
    let unit = if w["unit"] == "F" { "F" } else { "C" };
    let at = c["at"].as_i64().unwrap_or(0);
    let same = (c["lat"].as_f64().unwrap_or(999.0) - lat).abs() < 1e-6 && (c["lon"].as_f64().unwrap_or(999.0) - lon).abs() < 1e-6 && c["unit"] == unit;
    if !same || unix_now() - at > 7 * 86400 || !c["forecast"].is_object() {
        return;
    }
    *TEXT.lock().unwrap_or_else(|e| e.into_inner()) = c["text"].as_str().unwrap_or_default().to_string();
    *FORECAST.lock().unwrap_or_else(|e| e.into_inner()) = c["forecast"].clone();
    AT.store(at, std::sync::atomic::Ordering::Relaxed);
    STALE.store(true, std::sync::atomic::Ordering::Relaxed);
}

pub fn text() -> String {
    let t = TEXT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if t.is_empty() { "⛅ --°C".into() } else { t }
}

pub fn weather_symbol(code: i64, is_day: bool) -> &'static str {
    match code {
        0 => if is_day { "☀️" } else { "🌙" },
        1 | 2 => if is_day { "🌤️" } else { "☁️" },
        3 => "☁️",
        45 | 48 => "🌫️",
        51..=67 | 80..=82 => "🌧️",
        71..=77 | 85 | 86 => "❄️",
        c if c >= 95 => "⛈️",
        _ => "⛅",
    }
}

static AGAIN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Ort oder Einheit geaendert: gleich neu abfragen
pub fn refresh_soon() {
    AGAIN.store(true, std::sync::atomic::Ordering::Relaxed);
}

fn refresh() -> Option<()> {
    let w = crate::side::look()["weather"].clone();
    let (lat, lon) = (w["lat"].as_f64().unwrap_or(config::LAT), w["lon"].as_f64().unwrap_or(config::LON));
    let f = w["unit"] == "F";
    let r = crate::util::HTTP
        .get("https://api.open-meteo.com/v1/forecast")
        .timeout(std::time::Duration::from_secs(6))
        .query(&[
            ("latitude", lat.to_string()),
            ("longitude", lon.to_string()),
            ("timezone", "auto".into()),
            ("current", "temperature_2m,weather_code,is_day,apparent_temperature,wind_speed_10m,relative_humidity_2m".into()),
            ("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset".into()),
            ("hourly", "temperature_2m,precipitation_probability,weather_code,is_day".into()),
            ("forecast_days", "7".into()),
            ("temperature_unit", if f { "fahrenheit" } else { "celsius" }.into()),
        ])
        .send()
        .ok()?;
    if !r.status().is_success() {
        return None;
    }
    let j: serde_json::Value = r.json().ok()?;
    let cur = &j["current"];
    let temp = crate::util::round_half_even(cur["temperature_2m"].as_f64().unwrap_or(0.0)) as i64;
    let code = cur["weather_code"].as_f64().unwrap_or(0.0) as i64;
    let day = cur["is_day"].as_f64().unwrap_or(1.0) != 0.0;
    let text = format!("{} {temp}°{}", weather_symbol(code, day), if f { "F" } else { "C" });
    *TEXT.lock().unwrap_or_else(|e| e.into_inner()) = text.clone();
    // Vorhersage fuer das Widget "Wetter"
    let d = &j["daily"];
    let col = |k: &str, i: usize| d[k].get(i).cloned().unwrap_or(serde_json::Value::Null);
    let n = d["time"].as_array().map(Vec::len).unwrap_or(0);
    let days: Vec<serde_json::Value> = (0..n)
        .map(|i| {
            let c = col("weather_code", i).as_f64().unwrap_or(0.0) as i64;
            serde_json::json!({"date": col("time", i), "icon": weather_symbol(c, true), "max": col("temperature_2m_max", i),
                               "min": col("temperature_2m_min", i), "rain": col("precipitation_probability_max", i),
                               "sunrise": col("sunrise", i), "sunset": col("sunset", i)})
        })
        .collect();
    // naechste 24 Stunden fuer die grosse Wetter-Ansicht (ab der aktuellen Stunde)
    let h = &j["hourly"];
    let hcol = |k: &str, i: usize| h[k].get(i).cloned().unwrap_or(serde_json::Value::Null);
    let now = cur["time"].as_str().map(|t| format!("{}:00", t.get(..13).unwrap_or(t))).unwrap_or_default();
    let times = h["time"].as_array().cloned().unwrap_or_default();
    let start = times.iter().position(|t| t.as_str() == Some(now.as_str())).unwrap_or(0);
    let hours: Vec<serde_json::Value> = (start..times.len().min(start + 25))
        .map(|i| {
            let c = hcol("weather_code", i).as_f64().unwrap_or(0.0) as i64;
            let dy = hcol("is_day", i).as_f64().unwrap_or(1.0) != 0.0;
            serde_json::json!({"time": hcol("time", i), "temp": hcol("temperature_2m", i), "rain": hcol("precipitation_probability", i), "icon": weather_symbol(c, dy)})
        })
        .collect();
    let fc = serde_json::json!({
        "icon": weather_symbol(code, day), "temp": cur["temperature_2m"], "feels": cur["apparent_temperature"], "wind": cur["wind_speed_10m"],
        "humidity": cur["relative_humidity_2m"], "unit": if f { "F" } else { "C" }, "city": w["city"], "days": days, "hours": hours,
    });
    *FORECAST.lock().unwrap_or_else(|e| e.into_inner()) = fc.clone();
    let now = unix_now();
    AT.store(now, std::sync::atomic::Ordering::Relaxed);
    let c = serde_json::json!({"lat": lat, "lon": lon, "unit": if f { "F" } else { "C" }, "at": now, "text": text, "forecast": fc});
    let _ = config::write_atomic(&cache_file(), c.to_string().as_bytes());
    Some(())
}

static FORECAST: Mutex<serde_json::Value> = Mutex::new(serde_json::Value::Null);

/// GET /api/weather: aktuelles Wetter und Vorhersage (aus dem letzten Abruf)
pub fn api() -> crate::server::Resp {
    let mut f = FORECAST.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(o) = f.as_object_mut() {
        // stale = letzter Abruf gescheitert (offline) -> die Seite zeigt „Stand HH:MM“
        o.insert("at".into(), AT.load(std::sync::atomic::Ordering::Relaxed).into());
        o.insert("stale".into(), STALE.load(std::sync::atomic::Ordering::Relaxed).into());
    }
    crate::server::Resp::ok(serde_json::json!({"weather": f}))
}

pub fn start() {
    load_cache();
    std::thread::spawn(|| loop {
        AGAIN.store(false, std::sync::atomic::Ordering::Relaxed);
        let ok = refresh().is_some();
        STALE.store(!ok, std::sync::atomic::Ordering::Relaxed);
        if !ok {
            crate::net::hint();
            crate::log_debug!("Wetter nicht abrufbar");
        }
        // ohne Netz nach 1 min erneut versuchen, sonst alle 10 min (oder sofort nach einer Aenderung)
        let wait = if ok { config::WEATHER_TTL } else { 60 };
        for _ in 0..wait {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if AGAIN.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
        }
    });
}
