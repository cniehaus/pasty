import { expect, test, type Page } from "@playwright/test";
import type { Snippet } from "../../src/snippet-model";

type HistoryEntry = {
  id: number;
  kind: "text" | "image";
  text: string;
  width: number;
  height: number;
  time: number;
  pinned: boolean;
};

type PickerConfig = {
  own?: Snippet[];
  shared?: Snippet[];
  stats?: { key: string; count: number }[];
  history?: HistoryEntry[];
};

type Command = { command: string; args: Record<string, unknown> };

function snippet(id: string, trigger: string, text: string, overrides: Partial<Snippet> = {}): Snippet {
  return {
    id, trigger, text, title: "", folder: "Eigene.yml", vars: [], formFields: null,
    extra: {}, unsupported: "", ...overrides,
  };
}

async function mockPicker(page: Page, config: PickerConfig) {
  await page.addInitScript((config) => {
    const callbacks = new Map<number, (event: unknown) => void>();
    const subscriptions = new Map<string, number>();
    const commands: Command[] = [];
    const state = {
      own: config.own ?? [], enabled: true, clipboard: "vorher", stats: config.stats ?? [],
      history: config.history ?? [],
    };
    Object.assign(window, {
      pickerTest: {
        commands,
        state,
        emit(event: string, payload: unknown) {
          const id = subscriptions.get(event)!;
          callbacks.get(id)!({ event, id, payload });
        },
      },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "picker" } },
        convertFileSrc: (path: string) => `/test-history/${path}`,
        transformCallback(callback: (event: unknown) => void) {
          const id = callbacks.size + 1;
          callbacks.set(id, callback);
          return id;
        },
        async invoke(command: string, args: Record<string, unknown>) {
          commands.push({ command, args: structuredClone(args) });
          switch (command) {
            case "plugin:event|listen":
              subscriptions.set(args.event as string, args.handler as number);
              return args.handler;
            case "get_library": return {
              folders: [{ id: "Eigene.yml", name: "Eigene" }],
              snippets: structuredClone(state.own),
              settings: { expandEnabled: state.enabled },
            };
            case "shared_snippets": return { snippets: config.shared ?? [], status: "", ok: true };
            case "get_stats": return state.stats;
            case "get_profile": return [{ name: "schule", type: "echo", params: { echo: "Testschule" } }];
            case "history_list": return structuredClone(state.history);
            case "history_pin":
              state.history = state.history.map((e) => e.id === args.id ? { ...e, pinned: args.pinned as boolean } : e);
              return;
            case "history_delete":
              state.history = state.history.filter((e) => e.id !== args.id);
              return;
            case "insert_history":
            case "insert_text": return "pasted";
            case "hide_picker":
            case "show_snippets":
            case "history_open_editor":
            case "new_snippet_from_text": return;
            case "clipboard_text": return state.clipboard;
            case "insert_expansion": return "pasted";
            case "present_expansion":
            case "set_triggers":
            case "record_use": return;
            default: throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
    });
  }, config);

  await page.goto("/picker.html");
  await expect.poll(async () => (await calls(page, "set_triggers")).length).toBe(1);
}

declare global {
  interface Window {
    pickerTest: {
      commands: Command[];
      state: { own: Snippet[]; enabled: boolean; clipboard: string; stats: PickerConfig["stats"]; history: HistoryEntry[] };
      emit(event: string, payload: unknown): void;
    };
  }
}

function calls(page: Page, command: string) {
  return page.evaluate((command) => window.pickerTest.commands.filter((c) => c.command === command).map((c) => c.args), command);
}

async function expand(page: Page, id: number, trigger: string, separator: string | null = null) {
  await page.evaluate((payload) => window.pickerTest.emit("expand", payload), { id, trigger, separator });
}

const form = snippet("form", ";brief", "Hallo [[Name]]", {
  formFields: { Name: { default: "Team" } },
});

test("the picker shows replacement text instead of repeating an untitled snippet's shortcut", async ({ page }) => {
  await mockPicker(page, {
    shared: [
      snippet("shared:1", ";A(", "Ă", { folder: "package" }),
      snippet("shared:2", ";a(", "ă", { folder: "package", title: ";a(" }),
      snippet("shared:3", ";mfg", "Mit freundlichen Grüßen\nDas Team", { folder: "package", title: "Grußformel" }),
    ],
  });
  const titleFor = (shortcut: string) => page.getByRole("option")
    .filter({ has: page.locator(`.trigger:text-is(${JSON.stringify(shortcut)})`) })
    .locator(".title");
  await expect(titleFor(";A(")).toHaveText("Ă");
  await expect(titleFor(";a(")).toHaveText("ă");
  await expect(titleFor(";mfg")).toHaveText("Grußformel");
  await page.getByRole("textbox", { name: "Suchen" }).fill(";mfg");
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.locator("#preview")).toHaveText("Mit freundlichen Grüßen Das Team");
});

