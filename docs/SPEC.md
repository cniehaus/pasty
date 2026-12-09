# Pasta – Projektrahmen und Spezifikation

Stand: 04.12.2026 (Entwicklungsstand nach 0.1.25)

## 1. Ziel

Pasta ist ein Screenshot- und Annotationswerkzeug mit Textbausteinen und
Zwischenablage-Verlauf. Als Vorbilder dienen Screenpresso und Snagit für bebilderte
Anleitungen, Greenshot und das Windows Snipping Tool für schnelle Aufnahmen
sowie espanso für Textbausteine.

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
| Datenhaltung | Lokal auf dem Gerät. Gemeinsame Textbausteine können aus einem gewählten Netzordner geladen werden. Kein Cloud-Dienst, kein Konto, keine Telemetrie. |
| Plattformen | **macOS zuerst** (ab macOS 26, nur Apple-Chip, keine Intel-Macs), Windows 11 wird von Anfang an mitgedacht |
| Technik | Tauri 2: Kern in Rust, Oberfläche/Zeichenfläche in TypeScript |
| Sprache der UI | Deutsch (Struktur für spätere Übersetzungen vorsehen) |
| Mail-Programme | Outlook, Thunderbird, Apple Mail – über systemweite Integration (Zwischenablage, Tastenkürzel), **keine** Plugins/Add-ins |

### Architekturprinzipien

- **Rust-Kern:** Bildschirmaufnahme, Dateiausgabe, Zwischenablage, YAML-Dateien
  der Textbausteine und systemweite Kürzelerkennung. TypeScript verwaltet die UI,
  rendert Annotationen und fertige PNGs und wertet Bausteinvorlagen aus.
- **Plattformcode hinter Schnittstellen:** Die Aufnahme nutzt `xcap`. Native
  Unterschiede etwa bei Tastatur-Hooks und Einfügen liegen in
  plattformspezifischen Rust-Modulen.
