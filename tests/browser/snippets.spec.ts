import { expect, test } from "@playwright/test";
import type { Folder, Library } from "../../src/snippet-model";

test("deleting an empty folder while a rename is saving uses the new filename", async ({ page }) => {
  await page.addInitScript(() => {
    const original: Folder = {
      id: "Alt.yml",
      name: "Alt",
      extra: {},
      source: { fileName: "Alt.yml", name: "Alt", contents: "matches: []" },
    };
    const changes: { library: Library; deleted: Folder[] }[] = [];
    let finishRename: () => void;

    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: { library: Library; deleted: Folder[] }) {
          switch (command) {
            case "plugin:event|listen":
              return 1;
            case "get_library":
              return {
                folders: [{ id: "Behalten.yml", name: "Behalten", extra: {} }, original],
                snippets: [],
                settings: { sharedFolder: "" },
              };
            case "shared_snippets":
              return {
                snippets: [{ id: "shared:ready", folder: "Team", title: "Teambaustein", trigger: "",
                  text: "Text", vars: [], formFields: null, extra: {}, unsupported: "" }],
                status: "", ok: true,
              };
            case "get_profile":
              return [];
            case "take_new_snippet":
              return null;
            case "save_library":
              changes.push(structuredClone(args));
              if (changes.length === 1) {
                return new Promise((resolve) => {
                  finishRename = () => resolve({
                    saved: [[original.id, { fileName: "Neu.yml", name: "Neu", contents: "matches: []" }]],
                    deleted: [], error: null,
                  });
                });
              }
              return { saved: [], deleted: args.deleted.map((folder) => folder.id), error: null };
            default:
              throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
      snippetTest: { changes, finishRename: () => finishRename() },
    });
  });
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await page.goto("/snippets.html");
  await expect(page.getByRole("option", { name: /Teambaustein/ })).toBeVisible();

  await page.getByRole("button", { name: "Alt 0", exact: true }).click();
  await page.locator("#rename-folder").click();
  const name = page.getByRole("textbox", { name: "Ordnername" });
  await name.fill("Neu");
  await name.press("Enter");
  type SnippetTest = Window & {
    snippetTest: {
      changes: { library: Library; deleted: Folder[] }[];
      finishRename(): void;
    };
  };
  const writes = () => page.evaluate(() => (window as SnippetTest).snippetTest.changes);
  await expect.poll(async () => (await writes()).length).toBe(1);

  await page.locator("#delete-folder").click();
  await expect(page.getByRole("button", { name: "Neu 0", exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as SnippetTest).snippetTest.finishRename());
  await expect.poll(async () => (await writes()).length).toBe(2);

  const [rename, remove] = await writes();
  expect(rename.deleted).toEqual([]);
  expect(remove.deleted.map((folder) => folder.source?.fileName)).toEqual(["Neu.yml"]);
  expect(remove.library.folders.map((folder) => folder.id)).toEqual(["Behalten.yml"]);
  expect(errors).toEqual([]);
});

test("copying a shared snippet drops the original shortcuts from the saved copy", async ({ page }) => {
  await page.addInitScript(() => {
    const shared = {
      id: "shared:1",
      title: "Begrüßung",
      trigger: ";hallo",
      aliases: [";hi"],
      text: "Hallo [[Name]], heute ist {{datum}}.",
      vars: [{ name: "datum", type: "date", params: { format: "%d.%m.%Y" } }],
      formFields: { Name: { default: "Team" } },
      extra: { triggers: [";hallo", ";hi"], word: true },
      folder: "Mails",
      unsupported: "",
    };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: { library: Library }) {
          switch (command) {
            case "plugin:event|listen": return 1;
            case "get_library": return {
              folders: [{ id: "Eigene.yml", name: "Eigene", extra: {} }],
              snippets: [],
              settings: { sharedFolder: "Gemeinsam" },
            };
            case "shared_snippets": return { snippets: [shared], status: "", ok: true };
            case "get_profile": return [];
            case "take_new_snippet": return null;
            case "save_library":
              Object.assign(window, { savedSnippets: structuredClone(args.library.snippets), originalSnippet: shared });
              return { saved: [], deleted: [], error: null };
            default: throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
    });
  });
  await page.goto("/snippets.html");
  await page.getByRole("option", { name: /Begrüßung/ }).click();
  await page.getByRole("button", { name: "Als eigenen Baustein kopieren" }).click();
  await expect(page.locator("#trigger")).toHaveValue("");
  await expect(page.locator("#saved")).toHaveText("Gespeichert");

  const { savedSnippets, originalSnippet } = await page.evaluate(() => {
    const result = window as unknown as {
      savedSnippets: Library["snippets"];
      originalSnippet: Library["snippets"][number];
    };
    return { savedSnippets: result.savedSnippets, originalSnippet: result.originalSnippet };
  });
  expect(savedSnippets).toEqual([expect.objectContaining({
    trigger: "",
    aliases: [],
    extra: { word: true },
    folder: "Eigene.yml",
    text: originalSnippet.text,
    vars: originalSnippet.vars,
    formFields: originalSnippet.formFields,
  })]);
  expect(originalSnippet.trigger).toBe(";hallo");
  expect(originalSnippet.aliases).toEqual([";hi"]);
  expect(originalSnippet.extra.triggers).toEqual([";hallo", ";hi"]);
});

