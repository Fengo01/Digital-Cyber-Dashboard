//! Favicons laden (mit Schutz vor Abrufen interner Adressen) und /api/icon/<key>.
use crate::config;
use crate::server::Resp;
use crate::util::{quote, re};
use std::io::Read;
use std::net::{IpAddr, ToSocketAddrs};
use std::sync::LazyLock;
use std::time::Duration;

/// Liefert die Seite selbst kein Favicon: Favicon-Dienst von Google (verraet nur den Domainnamen, nie interne Namen)
const FAVICON_FALLBACK: bool = true;
const FETCH_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0";

static CLIENT: LazyLock<reqwest::blocking::Client> = LazyLock::new(|| {
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .build()
        .expect("HTTP-Client")
});

fn sniff_image(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"\x89PNG") {
        return Some("image/png");
    }
    if b.starts_with(b"\xff\xd8\xff") {
        return Some("image/jpeg");
    }
    if b.starts_with(b"GIF8") {
        return Some("image/gif");
    }
    if b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if b.starts_with(b"\x00\x00\x01\x00") {
        return Some("image/x-icon");
    }
    let head = String::from_utf8_lossy(&b[..b.len().min(300)]).trim_start().to_lowercase();
    let first = String::from_utf8_lossy(&b[..b.len().min(1000)]).to_lowercase();
    if head.starts_with("<svg") || (head.starts_with("<?xml") && first.contains("<svg")) {
        return Some("image/svg+xml");
    }
    None
}

/// Nicht-oeffentliche Adresse? (privat, Loopback, Link-local, reserviert, Multicast)
pub fn ip_internal(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_multicast()
                || v.is_broadcast()
                || v.is_unspecified()
                || v.is_documentation()
                || o[0] == 0
                || o[0] >= 240
                || (o[0] == 100 && (64..128).contains(&o[1]))
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        }
        IpAddr::V6(v) => {
            if let Some(m) = v.to_ipv4_mapped() {
                return ip_internal(IpAddr::V4(m));
            }
            let s = v.segments();
            let v4 = |a: u16, b: u16| ip_internal(IpAddr::V4(std::net::Ipv4Addr::from(((a as u32) << 16) | b as u32)));
            // eingebettetes IPv4: NAT64 (64:ff9b::/96), 6to4 (2002::/16), alte Form ::a.b.c.d
            if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] || s[..6] == [0; 6] {
                return v4(s[6], s[7]);
            }
            if s[0] == 0x2002 {
                return v4(s[1], s[2]);
            }
            v.is_loopback()
                || v.is_unspecified()
                || v.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xffc0) == 0xfe80
                || (s[0] & 0xffc0) == 0xfec0
                || (s[0] == 0x2001 && s[1] == 0x0db8)
                || s[0] == 0x0100
                || (s[0] == 0x2001 && s[1] == 0) // Teredo
                || (s[0] == 0x64 && s[1] == 0xff9b) // NAT64 fuer eigene Netze
        }
    }
}

/// Darf der Name an den Favicon-Dienst gehen? Nur echte Domains, deren Adressen (`ips`) alle oeffentlich sind –
/// Namen aus dem Heim- oder Firmennetz bleiben hier.
fn public_name(host: &str, ips: &[IpAddr]) -> bool {
    host.trim_end_matches('.').contains('.') && host.parse::<IpAddr>().is_err() && !ips.is_empty() && ips.iter().all(|i| !ip_internal(*i))
}

fn resolve(host: &str) -> Vec<IpAddr> {
    (host, 0u16).to_socket_addrs().map(|a| a.map(|a| a.ip()).collect()).unwrap_or_default()
}

/// Erlaubt: dieselbe Adresse, die du eingetragen hast (auch localhost) - oder ein oeffentlicher Rechner.
fn host_ok(base_host: &str, u: &str) -> bool {
    let Ok(pu) = url::Url::parse(u) else { return false };
    let host = pu.host_str().unwrap_or("").trim_matches(|c| c == '[' || c == ']').to_lowercase();
    if host == base_host {
        return true;
    }
    let ips = resolve(&host);
    !ips.is_empty() && ips.iter().all(|i| !ip_internal(*i))
}

/// GET mit Groessenlimit; Weiterleitungen werden einzeln verfolgt und gegen interne Ziele geprueft.
fn http_get(mut u: String, limit: usize, base_host: &str) -> Option<(Vec<u8>, String)> {
    for _ in 0..4 {
        if !host_ok(base_host, &u) {
            return None;
        }
        let r = CLIENT.get(&u).header("User-Agent", FETCH_UA).header("Accept", "*/*").send().ok()?;
        let st = r.status().as_u16();
        if matches!(st, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = r.headers().get("Location").and_then(|l| l.to_str().ok()) {
                u = url::Url::parse(&u).ok()?.join(loc).ok()?.to_string();
                continue;
            }
        }
        if st != 200 {
            return None;
        }
        let mut data = Vec::new();
        r.take(limit as u64 + 1).read_to_end(&mut data).ok()?;
        if data.len() > limit {
            return None;
        }
        return Some((data, u));
    }
    None
}

