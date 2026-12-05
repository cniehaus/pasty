import { expect, test, type Page } from "@playwright/test";
import type { Snippet } from "../../src/snippet-model";

type PickerConfig = {
  own?: Snippet[];
  shared?: Snippet[];
  stats?: { key: string; count: number }[];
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
    const state = { own: config.own ?? [], enabled: true, clipboard: "vorher", stats: config.stats ?? [] };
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
            case "history_list": return [];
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
      state: { own: Snippet[]; enabled: boolean; clipboard: string; stats: PickerConfig["stats"] };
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