test("the shortcut hint explains alias conflicts and which snippet wins", async ({ page }) => {
  await page.addInitScript(() => {
    const base = { text: "Text", vars: [], formFields: null, extra: {}, unsupported: "" };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string) {
          switch (command) {
            case "plugin:event|listen": return 1;
            case "get_library": return {
              folders: [{ id: "Eigene.yml", name: "Eigene", extra: {} }],
              snippets: [
                { ...base, id: "a", folder: "Eigene.yml", title: "Privater Gruß", trigger: ";gruss", aliases: [";hallO"] },
                { ...base, id: "b", folder: "Eigene.yml", title: "Zweiter Baustein", trigger: ";anders" },
              ],
              settings: { sharedFolder: "Gemeinsam" },
            };
            case "shared_snippets": return {
              snippets: [{ ...base, id: "shared:1", folder: "Team", title: "Teamgruß", trigger: ";hallO" }],
              status: "", ok: true,
            };
            case "get_profile": return [];
            case "take_new_snippet": return null;
            case "save_library": return { saved: [], deleted: [], error: null };
            default: throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
    });
  });
  await page.goto("/snippets.html");
  const hint = page.locator("#trigger-hint");
  await page.getByRole("option", { name: /Teamgruß/ }).click();
  await expect(hint).toContainText("„;hallO“ fügt den eigenen Baustein „Privater Gruß“ ein.");

  await page.getByRole("option", { name: /Zweiter Baustein/ }).click();
  await page.locator("#trigger").fill(";hallo");
  await expect(hint).toContainText("Pasta ersetzt es durch den Baustein.");
  await page.locator("#trigger").fill(";hallO");
  await expect(hint).toContainText("„;hallO“ bleibt beim Tippen stehen: Mehrere eigene Bausteine");
  await page.getByRole("option", { name: /Privater Gruß/ }).click();
  await expect(hint).toContainText("„;hallO“ bleibt beim Tippen stehen");
  await expect(hint).toContainText("Weitere Kürzel (aus der Datei): ;hallO");
  await page.getByRole("option", { name: /Teamgruß/ }).click();
  await expect(hint).toContainText("„;hallO“ bleibt beim Tippen stehen");
});

test("the snippet list shows key marks as ⇥ and ↵", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string) {
          switch (command) {
            case "plugin:event|listen":
              return 1;
            case "get_library":
              return {
                folders: [{ id: "Mail.yml", name: "Mail", extra: {} }],
                snippets: [{ id: "m", folder: "Mail.yml", title: "VMail", trigger: "@@vmail", aliases: [],
                  text: "hel@kgs-rastede.eu$tab$$tab$Vertretungen$tab$Guten Morgen$enter$\n\n", vars: [],
                  formFields: null, extra: {}, unsupported: "" }],
                settings: { sharedFolder: "" },
              };
            case "shared_snippets":
              return { snippets: [], status: "", ok: true };
            case "get_profile":
              return [];
            case "take_new_snippet":
              return null;
            default:
              throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
    });
  });
  await page.goto("/snippets.html");
  await expect(page.locator(".excerpt").first())
    .toHaveText("hel@kgs-rastede.eu ⇥ ⇥ Vertretungen ⇥ Guten Morgen ↵");

  // The toolbar above the text inserts the marks at the cursor.
  await page.getByRole("option", { name: /VMail/ }).click();
  const text = page.locator("#text");
  await text.evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(18, 18));
  const tools = page.getByRole("toolbar", { name: "In den Text einfügen" });
  await tools.getByRole("button", { name: "⇥ Tab" }).click();
  await expect(text).toHaveValue(/^hel@kgs-rastede\.eu\$tab\$\$tab\$\$tab\$Vertretungen/);
  await tools.getByRole("button", { name: "Cursor hier" }).click();
  await expect(text).toHaveValue(/^hel@kgs-rastede\.eu\$tab\$\$\|\$\$tab\$/);
  await expect(page.locator(".excerpt").first()).toHaveText(/^hel@kgs-rastede\.eu ⇥ ⇥ ⇥ Vertretungen/);

  // Keys and cursor come first in the side panel.
  await expect(page.locator("#placeholders h4").first()).toHaveText("Tasten und Cursor");
  await expect(page.locator("#placeholders .placeholder .name").first()).toHaveText("⇥ Tab drücken");
});
