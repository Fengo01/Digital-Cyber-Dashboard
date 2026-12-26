//! Vor dem Bauen: Programmsymbol aus web/logo.svg erzeugen (alle ueblichen Groessen als PNG-Eintraege,
//! sonst rechnet Windows z. B. das 16-px-Symbol in der Taskleiste unscharf herunter), dann Tauri vorbereiten.
use std::path::Path;

fn make_ico(svg: &Path, out: &Path) -> Option<()> {
    let data = std::fs::read(svg).ok()?;
    let tree = resvg::usvg::Tree::from_data(&data, &resvg::usvg::Options::default()).ok()?;
    let mut pngs = Vec::new();
    for s in [16u32, 20, 24, 32, 40, 48, 64, 128, 256] {
        let mut pm = resvg::tiny_skia::Pixmap::new(s, s)?;
        let sz = tree.size();
        let k = s as f32 / sz.width().max(sz.height());
        resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(k, k), &mut pm.as_mut());
        pngs.push((s, pm.encode_png().ok()?));
    }
    let mut ico = Vec::new();
    ico.extend_from_slice(&[0, 0, 1, 0]);
    ico.extend_from_slice(&(pngs.len() as u16).to_le_bytes());
    let mut off = 6 + 16 * pngs.len() as u32;
    for (s, d) in &pngs {
        let b = (*s % 256) as u8;
        ico.extend_from_slice(&[b, b, 0, 0]);
        ico.extend_from_slice(&1u16.to_le_bytes());
        ico.extend_from_slice(&32u16.to_le_bytes());
        ico.extend_from_slice(&(d.len() as u32).to_le_bytes());
        ico.extend_from_slice(&off.to_le_bytes());
        off += d.len() as u32;
    }
    for (_, d) in &pngs {
        ico.extend_from_slice(d);
    }
    if std::fs::read(out).ok().as_deref() != Some(&ico[..]) {
        std::fs::write(out, ico).ok()?;
    }
    Some(())
}

const STATIC: [&str; 10] = ["theme.css", "app.css", "motion.js", "app.js", "todo.js", "side.js", "widgets.js", "board.js", "system.js", "setup.js"];

fn main() {
    let svg = Path::new("../../web/logo.svg");
    println!("cargo:rerun-if-changed=../../web/logo.svg");
    println!("cargo:rerun-if-changed=../../web/index.html");
    // JS/CSS gzip-komprimiert ablegen (pages.rs liefert sie mit Content-Encoding: gzip aus) -> kleinere .exe
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
    for f in STATIC {
        println!("cargo:rerun-if-changed=../../web/{f}");
        let data = std::fs::read(format!("../../web/{f}")).expect(f);
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        std::io::Write::write_all(&mut gz, &data).unwrap();
        std::fs::write(out.join(format!("{f}.gz")), gz.finish().unwrap()).unwrap();
    }
    // Lizenztexte für Einstellungen → Über & Lizenz, auch ohne Internet lesbar
    for (f, name) in [("LICENSE", "lizenz.txt"), ("DRITTANBIETER.md", "dritte.txt")] {
        println!("cargo:rerun-if-changed=../../{f}");
        let data = std::fs::read_to_string(format!("../../{f}")).expect(f).replace("\r\n", "\n");
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        std::io::Write::write_all(&mut gz, data.as_bytes()).unwrap();
        std::fs::write(out.join(format!("{name}.gz")), gz.finish().unwrap()).unwrap();
    }
    let _ = std::fs::create_dir_all("icons");
    if make_ico(svg, Path::new("icons/icon.ico")).is_none() {
        println!("cargo:warning=Symbol aus web/logo.svg konnte nicht erzeugt werden");
    }
    tauri_build::build();
}
