import { expect, test } from "@playwright/test";
import type { Snippet, Var } from "../../src/snippet-model";

// Evaluating snippets (src/snippet-model.ts): espanso date formats,
// variables, input fields, the cursor mark, stamps and trigger handling.

const units = "/tests/browser/fixtures/units.ts";
type Units = typeof import("./fixtures/units");

// Dates are local times: fix the zone so the results don't depend on the machine.
test.use({ timezoneId: "Europe/Berlin", locale: "de-DE" });

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/fixtures/units.html");
});

test("strftime covers espanso's common date and time codes", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    // Thursday, 5 February 2026, 09:07:03.
    const d = new Date(2026, 1, 5, 9, 7, 3);
    const f = (format: string, date = d, locale = "de-DE") => s.strftime(format, date, locale);
    return {
      german: f("%d.%m.%Y %H:%M:%S"),
      unpadded: f("%-d.%-m. %-H:%M"),
      unpaddedZero: f("%-M|%-S", new Date(2026, 1, 5, 9, 0, 0)),
      unpaddedTwoDigits: f("%-d", new Date(2026, 1, 10)),
      spacePadded: f("[%e] [%-e]"),
      long: f("%A, %-d. %B %Y"),
      english: f("%a %b %h %A %B", d, "en-US"),
      shortYear: f("%y"),
      twelveHour: [
        f("%I %p", new Date(2026, 0, 1, 0, 5)),
        f("%I %p", new Date(2026, 0, 1, 9, 5)),
        f("%I %p", new Date(2026, 0, 1, 12, 5)),
        f("%I %p", new Date(2026, 0, 1, 13, 5)),
      ],
      dayOfYear: [
        f("%j"),
        f("%j", new Date(2026, 0, 1)),
        f("%j", new Date(2026, 2, 31, 12)), // after the switch to summer time
        f("%j", new Date(2024, 11, 31, 23, 59)), // leap year
        f("%-j", new Date(2026, 0, 9)),
      ],
      composite: f("%F | %D | %T | %R"),
      locale: [f("%x"), f("%X")],
      v: f("%v"),
      literal: f("100%% %Q %"),
    };
  }, units);
  expect(result.german).toBe("05.02.2026 09:07:03");
  expect(result.unpadded).toBe("5.2. 9:07");
  expect(result.unpaddedZero).toBe("0|0");
  expect(result.unpaddedTwoDigits).toBe("10");
  expect(result.spacePadded).toBe("[ 5] [5]");
  expect(result.long).toBe("Donnerstag, 5. Februar 2026");
  expect(result.english).toBe("Thu Feb Feb Thursday February");
  expect(result.shortYear).toBe("26");
  expect(result.twelveHour).toEqual(["12 AM", "09 AM", "12 PM", "01 PM"]);
  expect(result.dayOfYear).toEqual(["036", "001", "090", "366", "9"]);
  expect(result.composite).toBe("2026-02-05 | 02/05/26 | 09:07:03 | 09:07");
  expect(result.locale).toEqual(["5.2.2026", "09:07:03"]);
  expect(result.v).toBe(" 5-Feb-2026");
  // Unknown codes and a lone % stay as they are.
  expect(result.literal).toBe("100% %Q %");
});

