//! Ordner prüfen, Dateien austauschen und entfernen: alles, was ohne Oberfläche und Registry auskommt (und Tests hat).
//! Grundregel: Zu keinem Zeitpunkt fehlt die alte App, solange die neue nicht vollständig an ihrem Platz liegt.
use std::io::Write;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::{Duration, Instant};

pub const EXE: &str = "Digital Cyber Dashboard.exe";
pub const UNINST: &str = "Deinstallieren.exe";
pub const LICENSES: &str = "Lizenzen.txt";

/// Fehler mit fester Nummer: Die Kopie mit Adminrechten kann nur ihren Rückgabewert melden, `text` übersetzt ihn zurück
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Fail {
    Dir = 2,
    Space = 3,
    Locked = 4,
    Write = 5,
    Registry = 6,
    Payload = 7,
}

impl Fail {
    pub fn from_code(c: u32) -> Option<Fail> {
        [Fail::Dir, Fail::Space, Fail::Locked, Fail::Write, Fail::Registry, Fail::Payload].into_iter().find(|f| *f as u32 == c)
    }

    pub fn text(self) -> &'static str {
        match self {
            Fail::Dir => "Dieser Ordner ist als Speicherort nicht erlaubt.",
            Fail::Space => "Auf dem Laufwerk ist nicht genug Platz frei.",
            Fail::Locked => "Eine Programmdatei ist noch in Benutzung. Bitte das Dashboard schließen (auch bei anderen angemeldeten Benutzern) und erneut versuchen.",
            Fail::Write => "Die Programmdateien ließen sich nicht schreiben oder löschen.",
            Fail::Registry => "Der Eintrag unter „Installierte Apps“ ließ sich nicht anlegen.",
            Fail::Payload => "Die mitgebrachten Programmdaten sind beschädigt. Bitte das Installationsprogramm neu herunterladen.",
        }
    }

    fn of(e: &std::io::Error) -> Fail {
        match e.raw_os_error() {
            Some(39 | 112) => Fail::Space,       // HANDLE_DISK_FULL, DISK_FULL
            Some(5 | 32 | 33) => Fail::Locked,   // ACCESS_DENIED (laufende .exe), SHARING_, LOCK_VIOLATION
            _ => Fail::Write,
        }
    }
}

/// Ordner, die beim Prüfen eine Rolle spielen (im Test frei wählbar)
pub struct Places {
    pub windows: PathBuf,
    pub data: PathBuf,
    /// alter Ablageort im Datenordner: für Updates weiter erlaubt
    pub legacy: PathBuf,
}

fn low(p: &Path) -> PathBuf {
    PathBuf::from(p.to_string_lossy().to_lowercase())
}

pub fn same(a: &Path, b: &Path) -> bool {
    low(a) == low(b)
}

fn inside(p: &Path, base: &Path) -> bool {
    !base.as_os_str().is_empty() && low(p).starts_with(low(base))
}

/// Eingabe -> eindeutiger Ordner: vollständig, ohne `..`, ohne Schrägstrich am Ende, kein Gerätepfad (`\\?\`)
pub fn clean_dir(s: &str) -> Result<PathBuf, String> {
    const FULL: &str = "Bitte einen vollständigen Ordner angeben (nicht nur ein Laufwerk).";
    let p = Path::new(s.trim());
    if !p.is_absolute() || p.components().any(|c| c == Component::ParentDir) || s.contains('"') {
        return Err(FULL.into());
    }
    match p.components().next() {
        Some(Component::Prefix(x)) if matches!(x.kind(), Prefix::Disk(_) | Prefix::UNC(..)) => Ok(p.components().collect()),
        _ => Err(FULL.into()),
    }
}

