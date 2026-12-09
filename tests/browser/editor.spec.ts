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
              return captures.map((id) => ({ id, time: null }));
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

test("the gear in the top bar opens the settings by click and keyboard, even in a narrow window", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    Object.assign(window, {
      __settingsCalls: calls,
      __TAURI_INTERNALS__: {
        convertFileSrc: (path: string) => path,
        transformCallback: () => 1,
        async invoke(command: string) {
          calls.push(command);
          switch (command) {
            case "plugin:event|listen":
              return 1;
            case "list_captures":
            case "get_profile":
              return [];
            case "get_library":
              return { folders: [], snippets: [], settings: {} };
            case "shared_snippets":
              return { snippets: [], status: "", ok: true };
            default:
              return null;
          }
        },
      },
    });
  });
  // The editor window's minimum width (MIN_SIZE in editor.rs).
  await page.setViewportSize({ width: 960, height: 600 });
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await page.goto("/editor.html");

  const gear = page.getByRole("button", { name: "Einstellungen", exact: true });
  await expect(gear).toBeVisible();
  const box = (await gear.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(960);

  const settingsCalls = () =>
    page.evaluate(() => (window as Window & { __settingsCalls: string[] }).__settingsCalls.filter((c) => c === "show_settings").length);

  await gear.click();
  await expect.poll(settingsCalls).toBe(1);

  await gear.focus();
  await page.keyboard.press("Enter");
  await expect.poll(settingsCalls).toBe(2);
  await page.keyboard.press(" ");
  await expect.poll(settingsCalls).toBe(3);

  expect(errors).toEqual([]);
});

test("thumbnails can be reordered by dragging and ticked ones are saved as a numbered series", async ({ page }) => {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    let captures = [1, 2, 3, 4];
    const log: { command: string; args: unknown; path?: string }[] = [];
    let answer = "Überschreiben";
    Object.assign(window, {
      __log: log,
      __answer: (value: string) => (answer = value),
      __TAURI_INTERNALS__: {
        convertFileSrc: (path: string) => `/test-captures/${path}`,
        transformCallback: (callback: (event: unknown) => void) => {
          const id = callbacks.size + 1;
          callbacks.set(id, callback);
          return id;
        },
        async invoke(command: string, args: Record<string, unknown>, options?: { headers?: Record<string, string> }) {
          const path = options?.headers?.["x-pasta-path"];
          log.push({ command, args: args instanceof Uint8Array ? args.length : args, path: path && decodeURIComponent(path) });
          switch (command) {
            case "plugin:event|listen":
              return args.handler;
            case "list_captures":
              return captures.map((id) => ({ id, time: null }));
            case "reorder_captures":
              captures = args.ids as number[];
              return;
            case "load_annotations":
              return null;
            case "save_annotations":
              return;
            case "get_library":
              return { folders: [], snippets: [], settings: {} };
            case "shared_snippets":
              return { snippets: [], status: "", ok: true };
            case "get_profile":
              return [];
            case "plugin:dialog|save":
              return "/Users/test/Bilder/Anleitung.png";
            case "existing_files":
              return (args.paths as string[]).filter((p) => p.endsWith("-001.png"));
            case "plugin:dialog|message":
              return answer;
            case "save_png":
              return path && decodeURIComponent(path);
            default:
              return null;
          }
        },
      },
    });
  });
  await page.route("**/test-captures/*.png?*", async (route) => {
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAIAAABqVuVZAAAAlklEQVR4nO3QQREAIAzAsPnXiBgcrE94JAp6ncNqXgf8zqBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgYFg4JBwaBgUDAoGBQMCgaFC0hx45Rna8uWAAAAAElFTkSuQmCC", "base64"),
    });
  });
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await page.goto("/editor.html");

  const order = () => page.locator("#thumbs .thumb").evaluateAll((items) => items.map((t) => Number((t as HTMLElement).dataset.id)));
  await expect.poll(order).toEqual([1, 2, 3, 4]);
  await expect(page.locator('#thumbs [data-id="4"]')).toHaveAttribute("aria-selected", "true");

  const series = page.locator("#save-series");
  const clear = page.getByRole("button", { name: "Auswahl leeren" });
  const thumb = (id: number) => page.locator(`#thumbs [data-id="${id}"]`);
  const number = (id: number) => thumb(id).locator(".series-number");
  await expect(series).toBeDisabled();
  await expect(clear).toBeDisabled();
  // Select out of order. Numbers follow the strip, even with gaps.
  await thumb(4).locator(".pick").check();
  await thumb(2).locator(".pick").check();
  await expect(number(2)).toHaveText("001");
  await expect(number(4)).toHaveText("002");
  await expect(number(3)).toBeHidden();

  // Drag the fourth capture in front of the first.
  const from = (await page.locator('#thumbs [data-id="4"] img').boundingBox())!;
  const to = (await page.locator('#thumbs [data-id="1"]').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 5, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(order).toEqual([4, 1, 2, 3]);
  const calls = () => page.evaluate(() => (window as unknown as { __log: { command: string; args: unknown; path?: string }[] }).__log);
  await expect.poll(async () => (await calls()).filter((c) => c.command === "reorder_captures").map((c) => c.args))
    .toEqual([{ ids: [4, 1, 2, 3] }]);
  // The drag doesn't count as a click that switches captures.
  await expect(page.locator('#thumbs [data-id="4"]')).toHaveAttribute("aria-selected", "true");

  await expect(number(4)).toHaveText("001");
  await expect(number(2)).toHaveText("002");
  await thumb(4).locator(".pick").uncheck();
  await expect(number(4)).toBeHidden();
  await expect(number(2)).toHaveText("001");
  await thumb(4).locator(".pick").check();
  await expect(number(4)).toHaveText("001");
  await expect(number(2)).toHaveText("002");
  await expect(series).toHaveText("Serie speichern (2) …");

  // Declining the overwrite question saves nothing.
  await page.evaluate(() => (window as unknown as { __answer(v: string): void }).__answer("Abbrechen"));
  await series.click();
  await expect.poll(async () => (await calls()).some((c) => c.command === "plugin:dialog|message")).toBe(true);
  expect((await calls()).filter((c) => c.command === "save_png")).toEqual([]);

  await page.evaluate(() => (window as unknown as { __answer(v: string): void }).__answer("Überschreiben"));
  await series.click();
  await expect.poll(async () => (await calls()).filter((c) => c.command === "save_png").map((c) => c.path)).toEqual([
    "/Users/test/Bilder/Anleitung-001.png",
    "/Users/test/Bilder/Anleitung-002.png",
  ]);
  // Real PNG bodies, also for the capture that isn't open (2).
  for (const c of (await calls()).filter((c) => c.command === "save_png")) expect(c.args).toBeGreaterThan(100);
  // Strip order: 4 comes before 2.
  await expect(page.locator("#toast")).toContainText("2 Bilder gespeichert: Anleitung-001.png … Anleitung-002.png");
  await expect(thumb(4).locator(".pick")).toBeChecked();
  await expect(thumb(2).locator(".pick")).toBeChecked();
  await clear.click();
  await expect(page.locator("#thumbs .pick:checked")).toHaveCount(0);
  await expect(page.locator("#thumbs .series-number:visible")).toHaveCount(0);
  await expect(series).toBeDisabled();
  await expect(clear).toBeDisabled();
  await expect(thumb(4)).toHaveAttribute("aria-selected", "true");
  expect(await order()).toEqual([4, 1, 2, 3]);
  expect(errors).toEqual([]);
});

