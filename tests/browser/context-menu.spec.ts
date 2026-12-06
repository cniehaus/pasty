import { expect, test, type Page } from "@playwright/test";

// Right-click menu (src/context-menu.ts): on Windows, Pasta replaces
// WebView2's Edge menu with its own for text fields and shows none
// elsewhere. macOS keeps its native menu.

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/131.0";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";

async function open(page: Page) {
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === "clipboard_text") return "aus der Zwischenablage";
          throw new Error(`Unexpected Tauri command: ${command}`);
        },
      },
    });
  });
  await page.goto("/tests/browser/fixtures/context-menu.html");
  // Records whether the browser's own menu would have opened.
  await page.evaluate(() => {
    Object.assign(window, { nativeMenus: 0 });
    window.addEventListener("contextmenu", (e) => {
      if (!e.defaultPrevented) (window as unknown as { nativeMenus: number }).nativeMenus++;
    });
  });
}

const menu = (page: Page) => page.locator(".pasta-menu");

/**
 * Right-click as the page sees it. Real right-clicks also let the browser
 * move the caret or select a word first (differently in each engine), so
 * the menu's own rules are checked with the event alone.
 */
async function rightClick(page: Page, selector: string, at?: { x: number; y: number }) {
  await page.locator(selector).evaluate((el, at) => {
    const box = el.getBoundingClientRect();
    const { x, y } = at ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  }, at);
}
const enabledItems = async (page: Page) =>
  menu(page).locator("button:not(:disabled) span:first-child").allTextContents();

test.describe("on Windows", () => {
  test.use({ userAgent: WINDOWS });

  test("text fields get Pasta's menu; what applies depends on the selection", async ({ page }) => {
    await open(page);
    await rightClick(page, "#text");
    await expect(menu(page).getByRole("menuitem")).toHaveText([
      "RückgängigStrg+Z", "WiederholenStrg+Umschalt+Z", "AusschneidenStrg+X", "KopierenStrg+C",
      "EinfügenStrg+V", "Alles auswählenStrg+A",
    ]);
    await expect(menu(page).locator("hr")).toHaveCount(2);
    expect(await enabledItems(page)).toEqual(["Rückgängig", "Wiederholen", "Einfügen", "Alles auswählen"]);

    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await page.locator("#text").evaluate((input: HTMLInputElement) => input.setSelectionRange(0, 5));
    await rightClick(page, "#text");
    expect(await enabledItems(page)).toEqual([
      "Rückgängig", "Wiederholen", "Ausschneiden", "Kopieren", "Einfügen", "Alles auswählen",
    ]);
    // Only one menu at a time.
    await rightClick(page, "#area");
    await expect(menu(page)).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { nativeMenus: number }).nativeMenus)).toBe(0);
  });

  test("read-only fields only offer copying and selecting", async ({ page }) => {
    await open(page);
    await page.locator("#readonly").evaluate((input: HTMLInputElement) => input.setSelectionRange(0, 3));
    await rightClick(page, "#readonly");
    expect(await enabledItems(page)).toEqual(["Kopieren", "Alles auswählen"]);
  });

  test("elsewhere there is no menu at all, not even the browser's", async ({ page }) => {
    await open(page);
    await page.locator("#text").click({ button: "right" }); // a real right-click
    await expect(menu(page)).toHaveCount(1);
    await rightClick(page, "#plain");
    await expect(menu(page)).toHaveCount(0);
    await rightClick(page, "#check");
    await expect(menu(page)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { nativeMenus: number }).nativeMenus)).toBe(0);
  });

  test("Einfügen inserts the clipboard text at the cursor, Alles auswählen selects all", async ({ page }) => {
    await open(page);
    const input = page.locator("#text");
    await input.evaluate((el: HTMLInputElement) => { el.focus(); el.setSelectionRange(5, 5); });
    await rightClick(page, "#text");
    await menu(page).getByRole("menuitem", { name: /Einfügen/ }).click();
    await expect(input).toHaveValue("Halloaus der Zwischenablage Welt");
    await expect(menu(page)).toHaveCount(0);
    await expect(input).toBeFocused();

    await rightClick(page, "#area");
    await menu(page).getByRole("menuitem", { name: /Alles auswählen/ }).click();
    const selection = await page.locator("#area").evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);
    expect(selection).toEqual([0, 5]);
  });

  test("contenteditable areas count as text fields", async ({ page }) => {
    await open(page);
    await rightClick(page, "#editable");
    await expect(menu(page)).toHaveCount(1);
  });

  test("a click elsewhere closes the menu; it stays inside the window", async ({ page }) => {
    await open(page);
    await rightClick(page, "#text");
    await page.mouse.click(500, 350);
    await expect(menu(page)).toHaveCount(0);

    // Opened in the bottom-right corner, it moves up and left to stay visible.
    const corner = await page.evaluate(() => ({ x: window.innerWidth - 5, y: window.innerHeight - 5 }));
    await rightClick(page, "#area", corner);
    await expect(menu(page)).toHaveCount(1);
    const fit = await menu(page).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: window.innerWidth - r.right, bottom: window.innerHeight - r.bottom, width: r.width };
    });
    expect(fit.width).toBeGreaterThan(50);
    for (const gap of [fit.left, fit.top, fit.right, fit.bottom]) expect(gap).toBeGreaterThanOrEqual(3.5);
  });
});

test.describe("on macOS", () => {
  test.use({ userAgent: MAC });

  test("the native menu stays", async ({ page }) => {
    await open(page);
    await page.locator("#text").click({ button: "right" });
    await page.locator("#plain").click({ button: "right" });
    await expect(menu(page)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { nativeMenus: number }).nativeMenus)).toBe(2);
  });
});
