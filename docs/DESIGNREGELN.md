# Designregeln

Gelten für jede Änderung an der Oberfläche in `web/`. Geprüft von `tests/design/regeln.spec.mjs`; was dort nicht messbar ist, auf den Bildern ansehen.

Die Vorlage nennt zu den Regeln 1 bis 16 nur die Überschrift. Was sie hier bedeuten, ist unsere Auslegung.

| Nr. | Regel | So machen wir es |
|---|---|---|
| 1 | Alles ausrichten | Kästen, Texte und Felder einer Fläche teilen sich dieselben Kanten. Raster statt einzelner Abstände. |
| 2 | Titel und Vorschau | Jede Ansicht hat einen Titel. Betrifft vor allem die Website (Seitentitel, Vorschaubild beim Teilen). |
| 3 | Flüssig oder gar nicht | Übergänge nur auf benannten Eigenschaften (`var(--fade)`), nie `all`. Mit „Animationen aus“ oder reduzierter Bewegung gibt es keine. |
| 4 | Ein Grauton | Jedes Grau ist `rgb(var(--grey)/x)`, Text `--text`, `--soft`, `--sub`. Kein Weiß mit Deckkraft. |
| 5 | Knöpfe einzeilig | `white-space:nowrap`. Ausnahme: Auswahlkärtchen mit Beschreibung in `<small>`. |
| 6 | Weiche Verläufe | `in oklab`, geringe Deckkraft, Auslauf in dieselbe Farbe mit Deckkraft 0. |
| 7 | Null mit Strich | `font-variant-numeric:tabular-nums slashed-zero`, Die mitgelieferte Schrift Inter (Standard) kann das. Stellt man Segoe UI ein, bleibt die Null ohne Strich. |
| 8 | Gemeinsam überblenden | Farbe, Rand und Schatten eines Elements wechseln in derselben Zeit (`--m-fade`). |
| 9 | Lesbarer Text | Kontrast mindestens 4,5 : 1. |
| 10 | Eigene Farben | Auch Auswahl, Bildlaufleisten, Häkchen und Regler nutzen die Akzentfarbe. Zustände: `--ok`, `--bad`, `--warn`. |
| 11 | Fokusrahmen behalten | Nie ersatzlos `outline:none`. Bei randlosen Feldern sitzt der Rahmen um das ganze Feld. |
| 12 | Kein seitliches Rollen | Nichts ragt über den Rand. Ausnahme: die Reiterleiste. |
| 13 | Keine dünne Kleinschrift | Mindestens 12 px, unter 13 px mindestens Stärke 500. |
| 14 | Sagen, was falsch ist | Meldungen nennen Ursache und nächsten Schritt, nicht nur „Fehler“. |
| 15 | Kein Springen | `scrollbar-gutter:stable`, feste Höhen für nachladende Teile. |
| 16 | Farbige Schatten | `--shade` statt Schwarz. |
| 17 | Hängende Anführungszeichen | Beginnt ein Text mit „, steht das Zeichen links außerhalb der Kante (`M.hang`, Klasse `.hang`). |

## Verschachtelte Ecken

`R` ist der äußere Radius, `d` Rahmen plus Innenabstand bis zum inneren Kasten:

```
innen = max(R − d, R / 2, min(R, R / 2 + (d − 1,25 · R) · 2 / 3))
```

Eng beieinander haben beide Ecken denselben Mittelpunkt. Danach bleibt mindestens der halbe Radius, ab 1,25 · R wächst er zurück, ab 2 · R ist er voll. In `web/app.css` (Block „DESIGNREGELN“) nur `--o` (= R) und `--d` setzen und das Element in die Liste aufnehmen.

## Übergänge

Alle Animationen sind eigener Code unter der Lizenz des Projekts. Keine Vorlagen aus fremden Sammlungen übernehmen, auch nicht umformuliert. Zeiten (`--m-*`), Kurven (`--ease-*`) und alle `@keyframes` stehen in `web/theme.css`, die Funktionen in `web/motion.js`:

| Anlass | Bewegung | Baustein |
|---|---|---|
| Fenster | hebt sich beim Öffnen, sinkt beim Schließen ab | `m-lift`, `M.pop`, `M.leave` |
| Menü, Auswahl | rollt von der Oberkante ab | `m-roll` |
| Reiter, Modus | gleitet seitlich in Klickrichtung | `M.slide` |
| Zu langer Text | gleitet hin und her, mit Pause an den Enden | `M.lauf` |
| Zahl | leuchtet kurz in der Akzentfarbe | `M.digit` |
| Fehler | roter Rahmen löst sich zweimal | `M.alarm` |
| Erfolg | Ring läuft vom Zeichen weg | `M.ok` |
| Abspielen, Pause | Symbole drehen sich ineinander | `.cbtn` in `app.css` |
