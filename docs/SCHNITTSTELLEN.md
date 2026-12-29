# Schnittstellen zwischen Oberfläche und Programm

Die Oberfläche (`web/`) spricht mit dem eingebauten Server auf `127.0.0.1` (erster freier Port ab 5000). Er ist kein öffentliches API: Anfragen fremder Webseiten beantwortet er mit 403 (Host, Origin, `Sec-Fetch-Site`). Zu große Anfragen ergeben 413, nicht Gespeichertes 500; `message` ist, wenn vorhanden, zum Anzeigen gedacht.

Diese Übersicht nennt die Bereiche und beschreibt genauer, was sich leicht falsch benutzen lässt. Die Einzelheiten stehen in den Kommentaren der genannten Module.

| Bereich | Modul |
| --- | --- |
| `/api/settings`, `/api/apps`, `/api/order`, `/api/board` | `settings.rs` |
| `/api/side`, `/api/look`, `/api/notes`, `/api/cal/*`, `/api/geo` | `side.rs` |
| `/api/todo/*` | `todo.rs` |
| `/api/trash/*` | `trash.rs` |
| `/api/system/*` | `system.rs`, `backup.rs`, `diagnose.rs`, `export.rs` |
| `/api/update/*` | `update.rs` |
| `/api/ext/*` | `extensions.rs` |
| `/api/ui/*` | `dock.rs`, `/api/ui/notify` in `notify.rs` |
| `/api/stats*`, `/api/media*`, `/api/weather`, `/api/net*`, `/api/volume` | gleichnamige Module |

## Papierkorb

`DELETE` für lokale Notizen, Termine, Aufgaben und Aufgabenlisten antwortet `{"status":"ok","trash":"<id>"|null}`. `null` heißt: kein Rückgängig möglich (leere Notiz, unbekannte Kennung, Aufgabe bei Microsoft/Google). Bei 500 wurde **nichts** gelöscht.

- `GET /api/trash` → `{"items":[{"id","kind":"note|event|task|list","title","deleted"}]}`, `deleted` in ms seit 1970, neueste zuerst
- `POST /api/trash/<id>/restore` → `{"status":"ok","kind","item"[,"list"]}`. `item.id` übernehmen, sie kann neu sein. 404 unbekannt, 400 `full`
- `DELETE /api/trash/<id>`, `DELETE /api/trash` – endgültig

## Aufgaben, Termine, Erinnerungen

- Aufgaben: `due` = `"JJJJ-MM-TT"`, `null` oder `""` löscht. Nur wenn `caps.due` in `/api/todo/state` wahr ist, sonst 400.
- Termine: `remind` = Minuten vor Beginn (0–10080), `null` löscht; ganztägig zählt ab 00:00 Uhr. Die Erinnerung zeigt das Programm selbst, auch bei verdecktem Fenster.
- `POST /api/ui/notify` `{title, text, tag}` → `ok`, `off` (in Windows abgeschaltet), 429 bei mehr als 6 in 60 s. Gleicher `tag` ersetzt die vorige Meldung.
- `GET /api/cal/ics/<i>`: Kopf `X-Stale: 1` = letzter bekannter Stand; `?fresh=1` erzwingt einen Abruf.

## Wecker und Timer-Vorgaben

`POST /api/settings` `{"timer": {alarms, presets, opt, set}}` speichert sie in `settings.json` (und damit in jeder Sicherung), BOOT liefert sie als `timer`; `null` = noch nie gespeichert. Der laufende Timer bleibt Sache der Seite.

## Sprache

`POST /api/settings` `{"lang": "en"}` wählt ein Sprachpaket aus `web/lang/`; die Seite muss danach neu laden. BOOT liefert `lang` = `{code, locale, list, texts}`, Lücken deutsch gefüllt. Fehlermeldungen (`message`) kommen in der gewählten Sprache, also nie danach verzweigen, sondern nach `status`. Aufbau: [SPRACHPAKETE.md](SPRACHPAKETE.md).

## Widget-Felder

`POST /api/board` darf vor `POST /api/apps` ankommen: Felder noch unbekannter Gruppen (höchstens 10) bleiben gespeichert, `/api/apps` entfernt verwaiste.

## Sicherungen, Export, Diagnose

- `GET /api/system/backups` → `{"items":[{"name","time","size","reason"}]}`, `reason` = `taeglich|manuell|vor-import|vor-reset|vor-update`
- `POST /api/system/backups` – jetzt sichern; `POST /api/system/backups/restore` `{"name"}` – einspielen, danach startet das Dashboard neu. `skipped` = ausgelassene unbrauchbare Einträge
- `system.backup` (`/api/system/prefs`) schaltet nur die tägliche Sicherung ab
- `GET /api/system/export/ics|md|csv` – Termine, Notizen, Aufgaben zum Herunterladen; `GET /api/system/export` – vollständige Sicherung
- `GET /api/system/diagnose` – Text mit geschwärztem Protokoll

## Erweiterungen

Einträge in `GET /api/ext` haben `update: {version, state, neu[]}`, sobald eine neuere Version bereitliegt. `bereit` = wird beim nächsten Start getauscht, `rechte` = verlangt die Rechte in `neu` und wartet auf `POST /api/ext/update/<id>` `{"ok":true,"version":"<angezeigte Version>"}`. `neu` enthält Rechte und Adressmuster, dazu `devtools_page` und `externally_connectable: <wer>`. Die Texte stammen aus fremden Dateien: nur als Text einsetzen. `window.onExtUpdate()` wird aufgerufen, wenn etwas bereitliegt.
