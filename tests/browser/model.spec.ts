import { expect, test } from "@playwright/test";
import type { Annotation } from "../../src/editor/model";

// Editor model (src/editor/model.ts) and undo history (src/editor/history.ts).

const units = "/tests/browser/fixtures/units.ts";
type Units = typeof import("./fixtures/units");

test.use({ timezoneId: "Europe/Berlin", locale: "de-DE" });

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/fixtures/units.html");
});

test("undo and redo walk through snapshots; a new step drops the redo branch", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { History } = await import(url) as Units;
    const h = new History("a");
    const log: unknown[] = [[h.present, h.canUndo, h.canRedo]];
    log.push(h.undo()); // nothing to undo: stays
    h.push("b");
    h.push("c");
    log.push([h.present, h.canUndo, h.canRedo]);
    log.push(h.undo(), h.undo(), h.undo());
    log.push([h.canUndo, h.canRedo]);
    log.push(h.redo());
    h.push("d"); // drops "c" from the redo branch
    log.push([h.present, h.canRedo, h.redo()]);
    h.amend("d2"); // same step, no new undo entry
    log.push(h.undo(), h.redo());
    h.undo();
    h.amend("b2"); // amending also drops the redo branch
    log.push([h.present, h.canRedo]);
    return log;
  }, units);
  expect(result).toEqual([
    ["a", false, false],
    "a",
    ["c", true, false],
    "b", "a", "a",
    [false, true],
    "b",
    ["d", false, "d"],
    "b", "d2",
    ["b2", false],
  ]);
});

test("cropping to a ratio keeps the centre and stays inside the picture", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { model } = await import(url) as Units;
    const picture = { x: 0, y: 0, width: 1000, height: 1000 };
    return {
      wide: model.fitRatio({ x: 0, y: 0, width: 100, height: 100 }, 2, picture),
      tall: model.fitRatio({ x: 0, y: 0, width: 100, height: 100 }, 0.5, picture),
      limited: model.fitRatio({ x: 0, y: 0, width: 400, height: 300 }, 1, { x: 0, y: 0, width: 200, height: 500 }),
      atEdge: model.fitRatio({ x: 900, y: 900, width: 100, height: 100 }, 1, { x: 0, y: 0, width: 950, height: 950 }),
      offset: model.fitRatio({ x: 0, y: 0, width: 160, height: 160 }, 16 / 9, { x: 50, y: 50, width: 500, height: 500 }),
    };
  }, units);
  expect(result.wide).toEqual({ x: 0, y: 25, width: 100, height: 50 });
  expect(result.tall).toEqual({ x: 25, y: 0, width: 50, height: 100 });
  expect(result.limited).toEqual({ x: 0, y: 50, width: 200, height: 200 });
  expect(result.atEdge).toEqual({ x: 850, y: 850, width: 100, height: 100 });
  // Pushed right/down into the bounds, which start at (50, 50).
  expect(result.offset).toEqual({ x: 50, y: 50, width: 160, height: 90 });
});

test("magnifiers are kept inside the picture or its crop", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { model } = await import(url) as Units;
    const area = { x: 0, y: 0, width: 200, height: 100 };
    const lens = (id: string, x: number, y: number, radius: number) =>
      ({ kind: "magnifier", id, x, y, radius, size: "m", color: "#ffffff", zoom: 2, blurOutside: false }) as Annotation;
    const inside = lens("inside", 100, 50, 20);
    const frame = { kind: "frame", id: "f", x: -50, y: -50, width: 10, height: 10, size: "m", color: "#000000" } as Annotation;
    const fitted = model.fitMagnifiers([inside, lens("corner", 5, 5, 20), lens("huge", 100, 50, 80), frame], area);
    const crop = { kind: "crop", id: "c", x: 50, y: 0, width: 50, height: 50, size: "m", color: "#000000" } as Annotation;
    const cropped = model.fitMagnifiers([crop, lens("outside", 10, 10, 10)], area);
    return {
      sameObject: fitted[0] === inside,
      frameUntouched: fitted[3] === frame,
      corner: fitted[1],
      huge: fitted[2],
      cropped: cropped[1],
      cropOf: model.cropOf([frame, crop])?.id,
      noCrop: model.cropOf([frame]),
    };
  }, units);
  expect(result.sameObject).toBe(true);
  expect(result.frameUntouched).toBe(true);
  expect(result.corner).toMatchObject({ x: 20, y: 20, radius: 20 });
  // The radius shrinks to fit the shorter side.
  expect(result.huge).toMatchObject({ x: 100, y: 50, radius: 50 });
  expect(result.cropped).toMatchObject({ x: 60, y: 10, radius: 10 });
  expect(result.cropOf).toBe("c");
  expect(result.noCrop).toBeUndefined();
});