test("render fills in variables and input fields", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    const time = new Date(2026, 1, 5, 9, 7).getTime();
    const preset = (name: string) => s.PRESET_VARS.find((p) => p.var.name === name)!.var;
    const vars: Var[] = [
      preset("datum"), preset("uhrzeit"), preset("datum_lang"), preset("wochentag"), preset("jahr"), preset("morgen"),
      { name: "gruss", type: "echo", params: { echo: "Viele Grüße" } },
      { name: "leer", type: "echo" },
      { name: "wahl", type: "choice", params: { values: ["A", "B"] } },
      { name: "befehl", type: "shell", params: { cmd: "rm -rf /" } },
      { name: "nichts", type: "random", params: { choices: [] } },
    ];
    s.setGlobalVars([
      { name: "name", type: "echo", params: { echo: "Maria Muster" } },
      { name: "gruss", type: "echo", params: { echo: "global, wird überdeckt" } },
    ]);
    const random = Array.from({ length: 50 }, () =>
      s.render("{{r}}", [{ name: "r", type: "random", params: { choices: ["x", "y", 3] } }], time),
    );
    const rendered = {
      dates: s.render("{{datum}} {{ uhrzeit }} | {{datum_lang}} | {{wochentag}} {{jahr}} | morgen {{morgen}}", vars, time),
      monthEnd: s.render("{{morgen}}", vars, new Date(2026, 0, 31, 12).getTime()),
      texts: s.render("{{gruss}}, {{name}}[{{leer}}]", vars, time),
      unknown: s.render("{{unbekannt}} {{befehl}} {{wahl}} {{nichts}}|", vars, time),
      chosen: s.render("{{wahl}}", vars, time, { wahl: "B" }),
      fields: s.render("Hallo [[Name]], [[ Name ]] und [[Thema]] [[Fehlt]]", [], time, { Name: "Team", Thema: "Zeugnisse" }),
      notAField: s.render("[[Zeile\numbruch]]", [], time, { "Zeile\numbruch": "x" }),
      random: [...new Set(random)].sort(),
    };
    s.setGlobalVars([]);
    return { ...rendered, globalsCleared: s.getGlobalVars().length };
  }, units);
  expect(result.dates).toBe("05.02.2026 09:07 | Donnerstag, 5. Februar 2026 | Donnerstag 2026 | morgen 06.02.2026");
  expect(result.monthEnd).toBe("01.02.2026");
  // The snippet's own definition wins over a global (profile) one.
  expect(result.texts).toBe("Viele Grüße, Maria Muster[]");
  // Unknown, unsupported and unanswered variables stay visible.
  expect(result.unknown).toBe("{{unbekannt}} {{befehl}} {{wahl}} |");
  expect(result.chosen).toBe("B");
  expect(result.fields).toBe("Hallo Team, Team und Zeugnisse [[Fehlt]]");
  expect(result.notAField).toBe("[[Zeile\numbruch]]");
  expect(result.random).toEqual(["3", "x", "y"]);
  expect(result.globalsCleared).toBe(0);
});

// espanso's `offset` is in seconds. Whole days move in the calendar, so
// "morgen" is the next day even when the clocks change that night.
test("date offsets keep whole days across the switch to and from summer time", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    const morgen = s.PRESET_VARS.find((p) => p.var.name === "morgen")!.var;
    const at = (offset: unknown, time: Date, format = "%d.%m.%Y %H:%M") =>
      s.render("{{d}}", [{ name: "d", type: "date", params: { format, offset } }], time.getTime());
    return {
      beforeSpring: s.render("{{morgen}}", [morgen], new Date(2026, 2, 28, 23, 30).getTime()),
      beforeAutumn: s.render("{{morgen}}", [morgen], new Date(2026, 9, 24, 23, 30).getTime()),
      week: at(7 * 86400, new Date(2026, 2, 25, 0, 15)),
      yesterday: at(-86400, new Date(2026, 2, 30, 0, 30)),
      hours: at(3 * 3600, new Date(2026, 1, 5, 22, 0)),
      dayAndHours: at(86400 + 1800, new Date(2026, 1, 5, 23, 45)),
      negativeMix: at(-(86400 + 3600), new Date(2026, 1, 5, 0, 30)),
      invalid: at("bald", new Date(2026, 1, 5, 9, 0)),
    };
  }, units);
  expect(result.beforeSpring).toBe("29.03.2026");
  expect(result.beforeAutumn).toBe("25.10.2026");
  expect(result.week).toBe("01.04.2026 00:15");
  expect(result.yesterday).toBe("29.03.2026 00:30");
  expect(result.hours).toBe("06.02.2026 01:00");
  expect(result.dayAndHours).toBe("07.02.2026 00:15");
  expect(result.negativeMix).toBe("03.02.2026 23:30");
  // An unreadable offset is ignored instead of printing "NaN".
  expect(result.invalid).toBe("05.02.2026 09:00");
});

test("the cursor mark is removed and counted in visible characters", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    return [
      s.placeCursor("Ohne Marke"),
      s.placeCursor("Hallo $|$Welt"),
      s.placeCursor("$|$"),
      s.placeCursor("Ende$|$"),
      s.placeCursor("a$|$👍🏽é🇩🇪\n"),
      s.placeCursor("a$|$b$|$c"),
    ];
  }, units);
  expect(result).toEqual([
    { text: "Ohne Marke", back: 0 },
    { text: "Hallo Welt", back: 4 },
    { text: "", back: 0 },
    { text: "Ende", back: 0 },
    // Skin-tone emoji, e + combining accent, flag and newline: one key press each.
    { text: "a👍🏽é🇩🇪\n", back: 4 },
    // Only the first mark counts; later ones are dropped.
    { text: "abc", back: 2 },
  ]);
});