- GitHub Actions baut das Frontend und prüft Rust auf macOS und Windows.
  Für native Abläufe wie Aufnehmen und Einfügen sieht die
  [TODO](TODO.md#tests-und-verteilung) eigene Praxistests vor.
- Keine plattformspezifischen Annahmen bei Tastenkürzeln (⌘ vs. Strg), Pfaden
  oder Schriftarten.

## 4. Phase 1 – MVP

Ziel: Bildschirmfotos aufnehmen und mit Text und Nummern 1/2/3/4 annotieren.

### 4.1 Aufnahme

- Auslösen per globalem Tastenkürzel (Standard: ⌘⇧2 bzw. Strg+Umschalt+2)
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
- Deckende Schwärzung hat bei überlappenden Masken Vorrang. Pixeln, Unschärfe
  und Lupe beziehen für geschwärzte Bereiche nur die abgedeckten Pixel ein.
- Die Lupe bleibt auf die Aufnahme begrenzt. Ring und Schatten werden am
  Bildrand abgeschnitten. Andere Annotationen können die Arbeitsfläche erweitern.
- Die Miniaturleiste zeigt die letzten 20 Aufnahmen der laufenden Sitzung.
  Neue Aufnahmen verdrängen die ältesten auch im geöffneten Editor. Die
  verbleibenden Aufnahmen behalten ihre Rückgängig-Historie. Der
  Zwischenablage-Verlauf speichert unbearbeitete Aufnahmen separat.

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
  Temp-Ordner `Pasta-Teilen`. Bei jedem Teilen räumt Pasta dort Dateien auf,
  die älter als ein Tag sind. Code: `share.rs`.

### 4.4 Nicht im MVP

Alles aus den folgenden Phasen, außerdem: Video/GIF-Aufnahme (generell nicht
geplant).

## 5. Roadmap

✅ kennzeichnet umgesetzte Funktionen. Offene Arbeiten und bekannte Fehler
stehen in der [TODO](TODO.md).

| Phase | Inhalt |
| --- | --- |
| **1 – MVP** | Bereichsaufnahme, Editor mit Nummernmarkern und Text, Kopieren/Speichern |
| **2 – Editor ausbauen** | ✅ Pfeil/Linie (Anfang und Ende getrennt wählbar: keine Spitze, gefülltes Dreieck, offene Spitze, Punkt), ✅ Lupe als Werkzeug (Zoom-Kreis an Ort und Stelle, 1,5×/2×/3×, optional Rest unscharf), ✅ Nummernmarker mit Zeigerlinie, ✅ Rahmen zum Einkreisen (Rechteck/Ellipse), ✅ Strichstärke von Pfeilen und Rahmen in pt (1–40), ✅ Unkenntlichmachen (Pixeln, Unschärfe, deckendes Schwärzen), ✅ Betonen (Bereich hell, Rest abgedunkelt), ✅ Buchstaben-Marker (A–Z), Sprechblasen, ✅ Zuschneiden (Frei/Wie Bild/1:1/4:3/16:9, zerstörungsfrei), ✅ **Timer-Aufnahme** (3 s und 10 s; nach Ablauf wird der Bildschirm eingefroren, dann Bereich markieren – damit lassen sich z. B. aufgeklappte Menüs aufnehmen), **Lupe** im Auswahl-Overlay (vergrößerter Ausschnitt mit Pixelraster für pixelgenaues Markieren), ✅ ganzer Bildschirm (⌘⇧1 bzw. ↩ im Overlay), ✅ Editor mit Werkzeugen links, Einstellungen rechts und Miniaturleiste der letzten 20 Aufnahmen, Collage aus mehreren Aufnahmen, ✅ Fensteraufnahme (Klick auf ein Fenster im Auswahlmodus; Pasta-eigene Fenster und fehlgeschlagene Einzelaufnahmen werden aus dem eingefrorenen Monitorbild ausgeschnitten. In diesem Fall können verdeckende Fenster mit im Bild sein), ✅ Text mit Hintergrund (Ohne/Kontur/Weiß/Farbig) und fett/kursiv, ✅ Stempel (Datum/Uhrzeit und beliebige Textbausteine; Zeit wahlweise „Jetzt“ oder „Aufnahmezeit“), ✅ **letzten Bereich erneut aufnehmen** (⌘⌥⇧2 bzw. Strg+Alt+Umschalt+2, auch im Menü; derselbe Bildschirm und Ausschnitt, ohne Overlay; ohne vorherige Auswahl startet die normale Bereichsauswahl), ✅ **Drehen und Spiegeln** (zwei Symbole oben links neben Rückgängig, je mit kleinem Menü: links/rechts drehen, waagerecht/senkrecht spiegeln; ⌘L/⌘R wie in Vorschau; zerstörungsfrei als Eintrag `orient` mit Transformationsmatrix in der Annotationsliste, rückgängig machbar; alles Gezeichnete wandert mit, Texte und Stempel bleiben aufrecht – `src/editor/orientation.ts`) |
| **3 – Textbausteine** | ✅ Verwaltung mit Ordnern, Platzhaltern und Eingabefeldern, ✅ unterstützte Teilmenge des espanso-Dateiformats, ✅ systemweite Textexpansion, ✅ Auswahlfenster mit Bausteinen und Emoji, ✅ Nutzungsstatistik |
| **4 – Zwischenablage-Verlauf** | ✅ Texte, Bilder und unbearbeitete Pasta-Aufnahmen mit einstellbarer Aufbewahrung, ✅ Verlauf im Auswahlfenster |
| **5 – Gemeinsame Nutzung** | ✅ Gemeinsame Bausteine aus einem Netzordner, ✅ persönliche Profilvariablen wie `{{name}}` und `{{funktion}}` auch in gemeinsamen Bausteinen |
| **Verteilung** | ✅ Release-Builds für Windows (MSI und NSIS) und macOS (DMG für Apple Silicon). Offen sind zentrale Verteilung und Code-Signing bzw. Notarisierung. |
| **Später** | Ggf. Bild-im-Bild (zweiten Screenshot einfügen). |

## 6. Offene Fragen

- **Textbausteine:** Welche formatierten Bausteine werden gebraucht, etwa
  Signaturen mit Link oder Logo? Die unterstützten Variablen und Felder stehen
  unter [Textbausteine](#textbausteine).
- **Verteilung:** Code-Signing für macOS (Apple-Developer-Account) und Windows
  (SmartScreen) – nötig oder nicht?

## 7. Bekannte technische Herausforderungen

- **macOS-Berechtigungen:** Bildschirmaufnahme, Eingabeüberwachung und
  Bedienungshilfen betreffen Aufnahme, Textexpansion und automatisches
  Einfügen. Die App muss verständlich durch die nötigen Freigaben führen.
- **Overlay zur Bereichsauswahl:** Transparentes, randloses Fenster über allen
  anderen Fenstern, je eines pro Monitor, auch bei unterschiedlicher
  Skalierung (Retina/HiDPI).
- **Zwischenablage mit Bildern:** Format muss in allen drei Mail-Programmen
  korrekt ankommen.

## Zwischenablage-Verlauf

Pasta merkt sich kopierte Texte und Bilder und jede neue Aufnahme (unbearbeitet, gleich nach dem Aufnehmen), um sie über das Suchfenster wieder einzufügen: Reiter **Verlauf** (Suchfenster-Kürzel, dann bei gehaltenen Tasten V; ein eigenes globales Kürzel ist möglich, standardmäßig aus, weil ⌘⇧V/Strg+Umschalt+V in vielen Programmen „ohne Formatierung einfügen“ ist), Tab wechselt die Reiter. ↩ fügt ein (der Eintrag bleibt in der Zwischenablage), ⌘P heftet an, ⌘⌫ löscht, ⌘O öffnet ein Bild im Editor, ⌘S macht aus einem Text einen neuen Baustein (Bausteine-Fenster öffnet sich, Titel = Anfang der ersten Zeile).

- **Erkennen:** Ein Hintergrund-Thread fragt zweimal pro Sekunde einen Änderungszähler ab (macOS `changeCount`, Windows `GetClipboardSequenceNumber`) und liest den Inhalt nur bei Änderungen.
- **Programme ausschließen:** In den Einstellungen lassen sich geöffnete Programme auswählen. Der Verlauf prüft das Vordergrundprogramm, sobald der Hintergrund-Thread eine Änderung bemerkt (macOS: Bundle-ID, Windows: Programmbeschreibung). Ein schneller Fensterwechsel zwischen Kopie und Prüfung kann die Zuordnung verfälschen. Code: `apps.rs`.
- **Datenschutz:** Inhalte, die Passwort-Manager als vertraulich markieren (`org.nspasteboard.ConcealedType`/`TransientType`/`AutoGeneratedType` bzw. `ExcludeClipboardContentFromMonitorProcessing`/`Clipboard Viewer Ignore`), werden nicht gespeichert, ebenso Pastas eigenes Einfügen von Bausteinen.
- **Speicher:** Texte stehen in `history/history.json` im App-Datenordner, Bilder als separate PNGs daneben. Standard sind 7 Tage und höchstens 200 nicht angeheftete Einträge. Pasta prüft die Limits beim Start, einmal pro Minute und direkt nach einer Änderung der Frist oder Anzahl. Das gilt auch bei abgeschalteter Aufzeichnung. Beim Bereinigen wird der Index aktualisiert, zugehörige PNGs werden gelöscht. Angeheftete Einträge bleiben auch bei „Verlauf löschen“ erhalten und können einzeln entfernt werden.
- Code: `history.rs`, `paste.rs` (`insert_content`), `src/picker.ts`.

## Textbausteine

Bausteine verwenden eine **Teilmenge des espanso-Dateiformats** (https://espanso.org/docs/). Jeder Ordner ist eine YAML-Datei in `match/` im Konfigurationsordner von Pasta. Verwaltet werden die Bausteine im Fenster **Textbausteine** (Tray-Menü). Gemeinsamer Ordner, Kürzel beim Tippen, Dateien und Statistik-Schalter stehen im Fenster **Einstellungen** zusammen mit den Tastenkürzeln.

Pasta schreibt beim Speichern nur geänderte Ordnerdateien. Es entfernt die
ursprüngliche Datei bei einer ausdrücklich gewählten Löschung oder nach einer
erfolgreichen Umbenennung. Übersprungene Dateien bleiben erhalten. Hat ein
anderes Programm die zu bearbeitende Datei seit dem Laden verändert, meldet
Pasta den Konflikt. Bei einer Namenskollision erhält die neue Datei eine Nummer.

| Pasta | espanso |
| --- | --- |
| Titel | `label` |
| Kürzel (Vorschlag `@@` davor) | `trigger` oder mehrere Kürzel unter `triggers`. Der erste Eintrag ist das Hauptkürzel. |
| Text mit `{{variable}}` | `replace` + `vars` |
| Eingabefeld `[[Name]]` | Formular-Variable `form1`, im Text `{{form1.Name}}`; `form:`-Kurzform wird gelesen |
| „Nur als ganzes Wort ersetzen“ | `word: true` (`left_word` / `right_word` werden ebenfalls beachtet) |
| Ordner | Datei |
| Feldart: Text, Mehrzeilig, Auswahl, Mehrfachauswahl (mit Vorgabe/Werten) | `form_fields` bzw. `params.fields` des Formulars: `multiline`, `type: choice`, `type: list`, `default`, `values` |
| Cursorposition nach dem Einfügen (Vorschau zeigt einen blauen Strich) | `$\|$` im Text; Pasta drückt nach dem Einfügen entsprechend oft ← |
| Tab bzw. Enter drücken (Vorschau zeigt „⇥ Tab“ bzw. „↵ Enter“) | `$tab$` bzw. `$enter$` im Text – **Pasta-Erweiterung**, espanso fügt die Marken als Text ein |

- **Variablen:** Pasta bietet Datumsvariablen an (`{{datum}}`, `{{uhrzeit}}`, `{{datum_lang}}`, `{{wochentag}}`, `{{jahr}}`, `{{morgen}}`; Definitionen in `src/snippet-model.ts`) und wertet außerdem `echo`, `random` und `choice` (wird abgefragt) aus. Datumsformate wie bei espanso (strftime, `offset`, `locale`). Anders als bei espanso verschiebt `offset` ganze Tage im Kalender, damit `{{morgen}}` auch in der Nacht der Zeitumstellung der nächste Tag ist.
- **Profil** (Einstellungen → Profil): Name, Vorname, Nachname, Anrede, Funktion, Kürzel, E-Mail, Telefon, Schule und eigene Angaben, nutzbar als `{{name}}` usw. Pasta lädt diese Werte für private und gemeinsame Bausteine aus der lokalen Datei `match/pasta-profil.yml` (`global_vars` vom Typ `echo`). Beim Kopieren eigener Bausteine in den gemeinsamen Ordner bleibt das Profil lokal. Allgemeine `global_vars` aus übernommenen Dateien werden beim Speichern erhalten. Ihre Auswertung steht noch aus.
- **Tasten zwischen Textteilen** (Pasta-Erweiterung): `$tab$` und `$enter$` teilen einen Baustein in Stücke. Pasta fügt jedes Stück über die Zwischenablage ein und drückt dazwischen Tab bzw. die Eingabetaste. So füllt ein Baustein in einer neuen Mail Empfänger, Betreff und Text nacheinander aus, z. B. `hel@kgs-rastede.eu$tab$$tab$Vertretungen, {{datum}}$tab$Guten Morgen` (wie oft Tab nötig ist, hängt vom Mail-Programm ab). Ein Zeilenumbruch im Text bleibt ein eingefügter Umbruch, `$enter$` ist ein echter Tastendruck, der z. B. eine Adresse bestätigt; Chat-Programme schicken damit ab. Vor jedem Schritt prüft Pasta Zielfenster und Zwischenablage. Wechselt das Fenster mittendrin, bricht Pasta ab, stellt die Zwischenablage wieder her und meldet, dass ein Teil schon eingefügt ist. `$|$` wirkt nur im letzten Stück. Im Stempel wird `$tab$` zum Leerzeichen und `$enter$` zum Zeilenumbruch. Code: `paste.rs` (`steps`, `paste_steps_with`).
- **Zwischenablage:** `{{clipboard}}` (espanso-Variable `type: clipboard`) setzt den Text der Zwischenablage ein, gelesen unmittelbar vor dem Einfügen.
- **Nicht unterstützt** (angezeigt, aber nicht verwendbar): `shell` und `script` – Pasta führt aus Sicherheitsgründen keine Programme aus –, außerdem `regex`, `image_path`, `html`, `markdown`. Unbekannte Schlüssel eines Eintrags (z. B. `propagate_case`) bleiben beim Speichern erhalten, Kommentare in übernommenen Dateien nicht.
- **Gemeinsame Bausteine:** Pasta liest `.yml`- und `.yaml`-Dateien aus einem wählbaren Ordner samt Unterordnern bis zu vier Ebenen tief. Es überspringt Dateien mit `_` am Anfang, `pasta-profil.yml` sowie Unterordner mit `.`, `@` oder `#` am Anfang. Ein Pfad wie `Sekretariat/Mails.yml` erscheint als Ordner „Sekretariat/Mails“. Gemeinsame Bausteine sind nur lesbar und als eigene kopierbar. Falls der Netzordner nicht erreichbar ist, zeigt Pasta die zwischengespeicherten Bausteine. Eigene Dateien lassen sich per Knopf in den gemeinsamen Ordner kopieren, espanso-Dateien als Ordner übernehmen.
- **Textexpansion:** Ein eindeutiges Kürzel wird beim Tippen sofort ersetzt. Bei einem Kürzel, das zugleich der Anfang eines längeren ist, wartet Pasta beim kürzeren auf ein Trennzeichen. `word: true` verlangt Wortgrenzen vor und nach dem Kürzel. Eigene Bausteine haben bei gleichen Kürzeln Vorrang vor gemeinsamen. Wenn in der vorrangigen Gruppe mehrere Bausteine dasselbe Haupt- oder Alternativkürzel verwenden, bleibt das getippte Kürzel stehen. Die Bausteine sind über die Suche verfügbar.
- **Einfügen (Auswahlfenster):** ⌘⇧Leertaste bzw. Strg+Alt+Leertaste (auch im
  Tray-Menü „Baustein einfügen …“) öffnet das Suchfenster über dem aktiven
  Programm. Meistgenutzte Bausteine stehen oben. ↩ fragt Eingabefelder ab und
  simuliert ⌘V bzw. Strg+V. Pasta prüft vor dem Senden das Zielfenster unter
  Windows bzw. die Ziel-App unter macOS. Wenn der Fokus nicht bestätigt werden
  kann, bleibt der Inhalt zum manuellen Einfügen in der Zwischenablage. Unter
  macOS gilt derselbe Rückfall, wenn die Freigabe für Bedienungshilfen fehlt.
  Pasta setzt die Zwischenablage nach dem automatischen Einfügen eines
  Bausteins nur zurück, solange der temporär gesetzte Stand noch aktuell ist.
  Einträge aus dem Verlauf bleiben zum erneuten Einfügen in der Zwischenablage.
  Siehe `picker.rs`, `paste.rs` und `src/picker.ts`.
- **Emoji:** Reiter „Emoji“ im Suchfenster, erreichbar mit dem Suchfenster-Kürzel und dann bei gehaltenen Tasten E (⌘⇧Leertaste, E bzw. Strg+Alt+Leertaste, E); B und V führen zu Bausteinen und Verlauf. Ein eigenes globales Kürzel ist möglich, standardmäßig aus. Raster nach Kategorien, oben „Häufig verwendet“ (Zählung lokal im Suchfenster). Suche mit deutschen Namen und Stichwörtern aus Emojibase/CLDR (`src/emoji-data.json`, erzeugt von `scripts/build-emoji.mjs`; nur Emojis bis Version 15.1, die Windows 11 darstellen kann). ↩ fügt ein, ⇧↩ sammelt mehrere. Code: `src/picker-emoji.ts`.
- **Stempel:** kann jeden unterstützten Baustein stempeln; Eingabefelder und Auswahlen werden beim Setzen abgefragt. Datumsvariablen werden wahlweise mit dem Zeitpunkt des Setzens („Jetzt“) oder mit der **Aufnahmezeit** des Bildes ausgewertet. Die Aufnahmezeit ist der Moment, in dem das Bild entstanden ist: bei Bereich und Timer das Einfrieren des Bildschirms, bei einem einzeln aufgenommenen Fenster dessen Aufnahme. Sie läuft pro Bild vom Aufnahmepfad über den Bildspeicher (`store.rs`, `list_captures`) zum Editor. Bilder ohne bekannte Aufnahmezeit (z. B. aus dem Verlauf geöffnet) bieten nur „Jetzt“. Ein ausgewählter Stempel wechselt mit.
- **Tastenkürzel** (Fenster Einstellungen): Bereichsaufnahme, ganzer Bildschirm, letzter Bereich, Bausteine, Verlauf und Emoji sind frei wählbar oder abschaltbar. Die Kürzel stehen als Accelerator (`CmdOrCtrl+Shift+2`) in `settings.json`. Belegte Kürzel meldet Pasta einmal beim Start und beim Ändern sofort. Code: `shortcuts.rs`, `src/shortcut-format.ts`.
- **Statistik** (abschaltbar, nur lokal in `stats.json`): Pasta zählt das Stempeln, das Einfügen aus dem Auswahlfenster und das Ersetzen beim Tippen. Die löschbare Statistik zeigt Verwendungen und eingesparte Zeichen pro Baustein und Tag für heute, die letzten 7 oder 30 Tage oder den gesamten Zeitraum. Die geschätzte Zeitersparnis basiert auf 200 Zeichen pro Minute.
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