test("annotations saved by older versions are brought up to date", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { model, snippets } = await import(url) as Units;
    const old = [
      { kind: "text", id: "t1", x: 0, y: 0, size: "l", color: "#000000", text: "a", boxed: true },
      { kind: "text", id: "t2", x: 0, y: 0, size: "s", color: "#000000", text: "b", boxed: false },
      { kind: "text", id: "t3", x: 0, y: 0, color: "#000000", text: "c", textSize: 33 },
      { kind: "arrow", id: "a1", x: 0, y: 0, x2: 1, y2: 1, size: "xl", color: "#000000", heads: "both", headStyle: "open" },
      { kind: "arrow", id: "a2", x: 0, y: 0, x2: 1, y2: 1, size: "m", color: "#000000", heads: "end" },
      { kind: "arrow", id: "a3", x: 0, y: 0, x2: 1, y2: 1, color: "#000000", heads: "start", headStyle: "dot" },
      { kind: "frame", id: "f1", x: 0, y: 0, width: 1, height: 1, size: "l", color: "#000000" },
      { kind: "frame", id: "f2", x: 0, y: 0, width: 1, height: 1, size: "l", color: "#000000", lineWidth: 9 },
      { kind: "stamp", id: "s1", x: 0, y: 0, size: "m", color: "#000000", stamp: "datetime", text: "05.12.2026, 14:30" },
      { kind: "stamp", id: "s2", x: 0, y: 0, size: "m", color: "#000000", stampTemplate: "Stand: {Datum}, {datum-lang} {datum} {Ihr Name}" },
      { kind: "marker", id: "m", x: 0, y: 0, size: "m", color: "#000000", label: "1" },
    ];
    const before = Date.now();
    const migrated = model.migrate(old) as unknown as Record<string, unknown>[];
    const unreadableStamp = model.migrate([{ ...old[8], text: "kaputt" }])[0] as unknown as { time: number };
    return {
      migrated,
      expectedTime: new Date(2026, 11, 5, 14, 30).getTime(),
      unreadableIsNow: unreadableStamp.time >= before && unreadableStamp.time <= Date.now(),
      defaultStamp: snippets.BUILTIN_STAMPS[0],
      presets: Object.fromEntries(snippets.PRESET_VARS.map((p) => [p.var.name, p.var])),
      markerUnchanged: migrated[10] === old[10],
    };
  }, units);
  const [t1, t2, t3, a1, a2, a3, f1, f2, s1, s2] = result.migrated;
  expect(t1).toMatchObject({ textBackground: "white", bold: false, italic: false, textSize: 28 });
  expect(t1).not.toHaveProperty("boxed");
  expect(t2).toMatchObject({ textBackground: "none", textSize: 14 });
  expect(t3).toMatchObject({ textSize: 33 });
  expect(a1).toMatchObject({ startHead: "open", endHead: "open", lineWidth: 11 });
  expect(a1).not.toHaveProperty("heads");
  expect(a1).not.toHaveProperty("headStyle");
  expect(a2).toMatchObject({ startHead: "none", endHead: "filled", lineWidth: 4 });
  // Without a size, the medium line width applies.
  expect(a3).toMatchObject({ startHead: "dot", endHead: "none", lineWidth: 4 });
  expect(f1).toMatchObject({ lineWidth: 6 });
  expect(f2).toMatchObject({ lineWidth: 9 });
  expect(s1).toMatchObject({
    time: result.expectedTime,
    stampText: result.defaultStamp.text,
    stampVars: result.defaultStamp.vars,
    stampBackground: "light",
  });
  expect(s1).not.toHaveProperty("stamp");
  expect(s1).not.toHaveProperty("text");
  expect(result.unreadableIsNow).toBe(true);
  // Known date placeholders become variables (each defined once); others stay.
  expect(s2).toMatchObject({
    stampText: "Stand: {{datum}}, {{datum_lang}} {{datum}} {Ihr Name}",
    stampVars: [result.presets.datum, result.presets.datum_lang],
  });
  expect(s2).not.toHaveProperty("stampTemplate");
  expect(result.markerUnchanged).toBe(true);
});

