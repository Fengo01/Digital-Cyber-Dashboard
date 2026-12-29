# Sprachpakete

Alle angezeigten Texte des Dashboards stehen in `web/lang/<code>/`. Im Code steht nur der Schlüssel. Gewählt wird die Sprache unter Einstellungen → Start & Verhalten.

```
web/lang/de/            Deutsch: Vorlage für alle anderen, springt bei fehlenden Texten ein
web/lang/en/            Englisch
  _sprache.json         {"name": "English", "locale": "en-GB"}
  index.json            Hauptseite in index.html
  settings.json         Einstellungen in index.html
  app.json, todo.json … je Skript in web/ eine Datei
  programm.json         Texte aus dem Rust-Teil (Fehler, Benachrichtigungen, Export)
```

Der Schlüssel ist `<datei>.<name>`: `todo.neueListe` steht in `todo.json` unter `neueListe`.

## Texte verwenden

| Wo | So |
|---|---|
| `web/*.js` | `tx('todo.neueListe')`, mit Werten `tx('app.version', {version: v})` |
| `web/index.html` | `{{settings.sprache}}` |
| `apps/dashboard/src/*.rs` | `tx("programm.heute")`, mit Werten `txf!("programm.uhrzeit", zeit = z)` |

- Den Schlüssel immer ausschreiben, nie zusammensetzen. Nur so findet der Test fehlende und unbenutzte Texte.
- Ganze Sätze mit Platzhaltern `{name}`, keine Satzteile aneinanderhängen: Die Wortstellung ist in jeder Sprache anders.
- Einzahl und Mehrzahl als Objekt, die Zahl heißt `n`: `{"one": "{n} Termin", "other": "{n} Termine"}`. Die Formen richten sich nach der Sprache (Polnisch braucht vier). In `programm.json` geht das nicht.
- HTML (`<b>`, `&amp;`) nur in `index.json` und `settings.json`, sonst reiner Text.
- Datum und Zahlen mit `LOCALE` formatieren, nie mit `'de-DE'` oder von Hand mit Punkten.
- Nie den angezeigten Text vergleichen oder speichern, dafür Kennungen nehmen.

Nicht übersetzt werden Eigennamen, Eingaben des Nutzers, Protokoll und Diagnosebericht.

## Neuer Text

1. In `web/lang/de/<datei>.json` eintragen, Name kurz und in camelCase ohne Umlaute.
2. Denselben Schlüssel in **allen** anderen Sprachen übersetzen.
3. `node --test tests/sprachen.test.js`

## Neue Sprache

1. `web/lang/de/` nach `web/lang/<code>/` kopieren (z. B. `fr`).
2. In `_sprache.json` den Namen in der eigenen Sprache und die `locale` eintragen (z. B. `Français`, `fr-FR`).
3. Alle Texte übersetzen. Schlüssel, `{Platzhalter}` und Tags bleiben gleich.
4. `node --test tests/sprachen.test.js`, danach die Design-Tests: Sie zeigen jede Sprache in allen Einstellungsseiten und melden zu breite Texte.

Code muss dafür niemand ändern: `build.rs` nimmt jeden Ordner in die .exe auf, und die Auswahl in den Einstellungen füllt sich von selbst.
