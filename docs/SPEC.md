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
- macOS: Pasta lebt in der Menüleiste. Solange Editor, Textbausteine oder
  Einstellungen offen sind, gibt es zusätzlich ein Dock-Symbol und die
  Menüleiste von Pasta (Erreichbarkeit per ⌘-Tab); Code: `dock.rs`. ⌘Q
  schließt dort nur die Pasta-Fenster („Fenster schließen“), damit Kürzel und
  Verlauf weiterlaufen; „Pasta beenden“ steht ohne Kürzel im App-Menü.
- **Bildschirm einfrieren:** Beim Auslösen werden zuerst alle Bildschirme
  aufgenommen und jeweils als Standbild im Vollbild angezeigt. Darauf wird der
  Bereich markiert – auf einem beliebigen Bildschirm (eine Auswahl bleibt auf
  einem Bildschirm). So ändert sich nichts mehr, während man auswählt.
  „Ganzer Bildschirm“ (⌘⇧1) nimmt den Bildschirm unter dem Mauszeiger.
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
- **Größe beim Kopieren und Teilen** (Einstellungen → „Bilder kopieren und
  teilen“): wie aufgenommen, wie auf dem Bildschirm (Retina halbiert) oder
  längere Seite höchstens 1920/1600/1280/1024 px. Verkleinert wird
  schrittweise halbierend (schärfer als in einem Schritt). „Speichern“
  behält immer die volle Größe.
- **Teilen** (Symbol Kasten mit Pfeil nach oben) öffnet das Teilen-Menü des Systems (macOS: Mail,
  Nachrichten, AirDrop …; Windows 11: Outlook, WhatsApp, Teams, Nearby
  Sharing … – je nach installierten Apps). Das PNG liegt dafür im
  Temp-Ordner `Pasta-Teilen` und wird nach einem Tag gelöscht. Code:
  `share.rs`.

### 4.4 Nicht im MVP

Alles aus den folgenden Phasen, außerdem: Video/GIF-Aufnahme (generell nicht
geplant).

## 5. Roadmap

| Phase | Inhalt |
| --- | --- |
| **1 – MVP** | Bereichsaufnahme, Editor mit Nummernmarkern und Text, Kopieren/Speichern |
| **2 – Editor ausbauen** | ✅ Pfeil/Linie (Anfang und Ende getrennt wählbar: keine Spitze, gefülltes Dreieck, offene Spitze, Punkt), ✅ Lupe als Werkzeug (Zoom-Kreis an Ort und Stelle, 1,5×/2×/3×, optional Rest unscharf; bleibt ganz im Bild), ✅ Nummernmarker mit Zeigerlinie, ✅ Rahmen zum Einkreisen (Rechteck/Ellipse), ✅ Strichstärke von Pfeilen und Rahmen in pt (1–40), ✅ Unkenntlichmachen (Pixeln/Unschärfe/Schwärzen; auch Lupen zeigen nur die unkenntliche Fassung), ✅ Betonen (Bereich hell, Rest abgedunkelt), ✅ Buchstaben-Marker (A–Z), Sprechblasen, ✅ Zuschneiden (Frei/Wie Bild/1:1/4:3/16:9, zerstörungsfrei), ✅ **Timer-Aufnahme** (3 s und 10 s; nach Ablauf wird der Bildschirm eingefroren, dann Bereich markieren – damit lassen sich z. B. aufgeklappte Menüs aufnehmen), **Lupe** im Auswahl-Overlay (vergrößerter Ausschnitt mit Pixelraster für pixelgenaues Markieren), ✅ ganzer Bildschirm (⌘⇧1 bzw. ↩ im Overlay), ✅ Editor mit Werkzeugen links, Einstellungen rechts und Miniaturleiste der letzten 20 Aufnahmen, Collage aus mehreren Aufnahmen, ✅ Fensteraufnahme (Klick auf ein Fenster im Auswahlmodus; Pasta-eigene Fenster werden aus dem eingefrorenen Bild ausgeschnitten, weil WebView-Fenster einzeln unter Windows schwarz werden), ✅ Text mit Hintergrund (Ohne/Kontur/Weiß/Farbig) und fett/kursiv, ✅ Stempel (Datum/Uhrzeit und beliebige Textbausteine), ✅ **letzten Bereich erneut aufnehmen** (⌘⌥⇧2 bzw. Strg+Alt+Umschalt+2, auch im Menü; derselbe Bildschirm und Ausschnitt, ohne Overlay; ohne vorherige Auswahl startet die normale Bereichsauswahl), ✅ **Drehen und Spiegeln** (zwei Symbole oben links neben Rückgängig, je mit kleinem Menü: links/rechts drehen, waagerecht/senkrecht spiegeln; ⌘L/⌘R wie in Vorschau; zerstörungsfrei als Eintrag `orient` mit Transformationsmatrix in der Annotationsliste, rückgängig machbar; alles Gezeichnete wandert mit, Texte und Stempel bleiben aufrecht – `src/editor/orientation.ts`) |
| **3 – Textbausteine** | ✅ Fenster „Textbausteine“ mit Ordnern, Kürzeln, Platzhaltern und Eingabefeldern; ✅ gemeinsame Bausteine vom Netzlaufwerk; ✅ espanso-Dateiformat; ✅ Statistik; ✅ Auswahlfenster per Tastenkürzel; Systemweite Textexpansion mit Kürzeln im Format `@@kürzel`, Platzhalter (Datum, Uhrzeit …), Auswahlfenster per Tastenkürzel |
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
  anderen Fenstern, je eines pro Monitor, auch bei unterschiedlicher
  Skalierung (Retina/HiDPI).
