import { expect, test } from "@playwright/test";
import type { Annotation } from "../../src/editor/model";

// Rotating and mirroring (src/editor/orientation.ts): matrices, their
// composition and how annotations move along with the picture.

const units = "/tests/browser/fixtures/units.ts";
type Units = typeof import("./fixtures/units");

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/fixtures/units.html");
});

test("each step maps the picture's corners onto the new picture", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { orientation: o } = await import(url) as Units;
    const map = (m: number[], x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const corners = (m: number[], w: number, h: number) =>
      [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => map(m, x, y));
    return {
      right: corners(o.opMatrix("right", 4, 2), 4, 2),
      left: corners(o.opMatrix("left", 4, 2), 4, 2),
      flipH: corners(o.opMatrix("flipH", 4, 2), 4, 2),
      flipV: corners(o.opMatrix("flipV", 4, 2), 4, 2),
    };
  }, units);
  // Clockwise: the top-left corner goes to the top right of the 2 × 4 result.
  expect(result.right).toEqual([[2, 0], [2, 4], [0, 4], [0, 0]]);
  // Counter-clockwise: the top-left corner goes to the bottom left.
  expect(result.left).toEqual([[0, 4], [0, 0], [2, 0], [2, 4]]);
  expect(result.flipH).toEqual([[4, 0], [0, 0], [0, 2], [4, 2]]);
  expect(result.flipV).toEqual([[0, 2], [4, 2], [4, 0], [0, 0]]);
});

test("composed steps cancel out and combine like the real operations", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { orientation: o } = await import(url) as Units;
    const w = 300;
    const h = 200;
    let fourRights = o.IDENTITY;
    for (let i = 0; i < 4; i++) {
      // The picture is w × h after an even number of turns, else h × w.
      const [cw, ch] = i % 2 === 0 ? [w, h] : [h, w];
      fourRights = o.compose(o.opMatrix("right", cw, ch), fourRights);
    }
    const rightThenLeft = o.compose(o.opMatrix("left", h, w), o.opMatrix("right", w, h));
    const flipTwice = o.compose(o.opMatrix("flipH", w, h), o.opMatrix("flipH", w, h));
    const bothFlips = o.compose(o.opMatrix("flipV", w, h), o.opMatrix("flipH", w, h));
    const halfTurn = o.compose(o.opMatrix("right", h, w), o.opMatrix("right", w, h));
    return {
      fourRights: o.isIdentity(fourRights),
      rightThenLeft: o.isIdentity(rightThenLeft),
      flipTwice: o.isIdentity(flipTwice),
      // + 0 turns −0 into 0.
      bothFlips: bothFlips.map((v) => v + 0),
      halfTurn: halfTurn.map((v) => v + 0),
      oneRight: o.isIdentity(o.opMatrix("right", w, h)),
    };
  }, units);
  expect(result.fourRights).toBe(true);
  expect(result.rightThenLeft).toBe(true);
  expect(result.flipTwice).toBe(true);
  // Mirroring both ways is a half turn.
  expect(result.bothFlips).toEqual(result.halfTurn);
  expect(result.halfTurn).toEqual([-1, 0, 0, -1, 300, 200]);
  expect(result.oneRight).toBe(false);
});

test("the orientation is read from the annotation list", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { orientation: o } = await import(url) as Units;
    const matrix: [number, number, number, number, number, number] = [0, 1, -1, 0, 100, 0];
    return {
      none: o.orientationOf([]),
      found: o.orientationOf([
        { kind: "marker", id: "m", x: 1, y: 2, size: "m", color: "#000000", label: "1" },
        { kind: "orient", id: "o", x: 0, y: 0, size: "m", color: "#000000", matrix },
      ] as Annotation[]),
    };
  }, units);
  expect(result.none).toEqual([1, 0, 0, 1, 0, 0]);
  expect(result.found).toEqual([0, 1, -1, 0, 100, 0]);
});

