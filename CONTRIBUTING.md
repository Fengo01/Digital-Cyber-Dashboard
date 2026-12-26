# Mitmachen

Schön, dass du helfen möchtest. Du brauchst dafür keine große GitHub-Erfahrung.

## Funktion wünschen oder Fehler melden

[Öffne die Formulare](https://github.com/Fengo01/Digital-Cyber-Dashboard/issues/new/choose) und wähle „Funktionswunsch“ oder „Fehler“. Du brauchst ein kostenloses GitHub-Konto. Ohne Konto schreib einfach an fengostechtalk@gmail.com.

Was du auf GitHub schreibst, ist öffentlich. Entferne vorher Namen, Adressen, Passwörter und private Inhalte aus Texten und Bildern. **Sicherheitslücken** melde bitte nur per E-Mail.

## Eigene Änderung einreichen

Bei größeren Änderungen frag am besten vorher mit einem Funktionswunsch nach, damit du nichts umsonst baust.

**Kleine Textänderung, direkt im Browser**

1. Öffne die Datei im Repo und klicke auf den Stift. GitHub legt dir dabei eine eigene Kopie an, einen Fork.
2. Ändere den Text und klicke auf „Commit changes“ und dann auf „Propose changes“.
3. Klicke auf „Create pull request“ und fülle die Vorlage aus.

**Änderung am Programm**

1. Klicke im Repo auf „Fork“ und lade deine Kopie mit `git clone` auf den PC.
2. Lege einen eigenen Zweig an: `git switch -c meine-aenderung`
3. Ändere, baue und teste. Die Befehle stehen in der [README](README.md#bauen).
4. Speichere mit `git commit`, lade mit `git push -u origin meine-aenderung` hoch und öffne auf GitHub den angebotenen Pull Request.

Halte einen Pull Request bei einem Thema. Oberfläche und Kommentare sind auf Deutsch.

## Was danach passiert

1. Ich sehe jeden Beitrag durch. Vielleicht frage ich nach, bitte um Änderungen oder lehne ab. Das Projekt ist ein Hobby, eine Antwort kann dauern.
2. Nehme ich ihn an, übernehme ich ihn in mein Entwicklungs-Repo. Dein Pull Request wird deshalb **geschlossen und nicht als „Merged“ angezeigt**. Im Kommentar steht, dass er übernommen ist.
3. Mit der nächsten Version erscheint er hier. Jede Version ist ein einzelner Commit von mir, dein Name steht dann in [MITWIRKENDE.md](MITWIRKENDE.md), wenn du das möchtest.

## Nennung

In der Vorlage wählst du, ob und unter welchem Namen du genannt wirst. Ohne Angabe nenne ich dich nicht. Unabhängig davon zeigt GitHub bei deinem Pull Request öffentlich dein Konto, und deine Commits enthalten den Namen und die E-Mail-Adresse aus deinen Git-Einstellungen. Die Adresse kannst du [bei GitHub verbergen](https://docs.github.com/de/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address).

## Lizenz

Dein Beitrag steht unter derselben Lizenz wie das Projekt: `AGPL-3.0-only` ([LICENSE](LICENSE)). Deine Rechte daran behältst du. Reiche nur ein, was du selbst gemacht hast oder unter dieser Lizenz weitergeben darfst. Nenne fremden Code mit Quelle und Lizenz.
