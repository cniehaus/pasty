import { expect, test, type Page } from "@playwright/test";
import type { AppInfo, Settings, Var } from "../../src/snippet-model";

// The settings window (src/settings.ts): profile, shortcuts, clipboard
// history, image size, shared folder and switches. A Windows user agent
// makes shortcuts read "Strg+…" on every test machine.

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/131.0";

type Command = { command: string; args: Record<string, unknown> };

type Config = {
  settings?: Partial<Settings>;
  profile?: Var[];
  apps?: AppInfo[];
  /** set_shortcut fails with this message. */
  shortcutError?: string;
  updateError?: string;
  shared?: { status: string; ok: boolean };
  picked?: string | string[] | null;
  failSettings?: boolean;
};

declare global {
  interface Window {
    settingsTest: { commands: Command[] };
  }
}

const BASE: Settings = {
  sharedFolder: "",
  statsEnabled: true,
  expandEnabled: true,
  shortcuts: {} as Settings["shortcuts"],
  historyEnabled: true,
  historyDays: 7,
  historyMax: 200,
  debugMode: false,
  historyExcluded: [],
  copyMaxSize: 0,
};

async function openSettings(page: Page, config: Config = {}) {
  await page.addInitScript(({ config, base }) => {
    const commands: Command[] = [];
    Object.assign(window, {
      settingsTest: { commands },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "settings" } },
        transformCallback: () => 1,
        async invoke(command: string, args: Record<string, unknown>) {
          commands.push({ command, args: structuredClone(args ?? {}) });
          switch (command) {
            case "get_settings":
              if (config.failSettings) throw new Error("kaputt");
              return { ...base, ...config.settings };
            case "get_profile": return config.profile ?? [];
            case "running_apps": return config.apps ?? [];
            case "shared_snippets": return { snippets: [], ...(config.shared ?? { status: "3 Bausteine", ok: true }) };
            case "update_settings":
              if (config.updateError) throw config.updateError;
              return;
            case "set_shortcut":
              if (config.shortcutError) throw config.shortcutError;
              return;
            case "plugin:dialog|open": return config.picked ?? null;
            case "import_files": return ["Mails", "Mails 2"];
            case "copy_to_shared": return 4;
            case "save_profile":
            case "pause_shortcuts":
            case "history_clear":
            case "open_match_folder": return;
            default: throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
    });
  }, { config, base: BASE });
  await page.goto("/settings.html");
}

const calls = (page: Page, command: string) =>
  page.evaluate((command) => window.settingsTest.commands.filter((c) => c.command === command).map((c) => c.args), command);
const lastSettings = async (page: Page) => (await calls(page, "update_settings")).at(-1)?.settings as Settings;
const shortcutField = (page: Page, title: string) =>
  page.locator("#shortcuts span", { hasText: title }).locator("xpath=following-sibling::button[1]");

test.use({ userAgent: WINDOWS });

test("a failure to load shows a message instead of the form", async ({ page }) => {
  await openSettings(page, { failSettings: true });
  await expect(page.locator("body")).toHaveText(/Einstellungen konnten nicht geladen werden: .*kaputt/);
});

test("the controls show the stored settings", async ({ page }) => {
  await openSettings(page, {
    settings: {
      historyDays: 14, historyMax: 500, historyEnabled: false, expandEnabled: false, statsEnabled: false,
      debugMode: true, copyMaxSize: 1280, sharedFolder: "\\\\server\\bausteine",
      shortcuts: { capture: "CmdOrCtrl+Shift+3" } as Settings["shortcuts"],
    },
  });
  await expect(page.locator("#history-days")).toHaveValue("14");
  await expect(page.locator("#history-max")).toHaveValue("500");
  await expect(page.locator("#history-enabled")).not.toBeChecked();
  await expect(page.locator("#expand-enabled")).not.toBeChecked();
  await expect(page.locator("#stats-enabled")).not.toBeChecked();
  await expect(page.locator("#debug-mode")).toBeChecked();
  await expect(page.locator("#copy-max-size")).toHaveValue("1280");
  await expect(page.locator("#shared-folder")).toHaveValue("\\\\server\\bausteine");
  await expect(page.locator("#copy-to-shared")).toBeEnabled();
  await expect(page.locator("#shared-status")).toHaveText("3 Bausteine");
  // Missing shortcuts fall back to the defaults.
  await expect(page.locator("#shortcuts .shortcut-field")).toHaveText([
    "Strg+Umschalt+3", "Strg+Umschalt+1", "Strg+Alt+Umschalt+2", "Strg+Alt+Leertaste", "Aus", "Aus",
  ]);
  await expect(page.locator("#history-excluded li")).toHaveText(["Keine Programme ausgeschlossen."]);
});

