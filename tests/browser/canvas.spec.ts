import { expect, test } from "@playwright/test";
import type { Crop, Frame, Redaction } from "../../src/editor/model";

const fixtureUrl = "/tests/browser/fixtures/canvas.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/fixtures/canvas.html");
});

for (const mode of ["blur", "pixelate"] as const) {
  for (const solidFirst of [true, false]) {
    test(`opaque redaction survives ${mode} (solid ${solidFirst ? "first" : "last"})`, async ({ page }) => {
      const results = await page.evaluate(async ({ fixtureUrl, mode, solidFirst }) => {
        const { createEditor, lens, pixels, secret } =
          await import(fixtureUrl) as typeof import("./fixtures/canvas");
        const solid: Redaction = {
          ...secret, kind: "redact", id: "solid", size: "m", color: "#212121", redactMode: "solid",
        };
        const effect: Redaction = {
          x: 50, y: 33, width: 48, height: 45,
          kind: "redact", id: "effect", size: "xl", color: "#212121", redactMode: mode,
        };
        const order = solidFirst ? [solid, effect] : [effect, solid];
        const first = createEditor("#e31e3d");
        const second = createEditor("#225cff");
        // Populate caches before adding the opaque mask.
        first.render([effect]);
        second.render([effect]);
        try {
          const output = [];
          for (const magnifiers of [[], [lens], [{ ...lens, blurOutside: true }]]) {
            const a = await pixels(first, [...order, ...magnifiers]);
            const b = await pixels(second, [...order, ...magnifiers]);
            const at = (secret.y * a.width + secret.x) * 4;
            output.push({
              equal: a.width === b.width && a.height === b.height && a.data.every((byte, i) => byte === b.data[i]),
              coveredPixel: Array.from(a.data.slice(at, at + 4)),
            });
          }
          return output;
        } finally {
          first.destroy();
          second.destroy();
        }
      }, { fixtureUrl, mode, solidFirst });
      expect(results.map((result) => result.equal)).toEqual([true, true, true]);
      expect(results[0].coveredPixel).toEqual([33, 33, 33, 255]);
    });
  }
}

test("magnifier decoration never expands the canvas (#15)", async ({ page }) => {
  const result = await page.evaluate(async (fixtureUrl) => {
    const { area, createEditor, lens, pixels } =
      await import(fixtureUrl) as typeof import("./fixtures/canvas");
    const editor = createEditor();
    const dimensions = (image: ImageData) => [image.width, image.height];
    try {
      const corners = [];
      for (const x of [0, area.width]) {
        for (const y of [0, area.height]) {
          corners.push(dimensions(await pixels(editor, [{ ...lens, x, y }])));
        }
      }
      const frame: Frame = {
        kind: "frame", id: "frame", x: 207, y: 80, width: 40, height: 10, lineWidth: 3,
        shape: "rect", color: "#889900", size: "s",
      };
      const atEdge = { ...lens, x: area.width, y: 0 };
      const extended = await pixels(editor, [frame]);
      const withLens = await pixels(editor, [frame, atEdge]);
      const crop: Crop = {
        kind: "crop", id: "crop", x: 50, y: 10, width: 100, height: 80,
        color: "#000000", size: "m",
      };
      return {
        corners,
        extended: dimensions(extended),
        withLens: dimensions(withLens),
        outside: withLens.data[(25 * withLens.width + 204) * 4 + 3],
        crop: dimensions(await pixels(editor, [crop, atEdge])),
        removed: dimensions(await pixels(editor, [])),
      };
    } finally {
      editor.destroy();
    }
  }, fixtureUrl);

  expect(result).toEqual({
    corners: Array.from({ length: 4 }, () => [200, 100]),
    extended: [250, 100], withLens: [250, 100], outside: 0,
    crop: [100, 80], removed: [200, 100],
  });
});

test("view stays fitted while concurrent PNGs encode and after an encoding failure (#17)", async ({ page }) => {
  const result = await page.evaluate(async (fixtureUrl) => {
    const { createEditor, decode } = await import(fixtureUrl) as typeof import("./fixtures/canvas");
    const editor = createEditor();
    editor.setZoom(1.25);
    const stage = editor.stage;
    const state = () => ({
      size: stage.size(),
      position: stage.position(),
      scale: stage.scale(),
      visible: stage.getLayers().map((layer) => layer.visible()),
    });
    const before = state();
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    const pending: (() => void)[] = [];
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      pending.push(() => toBlob.call(this, callback, ...args));
    };
    try {
      const full = editor.exportPng();
      const duringFull = state();
      const scaled = editor.exportPng(0.5);
      const duringBoth = state();
      pending.reverse().forEach((encode) => encode());
      const images = await Promise.all([full.then(decode), scaled.then(decode)]);
      HTMLCanvasElement.prototype.toBlob = (callback) => callback(null);
      const failed = await editor.exportPng().then(() => false, () => true);
      return {
        before, duringFull, duringBoth, after: state(), failed,
        sizes: images.map((image) => [image.width, image.height]),
      };
    } finally {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      editor.destroy();
    }
  }, fixtureUrl);

  expect(result.duringFull).toEqual(result.before);
  expect(result.duringBoth).toEqual(result.before);
  expect(result.after).toEqual(result.before);
  expect(result.failed).toBe(true);
  expect(result.sizes).toEqual([[200, 100], [100, 50]]);
});

