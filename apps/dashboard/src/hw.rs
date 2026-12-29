//! Hardware erkennen: Prozessor (Registry), Grafikkarten (DXGI: Name, Speicher, LUID fuer die PDH-Zaehler),
//! Arbeitsspeicher (SMBIOS: DDR-Typ und Takt). Daraus entstehen die Namen der Leistungsgraphen.
//! Gibt es mehrere Grafikkarten oder Netzwerkadapter, waehlt man in den Einstellungen (look.graphs.gpuSel / nicSel).
use serde_json::{json, Value};
use std::sync::{LazyLock, Mutex};

#[derive(Clone)]
pub struct Gpu {
    /// "luid_0x........_0x........" (klein geschrieben), so wie in den PDH-Instanznamen
    pub id: String,
    pub name: String,
    pub short: String,
    /// eigener Grafikspeicher in Byte (0 = nur geteilter Speicher, z. B. Onboard-Grafik)
    pub vram: u64,
    /// PCI-Kennungen (Hersteller 0x10DE NVIDIA, 0x8086 Intel, 0x1002 AMD), für gpuvendor.rs
    pub vendor: u32,
    pub device: u32,
    pub subsys: u32,
}

pub static CPU: LazyLock<String> = LazyLock::new(cpu_name);
pub static GPUS: LazyLock<Vec<Gpu>> = LazyLock::new(gpus);
pub static RAM: LazyLock<Option<String>> = LazyLock::new(ram_kind);

/// gewaehlte Grafikkarte ("" = automatisch) und Netzwerkadapter ("" = der mit dem meisten Verkehr)
static SEL: Mutex<(String, String)> = Mutex::new((String::new(), String::new()));

pub fn set_sel(graphs: &Value) {
    let s = |k: &str| graphs[k].as_str().unwrap_or("").to_string();
    *SEL.lock().unwrap_or_else(|e| e.into_inner()) = (s("gpuSel").to_lowercase(), s("nicSel"));
}

/// Automatisch: die Karte mit dem meisten eigenen Speicher (bei Onboard + Grafikkarte also die Grafikkarte)
pub fn gpu_auto() -> Option<&'static Gpu> {
    GPUS.iter().fold(None, |b: Option<&Gpu>, g| match b {
        Some(x) if x.vram >= g.vram => Some(x),
        _ => Some(g),
    })
}

pub fn gpu_sel() -> Option<&'static Gpu> {
    let want = SEL.lock().unwrap_or_else(|e| e.into_inner()).0.clone();
    GPUS.iter().find(|g| !want.is_empty() && g.id == want).or_else(gpu_auto)
}

/// Kennung, nach der die GPU-Zaehler gefiltert werden; None = alle (nur eine Karte oder nichts erkannt)
pub fn gpu_filter() -> Option<String> {
    if GPUS.len() < 2 {
        return None;
    }
    gpu_sel().map(|g| g.id.clone())
}

pub fn nic_sel() -> String {
    SEL.lock().unwrap_or_else(|e| e.into_inner()).1.clone()
}

/// Namen fuer die Graphen (falls der Nutzer keinen eigenen eingetragen hat)
pub fn labels() -> Value {
    let gpu = gpu_sel().map(|g| format!("GPU · {}", g.short)).unwrap_or_else(|| "GPU".into());
    let ram = match RAM.as_ref() {
        Some(k) => format!("RAM · {k}"),
        None => {
            let gb = crate::stats::ram_total_gb();
            if gb > 0.0 { format!("RAM · {} GB", gb.round()) } else { "RAM".into() }
        }
    };
    json!({"cpu": format!("CPU · {}", short_cpu(&CPU)), "gpu": gpu, "ram": ram, "net": crate::lang::tx("programm.netzwerk")})
}

/// Fuer Seite und Einstellungen
pub fn info() -> Value {
    json!({
        "cpu": *CPU,
        "ram": *RAM,
        "gpus": GPUS.iter().map(|g| json!({"id": g.id, "name": g.name, "short": g.short, "vram": g.vram})).collect::<Vec<_>>(),
        "gpuAuto": gpu_auto().map(|g| g.id.clone()),
        "labels": labels(),
    })
}

// ---------------------------------------------------------------
// Kurznamen
// ---------------------------------------------------------------
fn tidy(s: &str) -> String {
    let mut t = s.replace("(R)", "").replace("(r)", "").replace("(TM)", "").replace("(tm)", "").replace(['®', '™'], "");
    t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    t
}

pub fn short_cpu(name: &str) -> String {
    let mut t = tidy(name);
    if let Some(i) = t.find(" @ ") {
        t.truncate(i); // "… CPU @ 3.60GHz"
    }
    let re = crate::util::re(r"(?i)\b(\d+(st|nd|rd|th) Gen|\d+-Core|Six-Core|Eight-Core|Quad-Core|Processor|CPU|with Radeon Graphics)\b");
    t = re.replace_all(&t, "").to_string();
    for v in ["AMD ", "Intel ", "Qualcomm "] {
        if let Some(r) = t.trim_start().strip_prefix(v) {
            t = r.to_string();
        }
    }
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() { "Prozessor".into() } else { t }
}

pub fn short_gpu(name: &str) -> String {
    let mut t = tidy(name);
    for v in ["NVIDIA ", "AMD ", "Intel ", "ATI "] {
        if let Some(r) = t.strip_prefix(v) {
            t = r.to_string();
        }
    }
    // "GeForce RTX 4070" -> "RTX 4070", "Radeon RX 9060 XT" -> "RX 9060 XT"
    for (p, keep) in [("GeForce ", ["RTX", "GTX"]), ("Radeon ", ["RX ", "RX"])] {
        if let Some(r) = t.strip_prefix(p) {
            if keep.iter().any(|k| r.starts_with(k)) {
                t = r.to_string();
            }
        }
    }
    if t.is_empty() { "Grafik".into() } else { t }
}

