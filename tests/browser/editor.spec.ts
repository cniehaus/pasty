import { expect, test } from "@playwright/test";

test("rapid captures keep the newest 20 thumbnails and preserve undo on retained images", async ({ page }) => {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    const subscriptions = new Map<string, number>();
    const annotations = new Map<number, string>();
    let captures = Array.from({ length: 19 }, (_, index) => index + 1);

    Object.assign(window, {
      __TAURI_INTERNALS__: {
        convertFileSrc: (path: string) => `/test-captures/${path}`,
        transformCallback: (callback: (event: unknown) => void) => {
          const id = callbacks.size + 1;
          callbacks.set(id, callback);
          return id;
        },
        async invoke(command: string, args: { event: string; handler: number; id: number; json: string }) {
          switch (command) {
            case "plugin:event|listen":
              subscriptions.set(args.event, args.handler);
              return args.handler;
            case "list_captures":
              return [...captures];
            case "load_annotations":
              return annotations.get(args.id) ?? null;
            case "save_annotations":
              annotations.set(args.id, args.json);
              return;
            case "remove_capture":
              captures = captures.filter((id) => id !== args.id);
              annotations.delete(args.id);
              return;
            case "get_library":
              return { folders: [], snippets: [], settings: {} };
            case "shared_snippets":
              return { snippets: [], status: "", ok: true };
            case "get_profile":
              return [];
            default:
              throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
      addTestCapture(id: number) {
        captures = [...captures, id].slice(-20);
        callbacks.get(subscriptions.get("capture-added")!)!({ event: "capture-added", id, payload: id });
      },
    });
  });

  // A local, generated PNG stands in for the native capture protocol.
  await page.route("**/test-captures/*.png?*", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAIAAABqVuVZAAAAlklEQVR4nO3QQREAIAzAsPnXiBgcrE94JAp6ncNqXgf8zqBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgaFC0hx45Rna8uWAAAAAElFTkSuQmCC", "base64"),
    });
  });
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await page.goto("/editor.html");

  const thumbs = page.locator("#thumbs .thumb");
  await expect(thumbs).toHaveCount(19);
  await page.locator('#thumbs [data-id="3"]').click();
  await page.locator("#stage .konvajs-content").click();
  await expect(page.locator("#undo")).toBeEnabled();

  await page.evaluate(() => {
    const editor = window as Window & { addTestCapture(id: number): void };
    for (const id of [20, 21, 22]) editor.addTestCapture(id);
  });
  await expect(thumbs).toHaveCount(20);
  await expect(page.locator('#thumbs [data-id="22"]')).toHaveAttribute("aria-selected", "true");
  expect(await thumbs.evaluateAll((items) => items.map((item) => Number((item as HTMLElement).dataset.id))))
    .toEqual(Array.from({ length: 20 }, (_, index) => index + 3));

  await page.locator('#thumbs [data-id="3"]').click();
  await expect(page.locator("#undo")).toBeEnabled();
  await page.locator("#undo").click();
  await expect(page.locator("#redo")).toBeEnabled();
  const third = page.locator('#thumbs [data-id="3"]');
  await third.hover();
  await third.getByRole("button", { name: "Aufnahme entfernen" }).click();
  await expect(thumbs).toHaveCount(19);
  await expect(page.locator('#thumbs [data-id="4"]')).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});
