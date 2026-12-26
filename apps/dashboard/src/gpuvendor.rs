//! GPU-Werte direkt vom Grafiktreiber: NVIDIA über NVML (nvml.dll), Intel über die Intel Graphics Control Library
//! (IGCL, ControlLib.dll). Beide DLLs bringt der jeweilige Treiber mit; geladen wird nur aus System32 (NVML zur Not aus
//! dem NVSMI-Ordner unter „Programme“), nie über den Suchpfad. Gemessen wird nur die gewählte Karte (hw::gpu_sel);
//! AMD und Karten ohne diese DLLs bleiben bei PDH + LibreHardwareMonitor (stats.rs).
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Default, Debug)]
pub struct Reading {
    pub temp: Option<f64>,      // °C
    pub util: Option<f64>,      // %
    pub mem_used: Option<f64>,  // GB
    pub mem_total: Option<f64>, // GB
    pub power: Option<f64>,     // Watt
    pub fan: Option<f64>,       // %
    pub rpm: Option<f64>,       // U/min
    pub clock: Option<f64>,     // MHz
    pub src: &'static str,
}

/// letzte Messung: (GPU-Kennung, Werte, Zeitpunkt)
static LAST: Mutex<Option<(String, Reading, Instant)>> = Mutex::new(None);

/// Aktuelle Werte der gewählten Karte (None = keine Herstellerschnittstelle oder veraltet)
pub fn reading() -> Option<Reading> {
    let id = crate::hw::gpu_sel()?.id.clone();
    let l = LAST.lock().unwrap_or_else(|e| e.into_inner());
    l.as_ref().filter(|(g, _, at)| *g == id && at.elapsed() < Duration::from_secs(8)).map(|x| x.1.clone())
}

pub fn start() {
    #[cfg(windows)]
    std::thread::Builder::new().name("gpu-vendor".into()).spawn(win::run).ok();
}

const GB: f64 = 1024.0 * 1024.0 * 1024.0;
fn gb(b: u64) -> f64 {
    (b as f64 / GB * 10.0).round() / 10.0
}

