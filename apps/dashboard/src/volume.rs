//! Lautstaerke des Rechners (Standard-Wiedergabegeraet) ueber Windows Core Audio:
//! GET /api/volume -> {vol 0-100, mute}, POST /api/volume {vol?, mute?}. Auch in /api/stats (`vol`),
//! damit Aenderungen ueber Tastatur oder Taskleiste im Dashboard ankommen.
use crate::server::{Req, Resp};
use serde_json::{json, Value};

#[cfg(windows)]
fn endpoint() -> Option<windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume> {
    use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
    unsafe {
        // Server-Threads: COM einmal pro Thread einrichten (ein zweiter Aufruf schadet nicht)
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        // jedes Mal neu holen: das Standardgeraet kann wechseln (Kopfhoerer, Bluetooth)
        let dev = en.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
        dev.Activate(CLSCTX_ALL, None).ok()
    }
}

/// {vol, mute} oder null (kein Wiedergabegeraet)
pub fn json() -> Value {
    #[cfg(windows)]
    if let Some(ep) = endpoint() {
        unsafe {
            if let (Ok(v), Ok(m)) = (ep.GetMasterVolumeLevelScalar(), ep.GetMute()) {
                return json!({"vol": (v * 100.0).round() as i64, "mute": m.as_bool()});
            }
        }
    }
    Value::Null
}

pub fn api_set(r: &Req) -> Resp {
    let b: Value = serde_json::from_slice(&r.body).unwrap_or(Value::Null);
    #[cfg(windows)]
    {
        let Some(ep) = endpoint() else { return crate::server::status(503, "no-device") };
        unsafe {
            if let Some(v) = b.get("vol").and_then(Value::as_f64) {
                let v = (v.clamp(0.0, 100.0) / 100.0) as f32;
                let _ = ep.SetMasterVolumeLevelScalar(v, std::ptr::null());
                // wie Windows: Lautstaerke hoch hebt die Stummschaltung auf
                if v > 0.0 && b.get("mute").is_none() {
                    let _ = ep.SetMute(false, std::ptr::null());
                }
            }
            if let Some(m) = b.get("mute").and_then(Value::as_bool) {
                let _ = ep.SetMute(m, std::ptr::null());
            }
        }
    }
    #[cfg(not(windows))]
    let _ = b;
    Resp::ok(json())
}