test("cancelling an expansion restores the trigger and separator without logging a use", async ({ page }) => {
  await mockPicker(page, { own: [form] });
  await expand(page, 11, ";brief", " ");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Verworfen");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect.poll(() => calls(page, "insert_expansion")).toEqual([{ id: 11, text: ";brief " }]);
  expect(await calls(page, "present_expansion")).toEqual([{ id: 11 }]);
  expect(await calls(page, "record_use")).toEqual([]);
  expect(await calls(page, "clipboard_text")).toEqual([]);
});

test("expansion renders fields, profile and fresh clipboard text, with a grapheme cursor offset", async ({ page }) => {
  const composed = {
    ...form, text: "Hallo [[Name]] ({{schule}}): {{clipboard}} $|$👩‍💻a\u0308",
    vars: [{ name: "clipboard", type: "clipboard" }],
  };
  await mockPicker(page, { own: [composed] });
  await expand(page, 12, ";brief", ".");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Müller");
  await page.evaluate(() => { window.pickerTest.state.clipboard = "neue Kopie"; });
  await dialog.getByRole("button", { name: "Einfügen" }).click();
  await expect.poll(() => calls(page, "insert_expansion")).toEqual([
    { id: 12, text: "Hallo Müller (Testschule): neue Kopie 👩‍💻a\u0308.", back: 3 },
  ]);
  await expect.poll(async () => (await calls(page, "record_use")).length).toBe(1);
});

test("only confirmed field values are remembered for the same snippet", async ({ page }) => {
  await mockPicker(page, { own: [form, { ...form, id: "other", trigger: ";anderer" }] });
  const dialog = page.getByRole("dialog");
  const field = dialog.getByRole("textbox", { name: "Name" });
  await expand(page, 1, ";brief");
  await expect(field).toHaveValue("Team");
  await field.fill("Müller");
  await dialog.getByRole("button", { name: "Einfügen" }).click();
  await expect.poll(async () => (await calls(page, "record_use")).length).toBe(1);
  await expand(page, 2, ";brief");
  await expect(field).toHaveValue("Müller");
  await field.fill("Verworfen");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect.poll(async () => (await calls(page, "insert_expansion")).length).toBe(2);
  await expand(page, 3, ";brief");
  await expect(field).toHaveValue("Müller");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect.poll(async () => (await calls(page, "insert_expansion")).length).toBe(3);
  await expand(page, 4, ";anderer");
  await expect(field).toHaveValue("Team");
});

test("own aliases beat shared shortcuts and conflicts within one group are not registered", async ({ page }) => {
  await mockPicker(page, {
    own: [
      snippet("own:1", ";privat", "Eigen", { aliases: [";mix", ";doppelt"] }),
      snippet("own:2", ";doppelt", "Kollision"),
    ],
    shared: [
      snippet("shared:1", ";mix", "Gemeinsam", { folder: "Mails", extra: { word: true } }),
      snippet("shared:2", ";doppelt", "Gemeinsamer Rückfall", { folder: "Mails" }),
      snippet("shared:3", ";gleich", "Gemeinsamer Konflikt", { folder: "Mails" }),
      snippet("shared:4", ";anders", "Auch gemeinsam", { folder: "Mails", aliases: [";gleich"] }),
    ],
    stats: [{ key: "Gemeinsam/Mails/;mix", count: 100 }],
  });
  const registered = (await calls(page, "set_triggers"))[0];
  expect(registered.triggers).toEqual(expect.arrayContaining([{ trigger: ";mix", leftWord: false, rightWord: false }]));
  expect((registered.triggers as { trigger: string }[]).map((t) => t.trigger).sort()).toEqual([";anders", ";mix", ";privat"]);
  await expect(page.getByRole("option").first()).toContainText("Gemeinsam");
  await expand(page, 5, ";mix");
  await expect.poll(() => calls(page, "insert_expansion")).toEqual([{ id: 5, text: "Eigen", back: 0 }]);
  await page.getByRole("textbox", { name: "Suchen" }).fill(";doppelt");
  await expect(page.getByRole("option")).toHaveCount(3);
});

