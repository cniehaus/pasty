# Pasta – TODO

Offene Punkte, grob nach Bereich sortiert. Erledigtes wird abgehakt und
wandert bei Gelegenheit in die Roadmap der [SPEC](SPEC.md).

Stand: 29.11.2026 (Version 0.1.14)

## Editor und Aufnahme

- [ ] **Collage** aus mehreren Bildern der Miniaturleiste
- [ ] **Hilfslinien bei der Auswahl** – Variante klären:
  - Lupe mit Pixelraster neben dem Mauszeiger
  - Einrasten an Fenster- und Elementkanten
  - Auswahl nachjustieren (Anfasser, Pfeiltasten, ↩ bestätigt)
  - Größe genau eingeben (z. B. 800 × 600)
- [x] **Timer-Aufnahme** 3 s / 10 s (Countdown in der Menüleiste)
- [x] **Zuschneiden** im Editor (Seitenverhältnisse, Drittel-Raster, zerstörungsfrei)
- [ ] **Sprechblasen**
- [x] **Fensteraufnahme** (Fenster im Auswahlmodus anklicken; ohne verdeckende Fenster)
- [x] Strichbreite als **Zahl** statt nur S/M/L (Pfeile und Rahmen, 1–40 pt)
- [x] **Textmarker** (multiplizierend, eigene Markerfarben)
- [x] Größe **XL** für alle Werkzeuge
- [x] **Stempel** (Datum/Uhrzeit, jeder Textbaustein, mit Eingabefeldern)
- [x] Arbeitsfläche wächst mit, wenn etwas über den Bildrand ragt
- [ ] Stempel optional mit dem **Zeitpunkt der Aufnahme** statt „jetzt“
- [ ] **Texterkennung (OCR)**: Text im Bildschirmfoto markieren/kopieren, automatisch schwärzen – Bedarf klären
- [x] macOS: Während der Editor offen ist, Dock-Symbol und eigene Menüleiste
      (Über Pasta, Bearbeiten, Fenster) und Erreichbarkeit per ⌘-Tab
- [ ] **Scrollende Aufnahme** – bewusst zuletzt (am aufwändigsten)
- [ ] **Anleitung aus mehreren Aufnahmen** (wie Screenpresso „Document Generator“):
      Aufnahmen auswählen, je ein Satz dazu → Dokument „Schritt 1, 2, 3 …“ als PDF/Word
- [x] **Bild für Mails verkleinern** beim Kopieren/Teilen (längste Seite begrenzen)
- [x] **Letzten Bereich erneut aufnehmen** (eigenes Kürzel, ohne neu zu markieren)
- [x] **Drehen und Spiegeln** im Editor
- [ ] **Effekte** für das ganze Bild: Schatten, Rahmen, abgerundete Ecken, abgerissene Kante
- [ ] **Mauszeiger mit aufnehmen** (Einstellung)
- [ ] **Freihand-Stift** und **gefülltes Rechteck** (abdecken, z. B. mit Weiß)
- [ ] **Sofort-Aktion nach der Aufnahme** (Einstellung): Editor öffnen / direkt kopieren / direkt speichern
- [ ] **Dateinamen-Muster** (z. B. `{Datum} {Fenstertitel}.png`) und automatisch speichern
- [ ] Nische: Farbpipette, Lineal/Maße messen, Wasserzeichen
- [ ] Bild aus dem Editor in andere Programme **ziehen** (Drag & Drop; vorerst zurückgestellt)

## Textbausteine und Einfügen

