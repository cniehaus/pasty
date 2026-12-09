import { expect, test, type Page } from "@playwright/test";
import { solidPng } from "./fixtures/png";

// The editor's output and orientation through its own buttons and keys
// (src/editor/main.ts): copy, save and share PNGs, the size setting for
// copying, and rotating/mirroring with undo. A Windows user agent makes the
// shortcuts use Ctrl on every test machine.

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/131.0";

/** A 120 × 60 capture with a red square in the top-left corner. */
const CAPTURE = solidPng(120, 60, [40, 90, 200], [{ x: 0, y: 0, width: 12, height: 12, color: [255, 0, 0] }]);

type Output = {
  command: string;
  width: number;
  height: number;
  /** Which corner is red: "tl", "tr", "bl", "br" or "" */
  red: string;
  headers: Record<string, string>;
};

declare global {
  interface Window {
    editorTest: { outputs: Output[]; saved: string[]; fail: string | null };
  }
}

async function openEditor(page: Page, settings: { copyMaxSize?: number } = {}) {
  await page.addInitScript((settings) => {
    const callbacks = new Map<number, (event: unknown) => void>();
    const test = { outputs: [] as Output[], saved: [] as string[], fail: null as string | null };

    /** Size of the PNG and the corner holding the red square. */
    async function inspect(command: string, bytes: Uint8Array, headers: Record<string, string>) {
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const isRed = (x: number, y: number) => {
        const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
        return r > 200 && g < 60 && b < 60;
      };
      const w = bitmap.width;
      const h = bitmap.height;
      const corners: [string, number, number][] = [["tl", 1, 1], ["tr", w - 2, 1], ["bl", 1, h - 2], ["br", w - 2, h - 2]];
      const red = corners.filter(([, x, y]) => isRed(x, y)).map(([name]) => name).join(",");
      test.outputs.push({ command, width: w, height: h, red, headers });
    }

    Object.assign(window, {
      editorTest: test,
      __TAURI_INTERNALS__: {
        convertFileSrc: (path: string) => `/test-captures/${path}`,
        transformCallback: (callback: (event: unknown) => void) => {
          const id = callbacks.size + 1;
          callbacks.set(id, callback);
          return id;
        },
        async invoke(command: string, args: unknown, options?: { headers?: Record<string, string> }) {
          switch (command) {
            case "plugin:event|listen":
              return (args as { handler: number }).handler;
            case "list_captures":
              return [{ id: 1, time: null }];
            case "load_annotations":
              return null;
            case "save_annotations":
              test.saved.push((args as { json: string }).json);
              return;
            case "get_library":
              return { folders: [], snippets: [], settings: {} };
            case "get_settings":
              return { copyMaxSize: settings.copyMaxSize ?? 0 };
            case "shared_snippets":
              return { snippets: [], status: "", ok: true };
            case "get_profile":
              return [];
            case "copy_png":
            case "save_png":
            case "share_png":
              if (test.fail) throw test.fail;
              await inspect(command, args as Uint8Array, options?.headers ?? {});
              return command === "save_png" ? "/Users/test/Pictures/Pasta/Bild.png" : null;
            default:
              throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
    });
  }, settings);
  await page.route("**/test-captures/*.png?*", (route) => route.fulfill({ contentType: "image/png", body: CAPTURE }));
  await page.goto("/editor.html");
  await expect(page.locator("#copy")).toBeEnabled();
  await expect(page.locator("#stage canvas").first()).toBeVisible();
}

const outputs = (page: Page) => page.evaluate(() => window.editorTest.outputs);

/** Copies with Ctrl+C and returns the PNG's size and red corner. */
async function copy(page: Page) {
  const before = (await outputs(page)).length;
  await page.keyboard.press("Control+KeyC");
  await expect.poll(async () => (await outputs(page)).length).toBe(before + 1);
  const { width, height, red } = (await outputs(page)).at(-1)!;
  return { width, height, red };
}

test.use({ userAgent: WINDOWS });

test("rotating with Ctrl+R/Ctrl+L turns the exported image, undo turns it back", async ({ page }) => {
  await openEditor(page);
  expect(await copy(page)).toEqual({ width: 120, height: 60, red: "tl" });
  await expect(page.locator("#toast")).toHaveText("In die Zwischenablage kopiert");

  await page.keyboard.press("Control+KeyR");
  expect(await copy(page)).toEqual({ width: 60, height: 120, red: "tr" });
  await page.keyboard.press("Control+KeyR");
  expect(await copy(page)).toEqual({ width: 120, height: 60, red: "br" });

  await page.keyboard.press("Control+KeyZ");
  await page.keyboard.press("Control+KeyZ");
  expect(await copy(page)).toEqual({ width: 120, height: 60, red: "tl" });
  await page.keyboard.press("Control+KeyY");
  expect(await copy(page)).toEqual({ width: 60, height: 120, red: "tr" });

  await page.keyboard.press("Control+KeyL");
  await page.keyboard.press("Control+KeyL");
  expect(await copy(page)).toEqual({ width: 60, height: 120, red: "bl" });
});

test("turning back to the start stores no orientation entry", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("Control+KeyR");
  await expect.poll(async () => (await page.evaluate(() => window.editorTest.saved)).at(-1) ?? "").toContain('"kind":"orient"');
  await page.keyboard.press("Control+KeyL");
  await expect.poll(async () => (await page.evaluate(() => window.editorTest.saved)).at(-1)).toBe("[]");
});

test("the rotate and flip menus show the keys and act on the image", async ({ page }) => {
  await openEditor(page);
  const rotate = page.locator("#rotate");
  const rotateMenu = page.locator("#rotate-menu");
  await rotate.click();
  await expect(rotateMenu).toBeVisible();
  await expect(rotate).toHaveAttribute("aria-expanded", "true");
  await expect(rotateMenu.locator(".keys")).toHaveText(["Strg+L", "Strg+R"]);
  await page.keyboard.press("Escape");
  await expect(rotateMenu).toBeHidden();
  await expect(rotate).toHaveAttribute("aria-expanded", "false");

  await rotate.click();
  await page.mouse.click(5, 300);
  await expect(rotateMenu).toBeHidden();

  await rotate.click();
  await rotateMenu.getByRole("menuitem", { name: "Nach links drehen" }).click();
  await expect(rotateMenu).toBeHidden();
  expect(await copy(page)).toEqual({ width: 60, height: 120, red: "bl" });

  await page.locator("#flip").click();
  await page.locator("#flip-menu").getByRole("menuitem", { name: "Waagerecht spiegeln" }).click();
  expect(await copy(page)).toEqual({ width: 60, height: 120, red: "br" });
  await page.locator("#flip").click();
  await page.locator("#flip-menu").getByRole("menuitem", { name: "Senkrecht spiegeln" }).click();
  expect(await copy(page)).toEqual({ width: 60, height: 120, red: "tr" });
});

test("copying and sharing use the size setting, saving keeps the full size", async ({ page }) => {
  await openEditor(page, { copyMaxSize: 64 });
  expect(await copy(page)).toEqual({ width: 64, height: 32, red: "tl" });

  await page.locator("#save").click();
  await expect.poll(async () => (await outputs(page)).length).toBe(2);
  const saved = (await outputs(page))[1];
  expect(saved).toMatchObject({ command: "save_png", width: 120, height: 60 });
  expect(decodeURIComponent(saved.headers["x-pasta-path"])).toMatch(/^Pasta \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}\.png$/);
  await expect(page.locator("#toast")).toHaveText("Gespeichert: /Users/test/Pictures/Pasta/Bild.png");

  await page.locator("#share").click();
  await expect.poll(async () => (await outputs(page)).length).toBe(3);
  const shared = (await outputs(page))[2];
  expect(shared).toMatchObject({ command: "share_png", width: 64, height: 32 });
  // The share sheet opens next to the button.
  const anchor = shared.headers["x-pasta-anchor"].split(",").map(Number);
  const button = (await page.locator("#share").boundingBox())!;
  expect(anchor).toHaveLength(4);
  expect(anchor[0]).toBeCloseTo(button.x, 0);
  expect(anchor[1]).toBeCloseTo(button.y, 0);
  expect(anchor[2]).toBeCloseTo(button.width, 0);
});

test("a larger limit than the image does not enlarge it", async ({ page }) => {
  await openEditor(page, { copyMaxSize: 1920 });
  expect(await copy(page)).toEqual({ width: 120, height: 60, red: "tl" });
});

test.describe("on a Retina screen", () => {
  test.use({ deviceScaleFactor: 2 });

  test("“Wie auf dem Bildschirm” halves the copy", async ({ page }) => {
    await openEditor(page, { copyMaxSize: -1 });
    expect(await copy(page)).toEqual({ width: 60, height: 30, red: "tl" });
  });
});

test("failures are reported in the toast", async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => { window.editorTest.fail = "Zwischenablage belegt"; });
  await page.locator("#copy").click();
  await expect(page.locator("#toast")).toHaveText("Kopieren fehlgeschlagen: Zwischenablage belegt");
  await expect(page.locator("#toast")).toHaveClass(/error/);
  await page.locator("#save").click();
  await expect(page.locator("#toast")).toHaveText("Speichern fehlgeschlagen: Zwischenablage belegt");
  await page.locator("#share").click();
  await expect(page.locator("#toast")).toHaveText("Teilen fehlgeschlagen: Zwischenablage belegt");
});