static LINK: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)<link\b[^>]*>"));
static REL: LazyLock<regex::Regex> = LazyLock::new(|| re(r#"(?i)rel=["']([^"']+)"#));
static HREF: LazyLock<regex::Regex> = LazyLock::new(|| re(r#"(?i)href=["']([^"']+)"#));
static SIZES: LazyLock<regex::Regex> = LazyLock::new(|| re(r#"(?i)sizes=["'](\d+)"#));

/// Favicon suchen: <link rel=icon> im HTML, dann /favicon.ico, zuletzt Favicon-Dienst -> (Bytes, Typ)
pub fn find_favicon(page: &str) -> Option<(Vec<u8>, &'static str)> {
    let pr = url::Url::parse(page).ok()?;
    let host = pr.host_str().unwrap_or("").trim_matches(|c| c == '[' || c == ']').to_lowercase();
    let mut cands: Vec<(i64, String)> = Vec::new();
    if let Some((html, final_url)) = http_get(page.to_string(), 400_000, &host) {
        let text = String::from_utf8_lossy(&html);
        let base = url::Url::parse(&final_url).unwrap_or_else(|_| pr.clone());
        for m in LINK.find_iter(&text) {
            let tag = m.as_str();
            let (Some(rel), Some(href)) = (REL.captures(tag), HREF.captures(tag)) else { continue };
            if !rel[1].to_lowercase().contains("icon") {
                continue;
            }
            let low = tag.to_lowercase();
            let size: i64 = SIZES.captures(tag).and_then(|c| c[1].parse().ok()).unwrap_or(32);
            let score = if low.contains("any") && low.contains("sizes") { 0 } else { -(size - 64).abs() };
            if let Ok(u) = base.join(href[1].trim()) {
                cands.push((score, u.to_string()));
            }
        }
    }
    cands.sort_by_key(|c| std::cmp::Reverse(c.0));
    let mut urls: Vec<String> = cands.into_iter().take(4).map(|c| c.1).collect();
    let netloc = match pr.port() {
        Some(p) => format!("{}:{p}", pr.host_str().unwrap_or("")),
        None => pr.host_str().unwrap_or("").to_string(),
    };
    urls.push(format!("{}://{netloc}/favicon.ico", pr.scheme()));
    if FAVICON_FALLBACK && public_name(&host, &resolve(&host)) {
        urls.push(format!("https://www.google.com/s2/favicons?sz=64&domain={}", quote(&host, "/")));
    }
    for u in urls {
        let l = u.to_lowercase();
        if !(l.starts_with("http://") || l.starts_with("https://")) {
            continue;
        }
        if let Some((data, _)) = http_get(u, 300_000, &host) {
            if let Some(t) = sniff_image(&data) {
                return Some((data, t));
            }
        }
    }
    None
}

pub fn api_icon(key: &str) -> Resp {
    let (apps, _) = crate::settings::app_config();
    let Some(a) = apps.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(key)) else { return Resp::not_found() };
    let page = a.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let h: String = sha1_smol::Sha1::from(page.as_bytes()).digest().to_string().chars().take(16).collect();
    let dir = config::DATA_DIR.join("icons");
    let (fb, ft, fnone) = (dir.join(format!("{h}.bin")), dir.join(format!("{h}.type")), dir.join(format!("{h}.none")));
    let fresh_none = std::fs::metadata(&fnone)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|d| d.as_secs() < 86400);
    let (data, typ) = if fb.exists() && ft.exists() {
        match (std::fs::read(&fb), std::fs::read_to_string(&ft)) {
            (Ok(d), Ok(t)) => (d, t),
            _ => return Resp::not_found(),
        }
    } else if fresh_none || crate::net::offline() {
        return Resp::not_found(); // offline: nicht suchen, die Seite fragt nach dem Wiederverbinden erneut
    } else {
        let found = find_favicon(&page);
        if std::fs::create_dir_all(&dir).is_err() {
            return Resp::not_found();
        }
        let Some((d, t)) = found else {
            if crate::net::online() {
                let _ = std::fs::write(&fnone, "1"); // nur merken, wenn das Netz sicher da war
            }
            return Resp::not_found();
        };
        let _ = std::fs::write(&fb, &d);
        let _ = std::fs::write(&ft, t);
        (d, t.to_string())
    };
    Resp::bytes(200, &typ, data)
        .header("Cache-Control", "private, max-age=86400")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox; default-src 'none'")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interne_adressen() {
        let ip = |s: &str| ip_internal(s.parse().unwrap());
        for s in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1", "192.0.2.1",
                  "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1", "ff02::1", "2001:db8::1", "100::1",
                  // eingebettetes IPv4: ::ffff:, ::/96, NAT64, 6to4, dazu Teredo und das lokale NAT64-Netz
                  "::ffff:192.168.1.1", "::ffff:127.0.0.1", "::10.0.0.1", "64:ff9b::192.168.1.1", "64:ff9b::7f00:1", "2002:c0a8:101::1", "2002:7f00:1::", "2001:0:1::1", "64:ff9b:1::808:808"] {
            assert!(ip(s), "{s} gilt als oeffentlich");
        }
        for s in ["8.8.8.8", "100.128.0.1", "172.32.0.1", "2606:4700::1111", "2a00:1450:4001::1", "::ffff:8.8.8.8", "64:ff9b::8.8.8.8", "2002:808:808::1"] {
            assert!(!ip(s), "{s} gilt als intern");
        }
    }

    #[test]
    fn ersatzdienst_nur_fuer_oeffentliche_namen() {
        let ips = |v: &[&str]| v.iter().map(|s| s.parse().unwrap()).collect::<Vec<IpAddr>>();
        assert!(public_name("www.example.com", &ips(&["93.184.216.34", "2606:4700::1111"])));
        assert!(!public_name("www.example.com", &ips(&["93.184.216.34", "192.168.1.5"])));
        assert!(!public_name("www.example.com", &[]));
        for h in ["router", "router.", "localhost", "", "8.8.8.8", "2606:4700::1111"] {
            assert!(!public_name(h, &ips(&["8.8.8.8"])), "{h}");
        }
    }
}