- [x] **Textbausteine-Fenster** mit Ordnern, Kürzeln, Variablen, Eingabefeldern
- [x] **espanso-Dateiformat** (austauschbar; Hub- und Mega-Pack-Pakete laufen)
- [x] **Textexpansion** beim Tippen (sofort; mehrdeutige Kürzel und `word: true` nach Leer-/Satzzeichen)
- [x] **Auswahlfenster** per Tastenkürzel (meistgenutzte zuerst)
- [x] **Gemeinsame Bausteine** aus einem Ordner auf dem Netzlaufwerk
- [x] **Statistik** (lokal, abschaltbar)
- [x] Feldarten Text/Mehrzeilig/Auswahl/Mehrfachauswahl (espanso `form_fields`), letzte Eingabe als Vorschlag
- [x] **Platzhalter aus einem Benutzerprofil** (`{{name}}`, `{{funktion}}`, `{{kuerzel}}` …) – espanso `global_vars` in `pasta-profil.yml`
- [ ] espanso-Funktionen, die noch fehlen:
  - [ ] `propagate_case` (`alh` → although, `Alh` → Although)
  - [x] Variable `clipboard` (Inhalt der Zwischenablage einfügen)
  - [x] Cursorposition `$|$` nach dem Einfügen
  - [x] Unterordner im gemeinsamen Ordner (espanso liest sie mit)
  - [ ] `global_vars` einer Datei
  - [ ] `markdown` / `html` (formatierte Bausteine, z. B. Signatur mit Link) – ggf. mit Bild
  - [ ] `image_path` (Bild als Baustein)
- [ ] Felder wie bei Lazyboard, die espanso nicht kennt (als gekennzeichnete Pasta-Erweiterung):
      Häkchen-Textstück, Datumsauswahl, Hinweis im Dialog, Formeln/Bedingungen
- [ ] Baustein mit **Bildschirmfoto** (Text und beschriftetes Bild in einem Schritt)
- [ ] **Clipboard-Verlauf** (Texte und Bilder, auch Screenshots aus Pasta) – Speicherung auf der Platte mit Ablaufdatum (Entscheidung 29.11.2026)
  - [x] Schritt 2: Verlauf im Hintergrund (Passwort-Manager überspringen, abschaltbar, Dauer/Anzahl einstellbar)
  - [x] Einzelne Programme vom Verlauf ausschließen (Einstellungen; Programm, das beim Kopieren vorne ist)
  - [x] Schritt 3: Reiter „Verlauf“ im Suchfenster, Suchfenster-Kürzel + V, Anheften, Löschen
  - [x] Schritt 4: Eintrag als Baustein speichern (⌘S), Bilder im Editor öffnen (⌘O)
- [ ] Einfüge-Palette um gespeicherte Bilder und Verlauf erweitern
- [x] **Emoji** im Suchfenster (eigener Reiter, Suchfenster-Kürzel + E, deutsche Suche, meistgenutzte zuerst, mehrere sammeln mit ⇧↩)
  - [ ] Hautfarben (bisher immer die Standardform)

## Vertretungsplan-Mails

- [x] Untis-Tabelle (Kopie mit Tabulatoren) erkennen und als Übersicht pro Lehrkraft einfügen:
      Suchfenster → „Vertretungsübersicht einfügen“ (Tag abfragen; Vertretung, Tausch mit
      freien Stunden, Entfall gesammelt, andere Arten mit Namen, Doppelstunden zusammengefasst) – `untis.rs`
- [ ] Bedeutung des Sternchens (`*VM`) klären (wird bisher unverändert angezeigt)
- [ ] Eine Mail an alle oder pro Lehrkraft einzeln? (bisher: eine Übersicht mit Abschnitten)
- [ ] Druckt die Sekretärin die Mail? (dann eine Seite pro Lehrkraft)
- [ ] Felder „zur Zeit in Raum …“ und Notiz pro Lehrkraft abfragen
- [ ] Ggf. Lehrerkürzel → Namen (aus einer Liste im gemeinsamen Ordner)

## Tests und Verteilung

- [ ] Rückmeldung vom Mac-Tester (Aufnahme ab 0.1.3)
- [ ] Windows-Tester: Kürzel beim Tippen (AltGr-@, `;e^`), Suchfenster, Einfügen, freie Tastenkürzel
- [ ] Windows: tritt „länger gedrückt halten zum Verschieben“ noch auf?
- [ ] **Code-Signing** entscheiden – wird dringender: Ohne Signatur verwirft
      macOS nach jedem Update die Freigaben *Bildschirmaufnahme*,
      *Bedienungshilfen* und *Eingabeüberwachung* (Apple-Developer-Account,
      99 $/Jahr). Windows-Zertifikat gegen die SmartScreen-Warnung
- [ ] Anleitung (Webseite) um Textbausteine, Kürzel und Freigaben ergänzen
- [ ] Optional: alte Git-Tags `v0.1.0`–`v0.1.12` löschen (Releases sind schon weg)