test("recording a shortcut pauses the others and saves the new one", async ({ page }) => {
  await openSettings(page);
  const field = shortcutField(page, "Bereich aufnehmen");
  await field.click();
  await expect(field).toHaveText("Kürzel drücken …");
  await expect.poll(() => calls(page, "pause_shortcuts")).toEqual([{ paused: true }]);
  // Too weak, or only modifiers: still recording.
  await page.keyboard.press("Shift+KeyA");
  await page.keyboard.down("Control");
  await expect(field).toHaveText("Kürzel drücken …");
  await page.keyboard.press("Shift+Digit3");
  await page.keyboard.up("Control");
  await expect.poll(() => calls(page, "set_shortcut")).toEqual([{ action: "capture", accelerator: "Ctrl+Shift+Digit3" }]);
  await expect(shortcutField(page, "Bereich aufnehmen")).toHaveText("Strg+Umschalt+3");
  await expect(page.locator("#shortcut-error")).toBeHidden();
});

test("Escape or leaving the field ends recording without a change", async ({ page }) => {
  await openSettings(page);
  await shortcutField(page, "Emoji einfügen").click();
  await page.keyboard.press("Escape");
  await expect(shortcutField(page, "Emoji einfügen")).toHaveText("Aus");
  // Focused from the keyboard: WebKit doesn't focus buttons on click, so
  // there a click elsewhere does not end the recording.
  await shortcutField(page, "Emoji einfügen").focus();
  await page.keyboard.press("Enter");
  await expect(shortcutField(page, "Emoji einfügen")).toHaveText("Kürzel drücken …");
  await page.locator("#history-days").focus();
  await expect(shortcutField(page, "Emoji einfügen")).toHaveText("Aus");
  expect(await calls(page, "pause_shortcuts")).toEqual([
    { paused: true }, { paused: false }, { paused: true }, { paused: false },
  ]);
  expect(await calls(page, "set_shortcut")).toEqual([]);
});

// Bug: ending the first recording redraws all shortcut buttons. Chromium
// then loses the click on the second field; WebKit records for a button
// that is no longer shown (shortcuts paused, the next key press saves an
// invisible change).
test.fixme("starting to record another shortcut ends the first recording", async ({ page }) => {
  await openSettings(page);
  await shortcutField(page, "Bereich aufnehmen").click();
  await shortcutField(page, "Emoji einfügen").click();
  await expect(page.locator(".shortcut-field.recording")).toHaveCount(1);
  await expect(shortcutField(page, "Emoji einfügen")).toHaveText("Kürzel drücken …");
  await expect(shortcutField(page, "Bereich aufnehmen")).toHaveText("Strg+Umschalt+2");
});

test("a rejected shortcut shows why and keeps the old one", async ({ page }) => {
  await openSettings(page, { shortcutError: "Dieses Kürzel ist schon für „Ganzen Bildschirm aufnehmen“ eingestellt." });
  await shortcutField(page, "Bereich aufnehmen").click();
  await page.keyboard.press("Control+Shift+Digit1");
  await expect(page.locator("#shortcut-error")).toHaveText(
    "Strg+Umschalt+1: Dieses Kürzel ist schon für „Ganzen Bildschirm aufnehmen“ eingestellt.",
  );
  await expect(shortcutField(page, "Bereich aufnehmen")).toHaveText("Strg+Umschalt+2");
});

// Bug: recording pauses all global shortcuts; Rust only registers them again
// when the new one is accepted. After a rejection they stay switched off
// until another shortcut is saved or Pasta restarts.
test.fixme("after a rejected shortcut, the global shortcuts work again", async ({ page }) => {
  await openSettings(page, { shortcutError: "Dieses Kürzel ist schon für „Ganzen Bildschirm aufnehmen“ eingestellt." });
  await shortcutField(page, "Bereich aufnehmen").click();
  await page.keyboard.press("Control+Shift+Digit1");
  await expect(page.locator("#shortcut-error")).toBeVisible();
  await expect.poll(() => calls(page, "pause_shortcuts")).toEqual([{ paused: true }, { paused: false }]);
});

test("Standard and Aus set a shortcut directly", async ({ page }) => {
  await openSettings(page, { settings: { shortcuts: { picker: "Ctrl+Alt+KeyP" } as Settings["shortcuts"] } });
  const row = (title: string) => page.locator("#shortcuts span", { hasText: title });
  await row("Baustein einfügen").locator("xpath=following-sibling::button[2]").click();
  await expect(shortcutField(page, "Baustein einfügen")).toHaveText("Strg+Alt+Leertaste");
  await row("Ganzen Bildschirm aufnehmen").locator("xpath=following-sibling::button[3]").click();
  await expect(shortcutField(page, "Ganzen Bildschirm aufnehmen")).toHaveText("Aus");
  expect(await calls(page, "set_shortcut")).toEqual([
    { action: "picker", accelerator: "Ctrl+Alt+Space" },
    { action: "fullScreen", accelerator: "" },
  ]);
});