- **Zwischenablage mit Bildern:** Format muss in allen drei Mail-Programmen
  korrekt ankommen.
- Reife der Rust-Crates für Aufnahme, Hotkeys und Tastatur-Hooks wird vor
  Beginn der jeweiligen Phase geprüft.

## Zwischenablage-Verlauf

Pasta merkt sich kopierte Texte und Bilder und jede neue Aufnahme (unbearbeitet, gleich nach dem Aufnehmen), um sie über das Suchfenster wieder einzufügen: Reiter **Verlauf** (Suchfenster-Kürzel, dann bei gehaltenen Tasten V; ein eigenes globales Kürzel ist möglich, standardmäßig aus, weil ⌘⇧V/Strg+Umschalt+V in vielen Programmen „ohne Formatierung einfügen“ ist), Tab wechselt die Reiter. ↩ fügt ein (der Eintrag bleibt in der Zwischenablage), ⌘P heftet an, ⌘⌫ löscht, ⌘O öffnet ein Bild im Editor, ⌘S macht aus einem Text einen neuen Baustein (Bausteine-Fenster öffnet sich, Titel = Anfang der ersten Zeile).

- **Erkennen:** Ein Hintergrund-Thread fragt zweimal pro Sekunde einen Änderungszähler ab (macOS `changeCount`, Windows `GetClipboardSequenceNumber`) und liest den Inhalt nur bei Änderungen.
- **Programme ausschließen:** In den Einstellungen lassen sich Programme wählen (Liste der geöffneten Programme), deren Kopien nicht in den Verlauf kommen – maßgeblich ist das Programm, das beim Kopieren vorne ist (macOS: Bundle-ID, Windows: Programmbeschreibung). Code: `apps.rs`.
- **Datenschutz:** Inhalte, die Passwort-Manager als vertraulich markieren (`org.nspasteboard.ConcealedType`/`TransientType`/`AutoGeneratedType` bzw. `ExcludeClipboardContentFromMonitorProcessing`/`Clipboard Viewer Ignore`), werden nicht gespeichert, ebenso Pastas eigenes Einfügen von Bausteinen.
- **Speicher** (Entscheidung 29.11.2026): auf der Platte im Datenordner der App (`history/history.json`, Bilder als PNG), Standard 7 Tage und höchstens 200 Einträge, einstellbar; angeheftete Einträge bleiben. Abschaltbar und löschbar in den Einstellungen.
- Code: `history.rs`, `paste.rs` (`insert_content`), `src/picker.ts`.