for (const background of ["#fafafa", "#111111"]) {
  for (const kind of ["spotlight", "redact"] as const) {
    for (const reverse of [false, true]) {
      test(`dragging a ${kind} shows an outline on ${background} (${reverse ? "up-left" : "down-right"}), never exported`, async ({ page }) => {
        await page.evaluate(async ({ fixtureUrl, background, kind }) => {
          const { createEditor, decode, spanRect } = await import(fixtureUrl) as typeof import("./fixtures/canvas");
          const editor = createEditor("#d52234", background);
          editor.tool = kind;
          editor.draftFactory = (s, e) =>
            kind === "spotlight"
              ? { kind, id: "draft", ...spanRect(s, e), color: "#212121", size: "m", shape: "ellipse" }
              : { kind, id: "draft", ...spanRect(s, e), color: "#212121", size: "m", redactMode: "pixelate" };
          editor.render([]);
          const w = window as unknown as Record<string, unknown>;
          w.editor = editor;
          w.cleanPng = Array.from((await decode(await editor.exportPng())).data);
        }, { fixtureUrl, background, kind });

        const stage = (await page.locator("#canvas .konvajs-content").boundingBox())!;
        const scale = await page.evaluate(() => (window as unknown as { editor: { viewScale: number } }).editor.viewScale);
        const at = (x: number, y: number) => [stage.x + x * scale, stage.y + y * scale] as const;
        const [from, to] = reverse ? [at(150, 80), at(40, 20)] : [at(40, 20), at(150, 80)];

        const contour = () =>
          page.evaluate(async (fixtureUrl) => {
            const { Konva } = await import(fixtureUrl) as typeof import("./fixtures/canvas");
            const node = Konva.stages.at(-1)!.findOne(".contour");
            if (!node) return null;
            const layer = node.getLayer()!;
            return {
              rect: node.getClientRect({ relativeTo: node.getStage()!, skipStroke: true }),
              inUi: layer.getChildren().some((c) => c.getClassName() === "Transformer"),
            };
          }, fixtureUrl);

        await page.mouse.move(...from);
        await page.mouse.down();
        await page.mouse.move(...to, { steps: 5 });
        const shown = (await contour())!;
        expect(shown).not.toBeNull();
        expect(shown.inUi).toBe(true);
        for (const [actual, expected] of [
          [shown.rect.x, 40], [shown.rect.y, 20], [shown.rect.width, 110], [shown.rect.height, 60],
        ]) expect(Math.abs(actual - expected)).toBeLessThan(2);

        // An export in the middle of the drag contains the effect only, no outline.
        const same = await page.evaluate(async (fixtureUrl) => {
          const { decode } = await import(fixtureUrl) as typeof import("./fixtures/canvas");
          const w = window as unknown as { editor: { exportPng(): Promise<Blob> }; cleanPng: number[] };
          const now = await decode(await w.editor.exportPng());
          return now.data.every((byte, i) => byte === w.cleanPng[i]);
        }, fixtureUrl);
        expect(same).toBe(true);

        await page.mouse.up();
        expect(await contour()).toBeNull();
      });
    }
  }
}

test("moving a magnifier outlines the lens circle until it is dropped", async ({ page }) => {
  await page.evaluate(async (fixtureUrl) => {
    const { createEditor, lens } = await import(fixtureUrl) as typeof import("./fixtures/canvas");
    const editor = createEditor();
    editor.render([lens], new Set([lens.id]));
    (window as unknown as Record<string, unknown>).editor = editor;
  }, fixtureUrl);
  const stage = (await page.locator("#canvas .konvajs-content").boundingBox())!;
  const scale = await page.evaluate(() => (window as unknown as { editor: { viewScale: number } }).editor.viewScale);
  const contour = () =>
    page.evaluate(async (fixtureUrl) => {
      const { Konva } = await import(fixtureUrl) as typeof import("./fixtures/canvas");
      const node = Konva.stages.at(-1)!.findOne(".contour");
      return node ? node.getClientRect({ relativeTo: node.getStage()!, skipStroke: true }) : null;
    }, fixtureUrl);

  await page.mouse.move(stage.x + 80 * scale, stage.y + 50 * scale);
  await page.mouse.down();
  await page.mouse.move(stage.x + 100 * scale, stage.y + 50 * scale, { steps: 5 });
  const rect = (await contour())!;
  expect(rect).not.toBeNull();
  expect(Math.abs(rect.x + rect.width / 2 - 100)).toBeLessThan(2);
  expect(Math.abs(rect.width - 2 * 25)).toBeLessThan(2);
  await page.mouse.up();
  expect(await contour()).toBeNull();
});

test("scaled exports shrink to the requested size and never grow", async ({ page }) => {
  const result = await page.evaluate(async (fixtureUrl) => {
    const { createEditor, decode, secret } = await import(fixtureUrl) as typeof import("./fixtures/canvas");
    // A light picture with a dark block: after shrinking, the block must still be there.
    const editor = createEditor("#000000", "#ffffff");
    editor.render([]);
    try {
      const sizes = [];
      for (const scale of [1, 0.5, 0.3, 0.1, 0.001, 2, 0, -1, Number.NaN]) {
        const image = await decode(await editor.exportPng(scale));
        sizes.push([image.width, image.height]);
      }
      const half = await decode(await editor.exportPng(0.5));
      const at = (x: number, y: number) => half.data[(y * half.width + x) * 4];
      const centre = { x: Math.floor((secret.x + secret.width / 2) / 2), y: Math.floor((secret.y + secret.height / 2) / 2) };
      return { sizes, output: editor.outputSize, blockCentre: at(centre.x, centre.y), corner: at(0, 0) };
    } finally {
      editor.destroy();
    }
  }, fixtureUrl);

  expect(result.output).toEqual({ width: 200, height: 100 });
  expect(result.sizes).toEqual([
    [200, 100], [100, 50], [60, 30], [20, 10], [1, 1],
    // Not a reduction: full size.
    [200, 100], [200, 100], [200, 100], [200, 100],
  ]);
  expect(result.blockCentre).toBeLessThan(40);
  expect(result.corner).toBeGreaterThan(215);
});