test("marker labels count numbers and letters independently", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { model } = await import(url) as Units;
    const marker = (label: string) => ({ kind: "marker", id: label, x: 0, y: 0, size: "m", color: "#000000", label }) as Annotation;
    const text = { kind: "text", id: "t", x: 0, y: 0, size: "m", color: "#000000", text: "7" } as Annotation;
    return {
      firstNumber: model.nextMarkerLabel([]),
      afterGap: model.nextMarkerLabel([marker("1"), marker("3"), marker("B"), text]),
      firstLetter: model.nextMarkerLabel([marker("5")], "letter"),
      nextLetter: model.nextMarkerLabel([marker("A"), marker("C"), marker("9")], "letter"),
      wrapped: model.nextMarkerLabel([marker("Z")], "letter"),
      kinds: ["A", "Z", "1", "12", "AA", "a"].map(model.markerKindOf),
      toLetter: ["1", "2", "26", "27", "0", "B"].map((l) => model.convertMarkerLabel(l, "letter")),
      toNumber: ["A", "B", "Z", "3"].map((l) => model.convertMarkerLabel(l, "number")),
    };
  }, units);
  expect(result.firstNumber).toBe("1");
  expect(result.afterGap).toBe("4");
  expect(result.firstLetter).toBe("A");
  expect(result.nextLetter).toBe("D");
  expect(result.wrapped).toBe("A");
  expect(result.kinds).toEqual(["letter", "letter", "number", "number", "number", "number"]);
  expect(result.toLetter).toEqual(["A", "B", "Z", "A", "0", "B"]);
  expect(result.toNumber).toEqual(["1", "2", "26", "3"]);
});

test("sizes scale with the pixel ratio and step within their ranges", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { model } = await import(url) as Units;
    const text = (textSize?: number) => ({ kind: "text", id: "t", x: 0, y: 0, size: "l", color: "#000000", text: "", textSize }) as never;
    const arrow = (lineWidth?: number) => ({ kind: "arrow", id: "a", x: 0, y: 0, x2: 0, y2: 0, size: "xl", color: "#000000", lineWidth }) as never;
    return {
      marker: [model.markerRadius("m", 1), model.markerRadius("m", 2)],
      font: model.fontSize("xl", 2),
      textSize: [model.textFontSize(text(), 2), model.textFontSize(text(10), 2)],
      stroke: model.strokeWidth("s", 2),
      lineWidth: [model.lineWidth(arrow(), 1), model.lineWidth(arrow(3), 2)],
      magnifier: model.defaultMagnifierRadius(2),
      block: [model.pixelBlockSize("m", 2), model.pixelBlockSize("s", 0.1)],
      blur: model.redactBlurRadius("l", 2),
      dim: ["s", "m", "l", "xl"].map((s) => model.dimOpacity(s as never)),
      textUp: [8, 15, 16, 38, 40, 118, 120].map((n) => model.stepTextSize(n, 1)),
      textDown: [8, 9, 16, 40, 44].map((n) => model.stepTextSize(n, -1)),
      lineUp: [1, 9, 10, 19, 20, 38, 40, 4.6].map((n) => model.stepLineWidth(n, 1)),
      lineDown: [1, 2, 10, 20, 24].map((n) => model.stepLineWidth(n, -1)),
    };
  }, units);
  expect(result.marker).toEqual([15, 30]);
  expect(result.font).toBe(80);
  expect(result.textSize).toEqual([56, 20]);
  expect(result.stroke).toBe(5);
  expect(result.lineWidth).toEqual([11, 6]);
  expect(result.magnifier).toBe(180);
  expect(result.block).toEqual([20, 2]);
  expect(result.blur).toBe(12);
  expect(result.dim).toEqual([0.35, 0.55, 0.75, 0.85]);
  expect(result.textUp).toEqual([9, 16, 18, 40, 44, 120, 120]);
  expect(result.textDown).toEqual([8, 8, 14, 36, 40]);
  expect(result.lineUp).toEqual([2, 10, 12, 21, 24, 40, 40, 6]);
  expect(result.lineDown).toEqual([1, 1, 8, 16, 20]);
});

