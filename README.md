# Digital Cyber Dashboard

Ein kostenloses Open-Source-Desktop-Dashboard für **Windows 11 (64 Bit)**, gebaut mit **Rust + Tauri 2 (WebView2)**.
Es holt deine Programme, Websites und eigene Widget-Seiten als Tabs in ein einziges Fenster – dazu Uhr, Wetter, Mediensteuerung, Leistungsgraphen und eine Seitenleiste mit To Do, Notizen, Kalender und Lyrics.

![Übersicht: Uhr, Wetter, Termine, Timer, To Do und Leistungsgraphen](docs/screenshots/uebersicht.png)

## Funktionen

### Alles als Tab
- **Apps vom PC** – Programme aus dem Startmenü (klassische Programme und Store-Apps) lassen sich hinzufügen. Ihr Fenster wird direkt ins Dashboard eingebettet oder öffnet sich auf Wunsch als eigenes Fenster. Manche Store-Apps gehen nur als eigenes Fenster.
- **Websites** – laufen als eingebettete WebView2-Ansichten mit eigenen **Anmelde-Profilen**, unabhängig vom System-Browser. Login-Seiten lassen sich vorübergehend in einem großen Fenster öffnen.
- **Widget-Seiten** – eigene Tabs aus Widgets (Uhr, Kalender, Notizen, To Do, Musik, Wetter, Leistung …), angelegt im **Widget-Center**.
- **Arbeitsbereiche** – Tabs in Gruppen ordnen, pro Arbeitsbereich ein frei belegbares Widget-Feld.

### Rund um den Tag
- **Seitenleiste** – To Do (lokal, Microsoft To Do, Google Tasks), Notizen, Kalender (lokal, iCal-Abos, Google, Outlook), mitlaufende Lyrics sowie Uhr, Timer, Stoppuhr und Wecker.
- **Media-Center** – Titel, Cover und Steuerung des laufenden Players über die Windows-Mediensteuerung, ohne Verzögerung; Lautstärke direkt im Kopfbereich.
- **Wetter** – aktuell, stündlich und sieben Tage (Open-Meteo), auch offline mit dem letzten Stand.
- **Leistungsgraphen** – CPU, GPU, Arbeitsspeicher und Netzwerk, mit Detailansichten wie im Task-Manager.

### Sparsam und schnell eingerichtet
- **Wenig Arbeitsspeicher** – Websites laden erst beim Anklicken, ungenutzte schlafen ein und werden eingefroren. Drei Stufen (Sparsam, Ausgewogen, Alles bereit) und eine Live-Anzeige des Verbrauchs.
- **Deutsch und Englisch** – umstellbar unter *Einstellungen → Start & Verhalten*.
- **Einrichtungs-Assistent** – beim ersten Start: Apps wählen, Seitenleiste einrichten, anmelden, Leistungsstufe.
- **Offline-fähig** – ohne Netz zeigt das Dashboard ein Widget-Feld statt leerer Seiten und lädt alles nach, sobald die Verbindung zurück ist.

## Installation

Voraussetzung: Windows 11 mit 64 Bit.

1. Unter [Releases](../../releases/latest) die `Setup.exe` Datei herunterladen und starten.
2. Der Assistent prüft die Voraussetzungen (die WebView2-Runtime lädt er bei Bedarf von Microsoft nach), fragt nach dem Speicherort – nur für dich, für alle Benutzer (mit Administratorrechten) oder ein eigener Ordner – sowie nach Autostart, Desktop-Symbol und Startmenü-Eintrag.
3. Fertig. Deinstallieren geht über *Einstellungen → Apps → Installierte Apps*; Einstellungen und Anmeldungen können dabei erhalten bleiben.

**Ohne Fenster:** `Setup.exe --silent` installiert für den aktuellen Benutzer (dazu `--dir <Ordner>`, `--desktop`, `--autostart`, `--no-startmenu`), `Deinstallieren.exe --uninstall --silent` entfernt das Programm und behält die Daten. Geht etwas schief, steht der Grund in `%TEMP%\DigitalCyberDashboard-Setup.log`.

Das Programm ist nicht signiert – Windows SmartScreen fragt deshalb beim ersten Start nach („Weitere Informationen → Trotzdem ausführen“).

**Updates:** Das Dashboard meldet neue Versionen von selbst und zeigt vor und nach dem Update, was sich ändert (abschaltbar). Von Hand: *Einstellungen → Start & Verhalten → Nach Updates suchen*. Es holt die neueste Version von GitHub, prüft ihre Prüfsumme und ersetzt nur die Programmdatei – Einstellungen, Apps und Anmeldungen bleiben erhalten.

**Änderungen:** Was sich in welcher Version geändert hat, steht im [CHANGELOG](CHANGELOG.md) und bei den einzelnen [Releases](../../releases).

## Bilder

| Apps hinzufügen | Widget-Center |
| --- | --- |
| ![Einstellungen – Apps: Typ App oder Website, Suche nach installierten Programmen](docs/screenshots/apps.png) | ![Widget-Center: Widget-Seiten anlegen und Widgets wählen](docs/screenshots/widget-center.png) |
| **Leistung & Speicher** | **Einrichtung** |
| ![Leistung & Speicher: Stufen und Arbeitsspeicher je Profil](docs/screenshots/leistung-speicher.png) | ![Einrichtungs-Assistent beim ersten Start](docs/screenshots/einrichtung.png) |

## Aufbau