test("annotations can be selected, moved and deleted together with one undo per action", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        convertFileSrc: () => "/test-selection-capture.svg",
        transformCallback: () => 1,
        async invoke(command: string) {
          switch (command) {
            case "plugin:event|listen":
              return 1;
            case "list_captures":
              return [{ id: 1, time: null }];
            case "load_annotations":
              return JSON.stringify([40, 100, 160].map((x, index) => ({
                kind: "marker", id: `marker-${index}`, label: String(index + 1),
                x, y: 40, size: "m", color: "#cc0000",
              })));
            case "get_library":
              return { folders: [], snippets: [], settings: {} };
            case "shared_snippets":
              return { snippets: [], status: "", ok: true };
            case "get_profile":
              return [];
            case "save_annotations":
              return;
            default:
              throw new Error(`Unexpected Tauri command: ${command}`);
          }
        },
      },
    });
  });
  await page.route("**/test-selection-capture.svg*", (route) => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="white"/></svg>',
  }));
  await page.goto("/editor.html");

  const stage = page.locator("#stage .konvajs-content");
  await expect(stage).toBeVisible();
  await page.keyboard.press("v");
  const markerState = () => page.evaluate(async (fixtureUrl) => {
    const { Konva } = await import(fixtureUrl) as typeof import("./fixtures/canvas");
    const stage = Konva.stages.find((s) => s.container().id === "stage")!;
    return stage.find(".annotation").map((node) => ({
      id: node.id(), x: node.x(), y: node.y(), screen: node.getAbsolutePosition(),
    }));
  }, "/tests/browser/fixtures/canvas.ts");
  const markerPositions = async () => (await markerState()).map(({ id, x, y }) => ({ id, x, y }));
  const initial = await markerPositions();
  const [first, second, third] = await markerState();
  const clickMarker = (marker: typeof first, modifiers: ("Control" | "Meta")[] = []) =>
    stage.click({ position: marker.screen, modifiers });
  const title = page.locator("#props-title");

  await clickMarker(first);
  await clickMarker(second, ["Control"]);
  await clickMarker(third, ["Meta"]);
  await expect(title).toHaveText("Ausgewählt: 3 Elemente");
  await clickMarker(third, ["Meta"]);
  await expect(title).toHaveText("Ausgewählt: 2 Elemente");

  const box = (await stage.boundingBox())!;
  const from = { x: box.x + first.screen.x, y: box.y + first.screen.y };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 25, from.y + 15, { steps: 5 });
  const duringDrag = await markerPositions();
  expect(duringDrag[0].x).toBeGreaterThan(initial[0].x);
  expect(duringDrag[1].x - initial[1].x).toBeCloseTo(duringDrag[0].x - initial[0].x);
  expect(duringDrag[1].y - initial[1].y).toBeCloseTo(duringDrag[0].y - initial[0].y);
  expect(duringDrag[2]).toEqual(initial[2]);
  await page.mouse.up();
  const moved = await markerPositions();
  await expect(title).toHaveText("Ausgewählt: 2 Elemente");
  expect(moved).toEqual(duringDrag);

  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const nudged = await markerPositions();
  expect(nudged[0].x).toBeGreaterThan(moved[0].x);
  expect(nudged[1].x - moved[1].x).toBeCloseTo(nudged[0].x - moved[0].x);
  expect(nudged[2]).toEqual(initial[2]);

  await page.keyboard.press("Delete");
  expect(await markerPositions()).toEqual([initial[2]]);
  await page.locator("#undo").click();
  expect(await markerPositions()).toEqual(nudged);
  await page.locator("#undo").click();
  expect(await markerPositions()).toEqual(moved);
  await page.locator("#undo").click();
  expect(await markerPositions()).toEqual(initial);
  await expect(page.locator("#undo")).toBeDisabled();

  const selectAll = await page.evaluate(() => navigator.userAgent.includes("Mac") ? "Meta+a" : "Control+a");
  await page.keyboard.press(selectAll);
  await expect(title).toHaveText("Ausgewählt: 3 Elemente");
  await expect(page.locator("#undo")).toBeDisabled();
  await page.keyboard.press("Delete");
  expect(await markerPositions()).toEqual([]);
  await page.locator("#undo").click();
  expect(await markerPositions()).toEqual(initial);
});