## Textbausteine

Bausteine werden im **Format von espanso** gespeichert (https://espanso.org/docs/), damit die Dateien austauschbar sind. Jeder Ordner ist eine Datei `match/<Ordner>.yml` im Konfigurationsordner der App (bewusst nicht der Ordner von espanso: laufen beide Programme, würde jedes Kürzel doppelt ersetzt). Verwaltet werden sie im Fenster **Textbausteine** (Tray-Menü). Gemeinsamer Ordner, Kürzel beim Tippen, Dateien und Statistik-Schalter stehen im Fenster **Einstellungen** (⌘, bzw. Strg+,, Tray-Menü), zusammen mit den Tastenkürzeln.

| Pasta | espanso |
| --- | --- |
| Titel | `label` |
| Kürzel (Vorschlag `@@` davor) | `trigger` (bzw. erster Eintrag von `triggers`) |
| Text mit `{{variable}}` | `replace` + `vars` |
| Eingabefeld `[[Name]]` | Formular-Variable `form1`, im Text `{{form1.Name}}`; `form:`-Kurzform wird gelesen |
| „Nur als ganzes Wort ersetzen“ | `word: true` (`left_word` / `right_word` werden ebenfalls beachtet) |
| Ordner | Datei |
| Feldart: Text, Mehrzeilig, Auswahl, Mehrfachauswahl (mit Vorgabe/Werten) | `form_fields` bzw. `params.fields` des Formulars: `multiline`, `type: choice`, `type: list`, `default`, `values` |
| Cursorposition nach dem Einfügen (Vorschau zeigt einen blauen Strich) | `$\|$` im Text; Pasta drückt nach dem Einfügen entsprechend oft ← |

- **Variablen:** Pasta bietet Datumsvariablen an (`{{datum}}`, `{{uhrzeit}}`, `{{datum_lang}}`, `{{wochentag}}`, `{{jahr}}`, `{{morgen}}`; Definitionen in `src/snippet-model.ts`) und wertet außerdem `echo`, `random` und `choice` (wird abgefragt) aus. Datumsformate wie bei espanso (strftime, `offset`, `locale`).
- **Profil** (Einstellungen → Profil): Name, Vorname, Nachname, Anrede, Funktion, Kürzel, E-Mail, Telefon, Schule und eigene Angaben, nutzbar als `{{name}}` usw. Gespeichert als espanso `global_vars` (`type: echo`) in `match/pasta-profil.yml`; espanso stellt globale Variablen aller Dateien allen Bausteinen zur Verfügung, daher funktionieren sie auch in gemeinsamen Bausteinen. Die Datei erscheint nicht als Ordner, wird nie in den gemeinsamen Ordner kopiert, und Profil-Dateien dort werden nicht gelesen.
- **Zwischenablage:** `{{clipboard}}` (espanso-Variable `type: clipboard`) setzt den Text der Zwischenablage ein, gelesen unmittelbar vor dem Einfügen.
- **Nicht unterstützt** (angezeigt, aber nicht verwendbar): `shell` und `script` – Pasta führt aus Sicherheitsgründen keine Programme aus –, außerdem `regex`, `image_path`, `html`, `markdown`. Unbekannte Schlüssel eines Eintrags (z. B. `propagate_case`) bleiben beim Speichern erhalten, Kommentare in übernommenen Dateien nicht.
- **Gemeinsame Bausteine:** Pasta liest alle `.yml`-Dateien eines wählbaren Ordners samt Unterordnern (z. B. NAS; Dateien mit `_` am Anfang nicht, wie bei espanso; versteckte und Systemordner wie `.snapshot`, `@eaDir`, `#recycle` werden übersprungen, höchstens 4 Ebenen tief). Ein Unterordner erscheint im Ordnernamen: `Sekretariat/Mails.yml` → Ordner „Sekretariat/Mails“. Nur lesbar, als eigene kopierbar. Die letzte erfolgreich gelesene Fassung gilt, wenn der Ordner nicht erreichbar ist. Eigene Dateien lassen sich per Knopf in den gemeinsamen Ordner kopieren, espanso-Dateien als Ordner übernehmen.
- **Einfügen (Auswahlfenster):** ⌘⇧Leertaste bzw. Strg+Alt+Leertaste (Strg+Umschalt+Leertaste ist in Word das geschützte Leerzeichen; auch Tray-Menü „Baustein einfügen …“) öffnet ein Suchfenster über dem aktiven Programm; meistgenutzte Bausteine zuerst. ↩ fragt Eingabefelder ab und fügt den Text über die Zwischenablage ein (⌘V/Strg+V simuliert), danach wird die vorherige Zwischenablage (Text oder Bild) wiederhergestellt. macOS braucht dafür die Freigabe „Bedienungshilfen“; ohne sie bleibt der Text in der Zwischenablage. Code: `picker.rs`, `paste.rs`, `src/picker.ts`.
- **Emoji:** Reiter „Emoji“ im Suchfenster, erreichbar mit dem Suchfenster-Kürzel und dann bei gehaltenen Tasten E (⌘⇧Leertaste, E bzw. Strg+Alt+Leertaste, E); B und V führen zu Bausteinen und Verlauf. Ein eigenes globales Kürzel ist möglich, standardmäßig aus. Raster nach Kategorien, oben „Häufig verwendet“ (Zählung lokal im Suchfenster). Suche mit deutschen Namen und Stichwörtern aus Emojibase/CLDR (`src/emoji-data.json`, erzeugt von `scripts/build-emoji.mjs`; nur Emojis bis Version 15.1, die Windows 11 darstellen kann). ↩ fügt ein, ⇧↩ sammelt mehrere. Code: `src/picker-emoji.ts`.
- **Stempel:** kann jeden unterstützten Baustein stempeln; Eingabefelder und Auswahlen werden beim Setzen abgefragt, Datumsvariablen mit dem Zeitpunkt des Setzens ausgewertet.
- **Tastenkürzel** (Fenster Einstellungen): Bereich aufnehmen, ganzer Bildschirm und Baustein einfügen sind frei wählbar oder abschaltbar; gespeichert als Accelerator (`CmdOrCtrl+Shift+2`) in `settings.json`. Belegte Kürzel meldet Pasta einmal beim Start, beim Ändern sofort. Code: `shortcuts.rs`, `src/shortcut-format.ts`.
- **Statistik** (abschaltbar, nur lokal in `stats.json`): Verwendungen und nicht getippte Zeichen pro Baustein und Tag; Ansicht nach Zeitraum (heute, 7/30 Tage, gesamt), Zeitersparnis bei 200 Zeichen pro Minute, löschbar. Gezählt wird zurzeit das Stempeln, später auch Einfügen und Ersetzen beim Tippen.
- **Übernahme:** Stempelvorlagen aus 0.1.10 (`{datum}` …) werden beim ersten Start in `match/Stempel.yml` umgewandelt.

```yaml
matches:
  - trigger: "@@nachfrage"
    label: Nachfrage
    replace: "Hallo {{form1.Name}},\n\nich melde mich wegen {{form1.Thema}}. Stand: {{datum}}"
    vars:
      - name: datum
        type: date
        params: { format: "%d.%m.%Y", locale: de-DE }
      - name: form1
        type: form
        params: { layout: "Name: [[Name]]\nThema: [[Thema]]" }
```

## Rechtsklick (Windows)

WebView2 bringt ein eigenes Edge-Kontextmenü mit (u. a. „Kennwörter importieren“, „Neu laden“, „Drucken“, ohne „Wiederholen“). Pasta ersetzt es unter Windows: in Textfeldern ein eigenes Menü (Rückgängig, Wiederholen, Ausschneiden, Kopieren, Einfügen, Alles auswählen), sonst kein Menü. macOS behält sein natives Menü. Code: `src/context-menu.ts`.
