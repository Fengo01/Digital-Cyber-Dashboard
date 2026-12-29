//! CPU/GPU/RAM/Netzwerk-Messung wie im Task-Manager (Windows-Leistungsindikatoren per PDH, im eigenen Thread),
//! Details fuer das grosse Leistungsfenster, /api/stats, /api/stats/detail/<art>, /api/diag.
use crate::lang::tx;
use crate::config;
use crate::server::{status, Resp};
use crate::util::{num, re, round_to, HTTP};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

static ENG_RE: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(luid_\S+?_phys_\d+_eng_\d+)"));
static ENGTYPE_RE: LazyLock<regex::Regex> = LazyLock::new(|| re(r"engtype_(\w+)"));
static PID_RE: LazyLock<regex::Regex> = LazyLock::new(|| re(r"pid_(\d+)"));
static GPU_NAME_RE: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)radeon|geforce|rtx|gtx|arc\b"));
/// virtuelle Adapter und Filter-Eintraege (die zaehlen den gleichen Verkehr doppelt)
pub static NET_SKIP: LazyLock<regex::Regex> =
    LazyLock::new(|| re(r"(?i)loopback|isatap|teredo|6to4|miniport|pseudo|bluetooth|debug|npcap|-\d{4}\b"));

/// Rohdaten einer PDH-Messung
#[derive(Clone, Default)]
pub struct Raw {
    pub cpu: Option<f64>,
    pub cpu_time: Option<f64>,
    pub eng: Option<Vec<(String, f64)>>,
    pub mem: Option<Vec<(String, f64)>>,
    pub rx: Option<Vec<(String, f64)>>,
    pub tx: Option<Vec<(String, f64)>>,
    pub swap_pct: Option<f64>,
}

#[derive(Clone, Default)]
pub struct Summary {
    cpu: Option<f64>,
    cpu_time: Option<f64>,
    gpu: Option<f64>,
    gpu_eng: Option<String>,
    vram: Option<f64>,
    down: Option<f64>,
    up: Option<f64>,
    nics: Vec<String>,
}

/// Rohdaten -> CPU %, GPU % (+ Engine), VRAM GB, Down/Up Byte/s (+ Adapter)
pub fn summarize(raw: &Raw) -> Summary {
    let mut out = Summary {
        cpu: raw.cpu.map(|c| round_to(c.clamp(0.0, 100.0), 1)),
        cpu_time: raw.cpu_time.map(|c| round_to(c.clamp(0.0, 100.0), 1)),
        ..Default::default()
    };
    // mehrere Grafikkarten: nur die gewaehlte (Einstellungen → Layout & Widgets)
    let gf = crate::hw::gpu_filter();
    let on_gpu = |n: &str| gf.as_ref().is_none_or(|id| n.to_lowercase().contains(id.as_str()));
    let pick = |v: &Vec<(String, f64)>| -> Vec<(String, f64)> {
        let f: Vec<(String, f64)> = v.iter().filter(|(n, _)| on_gpu(n)).cloned().collect();
        if f.is_empty() { v.clone() } else { f } // Kennung passt nicht -> lieber alle als nichts
    };
    if let Some(eng) = raw.eng.as_ref().map(pick) {
        // je physischer Engine ueber alle Prozesse summieren, hoechste Engine
        let mut per: Vec<(String, f64, String)> = Vec::new();
        for (name, val) in &eng {
            let key = ENG_RE.captures(name).map(|c| c[1].to_string()).unwrap_or_else(|| name.clone());
            match per.iter_mut().find(|p| p.0 == key) {
                Some(p) => p.1 += val,
                None => per.push((key, *val, name.clone())),
            }
        }
        if let Some(top) = per.iter().fold(None::<&(String, f64, String)>, |b, p| match b {
            Some(x) if x.1 >= p.1 => Some(x),
            _ => Some(p),
        }) {
            out.gpu = Some(round_to(top.1.min(100.0), 1));
            out.gpu_eng = ENGTYPE_RE.captures(&top.2).map(|c| c[1].to_string());
        } else {
            out.gpu = Some(0.0);
        }
    }
    if let Some(mem) = raw.mem.as_ref().filter(|m| !m.is_empty()).map(pick) {
        out.vram = Some(round_to(mem.iter().map(|x| x.1).fold(f64::MIN, f64::max) / 1024f64.powi(3), 2));
    }
    if raw.rx.is_some() || raw.tx.is_some() {
        // Adapter mit dem meisten Verkehr (wie die Hauptverbindung im Task-Manager); Summe wuerde VPN doppelt zaehlen
        let mut adapters: Vec<(String, [f64; 2])> = Vec::new();
        for (list, idx) in [(&raw.rx, 0usize), (&raw.tx, 1)] {
            for (n, v) in list.iter().flatten() {
                if !NET_SKIP.is_match(n) {
                    match adapters.iter_mut().find(|a| &a.0 == n) {
                        Some(a) => a.1[idx] += v,
                        None => {
                            let mut x = [0.0, 0.0];
                            x[idx] = *v;
                            adapters.push((n.clone(), x));
                        }
                    }
                }
            }
        }
        let want = crate::hw::nic_sel();
        let best = adapters.iter().find(|a| !want.is_empty() && a.0 == want).or_else(|| {
            adapters.iter().fold(None::<&(String, [f64; 2])>, |b, a| match b {
                Some(x) if x.1[0] + x.1[1] >= a.1[0] + a.1[1] => Some(x),
                _ => Some(a),
            })
        });
        match best {
            Some(b) => {
                out.down = Some(b.1[0]);
                out.up = Some(b.1[1]);
                out.nics = vec![b.0.clone()];
            }
            None => {
                out.down = Some(0.0);
                out.up = Some(0.0);
            }
        }
    }
    out
}

/// Letzte Messungen (Zeit, Zusammenfassung), 1 pro Sekunde
static HIST: Mutex<VecDeque<(Instant, Summary)>> = Mutex::new(VecDeque::new());
/// letzte Rohdaten (fuer das Diagnose-Fenster und die GPU-Aufteilung)
static DIAG: Mutex<Option<(Raw, f64)>> = Mutex::new(None);

fn last() -> Summary {
    let h = HIST.lock().unwrap_or_else(|e| e.into_inner());
    match h.back() {
        Some((t, s)) if t.elapsed() <= Duration::from_secs(3) => s.clone(),
        _ => Summary::default(),
    }
}

fn diag_raw() -> Raw {
    DIAG.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|d| d.0.clone()).unwrap_or_default()
}

// ---------------------------------------------------------------
// WINDOWS-ZUGRIFFE
// ---------------------------------------------------------------
#[cfg(windows)]
pub mod win {
    use super::*;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct FmtValue {
        status: u32,
        _pad: u32,
        v: f64,
    }
    #[repr(C)]
    struct Item {
        name: *const u16,
        f: FmtValue,
    }