test("annotations move with the picture, texts and stamps stay upright", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { orientation: o } = await import(url) as Units;
    // Clockwise turn of a 200 × 100 picture: (x, y) → (100 − y, x).
    const m = o.opMatrix("right", 200, 100);
    const base = { id: "a", size: "m", color: "#e53935" } as const;
    const t = (a: Annotation, bounds: { x: number; y: number; width: number; height: number } | null = null) =>
      o.transformAnnotation(a, m, bounds);
    return {
      arrow: t({ ...base, kind: "arrow", x: 10, y: 20, x2: 50, y2: 60, startHead: "none", endHead: "filled" } as Annotation),
      frame: t({ ...base, kind: "frame", x: 10, y: 20, width: 30, height: 40, shape: "rect" } as Annotation),
      crop: t({ ...base, kind: "crop", x: 0, y: 0, width: 200, height: 100 } as Annotation),
      marker: t({ ...base, kind: "marker", x: 10, y: 20, label: "1" } as Annotation),
      pointer: t({ ...base, kind: "marker", x: 10, y: 20, tx: 30, ty: 40, label: "1" } as Annotation),
      magnifier: t({ ...base, kind: "magnifier", x: 50, y: 30, radius: 20, zoom: 2, blurOutside: false } as Annotation),
      text: t({ ...base, kind: "text", x: 12, y: 22, text: "Hallo" } as Annotation, { x: 10, y: 20, width: 30, height: 10 }),
      textWithoutBounds: t({ ...base, kind: "text", x: 10, y: 20, text: "Hallo" } as Annotation),
      orient: t({ ...base, kind: "orient", x: 0, y: 0, matrix: [1, 0, 0, 1, 0, 0] } as Annotation),
    };
  }, units);
  expect(result.arrow).toMatchObject({ x: 80, y: 10, x2: 40, y2: 50 });
  // Rectangles stay normalised: width and height swap.
  expect(result.frame).toMatchObject({ x: 40, y: 10, width: 40, height: 30 });
  expect(result.crop).toMatchObject({ x: 0, y: 0, width: 100, height: 200 });
  expect(result.marker).toMatchObject({ x: 80, y: 10 });
  expect(result.marker).not.toHaveProperty("tx");
  expect(result.pointer).toMatchObject({ x: 80, y: 10, tx: 60, ty: 30 });
  expect(result.magnifier).toMatchObject({ x: 70, y: 50, radius: 20 });
  // The text's centre (25, 25) moves to (75, 25); its box keeps its shape
  // and the offset of the anchor inside it (2, 2).
  expect(result.text).toMatchObject({ x: 62, y: 22 });
  expect(result.textWithoutBounds).toMatchObject({ x: 80, y: 10 });
  expect(result.orient).toMatchObject({ matrix: [1, 0, 0, 1, 0, 0] });
});

test("the oriented picture is a turned copy, the original stays untouched", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { orientation: o } = await import(url) as Units;
    const source = document.createElement("canvas");
    source.width = 4;
    source.height = 2;
    const ctx = source.getContext("2d")!;
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(0, 0, 4, 2);
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 1, 1); // top-left pixel
    const image = new Image();
    image.src = source.toDataURL();
    await image.decode();

    const pixel = (p: HTMLCanvasElement, x: number, y: number) =>
      [...p.getContext("2d")!.getImageData(x, y, 1, 1).data.slice(0, 3)];
    const turned = o.orientedPicture(image, o.opMatrix("right", 4, 2)) as HTMLCanvasElement;
    const mirrored = o.orientedPicture(image, o.opMatrix("flipH", 4, 2)) as HTMLCanvasElement;
    return {
      unchanged: o.orientedPicture(image, o.IDENTITY) === image,
      imageSize: o.pictureSize(image),
      turnedSize: o.pictureSize(turned),
      turnedTopRight: pixel(turned, 1, 0),
      turnedTopLeft: pixel(turned, 0, 0),
      mirroredSize: o.pictureSize(mirrored),
      mirroredTopRight: pixel(mirrored, 3, 0),
    };
  }, units);
  expect(result.unchanged).toBe(true);
  expect(result.imageSize).toEqual({ width: 4, height: 2 });
  expect(result.turnedSize).toEqual({ width: 2, height: 4 });
  expect(result.turnedTopRight).toEqual([255, 0, 0]);
  expect(result.turnedTopLeft).toEqual([0, 0, 255]);
  expect(result.mirroredSize).toEqual({ width: 4, height: 2 });
  expect(result.mirroredTopRight).toEqual([255, 0, 0]);
});
