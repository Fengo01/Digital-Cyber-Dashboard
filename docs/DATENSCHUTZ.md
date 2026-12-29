# Was das Dashboard speichert und wohin es sich verbindet

Es gibt kein Konto, keine Nutzungsstatistik und keinen eigenen Server. Alles liegt auf dem PC unter `%LOCALAPPDATA%\AIODashboard\`.

## Dateien im Datenordner

| Datei / Ordner | Inhalt |
| --- | --- |
| `settings.json` | Apps, Arbeitsbereiche, Aussehen, Wecker und Timer-Vorgaben |
| `notes_local.json`, `cal_local.json`, `todo_local.json` | eigene Notizen, Termine und Aufgaben |
| `trash.json` | Papierkorb: Gelöschtes der letzten 30 Tage |
| `reminders.json` | welche Termin-Erinnerungen schon gezeigt wurden |
| `backups\` | automatische Sicherungen (7 tägliche, 4 wöchentliche, 5 mit Anlass) |
| `web\` | Anmeldungen und Zwischenspeicher der Websites, je Anmelde-Profil |
| `todo_*.bin` | Anmeldung bei Microsoft To Do bzw. Google Tasks, mit Windows (DPAPI) verschlüsselt |
| `extensions\`, `ext_neu\` | Browser-Erweiterungen und bereitliegende neue Versionen |
| `weather_cache.json`, `ics_cache\`, `lyrics_cache.json`, `icons\` | letzter Stand für den Betrieb ohne Netz |
| `dashboard.log*` | Protokoll |
| `*.kaputt*.json` | Kopie einer beschädigten Datei, bevor neu begonnen wurde |

**Sicherungen** (automatisch und von Hand) enthalten keine Anmeldungen, aber Notizen, Termine, Aufgaben und die Adressen abonnierter Kalender. Eine private iCal-Adresse ist selbst ein Zugangsschlüssel: Sicherungsdateien deshalb nicht weitergeben.

## Verbindungen

| Ziel | Wann | Was wird übertragen |
| --- | --- | --- |
| `api.open-meteo.com` | Wetter; Gegenprobe, ob das Internet erreichbar ist | eingestellter Ort (Koordinaten); bei der Gegenprobe nichts |
| `geocoding-api.open-meteo.com` | Ortssuche in den Einstellungen | der Suchtext |
| `www.msftconnecttest.com` | Prüfung, ob das Internet erreichbar ist | nichts |
| `lrclib.net` | Lyrics zum laufenden Titel | Titel, Interpret, Länge |
| `api.github.com`, `github.com` | Suche nach Updates (abschaltbar) und Download | nichts über den Nutzer |
| `clients2.google.com`, `chromewebstore.google.com` | Browser-Erweiterungen laden und aktualisieren | Kennungen der installierten Erweiterungen, Version der WebView2-Laufzeit |
| `www.google.com` (Favicon-Dienst) | nur, wenn eine öffentliche Website kein eigenes Symbol liefert | Name der Website, nie Namen aus dem eigenen Netz |
| Microsoft- und Google-Anmeldung, `graph.microsoft.com`, `tasks.googleapis.com` | nur mit eingerichtetem Microsoft To Do bzw. Google Tasks | die Aufgaben |
| eingetragene Kalender-Adressen | nur mit Kalender-Abos | nichts |
| `go.microsoft.com` | nur das Installationsprogramm, wenn die WebView2-Laufzeit fehlt | nichts |

Wie bei jedem Abruf sieht die Gegenstelle die IP-Adresse. Eingebundene Websites verhalten sich wie im Browser und folgen ihren eigenen Regeln.
