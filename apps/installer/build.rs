//! Vor dem Bauen: die fertige Dashboard-App (target/release/digital-dashboard.exe) gzip-komprimiert ablegen –
//! das Installationsprogramm bringt sie mit und braucht dafür kein Internet. Erst die App bauen, dann dieses Programm.
use std::io::Write;
use std::path::PathBuf;

fn main() {
    let root = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let exe = std::env::var("DASHBOARD_EXE").map(PathBuf::from).unwrap_or_else(|_| root.join("../target/release/digital-dashboard.exe"));
    println!("cargo:rerun-if-changed={}", exe.display());
    println!("cargo:rerun-if-env-changed=DASHBOARD_EXE");
    let data = std::fs::read(&exe).unwrap_or_else(|_| panic!("{} fehlt – zuerst `cargo build --release -p digital-dashboard` ausführen", exe.display()));
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("dashboard.exe.gz");
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    gz.write_all(&data).unwrap();
    std::fs::write(out, gz.finish().unwrap()).unwrap();
    // Lizenz des Dashboards und der enthaltenen Pakete, landet als Lizenzen.txt im Programmordner
    let mut text = format!(
        "Digital Cyber Dashboard {v}\nCopyright (C) 2026 Fengo01\nLizenz: AGPL-3.0-only (Text unten)\nQuellcode dieser Version: https://github.com/Fengo01/Digital-Cyber-Dashboard/tree/v{v}\n\n",
        v = env!("CARGO_PKG_VERSION")
    )
    .into_bytes();
    for f in ["../../LICENSE", "../../DRITTANBIETER.md"] {
        println!("cargo:rerun-if-changed={f}");
        text.extend(std::fs::read(root.join(f)).unwrap_or_else(|_| panic!("{f} fehlt")));
        text.extend(b"\n\n");
    }
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    gz.write_all(&text).unwrap();
    std::fs::write(PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("lizenzen.txt.gz"), gz.finish().unwrap()).unwrap();
    // Logo für die Oberfläche (gleiches Bild wie im Dashboard)
    let _ = std::fs::copy(root.join("../../web/logo.svg"), root.join("ui/logo.svg"));
    println!("cargo:rerun-if-changed=../../web/logo.svg");
    tauri_build::build();
}