test("stamps resolve everything except dates, which keep their variables", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    const preset = (name: string) => s.PRESET_VARS.find((p) => p.var.name === name)!.var;
    s.setGlobalVars([{ name: "schule", type: "echo", params: { echo: "KGS" } }]);
    const resolved = s.resolveForStamp(
      "{{datum}} [[Ort]] {{name}} $|${{wahl}} {{schule}} {{morgen}}",
      [
        preset("datum"),
        preset("uhrzeit"), // defined but not used
        preset("morgen"),
        { name: "name", type: "echo", params: { echo: "Maria" } },
        { name: "wahl", type: "choice", params: { values: ["A", "B"] } },
      ],
      { Ort: "Raum 1", wahl: "B" },
    );
    s.setGlobalVars([]);
    return { resolved, datum: preset("datum"), morgen: preset("morgen") };
  }, units);
  expect(result.resolved.text).toBe("{{datum}} Raum 1 Maria B KGS {{morgen}}");
  expect(result.resolved.vars).toEqual([result.datum, result.morgen]);
});

test("fields, variables and choices are found in the text", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    const vars: Var[] = [
      { name: "farbe", type: "choice", params: { values: ["rot", "grün"] } },
      { name: "art", type: "choice", params: { values: [{ label: "Brief", id: "b" }, { label: "Mail" }, 7] } },
      { name: "unbenutzt", type: "choice", params: {} },
      { name: "datum", type: "date" },
    ];
    return {
      fields: s.inputFields("[[Name]] [[ Thema ]] [[Name]] [[kaputt\n]] [[Thema]]"),
      used: s.usedVars("{{a}} {{ b }} {{a}} {{c.d}} {{ }} {{x y}}"),
      choices: s.choiceVars("{{farbe}} {{datum}} {{art}}", vars).map((v) => v.name),
      values: s.choiceValues(vars[1]),
      noValues: s.choiceValues(vars[2]),
      names: ["Name", "Größe_2", "名前", "a b", "a-b", "", "a.b"].map((n) => s.VALID_NAME.test(n)),
    };
  }, units);
  expect(result.fields).toEqual(["Name", "Thema"]);
  expect(result.used).toEqual(["a", "b", "c.d"]);
  expect(result.choices).toEqual(["farbe", "art"]);
  expect(result.values).toEqual([
    { label: "Brief", value: "b" },
    { label: "Mail", value: "" },
    { label: "7", value: "7" },
  ]);
  expect(result.noValues).toEqual([]);
  expect(result.names).toEqual([true, true, true, false, false, false, false]);
});

test("preset variables follow the text, own definitions are kept", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    const preset = (name: string) => s.PRESET_VARS.find((p) => p.var.name === name)!.var;
    const ownDate: Var = { name: "datum", type: "date", params: { format: "%Y" } };
    const own: Var = { name: "gruss", type: "echo", params: { echo: "Hallo" } };
    return {
      added: s.syncPresetVars("{{datum}} {{uhrzeit}} {{datum}}", []),
      dropped: s.syncPresetVars("kein Datum", [preset("datum"), own]),
      ownKept: s.syncPresetVars("kein Datum", [ownDate]),
      ownWins: s.syncPresetVars("{{datum}}", [ownDate]),
      unknown: s.syncPresetVars("{{was}}", []),
      datum: preset("datum"),
      uhrzeit: preset("uhrzeit"),
      own,
      ownDate,
    };
  }, units);
  expect(result.added).toEqual([result.datum, result.uhrzeit]);
  expect(result.dropped).toEqual([result.own]);
  expect(result.ownKept).toEqual([result.ownDate]);
  expect(result.ownWins).toEqual([result.ownDate]);
  expect(result.unknown).toEqual([]);
});

