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

const STATIC: [&str; 16] = ["inter.woff2", "theme.css", "lang.js", "app.css", "motion.js", "ui.js", "quick.js", "app.js", "todo.js", "ical.js", "side.js", "widgets.js", "board.js", "system.js", "palette.js", "setup.js"];

/// Sprachpakete web/lang/<code>/*.json zusammenlegen -> OUT_DIR/langs.rs mit PACKS_JSON (Deutsch zuerst, siehe lang.rs)
fn pack_langs(out: &Path) {
    let root = Path::new("../../web/lang");
    println!("cargo:rerun-if-changed={}", root.display());
    let names = |dir: &Path| {
        let mut v: Vec<String> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        v.sort_by_key(|n| (n != "de", n.clone()));
        v
    };
    let mut list = String::new();
    for code in names(root) {
        let dir = root.join(&code);
        let read = |f: &str| -> serde_json::Map<String, serde_json::Value> {
            let p = dir.join(f);
            println!("cargo:rerun-if-changed={}", p.display());
            serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
        };
        let info = read("_sprache.json");
        let mut texts = serde_json::Map::new();
        for f in names(&dir) {
            if let Some(area) = f.strip_suffix(".json").filter(|a| !a.starts_with('_')) {
                texts.extend(read(&f).into_iter().map(|(k, v)| (format!("{area}.{k}"), v)));
            }
        }
        let file = format!("lang_{code}.json");
        std::fs::write(out.join(&file), serde_json::json!({"info": info, "texts": texts}).to_string()).unwrap();
        list += &format!("(\"{code}\", include_str!(concat!(env!(\"OUT_DIR\"), \"/{file}\"))),\n");
    }
    std::fs::write(out.join("langs.rs"), format!("static PACKS_JSON: &[(&str, &str)] = &[\n{list}];\n")).unwrap();
}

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
    pack_langs(&out);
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
