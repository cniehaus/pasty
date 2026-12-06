import { expect, test, type Page } from "@playwright/test";

// Global shortcuts (src/shortcut-format.ts): how accelerators are shown and
// recorded. The module tells macOS from Windows by the user agent.

const units = "/tests/browser/fixtures/units.ts";
type Units = typeof import("./fixtures/units");

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/131.0";

type Press = { code: string; meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean };

const PRESSES: Press[] = [
  { code: "Digit2", meta: true, shift: true },
  { code: "Digit2", ctrl: true, shift: true },
  { code: "KeyK", meta: true, ctrl: true, alt: true, shift: true },
  { code: "Space", ctrl: true, alt: true },
  { code: "KeyA", shift: true }, // Shift alone is too weak
  { code: "KeyA" },
  { code: "F5" }, // F-keys work alone
  { code: "F12", shift: true },
  { code: "ArrowUp", alt: true },
  { code: "ShiftLeft", shift: true, ctrl: true }, // only modifiers so far
  { code: "Enter", ctrl: true }, // not allowed as a shortcut key
  { code: "Numpad1", ctrl: true },
];

async function evaluate(page: Page) {
  await page.goto("/tests/browser/fixtures/units.html");
  return page.evaluate(async ({ url, presses }) => {
    const { shortcuts: s } = await import(url) as Units;
    const event = (p: Press) => new KeyboardEvent("keydown", {
      code: p.code, metaKey: !!p.meta, ctrlKey: !!p.ctrl, altKey: !!p.alt, shiftKey: !!p.shift,
    });
    return {
      defaults: s.SHORTCUT_DEFAULTS,
      formatted: [
        "CmdOrCtrl+Shift+2",
        "CmdOrCtrl+Alt+Shift+2",
        "CommandOrControl+Shift+Space",
        "Ctrl+Alt+KeyE",
        "Super+ArrowUp",
        "Cmd+Period",
        "Alt+Comma",
        "Option+Minus",
        "Shift+Slash",
        "Control+Semicolon",
        "F5",
        "",
      ].map(s.formatShortcut),
      modifiers: ["CmdOrCtrl+Shift+2", "Ctrl+Alt+Space", "F5", ""].map(s.formatModifiers),
      recorded: presses.map((p: Press) => s.shortcutFromEvent(event(p))),
    };
  }, { url: units, presses: PRESSES });
}

test.describe("on macOS", () => {
  test.use({ userAgent: MAC });

  test("shortcuts are shown with symbols and recorded with Cmd", async ({ page }) => {
    const result = await evaluate(page);
    expect(result.defaults).toEqual({
      capture: "CmdOrCtrl+Shift+2",
      fullScreen: "CmdOrCtrl+Shift+1",
      lastRegion: "CmdOrCtrl+Alt+Shift+2",
      picker: "CmdOrCtrl+Shift+Space",
      history: "",
      emoji: "",
    });
    expect(result.formatted).toEqual([
      "⌘⇧2", "⌘⌥⇧2", "⌘⇧Leertaste", "⌃⌥E", "⌘Pfeil Up", "⌘.", "⌥,", "⌥-", "⇧/", "⌃;", "F5", "Aus",
    ]);
    expect(result.modifiers).toEqual(["⌘⇧", "⌃⌥", "", ""]);
    expect(result.recorded).toEqual([
      "Cmd+Shift+Digit2",
      "Ctrl+Shift+Digit2",
      "Cmd+Ctrl+Alt+Shift+KeyK",
      "Ctrl+Alt+Space",
      null,
      null,
      "F5",
      "Shift+F12",
      "Alt+ArrowUp",
      null,
      null,
      null,
    ]);
  });
});

test.describe("on Windows", () => {
  test.use({ userAgent: WINDOWS });

  test("shortcuts are spelled out in German and recorded with Ctrl or Win", async ({ page }) => {
    const result = await evaluate(page);
    // ⌘⇧Space would clash with input methods on Windows.
    expect(result.defaults.picker).toBe("Ctrl+Alt+Space");
    expect(result.defaults.capture).toBe("CmdOrCtrl+Shift+2");
    expect(result.formatted).toEqual([
      "Strg+Umschalt+2",
      "Strg+Alt+Umschalt+2",
      "Strg+Umschalt+Leertaste",
      "Strg+Alt+E",
      "Win+Pfeil Up",
      "Win+.",
      "Alt+,",
      "Alt+-",
      "Umschalt+/",
      "Strg+;",
      "F5",
      "Aus",
    ]);
    expect(result.modifiers).toEqual(["Strg+Umschalt+", "Strg+Alt+", "", ""]);
    expect(result.recorded).toEqual([
      "Super+Shift+Digit2",
      "Ctrl+Shift+Digit2",
      "Super+Ctrl+Alt+Shift+KeyK",
      "Ctrl+Alt+Space",
      null,
      null,
      "F5",
      "Shift+F12",
      "Alt+ArrowUp",
      null,
      null,
      null,
    ]);
  });
});
