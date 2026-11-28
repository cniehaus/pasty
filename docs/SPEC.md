# Pasta – Projektrahmen und Spezifikation

Stand: 27.11.2026

## 1. Ziel

Pasta ist ein Screenshot- und Annotationswerkzeug mit Textbaustein- und
Clipboard-Manager. Vorbild ist Screenpresso, der Funktionsumfang ist aber bewusst
klein und einfach gehalten.

Typischer Anwendungsfall: Eine Anleitung für Kolleginnen und Kollegen
erstellen – Screenshot aufnehmen, Schritte 1, 2, 3 markieren, kurz beschriften,
in eine E-Mail einfügen.

## 2. Zielgruppe

- Schulleitung und Verwaltung einer Schule – keine IT-Profis.
- Konsequenz: sofort verständliche Bedienung, deutsche Oberfläche, sinnvolle
  Voreinstellungen, kaum Konfiguration nötig.
- Installation durch den Projektverantwortlichen bzw. die Schul-Admins.

## 3. Rahmenbedingungen

| Thema | Festlegung |
| --- | --- |
| Lizenz | GPL-3.0, Open Source auf GitHub |
| Datenhaltung | Ausschließlich lokal. Keine Cloud, kein Konto, keine Telemetrie. |
| Plattformen | **macOS zuerst** (ab macOS 26, nur Apple-Chip, keine Intel-Macs), Windows 11 wird von Anfang an mitgedacht |
| Technik | Tauri 2: Kern in Rust, Oberfläche/Zeichenfläche in TypeScript |
| Sprache der UI | Deutsch (Struktur für spätere Übersetzungen vorsehen) |
| Mail-Programme | Outlook, Thunderbird, Apple Mail – über systemweite Integration (Zwischenablage, Tastenkürzel), **keine** Plugins/Add-ins |

### Architekturprinzipien

- **Viel Logik in Rust:** Aufnahme, Speichern, Bildexport, Zwischenablage und
  später die gesamte Textbaustein-Logik. Der TypeScript-Teil beschränkt sich im
  Wesentlichen auf die Zeichenfläche und die UI. (Ziel ist auch, dass der
  Projektverantwortliche dabei Rust lernt – Rust-Code gut lesbar halten und
  kommentieren.)
- **Plattformcode hinter Schnittstellen:** Bildschirmaufnahme, Hotkeys,
  Tastatur-Hook usw. werden im Rust-Kern über gemeinsame Traits abstrahiert,
  mit Implementierungen für macOS und Windows.
- **CI ab dem ersten Tag:** GitHub Actions baut für macOS und Windows, damit
  nichts unbemerkt nur auf einer Plattform funktioniert.
- Keine plattformspezifischen Annahmen bei Tastenkürzeln (⌘ vs. Strg), Pfaden
  oder Schriftarten.

## 4. Phase 1 – MVP

Ziel: Bildschirmfotos aufnehmen und mit Text und Nummern 1/2/3/4 annotieren.

### 4.1 Aufnahme

- Auslösen per globalem Tastenkürzel (Vorschlag: ⌘⇧2 bzw. Strg+Umschalt+2)
  und über ein Tray-/Menüleisten-Icon.
- **Bildschirm einfrieren:** Beim Auslösen wird zuerst der ganze Bildschirm
  aufgenommen und als Standbild im Vollbild angezeigt. Darauf wird der Bereich
  markiert. So ändert sich nichts mehr, während man auswählt.
- **Auswahl-Overlay** (Vorbild: Screenpresso):
  - Standbild leicht abgedunkelt, der markierte Bereich erscheint hell mit
    farbigem Rahmen.
  - Fadenkreuz: horizontale und vertikale Hilfslinie über den ganzen Bildschirm
    an der Mausposition.
  - Anzeige der Auswahlgröße in Pixeln (z. B. „527 × 646“).
  - Escape bricht ab.
- Nach der Aufnahme öffnet sich der Editor.

### 4.2 Editor

- **Nummernmarker:** Klick setzt einen Kreis mit Zahl; die Zahl zählt
  automatisch hoch (1, 2, 3 …). Standard: roter Kreis, weiße Zahl. Farbe
  wählbar.
- **Text:** Text an beliebiger Stelle; Größe und Farbe wählbar; optional
  weißer Hintergrundkasten für Lesbarkeit.
- Objekte auswählen, verschieben, löschen.
- Rückgängig / Wiederholen.

### 4.3 Ausgabe

- **Kopieren** (Button und ⌘C bzw. Strg+C): fertiges Bild in die
  Zwischenablage, direkt in Outlook, Thunderbird und Apple Mail einfügbar.
- **Speichern** als PNG, standardmäßig in `Bilder/Pasta` (wird bei Bedarf
  angelegt); alternativ „Speichern unter …“.

### 4.4 Nicht im MVP

Alles aus den folgenden Phasen, außerdem: Video/GIF-Aufnahme (generell nicht
geplant).

## 5. Roadmap

