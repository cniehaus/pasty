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
        first.render([effect], null);
        second.render([effect], null);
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
