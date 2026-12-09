# Pasta – TODO

Offene Punkte und erledigte Meilensteine, nach Bereich sortiert. Die
[SPEC](SPEC.md) beschreibt den Funktionsumfang und die Roadmap.

Stand: 05.12.2026 (Entwicklungsstand nach 0.1.27)

## Stabilität

- [x] **Schwärzung:** Deckende Masken haben Vorrang. Pixeln, Unschärfe und
      Lupe verwenden die abgedeckten Bilddaten. PNG-Ausgabe mit und ohne Lupe geprüft.
- [x] **Bausteindateien:** Übersprungene oder fehlerhafte YAML-Dateien beim
      Speichern erhalten. Dateien nur bei einer ausdrücklich gewählten Löschung
      oder Umbenennung entfernen.
- [x] **Zwischenablage beim Einfügen:** Die frühere Zwischenablage nur bei
      unverändertem Stand wiederherstellen. Unter Windows Zielfenster und
      simulierte Tastendrücke prüfen.
- [x] **Überlappende Kürzel:** Prüfen, ob ein Trennzeichen ein längeres gültiges
      Kürzel fortsetzt, bevor Pasta das kürzere ersetzt.
- [x] **PNG-Export:** Die sichtbare Zeichenfläche vor der asynchronen PNG-Kodierung
      auf Ansichtsgröße zurücksetzen ([#17](https://github.com/cniehaus/pasty/issues/17)).
- [x] **Lupe am Bildrand:** Ring und Schatten werden am Bildrand abgeschnitten
      ([#15](https://github.com/cniehaus/pasty/issues/15)).
- [ ] **Windows-Fensteraufnahme:** Schwarzes Editorbild mit und ohne laufende
      NVIDIA-Aufnahme prüfen ([#5](https://github.com/cniehaus/pasty/issues/5)).

## Editor und Aufnahme

- [x] **Mehrfachauswahl für Serien** per Häkchen in der Miniaturleiste
- [x] **Mehrfachauswahl von Annotationen** mit Strg bzw. ⌘ für gemeinsames
      Verschieben oder Löschen ([#7](https://github.com/cniehaus/pasty/issues/7))
- [ ] **Collage** aus mehreren Bildern der Miniaturleiste
- [ ] **Hilfslinien bei der Auswahl** – Variante klären:
  - Lupe mit Pixelraster neben dem Mauszeiger
  - Einrasten an Fenster- und Elementkanten
  - Auswahl nachjustieren (Anfasser, Pfeiltasten, ↩ bestätigt)
  - Größe genau eingeben (z. B. 800 × 600)
- [x] **Timer-Aufnahme** 3 s / 10 s (Countdown in der Menüleiste)
- [x] **Zuschneiden** im Editor (Seitenverhältnisse, Drittel-Raster, zerstörungsfrei)
- [ ] **Sprechblasen**
- [x] **Fensteraufnahme** per Klick im Auswahlmodus (Ausschnitt aus dem
      eingefrorenen Monitorbild für Pasta-Fenster und als Rückfall)
- [x] **Miniaturleiste** auf die letzten 20 Aufnahmen der laufenden Sitzung begrenzen,
      auch bei geöffnetem Editor
- [x] **Vorschaurahmen beim Ziehen** für Betonen, Unkenntlich und Lupe
      ([#8](https://github.com/cniehaus/pasty/issues/8))
- [x] **Einstellungen** über eine Schaltfläche im Editor öffnen
      ([#16](https://github.com/cniehaus/pasty/issues/16))
- [x] Strichbreite als **Zahl** statt nur S/M/L (Pfeile und Rahmen, 1–40 pt)
- [x] **Textmarker** (multiplizierend, eigene Markerfarben)
- [x] Größe **XL** für alle Werkzeuge
- [x] **Stempel** (Datum/Uhrzeit, jeder Textbaustein, mit Eingabefeldern)
- [x] Arbeitsfläche wächst mit, wenn etwas über den Bildrand ragt
- [x] Stempel optional mit dem **Zeitpunkt der Aufnahme** statt „jetzt“
- [ ] **Texterkennung (OCR)**: Text im Bildschirmfoto markieren/kopieren, automatisch schwärzen – Bedarf klären
- [x] macOS: Während der Editor offen ist, Dock-Symbol und eigene Menüleiste
      (Über Pasta, Bearbeiten, Fenster) und Erreichbarkeit per ⌘-Tab
- [ ] **Scrollende Aufnahme** – bewusst zuletzt (am aufwändigsten)
- [ ] **Anleitung aus mehreren Aufnahmen** (wie Screenpresso „Document Generator“):
      Aufnahmen auswählen, je ein Satz dazu → Dokument „Schritt 1, 2, 3 …“ als PDF/Word
- [x] **Bild für Mails verkleinern** beim Kopieren/Teilen (längste Seite begrenzen)
- [x] **Letzten Bereich erneut aufnehmen** (eigenes Kürzel, ohne neu zu markieren)
- [x] **Drehen und Spiegeln** im Editor
- [x] **Miniaturleiste umsortieren** (ziehen) und **Serie speichern**: angehakte Aufnahmen als `Name-001.png`, `Name-002.png` … in Leistenreihenfolge
- [x] **Exportnummern** an den ausgewählten Miniaturen anzeigen und beim Umsortieren oder Abwählen aktualisieren
- [x] **Auswahl leeren** entfernt alle Häkchen einer Serie. Die geöffnete Aufnahme bleibt im Editor.
- [ ] **Effekte** für das ganze Bild: Schatten, Rahmen, abgerundete Ecken, abgerissene Kante
- [ ] **Mauszeiger mit aufnehmen** (Einstellung)
- [ ] **Freihand-Stift** und **gefülltes Rechteck** (abdecken, z. B. mit Weiß)
- [ ] **Sofort-Aktion nach der Aufnahme** (Einstellung): Editor öffnen / direkt kopieren / direkt speichern
- [ ] **Dateinamen-Muster** (z. B. `{Datum} {Fenstertitel}.png`) und automatisch speichern
- [ ] Nische: Farbpipette, Lineal/Maße messen, Wasserzeichen
- [ ] Bild aus dem Editor in andere Programme **ziehen** (Drag & Drop; vorerst zurückgestellt)

## Textbausteine und Einfügen

- [x] **Textbausteine-Fenster** mit Ordnern, Kürzeln, Variablen, Eingabefeldern
- [x] **espanso-Dateiformat** für die in der [SPEC](SPEC.md#textbausteine)
      beschriebenen Funktionen
- [x] **Textexpansion** beim Tippen (sofort; mehrdeutige Kürzel und `word: true` nach Leer-/Satzzeichen)
- [x] **Kürzelkonflikte** einschließlich Aliassen in der Bausteinverwaltung anzeigen.
      Eigene Bausteine haben Vorrang. Wenn in der vorrangigen Gruppe mehrere
      Bausteine dasselbe Kürzel verwenden, bleibt es beim Tippen stehen.
- [x] **Auswahlfenster** per Tastenkürzel (meistgenutzte zuerst)
- [x] **Gemeinsame Bausteine** aus einem Ordner auf dem Netzlaufwerk
- [x] **Statistik** (lokal, abschaltbar)
- [x] Feldarten Text/Mehrzeilig/Auswahl/Mehrfachauswahl (espanso `form_fields`), letzte Eingabe als Vorschlag
- [x] **Platzhalter aus einem Benutzerprofil** (`{{name}}`, `{{funktion}}`, `{{kuerzel}}` …) – espanso `global_vars` in `pasta-profil.yml`
- [ ] espanso-Funktionen, die noch fehlen:
  - [ ] `propagate_case` (`alh` → although, `Alh` → Although)
  - [x] Variable `clipboard` (Inhalt der Zwischenablage einfügen)
  - [x] Cursorposition `$|$` nach dem Einfügen
  - [x] Tasten zwischen Textteilen: `$tab$`, `$enter$` (Pasta-Erweiterung, z. B. Empfänger, Betreff und Text einer neuen Mail in einem Baustein)
  - [ ] `$tab$`/`$enter$` in Outlook (klassisch und neu), Thunderbird und Apple Mail unter macOS und Windows ausprobieren
  - [x] Unterordner im gemeinsamen Ordner (espanso liest sie mit)
  - [ ] `global_vars` einer Datei
  - [ ] `markdown` / `html` (formatierte Bausteine, z. B. Signatur mit Link) – ggf. mit Bild
  - [ ] `image_path` (Bild als Baustein)
- [ ] Felder wie bei Lazyboard, die espanso nicht kennt (als gekennzeichnete Pasta-Erweiterung):
      Häkchen-Textstück, Datumsauswahl, Hinweis im Dialog, Formeln/Bedingungen
- [ ] Baustein mit **Bildschirmfoto** (Text und beschriftetes Bild in einem Schritt)
- [x] **Zwischenablage-Verlauf** für Texte, Bilder und unbearbeitete Pasta-Aufnahmen
  - [x] Abschaltbare Aufzeichnung mit einstellbarer Frist und Anzahl, Ausschluss
        gewählter Vordergrundprogramme und vertraulich markierter Kopien
  - [x] Beim Start, regelmäßig im Hintergrund und nach Änderungen der Limits
        bereinigen. Angeheftete Einträge behalten.
  - [x] Reiter „Verlauf“ im Suchfenster (Suchfenster-Kürzel + V) mit Einfügen,
        Anheften, Löschen, „Als Baustein speichern“ und „Im Editor öffnen“
- [ ] Lesbarkeit der gespeicherten Verlaufsdaten prüfen
      ([#12](https://github.com/cniehaus/pasty/issues/12))
- [x] **Emoji** im Suchfenster (eigener Reiter, Suchfenster-Kürzel + E, deutsche Suche, meistgenutzte zuerst, mehrere sammeln mit ⇧↩)
  - [ ] Hautfarben (bisher immer die Standardform)

## Tests und Verteilung

- [x] Browser-Tests in Chromium und WebKit für PNG-Export, Schwärzung,
      Lupe, Miniaturleiste und asynchrones Speichern von Bausteinordnern.
- [x] Rust-Regressionen für Fokuswechsel und Zwischenablage-Versionen beim
      Einfügen, YAML-Import und Speichern, Aufbewahrung und Kürzelerkennung.
- [ ] **Wackelige Browser-Tests:** Bei `npx playwright test --repeat-each=4`
      scheitern vereinzelt Tests in Chromium (zuletzt 5 von 936, darunter
      `canvas.spec.ts`, `overlay.spec.ts`, `snippets.spec.ts`) mit
      „Execution context was destroyed … navigation“. Der Lauf dauerte dabei
      über 11 Minuten statt gut 2. Vermutung: Der Vite-Dev-Server bündelt
      beim ersten Laden eines Pakets die Abhängigkeiten neu und lädt alle
      offenen Seiten neu. Ursache bestätigen, dann z. B. `optimizeDeps`
      in `vite.config.ts` vorbelegen.
- [ ] Rückmeldung vom Mac-Tester (Aufnahme ab 0.1.3)
- [ ] Windows-Tester: Kürzel beim Tippen (AltGr-@, `;e^`), Suchfenster, Einfügen, freie Tastenkürzel
- [ ] Windows-Praxistest für Einfügen bei Fokuswechsel, abgelehnte Tastendrücke
      und eine neue Kopie während der Wiederherstellungsverzögerung
- [ ] Windows: tritt „länger gedrückt halten zum Verschieben“ noch auf?
- [ ] Native Abnahme für gemischte Monitorskalierung und Bild-Einfügen in
      Outlook, Thunderbird und Apple Mail
- [x] Installer in GitHub Actions bauen (Windows MSI und NSIS, macOS DMG)
- [ ] Zentrale Windows-Verteilung mit dem vorhandenen MSI erproben
- [ ] **Code-Signing und Notarisierung** entscheiden. Auf macOS nach einem Update
      die Freigaben für Bildschirmaufnahme, Bedienungshilfen und
      Eingabeüberwachung prüfen. Unter Windows die SmartScreen-Warnung prüfen.
- [ ] Anleitung (Webseite) um Textbausteine, Kürzel und Freigaben ergänzen
- [ ] Optional: alte Git-Tags `v0.1.0`–`v0.1.12` löschen (Releases sind schon weg)