test("stamps can use each capture's own capture time", async ({ page }) => {
  await page.addInitScript(() => {
    // Local times, so the expected text doesn't depend on the time zone.
    const times: Record<number, number | null> = {
      1: new Date(2024, 0, 15, 9, 30).getTime(),
      2: new Date(2025, 2, 20, 16, 45).getTime(),
      3: null, // e.g. opened from the clipboard history
    };
    const saved = new Map<number, string>();
    Object.assign(window, {
      savedAnnotations: saved,
      __TAURI_INTERNALS__: {
        convertFileSrc: () => "/test-stamp-capture.svg",
        transformCallback: () => 1,
        async invoke(command: string, args: { id: number; json: string }) {
          switch (command) {
            case "plugin:event|listen":
              return 1;
            case "list_captures":
              return [1, 2, 3].map((id) => ({ id, time: times[id] }));
            case "load_annotations":
              return saved.get(args.id) ?? null;
            case "save_annotations":
              saved.set(args.id, args.json);
              return;
            case "get_library":
              return { folders: [], snippets: [], settings: {} };
            case "shared_snippets":
              return { snippets: [], status: "", ok: true };
            case "get_profile":
              return [];
            default:
              // Clipboard and statistics don't matter here.
              return null;
          }
        },
      },
    });
  });
  await page.route("**/test-stamp-capture.svg*", (route) => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="white"/></svg>',
  }));
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await page.goto("/editor.html");

  const now = page.locator('[data-stamp-clock="now"]');
  const capture = page.locator('[data-stamp-clock="capture"]');
  const preview = page.locator('[data-stamp-choice="0"] .preview');
  const thumb = (id: number) => page.locator(`#thumbs [data-id="${id}"]`);

  await page.locator('[data-tool="stamp"]').click();
  // The newest image has no known capture time: only "now" is possible.
  await expect(thumb(3)).toHaveAttribute("aria-selected", "true");
  await expect(capture).toBeDisabled();
  await expect(now).toHaveAttribute("aria-checked", "true");

  await thumb(1).click();
  await capture.click();
  await expect(capture).toHaveAttribute("aria-checked", "true");
  await expect(preview).toHaveText("15.01.2024, 09:30");

  await thumb(2).click();
  await expect(capture).toHaveAttribute("aria-checked", "true");
  await expect(preview).toHaveText("20.03.2025, 16:45");

  await page.locator("#stage .konvajs-content").click({ position: { x: 20, y: 20 } });
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { savedAnnotations: Map<number, string> }).savedAnnotations.get(2) ?? null,
  )).toContain('"stampClock":"capture"');
  const stamp = await page.evaluate(() =>
    JSON.parse((window as unknown as { savedAnnotations: Map<number, string> }).savedAnnotations.get(2)!)[0],
  );
  expect(stamp.time).toBe(await page.evaluate(() => new Date(2025, 2, 20, 16, 45).getTime()));

  // Back to "now": the selected stamp follows.
  await now.click();
  await expect(preview).not.toHaveText("20.03.2025, 16:45");

  await thumb(3).click();
  await expect(capture).toBeDisabled();
  await expect(now).toHaveAttribute("aria-checked", "true");

  await thumb(1).click();
  await capture.click();
  await expect(preview).toHaveText("15.01.2024, 09:30");
  expect(errors).toEqual([]);
});