    #[link(name = "pdh")]
    unsafe extern "system" {
        fn PdhOpenQueryW(src: *const u16, user: usize, q: *mut isize) -> u32;
        fn PdhAddEnglishCounterW(q: isize, path: *const u16, user: usize, c: *mut isize) -> u32;
        fn PdhCollectQueryData(q: isize) -> u32;
        fn PdhGetFormattedCounterValue(c: isize, fmt: u32, typ: *mut u32, v: *mut FmtValue) -> u32;
        fn PdhGetFormattedCounterArrayW(c: isize, fmt: u32, size: *mut u32, count: *mut u32, buf: *mut u8) -> u32;
    }
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtQuerySystemInformation(class: u32, buf: *mut u8, len: u32, ret: *mut u32) -> i32;
    }

    const DBL: u32 = 0x200;
    const MORE: u32 = 0x8000_07D2;

    pub fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn wstr(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut n = 0;
        while unsafe { *p.add(n) } != 0 {
            n += 1;
        }
        String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, n) })
    }

    pub struct Pdh {
        q: isize,
        cpu: Option<isize>,
        cput: Option<isize>,
        eng: Option<isize>,
        mem: Option<isize>,
        rx: Option<isize>,
        tx: Option<isize>,
        swap: Option<isize>,
    }

    impl Pdh {
        pub fn open() -> Option<Pdh> {
            let mut q = 0isize;
            if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut q) } != 0 {
                return None;
            }
            let add = |p: &str| {
                let mut h = 0isize;
                let w = wide(p);
                (unsafe { PdhAddEnglishCounterW(q, w.as_ptr(), 0, &mut h) } == 0).then_some(h)
            };
            let p = Pdh {
                q,
                cpu: add(r"\Processor Information(_Total)\% Processor Utility").or_else(|| add(r"\Processor(_Total)\% Processor Time")),
                cput: add(r"\Processor Information(_Total)\% Processor Time"),
                eng: add(r"\GPU Engine(*)\Utilization Percentage"),
                mem: add(r"\GPU Adapter Memory(*)\Dedicated Usage"),
                rx: add(r"\Network Interface(*)\Bytes Received/sec"),
                tx: add(r"\Network Interface(*)\Bytes Sent/sec"),
                swap: add(r"\Paging File(_Total)\% Usage"),
            };
            unsafe { PdhCollectQueryData(q) };
            Some(p)
        }

        fn one(h: isize) -> Option<f64> {
            let mut v = FmtValue::default();
            (unsafe { PdhGetFormattedCounterValue(h, DBL, std::ptr::null_mut(), &mut v) } == 0 && v.status <= 1).then_some(v.v)
        }

        fn many(h: isize) -> Vec<(String, f64)> {
            let (mut size, mut cnt) = (0u32, 0u32);
            let r = unsafe { PdhGetFormattedCounterArrayW(h, DBL, &mut size, &mut cnt, std::ptr::null_mut()) };
            if r != MORE || size == 0 {
                return vec![];
            }
            let mut buf = vec![0u64; (size as usize).div_ceil(8) + 1];
            if unsafe { PdhGetFormattedCounterArrayW(h, DBL, &mut size, &mut cnt, buf.as_mut_ptr() as *mut u8) } != 0 {
                return vec![];
            }
            let items = buf.as_ptr() as *const Item;
            (0..cnt as usize)
                .filter_map(|i| {
                    let it = unsafe { &*items.add(i) };
                    (it.f.status <= 1 && it.f.v > 0.0).then(|| (unsafe { wstr(it.name) }, it.f.v))
                })
                .collect()
        }

        pub fn sample(&self) -> Raw {
            unsafe { PdhCollectQueryData(self.q) };
            Raw {
                cpu: self.cpu.and_then(Self::one),
                cpu_time: self.cput.and_then(Self::one),
                eng: self.eng.map(Self::many),
                mem: self.mem.map(Self::many),
                rx: self.rx.map(Self::many),
                tx: self.tx.map(Self::many),
                swap_pct: self.swap.and_then(Self::one),
            }
        }
    }

    /// (pid, Startzeit) -> (Name, CPU-Zeit in 100 ns, privater Arbeitsspeicher in Bytes)
    pub type ProcMap = HashMap<(u64, i64), (String, i64, u64)>;

    /// Alle Prozesse mit EINEM Systemaufruf (wie der Task-Manager):
    /// {(pid, Startzeit): (Name, CPU-Zeit in 100 ns, privater Arbeitsspeicher in Bytes)}
    pub fn nt_processes() -> Option<ProcMap> {
        let mut size: usize = 1 << 20;
        let buf = loop {
            let mut buf = vec![0u64; size / 8];
            let mut ret = 0u32;
            let st = unsafe { NtQuerySystemInformation(5, buf.as_mut_ptr() as *mut u8, size as u32, &mut ret) } as u32;
            if st == 0 {
                break buf;
            }
            if st != 0xC000_0004 || size > (64 << 20) {
                return None;
            }
            // auf 8 Byte runden: der Puffer besteht aus u64, sonst wäre er bis zu 7 Byte kleiner als gemeldet
            size = (size * 2).max(ret as usize + (64 << 10)).next_multiple_of(8);
        };
        let raw = unsafe { std::slice::from_raw_parts(buf.as_ptr() as *const u8, buf.len() * 8) };
        let base = buf.as_ptr() as usize;
        let rd = |o: usize, n: usize| -> u64 {
            let mut b = [0u8; 8];
            b[..n].copy_from_slice(&raw[o..o + n]);
            u64::from_le_bytes(b)
        };
        let mut out = HashMap::new();
        let mut off = 0usize;
        loop {
            if off + 88 > raw.len() {
                break;
            }
            let nxt = rd(off, 4) as usize;
            let ws_private = rd(off + 8, 8);
            let create = rd(off + 32, 8) as i64;
            let user = rd(off + 40, 8) as i64;
            let kernel = rd(off + 48, 8) as i64;
            let nlen = rd(off + 56, 2) as usize;
            let nptr = rd(off + 64, 8) as usize;
            let pid = rd(off + 80, 8);
            let name = if nptr >= base && nlen > 0 && nptr - base + nlen <= raw.len() {
                let s = &raw[nptr - base..nptr - base + nlen];
                let w: Vec<u16> = s.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                String::from_utf16_lossy(&w)
            } else {
                String::new()
            };
            out.insert((pid, create), (name, user + kernel, ws_private));
            if nxt == 0 {
                break;
            }
            off += nxt;
        }
        Some(out)
    }

    /// Rohzeiten je logischem Prozessor: (Leerlauf, Gesamt) in 100 ns
    pub fn core_times() -> Vec<(i64, i64)> {
        let n = threads().max(1);
        let mut buf = vec![0i64; n * 6];
        let mut ret = 0u32;
        let st = unsafe { NtQuerySystemInformation(8, buf.as_mut_ptr() as *mut u8, (buf.len() * 8) as u32, &mut ret) };
        if st != 0 {
            return vec![];
        }
        let cnt = (ret as usize) / 48;
        (0..cnt)
            .map(|i| {
                let b = &buf[i * 6..i * 6 + 6];
                let (idle, kernel, user, dpc, intr) = (b[0], b[1], b[2], b[3], b[4]);
                (idle, user + kernel + dpc + intr)
            })
            .collect()
    }

    /// (Leerlauf, Gesamt) des ganzen Prozessors in 100 ns
    pub fn system_times() -> (i64, i64) {
        use windows::Win32::Foundation::FILETIME;
        let (mut i, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
        let f = |t: &FILETIME| ((t.dwHighDateTime as i64) << 32) | t.dwLowDateTime as i64;
        unsafe {
            let _ = windows::Win32::System::Threading::GetSystemTimes(Some(&mut i), Some(&mut k), Some(&mut u));
        }
        (f(&i), f(&k) + f(&u))
    }

    pub fn threads() -> usize {
        (unsafe { windows::Win32::System::Threading::GetActiveProcessorCount(0xffff) }) as usize
    }

    pub fn cores() -> usize {
        use windows::Win32::System::SystemInformation::{GetLogicalProcessorInformationEx, RelationProcessorCore};
        let mut len = 0u32;
        unsafe {
            let _ = GetLogicalProcessorInformationEx(RelationProcessorCore, None, &mut len);
        }
        if len == 0 {
            return threads();
        }
        let mut buf = vec![0u8; len as usize];
        if unsafe { GetLogicalProcessorInformationEx(RelationProcessorCore, Some(buf.as_mut_ptr() as *mut _), &mut len) }.is_err() {
            return threads();
        }
        let (mut off, mut n) = (0usize, 0usize);
        while off + 8 <= len as usize {
            let size = u32::from_le_bytes([buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]]) as usize;
            if size == 0 {
                break;
            }
            n += 1;
            off += size;
        }
        n.max(1)
    }

    pub fn memory() -> (u64, u64, u64, u64) {
        use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut m = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
        unsafe {
            let _ = GlobalMemoryStatusEx(&mut m);
        }
        (m.ullTotalPhys, m.ullAvailPhys, m.ullTotalPageFile, m.ullAvailPageFile)
    }

    pub fn perf_info() -> Map<String, Value> {
        use windows::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
        let mut pi = PERFORMANCE_INFORMATION { cb: std::mem::size_of::<PERFORMANCE_INFORMATION>() as u32, ..Default::default() };
        if unsafe { GetPerformanceInfo(&mut pi, pi.cb) }.is_err() {
            return Map::new();
        }
        let ps = pi.PageSize as f64;
        let gb = |pages: usize| num(round_to(pages as f64 * ps / 1024f64.powi(3), 1));
        let mb = |pages: usize| num(crate::util::round_half_even(pages as f64 * ps / 1024f64.powi(2)));
        let mut m = Map::new();
        m.insert("commit".into(), gb(pi.CommitTotal));
        m.insert("commit_limit".into(), gb(pi.CommitLimit));
        m.insert("cache".into(), gb(pi.SystemCache));
        m.insert("paged".into(), mb(pi.KernelPaged));
        m.insert("nonpaged".into(), mb(pi.KernelNonpaged));
        m.insert("handles".into(), json!(pi.HandleCount));
        m.insert("processes".into(), json!(pi.ProcessCount));
        m.insert("threads".into(), json!(pi.ThreadCount));
        m
    }

    pub enum RegVal {
        Str(String),
        Num(u64),
        #[allow(dead_code)]
        Bin(Vec<u8>),
    }

    /// Wert aus der Registry (HKLM oder HKCU)
    pub fn reg(hklm: bool, path: &str, name: &str) -> Option<RegVal> {
        use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, REG_VALUE_TYPE, RRF_RT_ANY};
        let root = if hklm { HKEY_LOCAL_MACHINE } else { HKEY_CURRENT_USER };
        let (p, n) = (wide(path), wide(name));
        let mut typ = REG_VALUE_TYPE(0);
        let mut size = 0u32;
        let pp = windows_core::PCWSTR(p.as_ptr());
        let np = windows_core::PCWSTR(n.as_ptr());
        unsafe { RegGetValueW(root, pp, np, RRF_RT_ANY, Some(&mut typ), None, Some(&mut size)) }.ok().ok()?;
        let mut buf = vec![0u8; size as usize + 2];
        unsafe { RegGetValueW(root, pp, np, RRF_RT_ANY, Some(&mut typ), Some(buf.as_mut_ptr() as *mut _), Some(&mut size)) }.ok().ok()?;
        buf.truncate(size as usize);
        Some(match typ.0 {
            1 | 2 => {
                let w: Vec<u16> = buf.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
                RegVal::Str(String::from_utf16_lossy(&w))
            }
            4 if buf.len() >= 4 => RegVal::Num(u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as u64),
            11 if buf.len() >= 8 => {
                let mut b = [0u8; 8];
                b.copy_from_slice(&buf[..8]);
                RegVal::Num(u64::from_le_bytes(b))
            }
            _ => RegVal::Bin(buf),
        })
    }

    pub fn reg_str(hklm: bool, path: &str, name: &str) -> Option<String> {
        match reg(hklm, path, name)? {
            RegVal::Str(s) => Some(s),
            RegVal::Num(n) => Some(n.to_string()),
            RegVal::Bin(_) => None,
        }
    }

    /// Prozessortakt (MHz) laut Energieverwaltung (wie psutil.cpu_freq)
    pub fn cpu_mhz() -> Option<u32> {
        use windows::Win32::System::Power::{CallNtPowerInformation, ProcessorInformation};
        let n = threads().max(1);
        let mut buf = vec![0u32; n * 6];
        let st = unsafe {
            CallNtPowerInformation(ProcessorInformation, None, 0, Some(buf.as_mut_ptr() as *mut _), (buf.len() * 4) as u32)
        };
        (st.0 == 0).then(|| buf[2])
    }

    pub fn uptime() -> u64 {
        (unsafe { windows::Win32::System::SystemInformation::GetTickCount64() }) / 1000
    }

    /// Netzwerkadapter: (Name, aktiv, Mbit/s, IPv4, IPv6, empfangen, gesendet)
    pub struct Nic {
        pub name: String,
        pub up: bool,
        pub speed: Option<u64>,
        pub v4: Option<String>,
        pub v6: Option<String>,
        pub rx: u64,
        pub tx: u64,
    }

    pub fn nics() -> Vec<Nic> {
        use windows::Win32::NetworkManagement::IpHelper::{
            GetAdaptersAddresses, GetIfEntry2, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
            IP_ADAPTER_ADDRESSES_LH, MIB_IF_ROW2,
        };
        use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6};
        let mut size = 16384u32;
        let mut buf: Vec<u64> = Vec::new();
        let mut r = 111u32;
        for _ in 0..3 {
            buf = vec![0u64; size as usize / 8 + 1];
            r = unsafe {
                GetAdaptersAddresses(
                    AF_UNSPEC.0 as u32,
                    GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                    None,
                    Some(buf.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH),
                    &mut size,
                )
            };
            if r == 0 {
                break;
            }
            if r != 111 {
                return vec![];
            }
        }
        if r != 0 {
            return vec![]; // dreimal zu klein (Adapter kamen gerade dazu): leeren Puffer nie als Liste lesen
        }
        let mut out = Vec::new();
        let mut p = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
        while !p.is_null() {
            let a = unsafe { &*p };
            let name = unsafe { a.FriendlyName.to_string() }.unwrap_or_default();
            let (mut v4, mut v6) = (None, None);
            let mut u = a.FirstUnicastAddress;
            while !u.is_null() {
                let ua = unsafe { &*u };
                let sa = ua.Address.lpSockaddr;
                if !sa.is_null() {
                    let fam = unsafe { (*sa).sa_family };
                    if fam == AF_INET && v4.is_none() {
                        let s = unsafe { &*(sa as *const SOCKADDR_IN) };
                        let b = unsafe { s.sin_addr.S_un.S_un_b };
                        v4 = Some(format!("{}.{}.{}.{}", b.s_b1, b.s_b2, b.s_b3, b.s_b4));
                    } else if fam == AF_INET6 && v6.is_none() {
                        let s = unsafe { &*(sa as *const SOCKADDR_IN6) };
                        let ip = std::net::Ipv6Addr::from(unsafe { s.sin6_addr.u.Byte });
                        if (ip.segments()[0] & 0xffc0) != 0xfe80 {
                            v6 = Some(ip.to_string());
                        }
                    }
                }
                u = ua.Next;
            }
            let mut row = MIB_IF_ROW2 { InterfaceLuid: a.Luid, ..Default::default() };
            let (rx, tx) = if unsafe { GetIfEntry2(&mut row) }.is_ok() { (row.InOctets, row.OutOctets) } else { (0, 0) };
            let sp = a.ReceiveLinkSpeed.max(a.TransmitLinkSpeed);
            out.push(Nic {
                name,
                up: a.OperStatus.0 == 1,
                speed: (sp > 0 && sp != u64::MAX).then_some(sp / 1_000_000),
                v4,
                v6,
                rx,
                tx,
            });
            p = a.Next;
        }
        out
    }
}