test("copied and shared images are scaled down, never up", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { model } = await import(url) as Units;
    const retina = { width: 3840, height: 2160 };
    return [
      model.exportScale(0, 2, retina),
      model.exportScale(-1, 2, retina),
      model.exportScale(-1, 1, retina),
      model.exportScale(-1, 0.5, retina),
      model.exportScale(1920, 2, retina),
      model.exportScale(1280, 1, { width: 1000, height: 2560 }),
      model.exportScale(1920, 1, { width: 1000, height: 500 }),
      model.exportScale(1024, 1, { width: 1024, height: 768 }),
    ];
  }, units);
  expect(result).toEqual([1, 0.5, 1, 1, 0.5, 0.5, 1, 1]);
});

test("moving, styling and other helpers", async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { model } = await import(url) as Units;
    const ids = new Set(Array.from({ length: 1000 }, () => model.newId()));
    return {
      arrow: model.translate({ kind: "arrow", id: "a", x: 1, y: 2, x2: 3, y2: 4, size: "m", color: "#000000" } as Annotation, 10, -1),
      pointer: model.translate({ kind: "marker", id: "m", x: 1, y: 2, tx: 5, ty: 6, size: "m", color: "#000000", label: "1" } as Annotation, 1, 1),
      marker: model.translate({ kind: "marker", id: "m", x: 1, y: 2, size: "m", color: "#000000", label: "1" } as Annotation, 1, 1),
      frame: model.translate({ kind: "frame", id: "f", x: 1, y: 2, width: 3, height: 4, size: "m", color: "#000000" } as Annotation, 1, 1),
      arrowStyle: model.styleFor("arrow", model.DEFAULT_STYLE),
      sparseStyle: model.styleFor("text", { color: "#123456", bold: undefined }),
      cropStyle: model.styleFor("crop", model.DEFAULT_STYLE),
      span: model.spanRect({ x: 10, y: 5 }, { x: 2, y: 20 }),
      contrast: ["#ffffff", "#212121", "#fdd835", "#e53935", "#43a047", "#9fd8ff"].map(model.contrastColor),
      uniqueIds: ids.size,
    };
  }, units);
  expect(result.arrow).toMatchObject({ x: 11, y: 1, x2: 13, y2: 3 });
  expect(result.pointer).toMatchObject({ x: 2, y: 3, tx: 6, ty: 7 });
  expect(result.marker).not.toHaveProperty("tx");
  expect(result.frame).toMatchObject({ x: 2, y: 3, width: 3, height: 4 });
  expect(result.arrowStyle).toEqual({ color: "#e53935", lineWidth: 4, startHead: "none", endHead: "filled" });
  expect(result.sparseStyle).toEqual({ color: "#123456" });
  expect(result.cropStyle).toEqual({});
  expect(result.span).toEqual({ x: 2, y: 5, width: 8, height: 15 });
  expect(result.contrast).toEqual(["#212121", "#ffffff", "#212121", "#ffffff", "#ffffff", "#212121"]);
  expect(result.uniqueIds).toBe(1000);
});