| Phase | Inhalt |
| --- | --- |
| **1 – MVP** | Bereichsaufnahme, Editor mit Nummernmarkern und Text, Kopieren/Speichern |
| **2 – Editor ausbauen** | ✅ Pfeil/Linie (Anfang und Ende getrennt wählbar: keine Spitze, gefülltes Dreieck, offene Spitze, Punkt), ✅ Lupe als Werkzeug (Zoom-Kreis an Ort und Stelle, 1,5×/2×/3×, optional Rest unscharf), ✅ Nummernmarker mit Zeigerlinie, ✅ Rahmen zum Einkreisen (Rechteck/Ellipse), ✅ Unkenntlichmachen (Pixeln/Unschärfe/Schwärzen; auch Lupen zeigen nur die unkenntliche Fassung), ✅ Betonen (Bereich hell, Rest abgedunkelt), ✅ Buchstaben-Marker (A–Z), Sprechblasen, ✅ Zuschneiden (Frei/Original/1:1/4:3/16:9, zerstörungsfrei), ✅ **Timer-Aufnahme** (3 s und 10 s; nach Ablauf wird der Bildschirm eingefroren, dann Bereich markieren – damit lassen sich z. B. aufgeklappte Menüs aufnehmen), **Lupe** im Auswahl-Overlay (vergrößerter Ausschnitt mit Pixelraster für pixelgenaues Markieren), ✅ ganzer Bildschirm (⌘⇧1 bzw. ↩ im Overlay), ✅ Editor mit Werkzeugen links, Einstellungen rechts und Miniaturleiste der letzten 20 Aufnahmen, Collage aus mehreren Aufnahmen, ✅ Fensteraufnahme (Klick auf ein Fenster im Auswahlmodus), ✅ Text mit Hintergrund (Ohne/Kontur/Weiß/Farbig) und fett/kursiv, ✅ Stempel (Datum/Uhrzeit, eigene und gemeinsame Vorlagen mit Platzhaltern, Einstellungsfenster ⌘,) |
| **3 – Textbausteine** | Systemweite Textexpansion mit Kürzeln im Format `@@kürzel`, Platzhalter (Datum, Uhrzeit …), Auswahlfenster per Tastenkürzel |
| **4 – Clipboard-Verlauf** | Verlauf für Texte und Bilder, inkl. Screenshots aus Pasta |
| **5 – Gemeinsame Nutzung** | Gemeinsame Bausteine aus einer Datei auf dem Netzlaufwerk (zusätzlich zu privaten), Platzhalter aus einem Benutzerprofil (`{Name}`, `{Funktion}`) |
| **Später** | Windows-Installer für zentrale Verteilung (MSI), Code-Signing/Notarisierung, ggf. Bild-im-Bild (zweiten Screenshot einfügen) – vorerst zurückgestellt |

## 6. Offene Fragen (werden in der jeweiligen Phase geklärt)

- **Phase 3:**
  - Ersetzung sofort nach vollständigem Kürzel oder erst nach Leerzeichen/Tab?
    (Vorschlag: sofort)
  - Einfügen über die Zwischenablage (Kürzel löschen → Baustein in die
    Zwischenablage → Einfügen simulieren → alte Zwischenablage wiederherstellen)?
    Nötig für formatierten Text und Bilder.
  - Formatierte Bausteine (fett, Links, Signatur mit Logo)?
  - Welche Platzhalter: Datumsformate, Wochentag, Kalenderwoche, „heute + n
    Tage“, Abfragefelder, Cursorposition?
- **Verteilung:** Code-Signing für macOS (Apple-Developer-Account) und Windows
  (SmartScreen) – nötig oder nicht?

## 7. Bekannte technische Herausforderungen

- **macOS-Berechtigungen:** Bildschirmaufnahme (ScreenCaptureKit) und später
  Bedienungshilfen (Tastatur-Hook für Textexpansion) erfordern
  Nutzerfreigaben. Die App muss verständlich durch diese Freigaben führen.
- **Overlay zur Bereichsauswahl:** Transparentes, randloses Fenster über allen
  anderen Fenstern, perspektivisch über mehrere Monitore und mit
  unterschiedlicher Skalierung (Retina/HiDPI).
- **Zwischenablage mit Bildern:** Format muss in allen drei Mail-Programmen
  korrekt ankommen.
- Reife der Rust-Crates für Aufnahme, Hotkeys und Tastatur-Hooks wird vor
  Beginn der jeweiligen Phase geprüft.

## Stempelvorlagen

Vorlagen sind Text mit Platzhaltern, die beim Stempeln ersetzt werden: `{datum}`, `{uhrzeit}`, `{datum-lang}`, `{wochentag}`, `{jahr}` (unbekannte bleiben stehen; neue Platzhalter in `src/stamp.ts`). Zeilenumbrüche sind erlaubt. Ein Stempel speichert den Vorlagentext und den Zeitpunkt des Setzens.

- **Eingebaut:** Datum und Uhrzeit, Uhrzeit, Datum, Langes Datum.
- **Eigene:** im Einstellungsfenster (⌘, bzw. Strg+,), gespeichert in `settings.json` im Konfigurationsordner der App.
- **Gemeinsame:** Pasta liest `Pasta-Vorlagen.json` aus einem wählbaren Ordner (z. B. NAS) beim Öffnen des Editors und nach Änderungen der Einstellungen. Die letzte erfolgreich gelesene Kopie wird zwischengespeichert und gilt, wenn der Ordner nicht erreichbar ist. Die Datei lässt sich im Einstellungsfenster aus den eigenen Vorlagen erzeugen.

```json
{
  "vorlagen": [
    { "name": "Eingang", "text": "EINGEGANGEN\n{datum}" },
    { "name": "Geprüft", "text": "Geprüft am {datum-lang}" }
  ]
}
```