// ---------------------------------------------------------------
// GPU-TEMPERATUR (LibreHardwareMonitor / OpenHardwareMonitor ueber WMI, oder dessen Webserver)
// ---------------------------------------------------------------
const TEMP_PS: &str = "$ErrorActionPreference='SilentlyContinue';while($true){$t='NA';\
foreach($ns in 'root/LibreHardwareMonitor','root/OpenHardwareMonitor'){\
$x=Get-CimInstance -Namespace $ns -ClassName Sensor|Where-Object {$_.SensorType -eq 'Temperature' -and $_.Identifier -match 'gpu'};\
if($x){$c=$x|Where-Object {$_.Name -match 'Core'};if(-not $c){$c=$x};$t=[math]::Round(($c|Measure-Object Value -Maximum).Maximum,1);break}};\
Write-Output $t.ToString();[Console]::Out.Flush();\
if($t -eq 'NA'){Start-Sleep -Seconds 60}else{Start-Sleep -Seconds 3}}"; // ohne Sensor selten: die Abfrage kostet jedes Mal CPU

static TEMP: Mutex<Option<(f64, Instant)>> = Mutex::new(None);
static HTTP_TEMP: Mutex<Option<(f64, Instant)>> = Mutex::new(None);

fn lhm_gpu_temp(root: &Value) -> Option<f64> {
    fn walk(n: &Value, in_gpu: bool, temps: &mut Vec<(String, f64)>) {
        let txt = n.get("Text").map(crate::util::py_str).unwrap_or_default();
        let gpu = in_gpu || GPU_NAME_RE.is_match(&txt);
        let val = n.get("Value").map(crate::util::py_str).unwrap_or_default();
        if gpu && val.ends_with("°C") {
            if let Ok(f) = val.replace("°C", "").replace(',', ".").trim().parse::<f64>() {
                temps.push((txt.clone(), f));
            }
        }
        for ch in n.get("Children").and_then(Value::as_array).into_iter().flatten() {
            walk(ch, gpu, temps);
        }
    }
    let mut temps = Vec::new();
    walk(root, false, &mut temps);
    let core: Vec<f64> = temps.iter().filter(|t| t.0.to_lowercase().contains("core")).map(|t| t.1).collect();
    if !core.is_empty() {
        return core.into_iter().reduce(f64::max);
    }
    temps.into_iter().map(|t| t.1).reduce(f64::max)
}