test("renaming a trigger and disabling expansion replace the native registrations", async ({ page }) => {
  await mockPicker(page, { own: [snippet("own:1", ";alt", "Text")] });
  await page.evaluate(() => {
    window.pickerTest.state.own[0].trigger = ";neu";
    window.pickerTest.emit("settings-changed", null);
  });
  await expect.poll(() => calls(page, "set_triggers")).toEqual([
    { enabled: true, triggers: [{ trigger: ";alt", leftWord: false, rightWord: false }] },
    { enabled: true, triggers: [{ trigger: ";neu", leftWord: false, rightWord: false }] },
  ]);
  await page.evaluate(() => {
    window.pickerTest.state.enabled = false;
    window.pickerTest.emit("settings-changed", null);
  });
  await expect.poll(async () => (await calls(page, "set_triggers")).at(-1)).toEqual({ enabled: false, triggers: [] });
  // An expansion event already in flight must put the original text back.
  await expand(page, 6, ";neu", " ");
  await expect.poll(() => calls(page, "insert_expansion")).toEqual([{ id: 6, text: ";neu " }]);
});

// ------------------------------------------------- list, history, emoji ---
// With a Windows user agent the picker uses Ctrl for its commands, whatever
// the machine running the tests.

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/131.0";
const NOW = new Date("2026-12-06T12:00:00+01:00").getTime();
const MINUTE = 60_000;

function entry(id: number, text: string, minutesAgo: number, overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return { id, kind: "text", text, width: 0, height: 0, time: NOW - minutesAgo * MINUTE, pinned: false, ...overrides };
}

const selectedTitle = (page: Page) => page.locator('.item[aria-selected="true"] .title');
const titles = (page: Page) => page.locator(".item .title").allTextContents();