/// Ordner erlaubt? Eine vorhandene Installation darf an ihrem Ort bleiben, sonst muss der Ordner leer (oder neu) sein –
/// so überschreibt die Installation nie fremde Dateien.
pub fn check_dir(dir: &Path, at: &Places) -> Result<(), String> {
    if inside(dir, &at.windows) {
        return Err("Der Windows-Ordner ist als Speicherort nicht erlaubt.".into());
    }
    if dir.join(EXE).is_file() {
        return Ok(());
    }
    if dir.parent().is_none() {
        return Err("Bitte einen vollständigen Ordner angeben (nicht nur ein Laufwerk).".into());
    }
    if inside(dir, &at.data) && !same(dir, &at.legacy) {
        return Err("Das ist der Datenordner des Dashboards – bitte einen anderen Ordner wählen.".into());
    }
    if dir.is_file() {
        return Err("Unter diesem Namen gibt es schon eine Datei.".into());
    }
    let ours = [UNINST.to_string(), LICENSES.to_string(), new_name(EXE), new_name(UNINST), new_name(LICENSES)];
    let foreign = std::fs::read_dir(dir).is_ok_and(|d| d.flatten().any(|e| !ours.iter().any(|o| e.file_name().eq_ignore_ascii_case(o))));
    if foreign {
        return Err("In diesem Ordner liegen schon andere Dateien – bitte einen eigenen Unterordner für das Dashboard angeben.".into());
    }
    Ok(())
}

/// Pfad als Aufrufparameter: ein `\` am Ende würde das schließende Anführungszeichen aufheben
pub fn quoted(p: &Path) -> String {
    let s = p.to_string_lossy();
    format!("\"{s}{}\"", if s.ends_with('\\') { "\\" } else { "" })
}

fn new_name(file: &str) -> String {
    format!("{file}.neu")
}

/// wiederholt, solange die Datei gesperrt ist (Virenscanner, noch schließendes Programm)
fn retry(limit: Duration, mut f: impl FnMut() -> std::io::Result<()>) -> Result<(), Fail> {
    let t = Instant::now();
    loop {
        match f() {
            Ok(()) => return Ok(()),
            Err(e) if Fail::of(&e) != Fail::Locked || t.elapsed() >= limit => return Err(Fail::of(&e)),
            Err(_) => std::thread::sleep(Duration::from_millis(200)),
        }
    }
}