fn lhm_http_loop() {
    loop {
        let ok = HTTP
            .get("http://127.0.0.1:8085/data.json")
            .timeout(Duration::from_millis(1500))
            .send()
            .ok()
            .filter(|r| r.status().is_success())
            .and_then(|r| {
                // Port 8085 kann jedes Programm belegen: Antwort auf 4 MB begrenzen
                use std::io::Read;
                const MAX: u64 = 4 << 20;
                if r.content_length().is_some_and(|n| n > MAX) {
                    return None;
                }
                let mut buf = Vec::new();
                r.take(MAX + 1).read_to_end(&mut buf).ok()?;
                if buf.len() as u64 > MAX {
                    return None;
                }
                serde_json::from_slice::<Value>(&buf).ok()
            });
        match ok {
            Some(j) => {
                if let Some(t) = lhm_gpu_temp(&j) {
                    *HTTP_TEMP.lock().unwrap_or_else(|e| e.into_inner()) = Some((t, Instant::now()));
                }
                std::thread::sleep(Duration::from_secs(3));
            }
            None => std::thread::sleep(Duration::from_secs(15)), // Webserver aus -> selten nachfragen
        }
    }
}

fn temp_reader() {
    use std::io::BufRead;
    let mut c = std::process::Command::new(crate::util::win_exe("System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
    c.args(["-NoProfile", "-NoLogo", "-NonInteractive", "-Command", TEMP_PS]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(config::CREATE_NO_WINDOW);
    }
    let Ok(mut child) = c.spawn() else { return };
    crate::jobs::adopt(&child);
    let Some(out) = child.stdout.take() else { return };
    for line in std::io::BufReader::new(out).lines() {
        let Ok(line) = line else { break };
        *TEMP.lock().unwrap_or_else(|e| e.into_inner()) =
            line.trim().replace(',', ".").parse::<f64>().ok().map(|t| (t, Instant::now()));
    }
}

fn gpu_temp() -> Option<f64> {
    if let Some(t) = crate::gpuvendor::reading().and_then(|r| r.temp) {
        return Some(t); // NVIDIA/Intel direkt vom Treiber
    }
    for src in [&TEMP, &HTTP_TEMP] {
        if let Some((t, at)) = *src.lock().unwrap_or_else(|e| e.into_inner()) {
            if at.elapsed() < Duration::from_secs(10) {
                return Some(t);
            }
        }
    }
    None
}

// ---------------------------------------------------------------
// SAMPLER (1 Messpunkt pro Sekunde)
// ---------------------------------------------------------------
static SNAP: Mutex<Option<Value>> = Mutex::new(None);

/// Einheit fuer Netzwerk: false = Mbit/s (wie Task-Manager), true = MByte/s (Einstellungen -> Graphen)
static NET_MB: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn set_net_unit(mb: bool) {
    NET_MB.store(mb, std::sync::atomic::Ordering::Relaxed);
}

fn net_unit() -> &'static str {
    if NET_MB.load(std::sync::atomic::Ordering::Relaxed) { "MB" } else { "Mbit" }
}

fn net_conv(bps: f64) -> f64 {
    round_to(if net_unit() == "Mbit" { bps * 8.0 / 1e6 } else { bps / 1e6 }, 3)
}

struct Fallback {
    /// letzter Stand der Adapter-Zaehler; None, solange die Windows-Zaehler liefern
    nics: Option<(NicBytes, Instant)>,
    cpu: (i64, i64),
}

/// Adapter -> (empfangen, gesendet) in Byte
type NicBytes = HashMap<String, (u64, u64)>;

/// Ersatz fuer fehlende Netzwerk-Zaehler: Adapter `want`, sonst der mit dem meisten Verkehr -> (empfangen/s, gesendet/s, Adapter).
/// Liefern die Zaehler (`have`), wird die Adapterliste gar nicht erst gelesen.
fn net_fallback(prev: &mut Option<(NicBytes, Instant)>, have: bool, want: &str, now: Instant, read: impl FnOnce() -> NicBytes) -> Option<(f64, f64, Option<String>)> {
    if have {
        *prev = None;
        return None;
    }
    let cur = read();
    let (old, t) = prev.take().unwrap_or_else(|| (HashMap::new(), now));
    let dt = now.duration_since(t).as_secs_f64().max(0.001);
    let mut best = (0.0, 0.0, None::<String>);
    let fixed = cur.contains_key(want);
    for (n, (r, t)) in &cur {
        let (pr, pt) = old.get(n).copied().unwrap_or((*r, *t));
        let (dr, du) = (r.saturating_sub(pr) as f64 / dt, t.saturating_sub(pt) as f64 / dt);
        if if fixed { n == want } else { dr + du >= best.0 + best.1 } {
            best = (dr, du, Some(n.clone()));
        }
    }
    *prev = Some((cur, now));
    Some(best)
}

fn fallback_net() -> HashMap<String, (u64, u64)> {
    #[cfg(windows)]
    return win::nics().into_iter().filter(|n| n.up && !NET_SKIP.is_match(&n.name)).map(|n| (n.name, (n.rx, n.tx))).collect();
    #[allow(unreachable_code)]
    HashMap::new()
}

fn cpu_pct(prev: (i64, i64), cur: (i64, i64)) -> f64 {
    let total = (cur.1 - prev.1) as f64;
    if total <= 0.0 {
        return 0.0;
    }
    round_to((100.0 * (1.0 - (cur.0 - prev.0) as f64 / total)).clamp(0.0, 100.0), 1)
}

fn sys_times() -> (i64, i64) {
    #[cfg(windows)]
    return win::system_times();
    #[allow(unreachable_code)]
    (0, 0)
}

fn memory() -> (u64, u64, u64, u64) {
    #[cfg(windows)]
    return win::memory();
    #[allow(unreachable_code)]
    (0, 0, 0, 0)
}

fn sample_once(fb: &mut Fallback) {
    let w = last();
    let now_cpu = sys_times();
    let fallback_cpu = cpu_pct(fb.cpu, now_cpu);
    fb.cpu = now_cpu;
    let (mut down, mut up, mut nics) = (w.down, w.up, w.nics.clone());
    if let Some((d, u, n)) = net_fallback(&mut fb.nics, down.is_some() && up.is_some(), &crate::hw::nic_sel(), Instant::now(), fallback_net) {
        (down, up) = (Some(d), Some(u));
        nics = n.into_iter().collect();
    }
    // Herstellerschnittstelle (NVIDIA/Intel) ergänzt, was die Windows-Zähler nicht liefern
    let vr = crate::gpuvendor::reading();
    let vram_total = crate::hw::gpu_sel().filter(|g| g.vram > 0).map(|g| round_to(g.vram as f64 / 1024f64.powi(3), 0))
        .or_else(|| vr.as_ref().and_then(|r| r.mem_total).map(|t| t.round()));
    let vram_pair = w.vram.or_else(|| vr.as_ref().and_then(|r| r.mem_used)).and_then(|v| vram_total.map(|t| json!([round_to(v, 1), t])));
    let gpu_pct = w.gpu.or_else(|| vr.as_ref().and_then(|r| r.util));
    let (total, avail, _, _) = memory();
    let used = total.saturating_sub(avail);
    let cpu = (if config::CPU_METHOD == "time" { w.cpu_time } else { w.cpu }).or(w.cpu);
    let src = match cpu {
        Some(_) if config::CPU_METHOD == "time" => tx("programm.klassischeAuslastung"),
        Some(_) => tx("programm.prozessorauslastungProcessor"),
        None => "psutil (Ersatzwert)",
    };
    let gb = |b: u64| round_to(b as f64 / 1024f64.powi(3), 1);
    let snap = json!({
        "cpu": round_to(cpu.unwrap_or(fallback_cpu), 1),
        "cpu_src": src,
        "gpu_temp": gpu_temp(),
        "gpu": gpu_pct, "gpu_eng": w.gpu_eng, "gpu_vram": vram_pair,
        "gpu_power": vr.as_ref().and_then(|r| r.power), "gpu_fan": vr.as_ref().and_then(|r| r.fan),
        "gpu_rpm": vr.as_ref().and_then(|r| r.rpm), "gpu_clock": vr.as_ref().and_then(|r| r.clock),
        "gpu_src": vr.as_ref().map(|r| r.src),
        "ram_used": gb(used),
        "ram_total": gb(total),
        "ram_percent": if total > 0 { round_to(used as f64 * 100.0 / total as f64, 1) } else { 0.0 },
        "net_down": net_conv(down.unwrap_or(0.0)), "net_up": net_conv(up.unwrap_or(0.0)), "nics": nics,
        "net_unit": net_unit(), "net_min": if net_unit() == "Mbit" { 10 } else { 1 },
        "weather": crate::weather::text(),
        "online": crate::net::json(),
        "vol": crate::volume::json(),
        "interval": config::STATS_INTERVAL,
    });
    let mut s = SNAP.lock().unwrap_or_else(|e| e.into_inner());
    let seq = s.as_ref().and_then(|v| v["seq"].as_u64()).unwrap_or(0) + 1;
    let mut snap = snap;
    snap["seq"] = json!(seq);
    *s = Some(snap);
}

fn snap() -> Value {
    SNAP.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_else(|| json!({"seq": 0}))
}

/// Hintergrund-Threads der Messung starten (Zaehler, Temperatur, Sampler)
pub fn start() {
    let lk = crate::side::look();
    set_net_unit(lk["graphs"]["netUnit"] == "MB");
    crate::hw::set_sel(&lk["graphs"]);
    std::thread::spawn(|| {
        let _ = (&*crate::hw::GPUS, &*crate::hw::RAM, &*crate::hw::CPU); // einmal erkennen, nicht beim ersten Seitenaufruf
    });
    #[cfg(windows)]
    std::thread::Builder::new()
        .name("pdh".into())
        .spawn(|| {
            below_normal();
            let Some(pdh) = win::Pdh::open() else { return };
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let raw = pdh.sample();
                let s = summarize(&raw);
                *DIAG.lock().unwrap_or_else(|e| e.into_inner()) = Some((raw, config::now()));
                let mut h = HIST.lock().unwrap_or_else(|e| e.into_inner());
                h.push_back((Instant::now(), s));
                while h.len() > 12 {
                    h.pop_front();
                }
            }
        })
        .ok();
    #[cfg(windows)]
    std::thread::Builder::new().name("gpu-temp".into()).spawn(temp_reader).ok();
    std::thread::Builder::new().name("lhm".into()).spawn(lhm_http_loop).ok();
    crate::gpuvendor::start();
    std::thread::Builder::new()
        .name("stats".into())
        .spawn(|| {
            below_normal();
            let mut fb = Fallback { nics: Some((fallback_net(), Instant::now())), cpu: sys_times() };
            loop {
                std::thread::sleep(Duration::from_secs_f64(config::STATS_INTERVAL));
                sample_once(&mut fb);
            }
        })
        .ok();
}