test("field options are read with espanso's defaults and written back in its shape", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    const holder = (formFields: Snippet["formFields"]) => ({ formFields });
    const read = {
      none: s.fieldOptions(holder(null), "Name"),
      multiline: s.fieldOptions(holder({ Text: { multiline: true, default: 5 as never } }), "Text"),
      choiceFromLines: s.fieldOptions(holder({ F: { type: "choice", values: " rot \n\ngrün\n" } }), "F"),
      list: s.fieldOptions(holder({ F: { type: "list", values: ["a", 1 as never], separator: " / " } }), "F"),
    };

    const plain = holder({ Name: { default: "x" }, Andere: { default: "bleibt" } });
    s.setFieldOptions(plain, "Name", { kind: "text", default: "", values: [], separator: ", " });
    const empty = holder({ Name: { default: "x" } });
    s.setFieldOptions(empty, "Name", { kind: "text", default: "", values: [], separator: ", " });
    const keeps = holder({ F: { type: "list", values: ["a"], separator: ";", custom: 1 } });
    s.setFieldOptions(keeps, "F", { kind: "choice", values: ["x", "y"], default: "y", separator: ", " });
    const list = holder({ F: { separator: ";" } });
    s.setFieldOptions(list, "F", { kind: "list", values: ["x"], default: "x", separator: ";" });
    const multi = holder(null);
    s.setFieldOptions(multi, "T", { kind: "multiline", values: [], default: "Zeile", separator: ", " });
    return { read, plain: plain.formFields, empty: empty.formFields, keeps: keeps.formFields, list: list.formFields, multi: multi.formFields };
  }, units);
  expect(result.read.none).toEqual({ kind: "text", default: "", values: [], separator: ", " });
  expect(result.read.multiline).toEqual({ kind: "multiline", default: "5", values: [], separator: ", " });
  expect(result.read.choiceFromLines).toEqual({ kind: "choice", default: "", values: ["rot", "grün"], separator: ", " });
  expect(result.read.list).toEqual({ kind: "list", default: "", values: ["a", "1"], separator: " / " });
  // A plain field without default needs no entry; other fields stay.
  expect(result.plain).toEqual({ Andere: { default: "bleibt" } });
  expect(result.empty).toBeNull();
  // Unknown keys stay; the separator only belongs to lists.
  expect(result.keeps).toEqual({ F: { custom: 1, type: "choice", values: ["x", "y"], default: "y" } });
  // Lists keep their separator and store no default.
  expect(result.list).toEqual({ F: { separator: ";", type: "list", values: ["x"] } });
  expect(result.multi).toEqual({ T: { multiline: true, default: "Zeile" } });
});

test("triggers, word options and grouping by shortcut", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    const snippet = (id: string, trigger: string, extra: Partial<Snippet> = {}): Snippet => ({
      id, trigger, title: "", text: "Text", vars: [], formFields: null, extra: {}, folder: "f", unsupported: "", ...extra,
    });
    const a = snippet("a", ";a", { aliases: [";b", " ", ";a"] });
    const b = snippet("b", ";b");
    const empty = snippet("empty", ";b", { text: "  " });
    const shell = snippet("shell", ";b", { unsupported: "shell" });
    const groups = s.snippetsByTrigger([a, b, empty, shell]);
    return {
      triggers: s.allTriggers({ trigger: " ;x ", aliases: ["", ";y"] }),
      noTrigger: s.allTriggers({ trigger: "" }),
      word: s.triggerSpecs({ trigger: ";w", extra: { word: true } }),
      left: s.triggerSpecs({ trigger: ";l", aliases: [";l2"], extra: { left_word: true } }),
      right: s.triggerSpecs({ trigger: ";r", extra: { right_word: true } }),
      plain: s.triggerSpecs({ trigger: ";p", extra: { word: "yes" } }),
      usable: [a, empty, shell].map(s.usableSnippet),
      groups: [...groups].map(([trigger, list]) => [trigger, list.map((x) => x.id)]),
    };
  }, units);
  expect(result.triggers).toEqual([";x", ";y"]);
  expect(result.noTrigger).toEqual([]);
  expect(result.word).toEqual([{ trigger: ";w", leftWord: true, rightWord: true }]);
  expect(result.left).toEqual([
    { trigger: ";l", leftWord: true, rightWord: false },
    { trigger: ";l2", leftWord: true, rightWord: false },
  ]);
  expect(result.right).toEqual([{ trigger: ";r", leftWord: false, rightWord: true }]);
  // Only a real `true` counts, as in espanso.
  expect(result.plain).toEqual([{ trigger: ";p", leftWord: false, rightWord: false }]);
  expect(result.usable).toEqual([true, false, false]);
  // A snippet repeating its own trigger counts once; unusable ones are left out.
  expect(result.groups).toEqual([[";a", ["a"]], [";b", ["a", "b"]]]);
});