```
apps/dashboard/   Rust-Crate „digital-dashboard“ (Tauri 2, ein Prozess mit lokalem HTTP-Server auf 127.0.0.1)
apps/installer/   Installationsprogramm „dashboard-setup“ (Tauri 2, bringt die App gzip-komprimiert mit)
web/              Oberfläche (HTML/CSS/JS ohne Framework), gzip-komprimiert in die .exe eingebettet
web/lang/         Sprachpakete: alle angezeigten Texte, ein Ordner je Sprache (siehe docs/SPRACHPAKETE.md)
docs/             Bilder für diese Seite
build.bat         baut und installiert direkt (für die Entwicklung)
build-setup.bat   baut das Installationsprogramm nach dist\
```

Einstellungen und Daten liegen in `%LOCALAPPDATA%\AIODashboard\` (`settings.json`, lokale Notizen, Termine und Aufgaben, Protokoll `dashboard.log`).

## Bauen

Voraussetzungen: Windows 11, [Rust](https://rustup.rs) (stable, MSVC), WebView2-Runtime (bei Windows 11 dabei).

```powershell
cd apps
cargo build --release -p digital-dashboard
```

Bauen **und** direkt installieren (für die Entwicklung; beendet ein laufendes Dashboard):

```powershell
.\build.bat /nopause
```

Installationsprogramm für ein Release bauen (`dist\Digital-Cyber-Dashboard-<Version>-Setup.exe`):

```powershell
.\build-setup.bat /nopause
```

Tests (der Kalender-Test braucht [Node.js](https://nodejs.org)):

```powershell
cd apps; cargo test -p digital-dashboard
```

```powershell
node --test "tests/*.test.js"
```

Design-Tests mit [Playwright](https://playwright.dev) nach jeder Änderung an der Oberfläche (oder der Website, sobald sie im Repo liegt). Sie zeigen `web/` mit erfundenen Daten in Edge, das laufende Dashboard bleibt unberührt. Die Bilder zum Ansehen liegen danach in `tests/design/ergebnis/`:

```powershell
cd tests/design; npm ci; npm test
```

Welche Gestaltungsregeln gelten und wie sie geprüft werden, steht in [docs/DESIGNREGELN.md](docs/DESIGNREGELN.md).

Das Installationsprogramm packt beim Bauen die fertige App ein; für seine Tests reicht irgendeine .exe:

```powershell
cd apps; $env:DASHBOARD_EXE = "$env:SystemRoot\System32\where.exe"; cargo test -p dashboard-setup
```

Bei jedem Push auf `main` und bei Pull Requests läuft dasselbe im Entwicklungs-Repo auf GitHub (`.github/workflows/pruefen.yml`). Die Schnittstellen zwischen Oberfläche und Programm beschreibt [docs/SCHNITTSTELLEN.md](docs/SCHNITTSTELLEN.md).

Die Version steht in `apps/Cargo.toml` (`[workspace.package] version`). Für ein Update: Version erhöhen, Eintrag in `CHANGELOG.md` ergänzen, Installationsprogramm bauen und als Release mit dem Tag `v<Version>` auf GitHub hochladen – die Datei muss auf `Setup.exe` enden.

## Sicherheit

- Der eingebaute Server lauscht nur auf `127.0.0.1` und prüft Host und Herkunft jeder Anfrage; die Oberfläche läuft mit strenger Content-Security-Policy.
- Updates kommen nur von den Releases dieses Repositorys und werden vor dem Start per SHA-256 geprüft.
- Programme werden nur gestartet, wenn sie wirklich im Startmenü stehen; Websites nur über http/https.
- Anmeldedaten für To-Do-Dienste werden mit Windows-DPAPI verschlüsselt und stehen in keiner Sicherung. Sicherungen enthalten aber Notizen, Termine, Aufgaben und die Adressen abonnierter Kalender – nicht weitergeben.
- Erweiterungen werden täglich auf neue Versionen geprüft (Schlüssel und Signatur wie bei der Installation) und beim nächsten Start ausgetauscht. Verlangt eine neue Version mehr Rechte, wartet sie auf die Zustimmung.
- Was gespeichert und wohin verbunden wird: [docs/DATENSCHUTZ.md](docs/DATENSCHUTZ.md).

## Mitmachen

- **Funktion wünschen oder Fehler melden:** [Formular auswählen](https://github.com/Fengo01/Digital-Cyber-Dashboard/issues/new/choose). Ohne GitHub-Konto geht es per E-Mail an fengostechtalk@gmail.com.
- **Eigene Änderung einreichen:** Wie das geht, steht in [CONTRIBUTING.md](CONTRIBUTING.md). Ich sehe jeden Beitrag durch und entscheide, ob er ins Dashboard kommt.
- **Genannt werden:** Wer möchte, steht mit Namen in [MITWIRKENDE.md](MITWIRKENDE.md).

## Software von Dritten

Das Programm enthält freie Rust-Pakete und den WebView2-Loader von Microsoft. Namen, Lizenzen und Lizenztexte stehen in [DRITTANBIETER.md](DRITTANBIETER.md). Genannte Produktnamen und Logos gehören ihren Inhabern; das Projekt gehört zu keinem dieser Anbieter.

## Lizenz

Copyright (C) 2026 Fengo01

Das Projekt steht unter der GNU Affero General Public License v3.0 (`AGPL-3.0-only`), der vollständige Text steht in [LICENSE](LICENSE). Das gilt auch für alle früheren Versionen, selbst wenn ihnen noch ein älterer Lizenztext beiliegt. Im Dashboard steht alles dazu unter Einstellungen → Über & Lizenz.

Dies ist ein privates, KI-gestütztes Open-Source-Hobbyprojekt. Der Code wird „as is“ bereitgestellt, ohne jede Gewährleistung oder Haftung. Nutzung und Hosting erfolgen auf eigene Gefahr.