test.describe("searching, history and emoji", () => {
  test.use({ userAgent: WINDOWS, timezoneId: "Europe/Berlin", locale: "de-DE" });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.route("**/test-history/*", (route) => route.fulfill({ status: 404, body: "" }));
  });

  test("most used snippets come first; a search ranks shortcuts over titles over text", async ({ page }) => {
    await mockPicker(page, {
      own: [
        snippet("a", ";zeugnis", "Text über etwas", { title: "Anfrage" }),
        snippet("b", ";gruss", "Viele Grüße", { title: "Zeugnis-Gruß" }),
        snippet("c", ";x", "Das Zeugnis liegt bei.", { title: "Beilage" }),
        snippet("d", ";leer", "   ", { title: "Unbrauchbar" }),
      ],
      stats: [{ key: "Eigene/;x", count: 5 }, { key: "Eigene/;gruss", count: 2 }],
    });
    await expect.poll(() => titles(page)).toEqual(["Beilage", "Zeugnis-Gruß", "Anfrage"]);
    await expect(page.locator("#preview-title")).toHaveText("Eigene · 5× verwendet");

    await page.locator("#search").fill("zeugnis");
    await expect.poll(() => titles(page)).toEqual(["Anfrage", "Zeugnis-Gruß", "Beilage"]);
    await page.locator("#search").fill("eigene");
    await expect.poll(() => titles(page)).toEqual(["Beilage", "Zeugnis-Gruß", "Anfrage"]);
    await page.locator("#search").fill("gibt es nicht");
    await expect(page.locator(".empty")).toHaveText("Nichts gefunden.");
  });

  test("arrow keys stay within the list and Enter inserts with the cursor position", async ({ page }) => {
    await mockPicker(page, {
      own: [
        snippet("a", ";a", "Erster", { title: "A" }),
        snippet("b", ";b", "Hallo $|$Welt", { title: "B" }),
      ],
    });
    await expect(selectedTitle(page)).toHaveText("A");
    await page.keyboard.press("ArrowUp");
    await expect(selectedTitle(page)).toHaveText("A");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(selectedTitle(page)).toHaveText("B");
    // The preview marks the cursor position.
    await expect(page.locator("#preview .cursor-mark")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect.poll(() => calls(page, "insert_text")).toEqual([{ text: "Hallo Welt", back: 4 }]);
    await expect.poll(() => calls(page, "record_use")).toEqual([
      { day: "2026-12-06", key: "Eigene/;b", title: "B", folder: "Eigene", chars: 10 },
    ]);
  });

  test("Escape gives the focus back, managing snippets does not", async ({ page }) => {
    await mockPicker(page, {});
    await expect(page.locator(".empty")).toHaveText("Noch keine Bausteine.");
    await page.keyboard.press("Escape");
    await page.locator("#manage").click();
    await expect.poll(() => calls(page, "hide_picker")).toEqual([{ restore: true }, { restore: false }]);
    await expect.poll(() => calls(page, "show_snippets")).toHaveLength(1);
  });

  test("tabs switch with Tab, Shift+Tab, the picker modifiers plus B/V/E, and clicks", async ({ page }) => {
    await mockPicker(page, {});
    const tab = () => page.locator('[data-tab][aria-selected="true"]').getAttribute("data-tab");
    // Default picker shortcut on Windows: Ctrl+Alt+Space.
    await expect(page.locator("#tab-keys")).toHaveText("Strg+Alt+B/V/E");
    await page.keyboard.press("Tab");
    expect(await tab()).toBe("history");
    await expect(page.locator("#search")).toHaveAttribute("placeholder", /Verlauf|kopiert|such/i);
    await page.keyboard.press("Tab");
    expect(await tab()).toBe("emoji");
    await expect(page.locator("#emoji-view")).toBeVisible();
    await expect(page.locator("#manage")).toBeHidden();
    await page.keyboard.press("Tab");
    expect(await tab()).toBe("snippets");
    await page.keyboard.press("Shift+Tab");
    expect(await tab()).toBe("emoji");
    await page.keyboard.press("Control+Alt+KeyB");
    expect(await tab()).toBe("snippets");
    await page.keyboard.press("Control+Shift+KeyV");
    expect(await tab()).toBe("history");
    // Ctrl+Alt+E is AltGr+E on German keyboards: switches instead of typing "€".
    await page.keyboard.press("Control+Alt+KeyE");
    expect(await tab()).toBe("emoji");
    await expect(page.locator("#search")).toHaveValue("");
    // Without a second modifier, letters are search text.
    await page.keyboard.press("Control+KeyB");
    expect(await tab()).toBe("emoji");
    await page.getByRole("tab", { name: "Bausteine" }).click();
    expect(await tab()).toBe("snippets");
    await expect(page.locator("#search")).toBeFocused();
  });

  test("showing the picker opens the requested tab with an empty search", async ({ page }) => {
    await mockPicker(page, {});
    const tab = () => page.locator('[data-tab][aria-selected="true"]').getAttribute("data-tab");
    await page.locator("#search").fill("alt");
    await page.evaluate(() => window.pickerTest.emit("picker-shown", "history"));
    expect(await tab()).toBe("history");
    await expect(page.locator("#search")).toHaveValue("");
    await page.evaluate(() => window.pickerTest.emit("picker-shown", "unbekannt"));
    expect(await tab()).toBe("snippets");
  });

  test("history: pinned first, then newest; times read naturally; search finds texts only", async ({ page }) => {
    await mockPicker(page, {
      history: [
        entry(1, "Vor fünf Minuten", 5),
        entry(2, "Gerade  eben\nkopiert", 0.2),
        entry(3, "Angeheftet", 60 * 24 * 10, { pinned: true }),
        entry(4, "", 60 * 3, { kind: "image", width: 640, height: 480 }),
        entry(5, "Gestern", 60 * 24),
        entry(6, "Älter", 60 * 24 * 8),
      ],
    });
    await page.keyboard.press("Control+Shift+KeyV");
    await expect.poll(() => titles(page)).toEqual([
      "Angeheftet", "Gerade eben kopiert", "Vor fünf Minuten", "Bild · 640 × 480", "Gestern", "Älter",
    ]);
    await expect(page.locator(".item .folder")).toHaveText([
      "26.11. 12:00", "gerade eben", "vor 5 min", "heute 09:00", "gestern 12:00", "28.11. 12:00",
    ]);
    await expect(page.locator(".item").first().locator(".pinned")).toHaveText("angeheftet");
    // Text entries offer "save as snippet", images "open in editor".
    await expect(page.locator("#pin")).toHaveText("Lösen");
    await expect(page.locator("#to-snippet")).toBeVisible();
    await expect(page.locator("#open-editor")).toBeHidden();
    await expect(page.locator("#preview")).toHaveText("Angeheftet");
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await expect(page.locator("#open-editor")).toBeVisible();
    await expect(page.locator("#to-snippet")).toBeHidden();
    await expect(page.locator("#pin")).toHaveText("Anheften");
    await expect(page.locator("#preview img")).toHaveAttribute("alt", "Bild · 640 × 480");

    await page.locator("#search").fill("ge");
    await expect.poll(() => titles(page)).toEqual(["Angeheftet", "Gerade eben kopiert", "Gestern"]);
    await page.locator("#search").fill("bild");
    await expect(page.locator(".empty")).toHaveText("Nichts gefunden.");
  });

  test("history: Enter pastes the entry, Ctrl+P/S/O and Ctrl+Backspace act on it", async ({ page }) => {
    await mockPicker(page, {
      history: [
        entry(1, "Erster", 1),
        entry(2, "", 2, { kind: "image", width: 10, height: 10 }),
        entry(3, "Dritter", 3),
      ],
    });
    await page.keyboard.press("Control+Shift+KeyV");
    await expect(selectedTitle(page)).toHaveText("Erster");

    await page.keyboard.press("Enter");
    await expect.poll(() => calls(page, "insert_history")).toEqual([{ id: 1 }]);

    await page.keyboard.press("Control+KeyP");
    await expect.poll(() => calls(page, "history_pin")).toEqual([{ id: 1, pinned: true }]);
    await expect(page.locator(".item").first().locator(".pinned")).toHaveText("angeheftet");

    // Images can't become snippets, texts can't open in the editor.
    await page.keyboard.press("Control+KeyO");
    await page.keyboard.press("ArrowDown");
    await expect(selectedTitle(page)).toHaveText("Bild · 10 × 10");
    await page.keyboard.press("Control+KeyS");
    await page.keyboard.press("Control+KeyO");
    await expect.poll(() => calls(page, "history_open_editor")).toEqual([{ id: 2 }]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Control+KeyS");
    await expect.poll(() => calls(page, "new_snippet_from_text")).toEqual([{ text: "Dritter" }]);
    expect(await calls(page, "hide_picker")).toEqual([{ restore: false }, { restore: false }]);

    // Deleting keeps the selection at the same place (or the last entry).
    await page.keyboard.press("ArrowUp");
    await expect(selectedTitle(page)).toHaveText("Bild · 10 × 10");
    await page.keyboard.press("Control+Backspace");
    await expect.poll(() => titles(page)).toEqual(["Erster", "Dritter"]);
    await expect(selectedTitle(page)).toHaveText("Dritter");
    await page.locator("#delete").click();
    await expect.poll(() => titles(page)).toEqual(["Erster"]);
    await expect(selectedTitle(page)).toHaveText("Erster");
    expect(await calls(page, "history_delete")).toEqual([{ id: 2 }, { id: 3 }]);
  });

  test("history: buttons work like the shortcuts and changes elsewhere reload the list", async ({ page }) => {
    await mockPicker(page, { history: [entry(1, "Text", 1, { pinned: true })] });
    await page.keyboard.press("Control+Shift+KeyV");
    await page.locator("#pin").click();
    await expect.poll(() => calls(page, "history_pin")).toEqual([{ id: 1, pinned: false }]);
    await page.locator("#to-snippet").click();
    await expect.poll(() => calls(page, "new_snippet_from_text")).toEqual([{ text: "Text" }]);

    await page.evaluate(() => {
      window.pickerTest.state.history = [];
      window.pickerTest.emit("history-changed", null);
    });
    await expect(page.locator(".empty")).toHaveText(/Noch nichts kopiert/);
  });

  test("emoji: German search, insert with Enter, then listed as frequently used", async ({ page }) => {
    await mockPicker(page, {});
    await page.keyboard.press("Control+Alt+KeyE");
    // The table loads on first use; with an empty search, categories show.
    await expect(page.locator(".emoji-section").first()).toHaveText("Smileys & Emotionen");

    await page.locator("#search").fill("daumen hoch");
    await expect(page.locator(".emoji-cell").first()).toHaveText("👍");
    await expect(page.locator("#emoji-name")).toHaveText("Daumen hoch");
    await expect(page.locator("#emoji-big")).toHaveText("👍");
    await page.keyboard.press("Enter");
    await expect.poll(() => calls(page, "insert_text")).toEqual([{ text: "👍" }]);

    await page.locator("#search").fill("");
    await expect(page.locator(".emoji-section").first()).toHaveText("Häufig verwendet");
    await expect(page.locator(".emoji-cell").first()).toHaveText("👍");
  });

  test("emoji: words must start a word, name matches rank first", async ({ page }) => {
    await mockPicker(page, {});
    await page.keyboard.press("Control+Alt+KeyE");
    await page.locator("#search").fill("ok");
    await expect(page.locator(".emoji-cell").first()).toHaveText("👌");
    const found = await page.locator(".emoji-cell").allTextContents();
    expect(found).toContain("👍"); // "ok" is one of its search terms
    expect(found).not.toContain("🥦"); // "Brokkoli" only contains "ok"
    expect(found.indexOf("👌")).toBeLessThan(found.indexOf("👍"));

    await page.locator("#search").fill("hoch daumen");
    await expect(page.locator(".emoji-cell").first()).toHaveText("👍");
    await page.locator("#search").fill("xyzxyz");
    await expect(page.locator("#emoji-grid .empty")).toHaveText("Kein Emoji gefunden.");
  });

  test("emoji: Shift+Enter collects, Backspace takes back, Enter inserts all", async ({ page }) => {
    await mockPicker(page, {});
    await page.keyboard.press("Control+Alt+KeyE");
    await page.locator("#search").fill("daumen");
    await expect(page.locator(".emoji-cell").first()).toHaveText("👍");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#emoji-big")).toHaveText("👎");
    await page.keyboard.press("Shift+Enter");
    await expect(page.locator("#emoji-collected")).toHaveText("Gesammelt: 👍👎 · ⌫ nimmt zurück");

    // With search text, Backspace edits the search, not the collection.
    await page.locator("#search").press("Backspace");
    await expect(page.locator("#search")).toHaveValue("daume");
    await expect(page.locator("#emoji-collected")).toHaveText("Gesammelt: 👍👎 · ⌫ nimmt zurück");
    await page.locator("#search").fill("");
    await page.keyboard.press("Backspace");
    await expect(page.locator("#emoji-collected")).toHaveText("Gesammelt: 👍 · ⌫ nimmt zurück");

    await page.locator("#search").fill("rotes herz");
    await expect(page.locator(".emoji-cell").first()).toHaveText("❤️");
    await page.keyboard.press("ArrowLeft"); // already the first: stays
    await page.keyboard.press("Enter");
    await expect.poll(() => calls(page, "insert_text")).toEqual([{ text: "👍❤️" }]);
    await expect(page.locator("#emoji-collected")).toHaveText("");
  });

  test("emoji: opening the picker again forgets what was collected", async ({ page }) => {
    await mockPicker(page, {});
    await page.keyboard.press("Control+Alt+KeyE");
    await page.locator("#search").fill("daumen");
    await expect(page.locator(".emoji-cell").first()).toHaveText("👍");
    await page.keyboard.press("Shift+Enter");
    await expect(page.locator("#emoji-collected")).not.toHaveText("");
    await page.evaluate(() => window.pickerTest.emit("picker-shown", "emoji"));
    await expect(page.locator("#emoji-collected")).toHaveText("");
    await expect(page.locator("#search")).toHaveValue("");
  });
});

