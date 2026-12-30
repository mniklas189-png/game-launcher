# Game Launcher

Ein Launcher für alle meine Spiele und Programme auf GitHub: herunterladen, aktualisieren, reparieren, starten. Für Linux und Windows.

## Herunterladen

Beide Dateien liegen im [neuesten Release](https://github.com/mniklas189-png/game-launcher/releases/latest). Danach aktualisiert sich der Launcher selbst.

- **Linux:** `GameLauncher-linux.AppImage` laden, ausführbar machen (`chmod +x GameLauncher-linux.AppImage`) und starten.
- **Windows:** `GameLauncher-win.exe` laden und starten. Das Programm ist nicht signiert, deshalb warnt Windows beim ersten Öffnen.

## Benutzen
Neue Spiele landen in `~/Games/Game Launcher`, der Ordner lässt sich in den Einstellungen ändern.

## Neue Spiele veröffentlichen

Der Launcher durchsucht das Konto `mniklas189-png` von selbst. Ein neues Spiel erscheint spätestens nach zwei Stunden, mit „Nach Updates suchen“ sofort, ohne Update des Launchers, wenn:

1. das Repo **öffentlich** ist und
2. es ein **Release** mit einem Build gibt, dessen Name das System nennt: `MeinSpiel-Linux.zip` und `MeinSpiel-Windows.zip`.

Unity-, Unreal- und Godot-Spiele werden am Inhalt der ZIP erkannt. Bei anderen Spielen, und bei Browser-Spielen auf GitHub Pages, gib dem Repo das Topic `game`.

Ein Update ist einfach ein neues Release. Updates werden beim Start und alle 30 Minuten gesucht. Verglichen wird das Tag: Ist das neueste Release ein anderes als das installierte, gibt es ein Update. Vorabversionen zählen nur, solange es kein normales Release gibt.

Erlaubt sind `.zip`, `.tar`, `.tar.gz`, `.AppImage` und geteilte Archive (`.tar.001`, `.tar.002`, …) für Spiele über 2 GB. Dateien mit `launcher`, `patch`, `setup`, `debug` oder `symbols` im Namen werden übergangen.

### Titel, Text und Bild (freiwillig)

Eine `game.json` im Hauptordner des Repos:

```json
{
  "title": "Mein Spiel",
  "about": "Ein Satz, worum es geht.",
  "tags": ["Horror", "Koop"],
  "cover": "docs/cover.jpg",
  "color": "#ff9550",
  "exec": { "linux": "MeinSpiel.sh", "win32": "MeinSpiel.exe" }
}
```

Alles darin ist freiwillig. `exec` braucht es nur, wenn das falsche Programm startet. `cover` füllt das ganze Fenster, am besten ein Bild aus dem Spiel, quer und mindestens 1600 Pixel breit, mit dem Motiv rechts. Fehlt die Angabe, nimmt der Launcher das erste Bild aus der README. `color` ist die Farbe für Hinweise und Fortschritt; nimm eine helle. Weitere Felder: `kind` (`"app"` stellt es zu den Programmen), `web` (Adresse eines Browser-Spiels), `asset` (Muster für den Dateinamen), `windowsOnly`.

## Wie die Spiele aktualisiert werden

| Spiel | Weg |
|---|---|
| Ball Bath, Static Below, alle künftigen | ganzes Archiv, mit SHA-256 geprüft; eigene Dateien im Spielordner bleiben |
| How Could It Be You, Greyline, ASHLINE | nur geänderte Blöcke, im eigenen Format des Spiels |
| Vector Rush, Vibe Dev Tycoon | laufen im Browser |

Downloads lassen sich anhalten und gehen später an derselben Stelle weiter. Die alte Version wird erst ersetzt, wenn die neue vollständig geprüft ist.

## Eigene Einträge auf diesem Computer

`~/.config/game-launcher/games.json` ergänzt die Liste nur hier. Sie eignet sich für private Spiele (`external`: installiert ein eigener Launcher), für lokale Builds (`local`: ein Ordner) und für Programme, die schon auf dem Computer liegen (`command`: die Startdatei). Bild und Symbol stehen in `cover` und `icon`, weitere Hintergründe in `shots`, das Fenster eines Programms in `shot`. In derselben Umgebung liegen Einstellungen, Protokolle und Spielzeiten.

## Entwickeln

```bash
npm install
npm start
npm test
npm run list
npm run build:linux
npm run build:windows
```

- `src/core/` ist der Kern ohne Oberfläche, `src/cli.js` bedient ihn von der Kommandozeile.
- `src/games.json` enthält Texte und Besonderheiten der bekannten Spiele.
- `test/` prüft gegen einen nachgebauten GitHub-Server.

Die fertige App sucht ihre eigenen Updates in den Releases von `mniklas189-png/game-launcher`. Dafür gehören die Dateien aus `dist` samt `latest-linux.yml` und `latest.yml` in jedes Release.

Schrift: Archivo, SIL Open Font License 1.1.