test("history limits are kept within range", async ({ page }) => {
  await openSettings(page);
  const days = page.locator("#history-days");
  const max = page.locator("#history-max");
  for (const [input, value, expected] of [
    [days, "0", "1"], [days, "1000", "365"], [days, "2.6", "3"], [max, "5", "10"], [max, "99999", "2000"], [max, "250", "250"],
  ] as const) {
    await input.fill(value);
    await input.dispatchEvent("change");
    await expect(input).toHaveValue(expected);
  }
  expect(await lastSettings(page)).toMatchObject({ historyDays: 3, historyMax: 250 });
  await page.locator("#history-enabled").uncheck();
  await expect.poll(async () => (await lastSettings(page)).historyEnabled).toBe(false);
});

test("clearing the history asks for confirmation first", async ({ page }) => {
  await openSettings(page);
  const clear = page.locator("#history-clear");
  await clear.click();
  await expect(clear).toHaveText("Wirklich löschen?");
  expect(await calls(page, "history_clear")).toEqual([]);
  await clear.click();
  await expect(clear).toHaveText("Verlauf löschen");
  await expect(page.locator("#history-status")).toHaveText("Gelöscht (angeheftete Einträge bleiben).");
  expect(await calls(page, "history_clear")).toHaveLength(1);
});

test("the confirmation runs out after a few seconds", async ({ page }) => {
  await page.clock.install();
  await openSettings(page);
  const clear = page.locator("#history-clear");
  await clear.click();
  await expect(clear).toHaveText("Wirklich löschen?");
  await page.clock.runFor(4100);
  await expect(clear).toHaveText("Verlauf löschen");
  await clear.click();
  expect(await calls(page, "history_clear")).toEqual([]);
});

test("running programs can be excluded from the history and removed again", async ({ page }) => {
  await openSettings(page, {
    apps: [{ id: "com.agilebits.onepassword7", name: "1Password" }, { id: "com.apple.mail", name: "Mail" }],
  });
  const choice = page.locator("#excluded-choice");
  await expect(choice.locator("option")).toHaveText(["Programm wählen …", "1Password", "Mail"]);
  // Nothing chosen: nothing happens.
  await page.locator("#excluded-add").click();
  expect(await calls(page, "update_settings")).toEqual([]);

  await choice.selectOption("com.agilebits.onepassword7");
  await page.locator("#excluded-add").click();
  await expect(page.locator("#history-excluded li span")).toHaveText(["1Password"]);
  expect((await lastSettings(page)).historyExcluded).toEqual([{ id: "com.agilebits.onepassword7", name: "1Password" }]);
  await expect(choice.locator("option")).toHaveText(["Programm wählen …", "Mail"]);

  await page.locator("#history-excluded").getByRole("button", { name: "Entfernen" }).click();
  await expect(page.locator("#history-excluded li")).toHaveText(["Keine Programme ausgeschlossen."]);
  expect((await lastSettings(page)).historyExcluded).toEqual([]);
});

test("profile values are saved shortly after typing, empty ones removed", async ({ page }) => {
  await openSettings(page, {
    profile: [
      { name: "name", type: "echo", params: { echo: "Maria Muster" } },
      { name: "raum", type: "echo", params: { echo: "A12" } },
      { name: "sonstiges", type: "date", params: {} },
    ],
  });
  await expect(page.locator("#profile-name")).toHaveValue("Maria Muster");
  // Own entries appear after the fixed ones; non-echo variables stay hidden.
  await expect(page.locator("#profile code").last()).toHaveText("{{raum}}");
  await expect(page.locator("#profile-sonstiges")).toHaveCount(0);
  await expect(page.locator("#profile-email")).toHaveAttribute("placeholder", "z. B. m.muster@schule.de");

  await page.locator("#profile-funktion").fill(" Schulleitung ");
  await page.locator("#profile-name").fill("");
  await expect.poll(async () => (await calls(page, "save_profile")).at(-1)?.vars).toEqual([
    { name: "raum", type: "echo", params: { echo: "A12" } },
    { name: "sonstiges", type: "date", params: {} },
    { name: "funktion", type: "echo", params: { echo: "Schulleitung" } },
  ]);
  // Typing in quick succession is saved once.
  expect(await calls(page, "save_profile")).toHaveLength(1);
});