test("a snippet with key marks is sent with its marks; preview and statistics show the keys", async ({ page }) => {
  await mockPicker(page, {
    own: [snippet("mail", ";vertretung", "hel@kgs-rastede.eu$tab$$tab$Vertretungen, [[Tag]]$tab$Guten Morgen$|$\n\n", {
      title: "Vertretungsmail",
    })],
  });
  await expect(page.locator("#preview kbd.key-mark")).toHaveText(["⇥ Tab", "⇥ Tab", "⇥ Tab"]);
  // The list shows the title, not the raw text with its marks.
  await expect(page.locator(".item .title")).toHaveText(["Vertretungsmail"]);
  await page.keyboard.press("Enter");
  await page.getByRole("textbox", { name: "Tag" }).fill("Montag");
  await page.keyboard.press("Enter");
  await expect.poll(() => calls(page, "insert_text")).toEqual([{
    text: "hel@kgs-rastede.eu$tab$$tab$Vertretungen, Montag$tab$Guten Morgen\n\n",
    back: 2,
  }]);
  await expect.poll(() => calls(page, "record_use")).toEqual([
    // 18 + 20 + 14 characters: the marks don't count.
    expect.objectContaining({ key: "Eigene/;vertretung", chars: 52 }),
  ]);
});

test("an expansion with key marks keeps them and moves the cursor only in the last piece", async ({ page }) => {
  await mockPicker(page, {
    own: [snippet("subject", ";betreff", "Betreff $|$$tab$Hallo")],
  });
  await expand(page, 7, ";betreff", " ");
  await expect.poll(() => calls(page, "insert_expansion")).toEqual([
    { id: 7, text: "Betreff $tab$Hallo ", back: 0 },
  ]);
});