/// Messthreads mit niedriger Prioritaet (stoeren Spiele/Arbeit nicht)
fn below_normal() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
}

pub fn api_stats() -> Resp {
    Resp::ok(snap())
}

pub fn api_diag() -> Resp {
    let d = DIAG.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let (raw, ts) = match d {
        Some((r, t)) => (r, Some(t)),
        None => (Raw::default(), None),
    };
    let sorted = |v: &Option<Vec<(String, f64)>>| {
        let mut v = v.clone().unwrap_or_default();
        v.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        v
    };
    let rows = |v: &Option<Vec<(String, f64)>>| -> Value {
        sorted(v).into_iter().map(|(n, x)| json!([n.clone(), crate::util::round_half_even(x), !NET_SKIP.is_match(&n)])).collect()
    };
    let a = sys_times();
    std::thread::sleep(Duration::from_millis(200));
    let cpu_psutil = cpu_pct(a, sys_times());
    Resp::ok(json!({
        "age": ts.map(|t| round_to(config::now() - t, 1)),
        "cpu_utility": raw.cpu, "cpu_time": raw.cpu_time, "cpu_psutil": cpu_psutil,
        "cpu_method": config::CPU_METHOD, "net_unit": net_unit(),
        "gpu_engines": sorted(&raw.eng).into_iter().take(8).map(|(n, v)| json!([n, round_to(v, 1)])).collect::<Vec<_>>(),
        "vram": raw.mem.clone().unwrap_or_default().into_iter().map(|(n, v)| json!([n, round_to(v / 1024f64.powi(3), 2)])).collect::<Vec<_>>(),
        "rx": rows(&raw.rx), "tx": rows(&raw.tx), "shown": snap(),
    }))
}

