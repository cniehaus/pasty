import { expect, test } from "@playwright/test";

test("the picker shows replacement text instead of repeating an untitled snippet's shortcut", async ({ page }) => {
  await page.addInitScript(() => {
    const shared = { folder: "package", vars: [], extra: {}, unsupported: "" };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "picker" } },
        transformCallback: () => 1,
        async invoke(command: string) {
          switch (command) {
            case "plugin:event|listen": return 1;
            case "get_library": return { folders: [], snippets: [], settings: {} };
            case "shared_snippets": return {
              snippets: [
                { ...shared, id: "shared:1", trigger: ";A(", title: "", text: "Ă" },
                { ...shared, id: "shared:2", trigger: ";a(", title: ";a(", text: "ă" },
                { ...shared, id: "shared:3", trigger: ";mfg", title: "Grußformel", text: "Mit freundlichen Grüßen\nDas Team" },
              ],
              status: "",
              ok: true,
            };
            case "get_stats":
            case "get_profile":
            case "history_list": return [];
            case "set_triggers": return;
            default: throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
    });
  });
  await page.goto("/picker.html");
  const search = page.getByRole("textbox", { name: "Suchen" });
  await expect(page.getByRole("option")).toHaveCount(3);
  const titleFor = (shortcut: string) => page.getByRole("option")
    .filter({ has: page.locator(`.trigger:text-is(${JSON.stringify(shortcut)})`) })
    .locator(".title");
  await expect(titleFor(";A(")).toHaveText("Ă");
  await expect(titleFor(";a(")).toHaveText("ă");
  await expect(titleFor(";mfg")).toHaveText("Grußformel");
  await search.fill(";mfg");
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.locator("#preview")).toHaveText("Mit freundlichen Grüßen Das Team");
});