/// Datei vollständig daneben schreiben und dann in einem Schritt austauschen. Scheitert etwas, bleibt die alte liegen.
pub fn put_file(dir: &Path, name: &str, data: &[u8], limit: Duration) -> Result<(), Fail> {
    let (tmp, target) = (dir.join(new_name(name)), dir.join(name));
    let r = std::fs::File::create(&tmp)
        .and_then(|mut f| f.write_all(data).and_then(|_| f.sync_all()))
        .map_err(|e| Fail::of(&e))
        // ersetzt unter Windows eine vorhandene Datei, ohne sie vorher zu löschen
        .and_then(|_| retry(limit, || std::fs::rename(&tmp, &target)));
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

/// nur unsere Dateien und dann den Ordner (falls leer) löschen – nie fremde Dateien
pub fn remove_program(dir: &Path, limit: Duration) -> Result<(), Fail> {
    for f in [EXE, UNINST, LICENSES].into_iter().flat_map(|f| [f.to_string(), new_name(f)]) {
        retry(limit, || gone(std::fs::remove_file(dir.join(&f))))?;
    }
    let _ = std::fs::remove_dir(dir);
    Ok(())
}

/// Ordner samt Inhalt löschen (Daten des Dashboards); WebView2 gibt seine Dateien erst kurz nach dem Schließen frei
pub fn remove_tree(dir: &Path, limit: Duration) -> Result<(), Fail> {
    if !dir.is_absolute() || dir.parent().is_none() {
        return Err(Fail::Dir);
    }
    let t = Instant::now();
    while let Err(e) = gone(std::fs::remove_dir_all(dir)) {
        if t.elapsed() >= limit {
            return Err(Fail::of(&e));
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    Ok(())
}

fn gone(r: std::io::Result<()>) -> std::io::Result<()> {
    match r {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        r => r,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;

    struct Tmp(PathBuf);
    impl Tmp {
        fn new(n: &str) -> Tmp {
            let d = std::env::temp_dir().join(format!("dcd-setup-test-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Tmp(d)
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    const SHORT: Duration = Duration::from_millis(300);

    fn lock(p: &Path) -> std::fs::File {
        std::fs::OpenOptions::new().read(true).share_mode(0).open(p).unwrap()
    }

    fn places() -> Places {
        Places { windows: r"C:\Windows".into(), data: r"C:\U\Local\AIODashboard".into(), legacy: r"C:\U\Local\AIODashboard\Digital Cyber Dashboard".into() }
    }

    #[test]
    fn eingabe_wird_eindeutig() {
        assert_eq!(clean_dir(r" D:\Programme\Dash\ ").unwrap(), PathBuf::from(r"D:\Programme\Dash"));
        assert_eq!(clean_dir("D:/Programme//Dash").unwrap().to_string_lossy(), r"D:\Programme\Dash");
        for bad in ["", "Dash", r"\Dash", "D:Dash", r"C:\Users\..\Windows", r"\\?\C:\Windows", "D:\\a\"b"] {
            assert!(clean_dir(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn verbotene_ordner() {
        let p = places();
        for bad in [r"Q:\", r"C:\Windows", r"c:\WINDOWS\Dash", r"C:\U\Local\aiodashboard", r"C:\U\Local\AIODashboard\web"] {
            assert!(check_dir(Path::new(bad), &p).is_err(), "{bad}");
        }
        for ok in [r"Q:\Dash", r"C:\Windows-Tools\Dash", r"C:\U\Local\AIODashboard\Digital Cyber Dashboard"] {
            assert!(check_dir(Path::new(ok), &p).is_ok(), "{ok}");
        }
    }

    #[test]
    fn fremde_dateien_bleiben_unberuehrt() {
        let t = Tmp::new("fremd");
        assert!(check_dir(&t.0, &places()).is_ok(), "leerer Ordner ist erlaubt");
        std::fs::write(t.0.join(UNINST), b"x").unwrap();
        std::fs::write(t.0.join(LICENSES), b"x").unwrap();
        assert!(check_dir(&t.0, &places()).is_ok(), "Rest einer alten Installation ist erlaubt");
        std::fs::write(t.0.join("anderes.exe"), b"fremd").unwrap();
        assert!(check_dir(&t.0, &places()).is_err());
        std::fs::write(t.0.join(EXE), b"alt").unwrap();
        assert!(check_dir(&t.0, &places()).is_ok(), "vorhandene Installation darf aktualisiert werden");
        remove_program(&t.0, SHORT).unwrap();
        assert_eq!(std::fs::read(t.0.join("anderes.exe")).unwrap(), b"fremd");
        assert!(!t.0.join(EXE).exists() && !t.0.join(UNINST).exists() && !t.0.join(LICENSES).exists());
    }

    #[test]
    fn alte_app_bleibt_wenn_der_austausch_scheitert() {
        let t = Tmp::new("austausch");
        std::fs::write(t.0.join(EXE), b"alt").unwrap();
        let hold = lock(&t.0.join(EXE));
        assert_eq!(put_file(&t.0, EXE, b"neu", SHORT), Err(Fail::Locked));
        drop(hold);
        assert_eq!(std::fs::read(t.0.join(EXE)).unwrap(), b"alt");
        assert!(!t.0.join(new_name(EXE)).exists(), "keine Reste");
        put_file(&t.0, EXE, b"neu", SHORT).unwrap();
        assert_eq!(std::fs::read(t.0.join(EXE)).unwrap(), b"neu");
    }

    #[test]
    fn gesperrte_dateien_melden_fehler() {
        let t = Tmp::new("gesperrt");
        std::fs::write(t.0.join(EXE), b"x").unwrap();
        let hold = lock(&t.0.join(EXE));
        assert_eq!(remove_program(&t.0, SHORT), Err(Fail::Locked));
        assert!(remove_tree(&t.0, SHORT).is_err());
        drop(hold);
        remove_tree(&t.0, SHORT).unwrap();
        remove_tree(&t.0, SHORT).unwrap();
        assert_eq!(remove_tree(Path::new("AIODashboard"), SHORT), Err(Fail::Dir));
    }

    #[test]
    fn rueckgabewerte_und_parameter() {
        for f in [Fail::Dir, Fail::Space, Fail::Locked, Fail::Write, Fail::Registry, Fail::Payload] {
            assert_eq!(Fail::from_code(f as u32), Some(f));
        }
        assert_eq!(Fail::from_code(0), None);
        assert_eq!(quoted(Path::new(r"D:\")), "\"D:\\\\\"");
        assert_eq!(quoted(Path::new(r"D:\A B")), "\"D:\\A B\"");
    }
}