// ---------------------------------------------------------------
// Erkennung (Windows)
// ---------------------------------------------------------------
#[cfg(windows)]
fn cpu_name() -> String {
    crate::stats::win::reg_str(true, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0", "ProcessorNameString")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Prozessor".into())
}

#[cfg(windows)]
fn gpus() -> Vec<Gpu> {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
    let mut out: Vec<Gpu> = Vec::new();
    let Ok(f) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else { return out };
    for i in 0..16 {
        let Ok(a) = (unsafe { f.EnumAdapters1(i) }) else { break };
        let Ok(d) = (unsafe { a.GetDesc1() }) else { continue };
        if d.Flags & (DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32) != 0 || d.VendorId == 0x1414 {
            continue; // Microsoft Basic Render Driver / WARP
        }
        let n = d.Description.iter().position(|c| *c == 0).unwrap_or(d.Description.len());
        let name = String::from_utf16_lossy(&d.Description[..n]).trim().to_string();
        let id = format!("luid_0x{:08x}_0x{:08x}", d.AdapterLuid.HighPart as u32, d.AdapterLuid.LowPart);
        if name.is_empty() || out.iter().any(|g| g.id == id) {
            continue;
        }
        out.push(Gpu { short: short_gpu(&name), name, id, vram: d.DedicatedVideoMemory as u64, vendor: d.VendorId, device: d.DeviceId, subsys: d.SubSysId });
    }
    out
}

/// SMBIOS Typ 17 (Speichermodule): z. B. "DDR4-3200"
#[cfg(windows)]
fn ram_kind() -> Option<String> {
    use windows::Win32::System::SystemInformation::{GetSystemFirmwareTable, FIRMWARE_TABLE_PROVIDER};
    let sig = FIRMWARE_TABLE_PROVIDER(u32::from_be_bytes(*b"RSMB"));
    let size = unsafe { GetSystemFirmwareTable(sig, 0, None) } as usize;
    if size < 8 {
        return None;
    }
    let mut buf = vec![0u8; size];
    let got = unsafe { GetSystemFirmwareTable(sig, 0, Some(&mut buf)) } as usize;
    if got < 8 || got > buf.len() {
        return None; // Tabelle inzwischen größer: nichts geschrieben
    }
    let len = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;
    let data = &buf[8..(8 + len).min(got)];
    let u16at = |s: &[u8], o: usize| if s.len() > o + 1 { u16::from_le_bytes([s[o], s[o + 1]]) } else { 0 };
    let (mut kind, mut speed) = (None::<&str>, 0u16);
    let mut p = 0usize;
    while p + 4 <= data.len() {
        let (t, l) = (data[p], data[p + 1] as usize);
        if l < 4 || p + l > data.len() {
            break;
        }
        let s = &data[p..p + l];
        if t == 17 && l > 0x15 && u16at(s, 0x0C) != 0 {
            // eingebautes Modul
            let k = match s[0x12] {
                0x12 => Some("DDR"), 0x13 => Some("DDR2"), 0x18 => Some("DDR3"), 0x1A => Some("DDR4"), 0x1B => Some("LPDDR"),
                0x1C => Some("LPDDR2"), 0x1D => Some("LPDDR3"), 0x1E => Some("LPDDR4"), 0x22 => Some("DDR5"), 0x23 => Some("LPDDR5"),
                _ => None,
            };
            let conf = if l > 0x21 { u16at(s, 0x20) } else { 0 };
            let sp = if conf > 0 && conf != 0xFFFF { conf } else { u16at(s, 0x15) };
            if kind.is_none() {
                kind = k;
            }
            if sp != 0xFFFF && sp > speed {
                speed = sp;
            }
        }
        if t == 127 {
            break;
        }
        // Zeichenketten hinter dem Eintrag ueberspringen (enden mit zwei Nullbytes)
        let mut q = p + l;
        while q + 1 < data.len() && !(data[q] == 0 && data[q + 1] == 0) {
            q += 1;
        }
        p = q + 2;
    }
    match (kind, speed) {
        (Some(k), s) if s > 0 => Some(format!("{k}-{s}")),
        (Some(k), _) => Some(k.into()),
        (None, s) if s > 0 => Some(format!("{s} MT/s")),
        _ => None,
    }
}

#[cfg(not(windows))]
fn cpu_name() -> String {
    "Prozessor".into()
}
#[cfg(not(windows))]
fn gpus() -> Vec<Gpu> {
    Vec::new()
}
#[cfg(not(windows))]
fn ram_kind() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn kurznamen() {
        assert_eq!(short_cpu("AMD Ryzen 5 5600X 6-Core Processor             "), "Ryzen 5 5600X");
        assert_eq!(short_cpu("13th Gen Intel(R) Core(TM) i7-13700K"), "Core i7-13700K");
        assert_eq!(short_cpu("Intel(R) Core(TM) i5-8400 CPU @ 2.80GHz"), "Core i5-8400");
        assert_eq!(short_gpu("AMD Radeon RX 9060 XT"), "RX 9060 XT");
        assert_eq!(short_gpu("NVIDIA GeForce RTX 4070 SUPER"), "RTX 4070 SUPER");
        assert_eq!(short_gpu("Intel(R) UHD Graphics 770"), "UHD Graphics 770");
        assert_eq!(short_gpu("AMD Radeon(TM) Graphics"), "Radeon Graphics");
    }
}
