# Änderungen

Alle Versionen stehen unter [Releases](https://github.com/Fengo01/Digital-Cyber-Dashboard/releases). Eine vorhandene Installation wird beim Update aktualisiert – Einstellungen, Apps und Anmeldungen bleiben erhalten.

**Lizenz:** Seit dem 26. Dezember 2026 steht das Projekt unter der [GNU AGPLv3](LICENSE) (`AGPL-3.0-only`). Das gilt für alle Versionen, auch für die früheren von 1.0.0 bis 1.1.1, selbst wenn ihnen noch ein älterer Lizenztext beiliegt. Die Angabe bei 1.1.1 beschreibt den Stand von damals.

## 1.3.1 – 2026-12-30

**Neu**
- Die Schrift Inter liegt bei und ist Standard. Die Null hat einen Strich und ist nicht mehr mit einem O zu verwechseln.
- Zu lange Titel und Künstler laufen in der Musikanzeige durch.

**Behoben**
- Meldet der Player keinen Künstler (z. B. bei Podcasts), steht der Albumname unter dem Titel.

## 1.3.0 – 2026-12-30

**Neu**
- Einheitliches Aussehen: ein Grauton, passende verschachtelte Ecken, weichere Verläufe, farbige Schatten.
- Ruhigere Übergänge für Fenster, Menüs, Reiter und Zahlen. Mit reduzierter Bewegung bleiben sie aus.
- Meldungen sagen, was schiefging und was du tun kannst.

**Behoben**
- Kleine Schrift ist größer, kräftiger und kontrastreicher.
- Der Fokusrahmen ist überall sichtbar, auch in Eingabefeldern.
- Der Inhalt springt nicht mehr, wenn eine Bildlaufleiste erscheint.
- Knöpfe und Auswahlfelder brechen nicht mehr um.

## 1.2.0 – 2026-12-29

**Neu**
- Sprache wählbar: Deutsch oder Englisch, unter Einstellungen → Start & Verhalten. Das Installationsprogramm bleibt vorerst deutsch.
- Automatische Sicherungen: täglich sowie vor Import, Zurücksetzen und Update.
- Papierkorb für eigene Notizen, Termine, Aufgaben und Listen, 30 Tage lang.
- Erinnerungen an eigene Termine als Windows-Benachrichtigung.
- Fälligkeitsdatum für lokale Aufgaben.
- Browser-Erweiterungen bleiben von selbst aktuell. Neue Versionen gelten ab dem nächsten Start; verlangen sie mehr Rechte, warten sie auf Zustimmung.
- Termine, Notizen und Aufgaben als .ics, .md und .csv sichern.
- Diagnosebericht mit geschwärztem Protokoll.
- Installation und Deinstallation ohne Fenster (`--silent`).
- Funktionswünsche, Fehler und eigene Änderungen lassen sich auf GitHub einreichen, Wünsche auch per E-Mail.

**Behoben**
- Neue Arbeitsbereiche mit Widgets konnten beim gemeinsamen Speichern ein Widget-Feld verlieren.
- Nach einem Stromausfall konnten Einstellungen leer sein.
- Eine beschädigte Sicherung wird vor dem Einspielen erkannt; scheitert das Schreiben, kommt der alte Stand zurück.
- Scheitert ein Update, bleibt die bisherige Version erhalten und startet wieder.
- „Alles zurücksetzen“ löscht auch Protokolle und meldet, wenn etwas übrig bleibt.
- Die To-Do-Anmeldung ging verloren, wenn das Speichern der Einstellungen abgelehnt wurde.
- Kalender-Abos zeigen bei jedem Fehler den letzten Stand; kurze Netzfehler gelten nicht mehr als „keine Lyrics“.
- Blockiert ein Filter die Prüfadresse von Microsoft, gilt das Dashboard nicht mehr als offline.
- Die Einstellung „Uhr (ohne Timer) → Nichts“ beim Klicken ging beim Speichern verloren.
- Weniger Dauerlast ohne Temperatur-Sensor.

## 1.1.2 – 2026-12-26

**Neu**
- Das Dashboard ist jetzt Open Source unter der GNU AGPLv3 (`AGPL-3.0-only`). Sie ersetzt die bisherige Lizenz.
- Einstellungen → Über & Lizenz zeigt Version, Lizenz, Quellcode und die enthaltenen Pakete. Die Lizenztexte sind auch ohne Internet lesbar.

## 1.1.1 – 2026-12-26

**Neu**
- Lizenz: MIT mit Commons Clause. Nutzen, Ändern und Weitergeben ist erlaubt, Verkaufen nicht. Der Text liegt mit den Lizenzen der enthaltenen Pakete als `Lizenzen.txt` im Programmordner.

**Behoben**
- Die Programmdateien enthalten keine Ordnernamen des Rechners mehr, auf dem sie gebaut wurden.

## 1.1.0 – 2026-12-23

**Neu**
- Das Dashboard sucht selbst nach Updates und meldet eine neue Version mit ihren Änderungen: jetzt aktualisieren, später oder diese Version überspringen. Die Meldung wartet, solange im Dashboard getippt wird.
- Nach einem Update zeigt ein Fenster einmal, was sich geändert hat.
- Einstellungen → Start & Verhalten → Updates: automatische Suche abschaltbar, „Was ist neu?“ zeigt die Änderungen aller Versionen.

## 1.0.3 – 2026-12-22

**Behoben**
- In eingebetteten Programmen (z. B. Spotify, Discord) ließ sich nach dem Verlassen des Dashboards nicht mehr tippen, obwohl Klicken ging. Ein Klick gibt ihnen jetzt die Tastatur, und nach Alt+Tab oder Minimieren liegt sie wieder dort, wo zuletzt getippt wurde.
- Nach einem Tab-Wechsel zurück zu einem eingebetteten Programm geht Tippen sofort, ohne erst hineinzuklicken.
- Das Dashboard konnte bei einem Klick in eine App im ungünstigen Moment einfrieren.

## 1.0.2 – 2026-12-20

**Behoben**
- In App-Fenstern ließ sich manchmal nicht tippen, obwohl Klicken ging. Die Tastatur blieb in einer versteckten App hängen – etwa wenn eine App im Hintergrund fertig lud, kurz nach einem App-Wechsel oder wenn sich ein eingebettetes Programm (z. B. Spotify, Discord) von selbst zeigte. Ein Fokus-Wächter holt die Tastatur jetzt sofort in die sichtbare App bzw. ins Dashboard zurück, auch nach Alt+Tab und Wiederherstellen des Fensters.
- Ein Klick in eine App gibt ihr zuverlässig die Tastatur.

## 1.0.1 – 2026-12-18

**Neu**
- Deinstallieren direkt aus dem Dashboard: Einstellungen → Start & Verhalten → „Dashboard deinstallieren …“
- Das Installationsprogramm bietet bei vorhandener Installation auch „Deinstallieren …“ an
- Animationstempo einstellbar: Einstellungen → Darstellung → Animationstempo (0,25× bis 3×)
- Das Installationsprogramm hat dieselben Animationen wie das Dashboard und übernimmt Tempo und An/Aus aus den Dashboard-Einstellungen

## 1.0.0 – 2026-12-11

Erste Version mit Installationsprogramm.

**Neu**
- Installationsprogramm mit Assistent (Voraussetzungen, Speicherort, Autostart, Desktop-Symbol, Startmenü), Deinstallation über „Installierte Apps“
- Updates direkt im Dashboard: Einstellungen → Start & Verhalten → „Nach Updates suchen“
- Apps vom PC einbetten, eine Liste für Apps, Websites und Widget-Seiten, Widget-Center

**Behoben**
- Bitwarden zeigte sein Menü im Passwortfeld in manchen Apps nicht an