test("labels, statistics keys and profile values", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    const profile: Var[] = [
      { name: "name", type: "echo", params: { echo: "Maria" } },
      { name: "leer", type: "echo" },
      { name: "datum", type: "date", params: { echo: "nicht so" } },
    ];
    const ids = new Set(Array.from({ length: 500 }, () => s.newId()));
    return {
      labels: [
        s.snippetLabel({ title: " Titel ", text: "x", trigger: ";t" }),
        s.snippetLabel({ title: " ", text: "x", trigger: " ;t " }),
        s.snippetLabel({ title: "", text: "Erste Zeile\nzweite", trigger: "" }),
        s.snippetLabel({ title: "", text: "" }),
      ],
      keys: [
        s.statsKey("Eigene", { title: "T", text: "x", trigger: " ;a " }),
        s.statsKey("Gemeinsam/Mails", { title: "T", text: "x", trigger: "" }),
        s.statsKey("Eigene", { title: "", text: "Text\nmehr" }),
      ],
      days: [s.localDay(new Date(2026, 0, 3, 23, 59)), s.localDay(new Date(2026, 10, 28, 0, 0))],
      profile: ["name", "leer", "datum", "fehlt"].map((n) => s.profileValue(profile, n)),
      uniqueIds: ids.size,
    };
  }, units);
  expect(result.labels).toEqual(["Titel", ";t", "Erste Zeile", "Ohne Titel"]);
  expect(result.keys).toEqual(["Eigene/;a", "Gemeinsam/Mails/T", "Eigene/Text"]);
  expect(result.days).toEqual(["2026-01-03", "2026-11-28"]);
  expect(result.profile).toEqual(["Maria", "", "", ""]);
  expect(result.uniqueIds).toBe(500);
});

test("key marks: the cursor only moves within the last piece; stamps and counts leave them out", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { snippets: s } = await import(url) as Units;
    s.setGlobalVars([]);
    const preview = document.createElement("div");
    s.appendPreview(preview, "an@x.de$tab$$tab$Betreff [[Ort]]$tab$Hallo$|$!$enter$", "Feld");
    return {
      lastPiece: s.placeCursor("Betreff$tab$Hallo $|$!"),
      earlierPiece: s.placeCursor("Betreff $|$$tab$Hallo"),
      beforeEnter: s.placeCursor("Hallo$|$!$enter$"),
      plain: s.withoutKeyMarks("a$tab$b$enter$c"),
      spelled: s.withoutKeyMarks("a$tab$b$enter$c", "\t", "\n"),
      stamp: s.resolveForStamp("Raum$tab$1$enter$Ende $TAB$", [], {}).text,
      preview: [...preview.childNodes].map((n) =>
        n instanceof HTMLElement ? `<${n.tagName.toLowerCase()} ${n.className}|${n.textContent}|${n.title}>` : n.textContent),
    };
  }, units);
  expect(result.lastPiece).toEqual({ text: "Betreff$tab$Hallo !", back: 1 });
  expect(result.earlierPiece).toEqual({ text: "Betreff $tab$Hallo", back: 0 });
  // Enter afterwards: the cursor would move in whatever follows.
  expect(result.beforeEnter).toEqual({ text: "Hallo!$enter$", back: 0 });
  expect(result.plain).toBe("abc");
  expect(result.spelled).toBe("a\tb\nc");
  // Only the exact marks count.
  expect(result.stamp).toBe("Raum 1\nEnde $TAB$");
  expect(result.preview).toEqual([
    "an@x.de",
    "<kbd key-mark|⇥ Tab|Pasta drückt hier Tab, z. B. um ins nächste Feld zu springen>",
    "<kbd key-mark|⇥ Tab|Pasta drückt hier Tab, z. B. um ins nächste Feld zu springen>",
    "Betreff ",
    "<mark |Ort|Feld>",
    "<kbd key-mark|⇥ Tab|Pasta drückt hier Tab, z. B. um ins nächste Feld zu springen>",
    "Hallo",
    "<span cursor-mark||Hier steht der Cursor nach dem Einfügen ($|$)>",
    "!",
    "<kbd key-mark|↵ Enter|Pasta drückt hier die Eingabetaste (in Chat-Programmen wird damit abgeschickt)>",
  ]);
});