test("own profile entries need a new, valid name", async ({ page }) => {
  await openSettings(page);
  const name = page.locator("#new-profile-name");
  const error = page.locator("#profile-error");
  await name.fill("mein raum");
  await page.locator("#add-profile").click();
  await expect(error).toHaveText("Nur Buchstaben, Ziffern und _ – ohne Leerzeichen.");
  await name.fill("email");
  await name.press("Enter");
  await expect(error).toHaveText("{{email}} gibt es schon.");
  await name.fill("raum_2");
  await name.press("Enter");
  await expect(error).toBeHidden();
  await expect(name).toHaveValue("");
  const added = page.locator("#profile-raum_2");
  await expect(added).toHaveValue("–");
  await expect(added).toBeFocused();
  await page.keyboard.type("B 104");
  // Leaving the window saves at once.
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(async () => (await calls(page, "save_profile")).at(-1)?.vars).toEqual([
    { name: "raum_2", type: "echo", params: { echo: "B 104" } },
  ]);
});

test("the image size for copying and the switches are saved", async ({ page }) => {
  await openSettings(page);
  await page.locator("#copy-max-size").selectOption("-1");
  await expect.poll(async () => (await lastSettings(page))?.copyMaxSize).toBe(-1);
  await page.locator("#expand-enabled").uncheck();
  await page.locator("#stats-enabled").uncheck();
  await page.locator("#debug-mode").check();
  await expect.poll(async () => await lastSettings(page)).toMatchObject({
    copyMaxSize: -1, expandEnabled: false, statsEnabled: false, debugMode: true,
  });
});

test("a failed save is reported", async ({ page }) => {
  await openSettings(page, { updateError: "Datei gesperrt" });
  await page.locator("#stats-enabled").uncheck();
  await expect(page.locator("#files-status")).toHaveText("Nicht gespeichert: Datei gesperrt");
});

test("a shared folder is set by typing or picking, then read", async ({ page }) => {
  await openSettings(page, { picked: "/Volumes/Schule/Bausteine", shared: { status: "Ordner nicht erreichbar", ok: false } });
  await expect(page.locator("#copy-to-shared")).toBeDisabled();
  await expect(page.locator("#shared-status")).toHaveText("");
  expect(await calls(page, "shared_snippets")).toEqual([]);

  const folder = page.locator("#shared-folder");
  await folder.fill("  /Volumes/Alt  ");
  await folder.blur();
  await expect(folder).toHaveValue("/Volumes/Alt");
  await expect(page.locator("#shared-status")).toHaveText("Ordner nicht erreichbar");
  await expect(page.locator("#shared-status")).toHaveClass(/error/);
  await expect(page.locator("#copy-to-shared")).toBeEnabled();

  await page.locator("#pick-folder").click();
  await expect(folder).toHaveValue("/Volumes/Schule/Bausteine");
  expect((await calls(page, "plugin:dialog|open"))[0]).toMatchObject({ options: { directory: true, defaultPath: "/Volumes/Alt" } });
  expect((await lastSettings(page)).sharedFolder).toBe("/Volumes/Schule/Bausteine");
  await page.locator("#reload-shared").click();
  await expect.poll(async () => (await calls(page, "shared_snippets")).length).toBe(3);

  await folder.fill("");
  await folder.blur();
  await expect(page.locator("#copy-to-shared")).toBeDisabled();
  await expect(page.locator("#shared-status")).toHaveText("");
});

test("cancelling the folder dialog changes nothing", async ({ page }) => {
  await openSettings(page, { picked: null });
  await page.locator("#pick-folder").click();
  await expect.poll(() => calls(page, "plugin:dialog|open")).toHaveLength(1);
  expect(await calls(page, "update_settings")).toEqual([]);
});

test("files: import espanso files, copy to the shared folder, show the folder", async ({ page }) => {
  await openSettings(page, { settings: { sharedFolder: "/Volumes/Schule" }, picked: ["/tmp/a.yml", "/tmp/b.yml"] });
  await page.locator("#import").click();
  await expect(page.locator("#files-status")).toHaveText("Übernommen als Ordner: Mails, Mails 2");
  expect(await calls(page, "import_files")).toEqual([{ paths: ["/tmp/a.yml", "/tmp/b.yml"] }]);
  await page.locator("#copy-to-shared").click();
  await expect(page.locator("#files-status")).toHaveText("4 Datei(en) in den gemeinsamen Ordner kopiert.");
  await page.locator("#open-match-folder").click();
  await expect.poll(() => calls(page, "open_match_folder")).toHaveLength(1);
});