// ---------------------------------------------------------------
// DETAILS fuer das grosse Leistungsfenster (nur abgefragt, solange es offen ist)
// ---------------------------------------------------------------
static HW: LazyLock<Value> = LazyLock::new(hw_info);

fn hw_info() -> Value {
    #[cfg(windows)]
    {
        use win::{reg, RegVal};
        let mhz = match reg(true, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0", "~MHz") {
            Some(RegVal::Num(n)) => Some(n),
            _ => None,
        };
        // Grafikkarte: die in den Einstellungen gewaehlte, sonst die mit dem meisten Speicher (hw.rs, DXGI)
        json!({
            "cpu": *crate::hw::CPU, "mhz": mhz, "ram_kind": *crate::hw::RAM,
            "cores": win::cores(), "threads": win::threads(),
        })
    }
    #[cfg(not(windows))]
    json!({"cpu": tx("programm.prozessor"), "mhz": null, "gpu": null, "vram_total": null, "cores": 1, "threads": 1})
}

static CORE_PREV: Mutex<Vec<(i64, i64)>> = Mutex::new(Vec::new());

/// Auslastung je logischem Prozessor seit der letzten Abfrage
fn per_core() -> Vec<f64> {
    #[cfg(windows)]
    let cur = win::core_times();
    #[cfg(not(windows))]
    let cur: Vec<(i64, i64)> = vec![];
    let mut p = CORE_PREV.lock().unwrap_or_else(|e| e.into_inner());
    let prev = std::mem::replace(&mut *p, cur.clone());
    if prev.len() != cur.len() {
        return vec![0.0; cur.len()];
    }
    prev.iter().zip(&cur).map(|(a, b)| cpu_pct(*a, *b)).collect()
}

struct ProcCache {
    t: Option<Instant>,
    rows: Vec<Group>,
    prev_t: Option<Instant>,
    prev: HashMap<(u64, i64), (String, i64, u64)>,
}

#[derive(Clone)]
struct Group {
    name: String,
    n: u64,
    cpu: f64,
    mem: u64,
}

static PROCS: LazyLock<Mutex<ProcCache>> =
    LazyLock::new(|| Mutex::new(ProcCache { t: None, rows: Vec::new(), prev_t: None, prev: HashMap::new() }));

/// Alle Prozesse, nach Name zusammengefasst (wie die Gruppen im Task-Manager): CPU % (vom ganzen Prozessor) und
/// RAM (privater Arbeitsspeicher). Hoechstens alle 1,5 s neu messen.
fn top_processes() -> Vec<Group> {
    let mut c = PROCS.lock().unwrap_or_else(|e| e.into_inner());
    if c.t.is_some_and(|t| t.elapsed() < Duration::from_millis(1500)) {
        return c.rows.clone();
    }
    #[cfg(windows)]
    {
        let ncpu = HW["threads"].as_f64().unwrap_or(1.0).max(1.0);
        let Some(mut cur) = win::nt_processes() else { return vec![] };
        let mut now = Instant::now();
        if c.prev_t.is_none() {
            // erster Aufruf: kurz ein zweites Mal messen, sonst stuende ueberall 0 %
            std::thread::sleep(Duration::from_millis(250));
            c.prev_t = Some(now);
            c.prev = cur;
            now = Instant::now();
            cur = win::nt_processes().unwrap_or_default();
        }
        let span = now.duration_since(c.prev_t.unwrap_or(now)).as_secs_f64().max(0.001) * 1e7 * ncpu;
        let mut groups: Vec<Group> = Vec::new();
        let mut idx: HashMap<String, usize> = HashMap::new();
        for (key, (name, cpu_t, mem)) in &cur {
            if key.0 == 0 || name.is_empty() || name == "Memory Compression" {
                continue;
            }
            let cpu = c.prev.get(key).map(|b| ((cpu_t - b.1) as f64 * 100.0 / span).max(0.0)).unwrap_or(0.0);
            let i = *idx.entry(name.clone()).or_insert_with(|| {
                groups.push(Group { name: name.clone(), n: 0, cpu: 0.0, mem: 0 });
                groups.len() - 1
            });
            groups[i].n += 1;
            groups[i].cpu += cpu;
            groups[i].mem += mem;
        }
        c.prev_t = Some(now);
        c.prev = cur;
        c.t = Some(Instant::now());
        c.rows = groups.clone();
        groups
    }
    #[cfg(not(windows))]
    vec![]
}