#[cfg(windows)]
mod win {
    use super::*;
    use crate::hw::Gpu;
    use std::ffi::c_void;
    use std::ptr::null_mut;
    use windows::core::{HSTRING, PCSTR};
    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32};

    const NVIDIA: u32 = 0x10DE;
    const INTEL: u32 = 0x8086;

    fn load_sys(name: &str) -> Option<HMODULE> {
        unsafe { LoadLibraryExW(&HSTRING::from(name), None, LOAD_LIBRARY_SEARCH_SYSTEM32) }.ok()
    }
    fn load_path(p: &std::path::Path) -> Option<HMODULE> {
        if !p.is_file() {
            return None;
        }
        // abhängige DLLs nur aus dem Ordner der DLL und System32, nie über PATH/Arbeitsverzeichnis
        unsafe { LoadLibraryExW(&HSTRING::from(p), None, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32) }.ok()
    }
    /// Funktion aus der DLL als Funktionszeiger vom Typ T
    unsafe fn sym<T: Copy>(m: HMODULE, name: &str) -> Option<T> {
        debug_assert_eq!(std::mem::size_of::<T>(), std::mem::size_of::<usize>());
        let c = std::ffi::CString::new(name).ok()?;
        let f = unsafe { GetProcAddress(m, PCSTR(c.as_ptr() as *const u8)) }?;
        Some(unsafe { std::mem::transmute_copy(&f) })
    }

    pub fn run() {
        let mut nv: Option<Option<Nvml>> = None; // None = noch nicht versucht, Some(None) = nicht vorhanden
        let mut ig: Option<Option<Igcl>> = None;
        loop {
            let g = crate::hw::gpu_sel().cloned();
            let r = g.as_ref().and_then(|g| match g.vendor {
                NVIDIA => nv.get_or_insert_with(Nvml::open).as_ref().and_then(|n| n.read(g)),
                INTEL => ig.get_or_insert_with(Igcl::open).as_mut().and_then(|i| i.read(g)),
                _ => None,
            });
            let busy = r.is_some();
            if let (Some(g), Some(r)) = (g, r) {
                *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((g.id, r, Instant::now()));
            }
            // ohne passende Schnittstelle selten nachsehen (Auswahl der Karte kann sich ändern)
            std::thread::sleep(Duration::from_secs(if busy { 2 } else { 10 }));
        }
    }

    /// Wievielte Karte mit genau diesen PCI-Kennungen ist g? (bei zwei gleichen Karten)
    fn nth_same(g: &Gpu) -> usize {
        crate::hw::GPUS.iter().take_while(|x| x.id != g.id).filter(|x| x.vendor == g.vendor && x.device == g.device && x.subsys == g.subsys).count()
    }

    // -----------------------------------------------------------
    // NVIDIA – NVML
    // -----------------------------------------------------------
    type Dev = *mut c_void;
    #[repr(C)]
    struct NvPci {
        bus_id_legacy: [u8; 16],
        domain: u32,
        bus: u32,
        device: u32,
        pci_device_id: u32, // (Geräte-ID << 16) | Hersteller-ID
        pci_subsystem_id: u32,
        bus_id: [u8; 32],
    }
    #[repr(C)]
    #[derive(Default)]
    struct NvMem {
        total: u64,
        free: u64,
        used: u64,
    }
    #[repr(C)]
    #[derive(Default)]
    struct NvUtil {
        gpu: u32,
        memory: u32,
    }
    type NvFn<A> = unsafe extern "C" fn(Dev, *mut A) -> i32;

    struct Nvml {
        count: unsafe extern "C" fn(*mut u32) -> i32,
        handle: unsafe extern "C" fn(u32, *mut Dev) -> i32,
        pci: NvFn<NvPci>,
        temp: Option<unsafe extern "C" fn(Dev, u32, *mut u32) -> i32>,
        util: Option<NvFn<NvUtil>>,
        mem: Option<NvFn<NvMem>>,
        power: Option<NvFn<u32>>,
        fan: Option<NvFn<u32>>,
        clock: Option<unsafe extern "C" fn(Dev, u32, *mut u32) -> i32>,
    }

    impl Nvml {
        fn open() -> Option<Nvml> {
            let m = load_sys("nvml.dll").or_else(|| {
                let pf = std::env::var_os("ProgramW6432").or_else(|| std::env::var_os("ProgramFiles"))?;
                load_path(&std::path::Path::new(&pf).join(r"NVIDIA Corporation\NVSMI\nvml.dll"))
            });
            let Some(m) = m else {
                crate::config::log("INFO", "gpuvendor.nvml", "NVIDIA-Karte, aber keine nvml.dll gefunden – Werte über Windows-Zähler");
                return None;
            };
            let n = unsafe {
                let init: unsafe extern "C" fn() -> i32 = sym(m, "nvmlInit_v2")?;
                let rc = init();
                if rc != 0 {
                    crate::config::log("WARNING", "gpuvendor.nvml", &format!("nvmlInit fehlgeschlagen (Code {rc})"));
                    return None;
                }
                Nvml {
                    count: sym(m, "nvmlDeviceGetCount_v2")?,
                    handle: sym(m, "nvmlDeviceGetHandleByIndex_v2")?,
                    pci: sym(m, "nvmlDeviceGetPciInfo_v3")?,
                    temp: sym(m, "nvmlDeviceGetTemperature"),
                    util: sym(m, "nvmlDeviceGetUtilizationRates"),
                    mem: sym(m, "nvmlDeviceGetMemoryInfo"),
                    power: sym(m, "nvmlDeviceGetPowerUsage"),
                    fan: sym(m, "nvmlDeviceGetFanSpeed"),
                    clock: sym(m, "nvmlDeviceGetClockInfo"),
                }
            };
            crate::config::log("INFO", "gpuvendor.nvml", "NVML geladen (NVIDIA-Treiber)");
            Some(n)
        }

        /// Gerät zur DXGI-Karte suchen: gleiche PCI-Geräte-ID (+ Subsystem), bei gleichen Karten die n-te
        fn find(&self, g: &Gpu) -> Option<Dev> {
            let want = (g.device << 16) | g.vendor;
            let mut n = 0u32;
            if unsafe { (self.count)(&mut n) } != 0 {
                return None;
            }
            let mut devs = Vec::new();
            for i in 0..n.min(16) {
                let mut d: Dev = null_mut();
                let mut p: NvPci = unsafe { std::mem::zeroed() };
                if unsafe { (self.handle)(i, &mut d) } == 0 && !d.is_null() && unsafe { (self.pci)(d, &mut p) } == 0 && p.pci_device_id == want {
                    devs.push((d, p.pci_subsystem_id));
                }
            }
            let exact: Vec<Dev> = devs.iter().filter(|x| x.1 == g.subsys).map(|x| x.0).collect();
            let list: Vec<Dev> = if exact.is_empty() { devs.iter().map(|x| x.0).collect() } else { exact };
            let k = nth_same(g);
            list.get(k).or(list.first()).copied()
        }

        fn read(&self, g: &Gpu) -> Option<Reading> {
            let d = self.find(g)?;
            let mut r = Reading { src: "NVIDIA NVML", ..Default::default() };
            unsafe {
                let mut v = 0u32;
                if let Some(f) = self.temp {
                    if f(d, 0, &mut v) == 0 {
                        r.temp = Some(v as f64); // NVML_TEMPERATURE_GPU
                    }
                }
                let mut u = NvUtil::default();
                if let Some(f) = self.util {
                    if f(d, &mut u) == 0 {
                        r.util = Some(u.gpu.min(100) as f64);
                    }
                }
                let mut m = NvMem::default();
                if let Some(f) = self.mem {
                    if f(d, &mut m) == 0 && m.total > 0 {
                        r.mem_used = Some(gb(m.used));
                        r.mem_total = Some(gb(m.total));
                    }
                }
                if let Some(f) = self.power {
                    if f(d, &mut v) == 0 {
                        r.power = Some((v as f64 / 100.0).round() / 10.0); // mW -> W
                    }
                }
                if let Some(f) = self.fan {
                    if f(d, &mut v) == 0 && v <= 100 {
                        r.fan = Some(v as f64);
                    }
                }
                if let Some(f) = self.clock {
                    if f(d, 0, &mut v) == 0 && v > 0 {
                        r.clock = Some(v as f64); // NVML_CLOCK_GRAPHICS
                    }
                }
            }
            Some(r)
        }
    }

    // -----------------------------------------------------------
    // Intel – IGCL (ControlLib.dll)
    // -----------------------------------------------------------
    type H = *mut c_void;
    #[repr(C)]
    struct CtlInitArgs {
        size: u32,
        version: u8,
        app_version: u32,
        flags: u32,
        supported_version: u32,
        application_uid: [u32; 4],
    }
    #[repr(C)]
    struct CtlProps {
        size: u32,
        version: u8,
        p_device_id: *mut c_void,
        device_id_size: u32,
        device_type: u32,
        supported_subfunction_flags: u32,
        driver_version: u64,
        firmware_version: [u64; 3],
        pci_vendor_id: u32,
        pci_device_id: u32,
        rev_id: u32,
        num_eus_per_sub_slice: u32,
        num_sub_slices_per_slice: u32,
        num_slices: u32,
        name: [u8; 100],
        graphics_adapter_properties: u32,
        frequency: u32,
        pci_subsys_id: u16,
        pci_subsys_vendor_id: u16,
        adapter_bdf: [u8; 3],
        num_xe_cores: u32,
        reserved: [u8; 108],
    }
    #[repr(C)]
    struct CtlTempProps {
        size: u32,
        version: u8,
        kind: u32, // 0 = gesamt, 1 = GPU, 2 = Speicher
        max_temperature: f64,
    }
    #[repr(C)]
    struct CtlMemProps {
        size: u32,
        version: u8,
        kind: u32,
        location: u32, // 0 = System, 1 = eigener Speicher der Karte
        physical_size: u64,
        bus_width: i32,
        num_channels: i32,
    }
    #[repr(C)]
    struct CtlMemState {
        size: u32,
        version: u8,
        free: u64,
        size_bytes: u64,
    }
    type Enum = unsafe extern "C" fn(H, *mut u32, *mut H) -> i32;

    struct IgDev {
        id: String,
        temp: Option<H>,
        mems: Vec<H>,
        fans: Vec<H>,
    }
    struct Igcl {
        temp_state: unsafe extern "C" fn(H, *mut f64) -> i32,
        mem_state: unsafe extern "C" fn(H, *mut CtlMemState) -> i32,
        fan_state: Option<unsafe extern "C" fn(H, u32, *mut i32) -> i32>,
        devs: Vec<IgDev>,
    }

    fn handles(f: Enum, dev: H) -> Vec<H> {
        let mut n = 0u32;
        if unsafe { f(dev, &mut n, null_mut()) } != 0 || n == 0 {
            return Vec::new();
        }
        let mut v = vec![null_mut(); n.min(32) as usize];
        n = v.len() as u32;
        if unsafe { f(dev, &mut n, v.as_mut_ptr()) } != 0 {
            return Vec::new();
        }
        v.truncate(n as usize);
        v.retain(|h| !h.is_null());
        v
    }

    impl Igcl {
        fn open() -> Option<Igcl> {
            let Some(m) = load_sys("ControlLib.dll") else {
                crate::config::log("INFO", "gpuvendor.igcl", "Intel-Grafik, aber keine ControlLib.dll gefunden – Werte über Windows-Zähler");
                return None;
            };
            unsafe {
                let init: unsafe extern "C" fn(*mut CtlInitArgs, *mut H) -> i32 = sym(m, "ctlInit")?;
                let enum_devs: unsafe extern "C" fn(H, *mut u32, *mut H) -> i32 = sym(m, "ctlEnumerateDevices")?;
                let props: unsafe extern "C" fn(H, *mut CtlProps) -> i32 = sym(m, "ctlGetDeviceProperties")?;
                let enum_temp: Option<Enum> = sym(m, "ctlEnumTemperatureSensors");
                let temp_props: Option<unsafe extern "C" fn(H, *mut CtlTempProps) -> i32> = sym(m, "ctlTemperatureGetProperties");
                let enum_mem: Option<Enum> = sym(m, "ctlEnumMemoryModules");
                let mem_props: Option<unsafe extern "C" fn(H, *mut CtlMemProps) -> i32> = sym(m, "ctlMemoryGetProperties");
                let enum_fan: Option<Enum> = sym(m, "ctlEnumFans");
                let mut args = CtlInitArgs {
                    size: std::mem::size_of::<CtlInitArgs>() as u32,
                    version: 0,
                    app_version: (1 << 16) | 1, // CTL_MAKE_VERSION(1, 1)
                    flags: 1,                   // CTL_INIT_FLAG_USE_LEVEL_ZERO (für Sensoren nötig)
                    supported_version: 0,
                    application_uid: [0; 4],
                };
                let mut api: H = null_mut();
                let rc = init(&mut args, &mut api);
                if rc != 0 || api.is_null() {
                    crate::config::log("WARNING", "gpuvendor.igcl", &format!("ctlInit fehlgeschlagen (Code 0x{rc:x})"));
                    return None;
                }
                let mut devs = Vec::new();
                for dev in handles(enum_devs, api) {
                    // Kennung der Karte = LUID, wie bei DXGI
                    let mut luid = [0u32; 2];
                    let mut ok = false;
                    for ver in [2u8, 1, 0] {
                        let mut p: CtlProps = std::mem::zeroed();
                        p.size = std::mem::size_of::<CtlProps>() as u32;
                        p.version = ver;
                        p.p_device_id = luid.as_mut_ptr() as *mut c_void;
                        p.device_id_size = 8;
                        if props(dev, &mut p) == 0 {
                            ok = true;
                            break;
                        }
                    }
                    if !ok {
                        continue;
                    }
                    let id = format!("luid_0x{:08x}_0x{:08x}", luid[1], luid[0]);
                    // Temperatur: bevorzugt der GPU-Fühler, sonst der Gesamtwert
                    let temps = enum_temp.map(|f| handles(f, dev)).unwrap_or_default();
                    let kind = |h: H| {
                        let mut t: CtlTempProps = std::mem::zeroed();
                        t.size = std::mem::size_of::<CtlTempProps>() as u32;
                        match temp_props {
                            Some(f) if f(h, &mut t) == 0 => Some(t.kind),
                            _ => None,
                        }
                    };
                    let temp = temps.iter().copied().find(|h| kind(*h) == Some(1)).or_else(|| temps.iter().copied().find(|h| kind(*h) == Some(0))).or(temps.first().copied());
                    // Grafikspeicher: nur Module auf der Karte (Onboard-Grafik hat keine)
                    let mems = enum_mem
                        .map(|f| handles(f, dev))
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|h| {
                            let mut p: CtlMemProps = std::mem::zeroed();
                            p.size = std::mem::size_of::<CtlMemProps>() as u32;
                            mem_props.is_some_and(|f| f(*h, &mut p) == 0 && p.location == 1)
                        })
                        .collect();
                    let fans = enum_fan.map(|f| handles(f, dev)).unwrap_or_default();
                    devs.push(IgDev { id, temp, mems, fans });
                }
                crate::config::log("INFO", "gpuvendor.igcl", &format!("Intel IGCL geladen, {} Grafikadapter", devs.len()));
                Some(Igcl { temp_state: sym(m, "ctlTemperatureGetState")?, mem_state: sym(m, "ctlMemoryGetState")?, fan_state: sym(m, "ctlFanGetState"), devs })
            }
        }

        fn read(&mut self, g: &Gpu) -> Option<Reading> {
            let d = self.devs.iter().find(|d| d.id == g.id)?;
            let mut r = Reading { src: "Intel IGCL", ..Default::default() };
            unsafe {
                if let Some(h) = d.temp {
                    let mut t = 0f64;
                    if (self.temp_state)(h, &mut t) == 0 && t > 1.0 && t < 150.0 {
                        r.temp = Some((t * 10.0).round() / 10.0);
                    }
                }
                let (mut used, mut total) = (0u64, 0u64);
                for h in &d.mems {
                    let mut s: CtlMemState = std::mem::zeroed();
                    s.size = std::mem::size_of::<CtlMemState>() as u32;
                    if (self.mem_state)(*h, &mut s) == 0 && s.size_bytes >= s.free {
                        used += s.size_bytes - s.free;
                        total += s.size_bytes;
                    }
                }
                if total > 0 {
                    r.mem_used = Some(gb(used));
                    r.mem_total = Some(gb(total));
                }
                if let (Some(f), Some(h)) = (self.fan_state, d.fans.first()) {
                    let mut v = 0i32;
                    if f(*h, 1, &mut v) == 0 && (0..=100).contains(&v) {
                        r.fan = Some(v as f64); // Prozent
                    }
                    if f(*h, 0, &mut v) == 0 && v >= 0 {
                        r.rpm = Some(v as f64);
                    }
                }
            }
            Some(r)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn layouts() {
            // Größen wie in igcl_api.h / nvml.h (x64)
            assert_eq!(std::mem::size_of::<CtlInitArgs>(), 36);
            assert_eq!(std::mem::size_of::<CtlProps>(), 320);
            assert_eq!(std::mem::offset_of!(CtlProps, name), 88);
            assert_eq!(std::mem::offset_of!(CtlProps, num_xe_cores), 204);
            assert_eq!(std::mem::size_of::<CtlTempProps>(), 24);
            assert_eq!(std::mem::size_of::<CtlMemProps>(), 32);
            assert_eq!(std::mem::size_of::<CtlMemState>(), 24);
            assert_eq!(std::mem::size_of::<NvPci>(), 68);
        }
    }
}
