// Rotating and mirroring a capture. Non-destructive: the original image
// stays as it is; an "orient" entry in the annotation list holds the
// transform, so it shares undo, saving and restoring (like the crop).

import type { Annotation, Matrix, Orientation, Rect } from "./model";

/** Source the editor draws: the capture, or a rotated copy of it. */
export type Picture = HTMLImageElement | HTMLCanvasElement;

export type OrientOp = "left" | "right" | "flipH" | "flipV";

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export function pictureSize(p: Picture): { width: number; height: number } {
  return p instanceof HTMLImageElement
    ? { width: p.naturalWidth, height: p.naturalHeight }
    : { width: p.width, height: p.height };
}

/** The transform for one step, for a picture currently `w` × `h` pixels. */
export function opMatrix(op: OrientOp, w: number, h: number): Matrix {
  switch (op) {
    case "right": // clockwise: (x, y) → (h − y, x)
      return [0, 1, -1, 0, h, 0];
    case "left": // counter-clockwise: (x, y) → (y, w − x)
      return [0, -1, 1, 0, 0, w];
    case "flipH":
      return [-1, 0, 0, 1, w, 0];
    case "flipV":
      return [1, 0, 0, -1, 0, h];
  }
}

/** `outer` after `inner` (canvas transform order a, b, c, d, e, f). */
export function compose(outer: Matrix, inner: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function isIdentity(m: Matrix): boolean {
  return m.every((v, i) => v === IDENTITY[i]);
}

export function orientationOf(annotations: readonly Annotation[]): Matrix {
  return annotations.find((a): a is Orientation => a.kind === "orient")?.matrix ?? IDENTITY;
}

/** The capture as shown: rotated/mirrored with `m`, or itself. */
export function orientedPicture(original: HTMLImageElement, m: Matrix): Picture {
  if (isIdentity(m)) return original;
  const { naturalWidth: w, naturalHeight: h } = original;
  const turned = m[0] === 0;
  const canvas = document.createElement("canvas");
  canvas.width = turned ? h : w;
  canvas.height = turned ? w : h;
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(...m);
  ctx.drawImage(original, 0, 0);
  return canvas;
}

function mapPoint(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function mapRect<T extends Rect>(m: Matrix, r: T): T {
  const p = mapPoint(m, r.x, r.y);
  const q = mapPoint(m, r.x + r.width, r.y + r.height);
  return {
    ...r,
    x: Math.min(p.x, q.x),
    y: Math.min(p.y, q.y),
    width: Math.abs(q.x - p.x),
    height: Math.abs(q.y - p.y),
  };
}

/**
 * Moves an annotation along with the picture. Texts and stamps stay
 * upright: their centre moves (`bounds` = their drawn area, if known).
 */
export function transformAnnotation(a: Annotation, m: Matrix, bounds: Rect | null): Annotation {
  switch (a.kind) {
    case "marker": {
      const moved = { ...a, ...mapPoint(m, a.x, a.y) };
      if (a.tx === undefined || a.ty === undefined) return moved;
      const tip = mapPoint(m, a.tx, a.ty);
      return { ...moved, tx: tip.x, ty: tip.y };
    }
    case "arrow": {
      const start = mapPoint(m, a.x, a.y);
      const end = mapPoint(m, a.x2, a.y2);
      return { ...a, x: start.x, y: start.y, x2: end.x, y2: end.y };
    }
    case "magnifier":
      return { ...a, ...mapPoint(m, a.x, a.y) };
    case "text":
    case "stamp": {
      const b = bounds ?? { x: a.x, y: a.y, width: 0, height: 0 };
      const centre = mapPoint(m, b.x + b.width / 2, b.y + b.height / 2);
      return { ...a, x: centre.x - b.width / 2 + (a.x - b.x), y: centre.y - b.height / 2 + (a.y - b.y) };
    }
    case "frame":
    case "redact":
    case "spotlight":
    case "highlight":
    case "crop":
      return mapRect(m, a);
    case "orient":
      return a;
  }
}