fn proc_row(g: &Group) -> Value {
    json!({"name": g.name, "n": g.n, "cpu": round_to(g.cpu, 1), "mem": crate::util::round_half_even(g.mem as f64 / 1024f64.powi(2))})
}

fn engtype_label(t: &str) -> &str {
    match t {
        "3D" => "3D",
        "Copy" => tx("programm.kopieren"),
        "VideoDecode" => tx("programm.videoDecodierung"),
        "VideoEncode" => tx("programm.videoCodierung"),
        "Compute" => "Compute",
        "VideoProcessing" => tx("programm.videoverarbeitung"),
        "Security" => tx("programm.sicherheit"),
        "Graphics" => tx("programm.grafik"),
        other => other,
    }
}

/// Aus den 'GPU Engine'-Zaehlern: Auslastung je Engine-Art und je Programm (wie Task-Manager)
fn gpu_breakdown(raw: &Raw) -> (Vec<Value>, Vec<Value>) {
    let mut per_eng: Vec<(String, String, f64)> = Vec::new();
    let mut per_pid: Vec<(u64, Vec<(String, f64)>)> = Vec::new();
    let all = raw.eng.clone().unwrap_or_default();
    let gf = crate::hw::gpu_filter();
    let mine: Vec<(String, f64)> = all.iter().filter(|(n, _)| gf.as_ref().is_none_or(|id| n.to_lowercase().contains(id.as_str()))).cloned().collect();
    let eng = if mine.is_empty() { all } else { mine };
    for (name, val) in &eng {
        let key = ENG_RE.captures(name).map(|c| c[1].to_string()).unwrap_or_else(|| name.clone());
        let et = ENGTYPE_RE.captures(name).map(|c| c[1].to_string()).unwrap_or_else(|| "?".into());
        match per_eng.iter_mut().find(|e| e.0 == key) {
            Some(e) => e.2 += val,
            None => per_eng.push((key.clone(), et, *val)),
        }
        if let Some(pid) = PID_RE.captures(name).and_then(|c| c[1].parse::<u64>().ok()) {
            let i = match per_pid.iter().position(|p| p.0 == pid) {
                Some(i) => i,
                None => {
                    per_pid.push((pid, Vec::new()));
                    per_pid.len() - 1
                }
            };
            match per_pid[i].1.iter_mut().find(|e| e.0 == key) {
                Some(e) => e.1 += val,
                None => per_pid[i].1.push((key, *val)),
            }
        }
    }
    let mut types: Vec<(String, f64)> = Vec::new();
    for (_, et, v) in &per_eng {
        let v = v.min(100.0);
        match types.iter_mut().find(|t| &t.0 == et) {
            Some(t) => t.1 = t.1.max(v),
            None => types.push((et.clone(), v)),
        }
    }
    let ty = |et: &str| types.iter().find(|t| t.0 == et).map(|t| t.1);
    let engines: Vec<Value> = ["3D", "Copy", "VideoDecode", "VideoEncode", "Compute"]
        .iter()
        .filter(|et| ty(et).is_some() || ["3D", "Copy", "VideoDecode", "VideoEncode"].contains(et))
        .map(|et| json!({"type": et, "label": engtype_label(et), "pct": round_to(ty(et).unwrap_or(0.0), 1)}))
        .take(5)
        .collect();
    #[cfg(windows)]
    let names: HashMap<u64, String> = win::nt_processes().unwrap_or_default().into_iter().map(|((pid, _), (n, _, _))| (pid, n)).collect();
    #[cfg(not(windows))]
    let names: HashMap<u64, String> = HashMap::new();
    let mut merged: Vec<(String, f64, u64)> = Vec::new();
    for (pid, engs) in &per_pid {
        let pct = engs.iter().map(|e| e.1).fold(f64::MIN, f64::max).min(100.0);
        if pct >= 0.1 {
            let name = names.get(pid).filter(|n| !n.is_empty()).cloned().unwrap_or_else(|| format!("PID {pid}"));
            let pct = round_to(pct, 1);
            match merged.iter_mut().find(|m| m.0 == name) {
                Some(m) => {
                    m.1 = round_to((m.1 + pct).min(100.0), 1);
                    m.2 += 1;
                }
                None => merged.push((name, round_to(pct.min(100.0), 1), 1)),
            }
        }
    }
    merged.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    (engines, merged.into_iter().take(6).map(|(n, p, k)| json!({"name": n, "pct": p, "n": k})).collect())
}

static NET_PREV: Mutex<Option<HashMap<String, (Instant, u64)>>> = Mutex::new(None);

/// Adapter mit dem meisten Verkehr seit der letzten Abfrage (IP, Geschwindigkeit, Summen)
fn net_adapter() -> Map<String, Value> {
    let mut m = Map::new();
    #[cfg(windows)]
    {
        let now = Instant::now();
        let list = win::nics();
        let mut prevs = NET_PREV.lock().unwrap_or_else(|e| e.into_inner());
        let prev = prevs.get_or_insert_with(HashMap::new);
        let mut best: Option<(usize, f64)> = None;
        for (i, n) in list.iter().enumerate() {
            if NET_SKIP.is_match(&n.name) || !n.up {
                continue;
            }
            let total = n.rx + n.tx;
            let v = prev.get(&n.name).map(|(t, b)| total.saturating_sub(*b) as f64 / now.duration_since(*t).as_secs_f64().max(0.001)).unwrap_or(0.0);
            prev.insert(n.name.clone(), (now, total));
            if best.is_none_or(|b| v > b.1) {
                best = Some((i, v));
            }
        }
        let Some((i, _)) = best else { return m };
        let n = &list[i];
        let low = n.name.to_lowercase();
        let link = if low.contains("wlan") || low.contains("wi-fi") || low.contains("wireless") {
            "WLAN"
        } else if low.contains("ethernet") || low.contains("lan") {
            "Ethernet"
        } else {
            tx("programm.netzwerk")
        };
        m.insert("name".into(), json!(n.name));
        m.insert("link".into(), json!(link));
        m.insert("speed".into(), json!(n.speed));
        m.insert("ipv4".into(), json!(n.v4));
        m.insert("ipv6".into(), json!(n.v6));
        m.insert("recv_total".into(), json!(round_to(n.rx as f64 / 1024f64.powi(3), 2)));
        m.insert("sent_total".into(), json!(round_to(n.tx as f64 / 1024f64.powi(3), 2)));
    }
    m
}

