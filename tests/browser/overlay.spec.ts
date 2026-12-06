import { expect, test, type Page } from "@playwright/test";
import { solidPng } from "./fixtures/png";

// Region selection on the frozen screen (src/overlay.ts). The frozen image
// has twice the viewport's size, like a Retina screen: regions sent to Rust
// are in image pixels.

type Command = { command: string; args: Record<string, unknown> };
type WindowRegion = { id: number; x: number; y: number; width: number; height: number; label: string };

const VIEWPORT = { width: 400, height: 300 };

test.use({ viewport: VIEWPORT });

async function openOverlay(page: Page, { windows = [] as WindowRegion[] | "fail", image = "ok" as "ok" | "missing" } = {}) {
  await page.addInitScript((windows) => {
    const commands: Command[] = [];
    Object.assign(window, {
      overlayTest: { commands },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "overlay-1" } },
        convertFileSrc: (path: string) => `/test-frozen/${path}`,
        async invoke(command: string, args: Record<string, unknown>) {
          commands.push({ command, args: structuredClone(args ?? {}) });
          if (command === "frozen_windows") {
            if (windows === "fail") throw new Error("no window list");
            return windows;
          }
          return null;
        },
      },
    });
  }, windows);
  await page.route("**/test-frozen/*", async (route) => {
    const url = new URL(route.request().url());
    if (image === "missing" || !url.pathname.endsWith("/frozen-1.png")) {
      await route.fulfill({ status: 404, body: "" });
      return;
    }
    await route.fulfill({ contentType: "image/png", body: solidPng(VIEWPORT.width * 2, VIEWPORT.height * 2) });
  });
  await page.goto("/overlay.html");
}

declare global {
  interface Window {
    overlayTest: { commands: Command[] };
  }
}

const commands = (page: Page) => page.evaluate(() => window.overlayTest.commands);

async function finished(page: Page) {
  await expect.poll(async () => (await commands(page)).some((c) => c.command.startsWith("finish_") || c.command === "cancel_selection")).toBe(true);
  return (await commands(page)).filter((c) => c.command.startsWith("finish_") || c.command === "cancel_selection");
}

async function ready(page: Page) {
  await expect.poll(async () => (await commands(page)).map((c) => c.command)).toEqual(["frozen_windows", "overlay_ready"]);
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
}

test("the monitor's own frozen image loads, then the overlay reports ready", async ({ page }) => {
  await openOverlay(page);
  await ready(page);
  const size = await page.locator("#frozen").evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]);
  expect(size).toEqual([800, 600]);
});

test("a dragged region is sent in image pixels, in either direction", async ({ page }) => {
  await openOverlay(page);
  await ready(page);
  await drag(page, [110, 70], [10, 20]);
  expect(await finished(page)).toEqual([
    { command: "finish_selection", args: { region: { x: 20, y: 40, width: 200, height: 100 } } },
  ]);
});

test("a drag past the edge of the monitor stops at the edge", async ({ page }) => {
  await openOverlay(page);
  await ready(page);
  await drag(page, [300, 200], [520, 450]);
  expect(await finished(page)).toEqual([
    { command: "finish_selection", args: { region: { x: 600, y: 400, width: 200, height: 200 } } },
  ]);
});

test("tiny or thin drags select nothing, a later drag still works", async ({ page }) => {
  await openOverlay(page);
  await ready(page);
  await drag(page, [50, 50], [51, 51]); // a click: no window under it
  await drag(page, [50, 50], [150, 51]); // 2 image pixels high
  await page.waitForTimeout(100);
  expect((await commands(page)).map((c) => c.command)).toEqual(["frozen_windows", "overlay_ready"]);
  await drag(page, [50, 50], [52, 52]); // 4 × 4 image pixels: just enough
  expect(await finished(page)).toEqual([
    { command: "finish_selection", args: { region: { x: 100, y: 100, width: 4, height: 4 } } },
  ]);
});

test("a click takes the frontmost window under the cursor", async ({ page }) => {
  const windows: WindowRegion[] = [
    { id: 7, x: 100, y: 100, width: 200, height: 200, label: "Vorne – Brief" },
    { id: 8, x: 0, y: 0, width: 800, height: 600, label: "Hinten" },
  ];
  await openOverlay(page, { windows });
  await ready(page);
  await page.mouse.click(100, 100);
  expect(await finished(page)).toEqual([
    { command: "finish_window", args: { id: 7, region: { x: 100, y: 100, width: 200, height: 200 } } },
  ]);
});

test("a click outside the front window takes the one behind it", async ({ page }) => {
  await openOverlay(page, {
    windows: [
      { id: 7, x: 100, y: 100, width: 200, height: 200, label: "Vorne" },
      { id: 8, x: 0, y: 0, width: 800, height: 600, label: "Hinten" },
    ],
  });
  await ready(page);
  // (150, 150) in CSS pixels is (300, 300) in the image: just right of the front window.
  await page.mouse.click(150, 150);
  expect(await finished(page)).toEqual([
    { command: "finish_window", args: { id: 8, region: { x: 0, y: 0, width: 800, height: 600 } } },
  ]);
});

test("without a window list, regions can still be selected", async ({ page }) => {
  await openOverlay(page, { windows: "fail" });
  await ready(page);
  await page.mouse.click(100, 100);
  await drag(page, [0, 0], [100, 50]);
  expect(await finished(page)).toEqual([
    { command: "finish_selection", args: { region: { x: 0, y: 0, width: 200, height: 100 } } },
  ]);
});

test("Enter takes the whole screen, and nothing else is sent afterwards", async ({ page }) => {
  await openOverlay(page);
  await ready(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await drag(page, [10, 10], [100, 100]);
  await page.waitForTimeout(100);
  expect(await finished(page)).toEqual([
    { command: "finish_selection", args: { region: { x: 0, y: 0, width: 800, height: 600 } } },
  ]);
});

test("Escape and a right click cancel once", async ({ page }) => {
  await openOverlay(page);
  await ready(page);
  await page.keyboard.press("Escape");
  await page.mouse.click(100, 100, { button: "right" });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  expect(await finished(page)).toEqual([{ command: "cancel_selection", args: {} }]);
});

test("a right click cancels", async ({ page }) => {
  await openOverlay(page);
  await ready(page);
  await page.mouse.click(100, 100, { button: "right" });
  expect(await finished(page)).toEqual([{ command: "cancel_selection", args: {} }]);
});

test("a missing frozen image cancels the selection", async ({ page }) => {
  await openOverlay(page, { image: "missing" });
  expect(await finished(page)).toEqual([{ command: "cancel_selection", args: {} }]);
  expect((await commands(page)).map((c) => c.command)).not.toContain("overlay_ready");
});