fn detail(kind: &str) -> Option<Value> {
    let hw = &*HW;
    let s = snap();
    #[cfg(windows)]
    let (uptime, pi) = (win::uptime(), win::perf_info());
    #[cfg(not(windows))]
    let (uptime, pi) = (0u64, Map::new());
    let mut base = json!({"kind": kind, "uptime": uptime});
    let set = |b: &mut Value, k: &str, v: Value| {
        b[k] = v;
    };
    match kind {
        "cpu" => {
            let mut rows = top_processes();
            #[cfg(windows)]
            let mhz = win::cpu_mhz();
            #[cfg(not(windows))]
            let mhz: Option<u32> = None;
            set(&mut base, "name", hw["cpu"].clone());
            set(&mut base, "cpu", s["cpu"].clone());
            set(&mut base, "cores", hw["cores"].clone());
            set(&mut base, "threads", hw["threads"].clone());
            set(&mut base, "base_mhz", hw["mhz"].clone());
            set(&mut base, "cur_mhz", json!(mhz));
            set(&mut base, "per_core", json!(per_core()));
            set(&mut base, "processes", pi.get("processes").cloned().unwrap_or(json!(rows.len())));
            set(&mut base, "thread_count", pi.get("threads").cloned().unwrap_or(Value::Null));
            set(&mut base, "handles", pi.get("handles").cloned().unwrap_or(Value::Null));
            rows.sort_by(|a, b| b.cpu.partial_cmp(&a.cpu).unwrap_or(std::cmp::Ordering::Equal));
            set(&mut base, "top", rows.iter().take(7).map(proc_row).collect());
        }
        "gpu" => {
            let (engines, top) = gpu_breakdown(&diag_raw());
            let vram = s["gpu_vram"].as_array().cloned();
            let g = crate::hw::gpu_sel();
            set(&mut base, "name", json!(g.map(|g| g.name.clone())));
            set(&mut base, "gpu", s["gpu"].clone());
            set(&mut base, "engine", s["gpu_eng"].clone());
            set(&mut base, "temp", s["gpu_temp"].clone());
            for k in ["power", "fan", "rpm", "clock", "src"] {
                set(&mut base, k, s["gpu_".to_string() + k].clone());
            }
            set(&mut base, "vendor", json!(match g.map(|g| g.vendor) { Some(0x10DE) => "nvidia", Some(0x8086) => "intel", Some(0x1002) => "amd", _ => "" }));
            set(&mut base, "vram_used", vram.as_ref().map(|v| v[0].clone()).unwrap_or(Value::Null));
            let vt = g.filter(|g| g.vram > 0).map(|g| json!(round_to(g.vram as f64 / 1024f64.powi(3), 1)))
                .or_else(|| s["gpu_vram"].get(1).cloned());
            set(&mut base, "vram_total", vt.unwrap_or(Value::Null));
            set(&mut base, "engines", json!(engines));
            set(&mut base, "top", json!(top));
        }
        "ram" => {
            let (total, avail, page_total, _) = memory();
            let used = total.saturating_sub(avail);
            let gb = |b: f64| round_to(b / 1024f64.powi(3), 1);
            let swap_total = page_total.saturating_sub(total) as f64;
            let swap_used = diag_raw().swap_pct.unwrap_or(0.0) / 100.0 * swap_total;
            let mut rows = top_processes();
            set(&mut base, "total", json!(gb(total as f64)));
            set(&mut base, "used", json!(gb(used as f64)));
            set(&mut base, "available", json!(gb(avail as f64)));
            set(&mut base, "percent", json!(if total > 0 { round_to(used as f64 * 100.0 / total as f64, 1) } else { 0.0 }));
            set(&mut base, "swap_used", json!(gb(swap_used)));
            set(&mut base, "swap_total", json!(gb(swap_total)));
            for k in ["commit", "commit_limit", "cache", "paged", "nonpaged"] {
                set(&mut base, k, pi.get(k).cloned().unwrap_or(Value::Null));
            }
            rows.sort_by_key(|r| std::cmp::Reverse(r.mem));
            set(&mut base, "top", rows.iter().take(7).map(proc_row).collect());
        }
        "net" => {
            set(&mut base, "adapter", s["nics"].get(0).cloned().unwrap_or(Value::Null));
            set(&mut base, "down", s["net_down"].clone());
            set(&mut base, "up", s["net_up"].clone());
            set(&mut base, "unit", s["net_unit"].clone());
            for (k, v) in net_adapter() {
                base[k.as_str()] = v;
            }
        }
        _ => return None,
    }
    Some(base)
}

pub fn ram_total_gb() -> f64 {
    memory().0 as f64 / 1024f64.powi(3)
}

/// Erkannte Hardware + Netzwerkadapter, die gerade Werte liefern (fuer die Auswahl in den Einstellungen)
pub fn api_hw() -> Resp {
    let raw = diag_raw();
    let mut nics: Vec<String> = raw.rx.iter().flatten().chain(raw.tx.iter().flatten()).map(|(n, _)| n.clone()).filter(|n| !NET_SKIP.is_match(n)).collect();
    if nics.is_empty() {
        nics = fallback_net().into_keys().collect();
    }
    nics.sort();
    nics.dedup();
    let mut v = crate::hw::info();
    v["nics"] = json!(nics);
    Resp::ok(v)
}

pub fn api_detail(kind: &str) -> Resp {
    match std::panic::catch_unwind(|| detail(kind)) {
        Ok(Some(d)) => Resp::ok(d),
        Ok(None) => status(404, "unknown"),
        Err(_) => status(500, "error"),
    }
}

/// Teure Erstaufrufe beim Start im Hintergrund erledigen (Prozessliste, Hardware-Namen)
pub fn warm_up() {
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(8));
        let _ = &*HW;
        let _ = top_processes();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adapterliste_nur_bei_bedarf() {
        let t0 = Instant::now();
        let sec = |n: u64| t0 + Duration::from_secs(n);
        let nics = |a: u64, b: u64| HashMap::from([("A".to_string(), (a, 0)), ("B".to_string(), (b, 0))]);
        let mut prev = Some((nics(0, 0), t0));
        assert!(net_fallback(&mut prev, true, "", sec(1), || panic!("nicht noetig")).is_none());
        // Zaehler fallen aus: der erste Stand ist nur der Bezugspunkt, danach stimmen die Werte
        assert_eq!(net_fallback(&mut prev, false, "", sec(2), || nics(5000, 5000)).map(|x| (x.0, x.1)), Some((0.0, 0.0)));
        assert_eq!(net_fallback(&mut prev, false, "", sec(4), || nics(5200, 5100)), Some((100.0, 0.0, Some("A".into()))));
        assert_eq!(net_fallback(&mut prev, false, "B", sec(5), || nics(9000, 5150)), Some((50.0, 0.0, Some("B".into()))));
    }

    /// TEMP_PS mit nachgestellter WMI-Abfrage laufen lassen, bis es zum ersten Mal pausiert -> (Ausgabe, Pause)
    fn first_round(sensors: &str) -> Vec<String> {
        let fake = format!("function Get-CimInstance{{{sensors}}};function Start-Sleep{{param($Seconds)[Console]::Out.WriteLine($Seconds);[Environment]::Exit(0)}};");
        let out = std::process::Command::new(crate::util::win_exe("System32\\WindowsPowerShell\\v1.0\\powershell.exe"))
            .args(["-NoProfile", "-NonInteractive", "-Command", &format!("{fake}{TEMP_PS}")])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).lines().map(|l| l.trim().replace(',', ".")).collect()
    }

    #[test]
    fn temperatur_ohne_sensor_fragt_selten() {
        assert_eq!(first_round(""), ["NA", "60"]);
        assert_eq!(first_round("[pscustomobject]@{SensorType='Temperature';Identifier='/gpu-x/0';Name='GPU Core';Value=41.5}"), ["41.5", "3"]);
    }
}
