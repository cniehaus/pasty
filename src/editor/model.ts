// Annotation data model. All coordinates and sizes are in image pixels.

import { type Var, BUILTIN_STAMPS, PRESET_VARS } from "../snippet-model";

export type Size = "s" | "m" | "l" | "xl";
export type HeadStyle = "filled" | "open" | "dot";
/** Text background: none, white outline around letters, white box, box in the text colour. */
export type TextBackground = "none" | "halo" | "white" | "color";
/** Arrow end: no head (plain line end) or a head style. */
export type Head = "none" | HeadStyle;
export type FrameShape = "rect" | "ellipse";
export type RedactMode = "pixelate" | "blur" | "solid";
/** Sequence for new markers: 1, 2, 3 … or A, B, C … */
export type MarkerKind = "number" | "letter";

/** Current tool settings; each annotation kind uses a subset. */
export interface Style {
  color: string;
  size: Size;
  textBackground: TextBackground;
  /** Font size of text in points (logical pixels). */
  textSize: number;
  /** Line width of arrows and frames in points (logical pixels). */
  lineWidth: number;
  bold: boolean;
  italic: boolean;
  startHead: Head;
  endHead: Head;
  zoom: number;
  blurOutside: boolean;
  shape: FrameShape;
  redactMode: RedactMode;
  markerKind: MarkerKind;
  highlightColor: string;
  /** Stamp text in espanso syntax, e.g. "{{datum}}, {{uhrzeit}}". */
  stampText: string;
  /** Variables used by `stampText` (espanso `vars`). */
  stampVars: Var[];
  stampBackground: StampBackground;
  stampClock: StampClock;
}

interface Base {
  id: string;
  x: number;
  y: number;
  color: string;
  size: Size;
}

/**
 * Numbered step marker; (x, y) is the circle centre. With a pointer, a line
 * runs from the circle to the tip (tx, ty).
 */
export interface Marker extends Base {
  kind: "marker";
  label: string;
  tx?: number;
  ty?: number;
}

/** Text note; (x, y) is the top-left corner. */
export interface TextNote extends Base {
  kind: "text";
  text: string;
  textBackground: TextBackground;
  /** Font size in points (logical pixels); replaces `size` for texts. */
  textSize: number;
  bold: boolean;
  italic: boolean;
}

/** Arrow or line from (x, y) to (x2, y2). */
export interface Arrow extends Base {
  kind: "arrow";
  x2: number;
  y2: number;
  startHead: Head;
  endHead: Head;
  /** Line width in points (logical pixels); replaces `size` for arrows. */
  lineWidth: number;
}

/** Circular lens magnifying what lies beneath its centre (x, y). */
export interface Magnifier extends Base {
  kind: "magnifier";
  radius: number;
  zoom: number;
  blurOutside: boolean;
}

/** Outline for circling something; (x, y) is the top-left corner. */
export interface Frame extends Base {
  kind: "frame";
  width: number;
  height: number;
  shape: FrameShape;
  /** Line width in points (logical pixels); replaces `size` for frames. */
  lineWidth: number;
}

/** Area made unreadable; (x, y) is the top-left corner. */
export interface Redaction extends Base {
  kind: "redact";
  width: number;
  height: number;
  redactMode: RedactMode;
}

/** Area that stays bright while everything else is dimmed. */
export interface Spotlight extends Base {
  kind: "spotlight";
  width: number;
  height: number;
  shape: FrameShape;
}

/**
 * Visible part of the image. Not drawn; at most one per document. Kept in
 * the annotation list so it shares undo, saving and restoring.
 */
export interface Crop extends Base {
  kind: "crop";
  width: number;
  height: number;
}

/** Affine transform in canvas order (a, b, c, d, e, f). */
export type Matrix = [number, number, number, number, number, number];

/**
 * Rotation/mirroring of the capture (orientation.ts): maps original image
 * pixels to shown ones. Not drawn; at most one per document; missing =
 * as captured. All other coordinates are in the shown image.
 */
export interface Orientation extends Base {
  kind: "orient";
  matrix: Matrix;
}

/** Highlighter stroke over an area; drawn with "multiply" so text stays dark. */
export interface Highlight extends Base {
  kind: "highlight";
  width: number;
  height: number;
  highlightColor: string;
}

/** Light box behind the stamp, or none (letters get a white outline). */
export type StampBackground = "light" | "none";

/** Moment for a stamp's date variables: when it is placed, or when the picture was taken. */
export type StampClock = "now" | "capture";

/**
 * Stamp from a snippet; (x, y) is the top-left corner. Input fields are
 * filled in when it is placed; date variables are evaluated with `time`,
 * the moment it was placed or the capture time (see `stampClock`), so
 * switching the format keeps the moment. The
 * text is stored, so the stamp stays the same when the snippet changes.
 */
export interface Stamp extends Base {
  kind: "stamp";
  stampText: string;
  stampVars: Var[];
  stampBackground: StampBackground;
  stampClock: StampClock;
  /** Milliseconds since 1970. */
  time: number;
}

export type Annotation =
  | Marker
  | TextNote
  | Arrow
  | Magnifier
  | Frame
  | Redaction
  | Spotlight
  | Crop
  | Orientation
  | Highlight
  | Stamp;
/** Annotations described by a rectangle (x, y, width, height). */
export type BoxAnnotation = Frame | Redaction | Spotlight | Highlight;
/** Kinds covering an area; other tools draw over them instead of grabbing them. */
export const AREA_KINDS: readonly Kind[] = ["redact", "magnifier", "highlight"];
export type Kind = Annotation["kind"];

/** Style properties that apply to each kind. */
export const STYLE_KEYS: Record<Kind, readonly (keyof Style)[]> = {
  marker: ["color", "size"],
  text: ["color", "textSize", "textBackground", "bold", "italic"],
  arrow: ["color", "lineWidth", "startHead", "endHead"],
  magnifier: ["size", "zoom", "blurOutside"],
  frame: ["color", "lineWidth", "shape"],
  redact: ["color", "size", "redactMode"],
  spotlight: ["size", "shape"],
  crop: [],
  orient: [],
  highlight: ["highlightColor"],
  stamp: ["color", "size", "stampText", "stampVars", "stampBackground", "stampClock"],
};

export const HIGHLIGHT_COLORS = [
  { value: "#ffeb3b", name: "Gelb" },
  { value: "#b2f28c", name: "Grün" },
  { value: "#ffa8dc", name: "Pink" },
  { value: "#ffc46b", name: "Orange" },
  { value: "#9fd8ff", name: "Blau" },
] as const;

/** Aspect ratios offered when cropping; null = free. */
export const CROP_RATIOS: readonly { label: string; title: string; ratio: number | "original" | null }[] = [
  { label: "Frei", title: "Beliebiges Seitenverhältnis", ratio: null },
  { label: "Wie Bild", title: "Seitenverhältnis der ganzen Aufnahme", ratio: "original" },
  { label: "1:1", title: "Quadratisch", ratio: 1 },
  { label: "4:3", title: "Seitenverhältnis 4:3", ratio: 4 / 3 },
  { label: "16:9", title: "Seitenverhältnis 16:9", ratio: 16 / 9 },
];

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function cropOf(annotations: readonly Annotation[]): Crop | undefined {
  return annotations.find((a): a is Crop => a.kind === "crop");
}

/**
 * Keeps each magnifier's circle within the image or its crop.
 */
export function fitMagnifiers(annotations: readonly Annotation[], area: Rect): Annotation[] {
  const crop = cropOf(annotations);
  const bounds = crop ?? area;
  return annotations.map((a) => {
    if (a.kind !== "magnifier") return a;
    const radius = Math.min(a.radius, bounds.width / 2, bounds.height / 2);
    const x = Math.min(Math.max(a.x, bounds.x + radius), bounds.x + bounds.width - radius);
    const y = Math.min(Math.max(a.y, bounds.y + radius), bounds.y + bounds.height - radius);
    return x === a.x && y === a.y && radius === a.radius ? a : { ...a, x, y, radius };
  });
}

/**
 * Largest rectangle with the given aspect ratio, centred on `around` and
 * kept inside `bounds`.
 */
export function fitRatio(around: Rect, ratio: number, bounds: Rect): Rect {
  let width = around.width;
  let height = width / ratio;
  if (height > around.height) {
    height = around.height;
    width = height * ratio;
  }
  width = Math.min(width, bounds.width, bounds.height * ratio);
  height = width / ratio;
  const cx = around.x + around.width / 2;
  const cy = around.y + around.height / 2;
  const x = Math.min(Math.max(bounds.x, cx - width / 2), bounds.x + bounds.width - width);
  const y = Math.min(Math.max(bounds.y, cy - height / 2), bounds.y + bounds.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

export const COLORS = [
  { value: "#e53935", name: "Rot" },
  { value: "#fb8c00", name: "Orange" },
  { value: "#fdd835", name: "Gelb" },
  { value: "#43a047", name: "Grün" },
  { value: "#1e88e5", name: "Blau" },
  { value: "#212121", name: "Schwarz" },
] as const;

export const ZOOM_LEVELS = [1.5, 2, 3] as const;

export const DEFAULT_STYLE: Style = {
  color: COLORS[0].value,
  size: "m",
  textBackground: "white",
  textSize: 20,
  lineWidth: 4,
  bold: false,
  italic: false,
  startHead: "none",
  endHead: "filled",
  zoom: 2,
  blurOutside: false,
  shape: "rect",
  redactMode: "pixelate",
  markerKind: "number",
  highlightColor: "#ffeb3b",
  stampText: BUILTIN_STAMPS[0].text,
  stampVars: BUILTIN_STAMPS[0].vars,
  stampBackground: "light",
  stampClock: "now",
};

export const MAGNIFIER_COLOR = "#ffffff";

// Sizes in logical points; multiplied by the image's pixel ratio.
const MARKER_RADIUS: Record<Size, number> = { s: 11, m: 15, l: 20, xl: 28 };
const FONT_SIZE: Record<Size, number> = { s: 14, m: 20, l: 28, xl: 40 };
const STROKE_WIDTH: Record<Size, number> = { s: 2.5, m: 4, l: 6, xl: 11 };
const MAGNIFIER_RADIUS = 90;
const PIXEL_BLOCK: Record<Size, number> = { s: 6, m: 10, l: 16, xl: 24 };
// Light enough that one still sees there was text, too strong to read it.
const REDACT_BLUR: Record<Size, number> = { s: 2, m: 3.5, l: 6, xl: 10 };
const DIM_OPACITY: Record<Size, number> = { s: 0.35, m: 0.55, l: 0.75, xl: 0.85 };

export function markerRadius(size: Size, pixelRatio: number): number {
  return MARKER_RADIUS[size] * pixelRatio;
}

export function fontSize(size: Size, pixelRatio: number): number {
  return FONT_SIZE[size] * pixelRatio;
}

export const TEXT_SIZE_RANGE = { min: 8, max: 120 } as const;

/** Font size of a text note in image pixels. */
export function textFontSize(note: TextNote, pixelRatio: number): number {
  return (note.textSize ?? FONT_SIZE[note.size]) * pixelRatio;
}

/** Next font size up or down, in steps that feel even at any size. */
export function stepTextSize(current: number, direction: 1 | -1): number {
  const step = current < 16 ? 1 : current < 40 ? 2 : 4;
  const next = current + direction * step;
  return Math.min(TEXT_SIZE_RANGE.max, Math.max(TEXT_SIZE_RANGE.min, next));
}

export function strokeWidth(size: Size, pixelRatio: number): number {
  return STROKE_WIDTH[size] * pixelRatio;
}

export const LINE_WIDTH_RANGE = { min: 1, max: 40 } as const;

/** Line width of an arrow or frame in image pixels. */
export function lineWidth(a: Arrow | Frame, pixelRatio: number): number {
  return (a.lineWidth ?? STROKE_WIDTH[a.size]) * pixelRatio;
}

/** Next line width up or down: fine steps for thin lines, coarser for thick. */
export function stepLineWidth(current: number, direction: 1 | -1): number {
  const step = current < 10 ? 1 : current < 20 ? 2 : 4;
  const next = Math.round(current) + direction * step;
  return Math.min(LINE_WIDTH_RANGE.max, Math.max(LINE_WIDTH_RANGE.min, next));
}

export function defaultMagnifierRadius(pixelRatio: number): number {
  return MAGNIFIER_RADIUS * pixelRatio;
}

export function pixelBlockSize(size: Size, pixelRatio: number): number {
  return Math.max(2, Math.round(PIXEL_BLOCK[size] * pixelRatio));
}

export function redactBlurRadius(size: Size, pixelRatio: number): number {
  return REDACT_BLUR[size] * pixelRatio;
}

export function dimOpacity(size: Size): number {
  return DIM_OPACITY[size];
}

/** Copies the style properties relevant for `kind`. */
export function styleFor(kind: Kind, style: Partial<Style>): Partial<Style> {
  const result: Partial<Style> = {};
  for (const key of STYLE_KEYS[kind]) {
    if (style[key] !== undefined) (result as Record<string, unknown>)[key] = style[key];
  }
  return result;
}

export function translate(a: Annotation, dx: number, dy: number): Annotation {
  const moved = { ...a, x: a.x + dx, y: a.y + dy };
  if (moved.kind === "arrow") return { ...moved, x2: moved.x2 + dx, y2: moved.y2 + dy };
  if (moved.kind === "marker" && moved.tx !== undefined && moved.ty !== undefined) {
    return { ...moved, tx: moved.tx + dx, ty: moved.ty + dy };
  }
  return moved;
}

/**
 * Brings annotations saved by older versions up to date (arrows used to
 * have `heads` + `headStyle` instead of one head per end; texts had a
 * `boxed` flag instead of a background choice).
 */
export function migrate(saved: unknown[]): Annotation[] {
  return saved.map(migrateOne).map((a) =>
    // Up to 0.1.21, arrows and frames only had S/M/L/XL.
    (a.kind === "arrow" || a.kind === "frame") && a.lineWidth === undefined
      ? { ...a, lineWidth: STROKE_WIDTH[a.size ?? "m"] }
      : a,
  );
}

function migrateOne(item: unknown): Annotation {
  const a = item as Record<string, unknown>;
  if (a.kind === "text") {
    let note = { ...a };
    if ("boxed" in note) {
      const { boxed, ...rest } = note as { boxed: boolean };
      note = { ...rest, textBackground: boxed ? "white" : "none", bold: false, italic: false };
    }
    if (note.textSize === undefined) note.textSize = FONT_SIZE[(note.size as Size) ?? "m"];
    return note as unknown as Annotation;
  }
  if (a.kind === "stamp" && "stamp" in a) {
    // 0.1.9 stored the formatted text; read the moment back from it.
    const { stamp: _, text, ...rest } = a as { stamp: string; text: string };
    const m = /^(\d{2})\.(\d{2})\.(\d{4}), (\d{2}):(\d{2})$/.exec(text);
    const time = m ? new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]).getTime() : Date.now();
    return {
      ...rest,
      stampText: BUILTIN_STAMPS[0].text,
      stampVars: BUILTIN_STAMPS[0].vars,
      stampBackground: "light",
      time,
    } as unknown as Annotation;
  }
  if (a.kind === "stamp" && "stampTemplate" in a) {
    // 0.1.10: "{datum}" placeholders → espanso variables.
    const { stampTemplate, ...rest } = a as { stampTemplate: string };
    const names: Record<string, string> = { "datum-lang": "datum_lang" };
    const vars: Var[] = [];
    const stampText = stampTemplate.replace(/\{([^{}\n]+)\}/g, (match, raw: string) => {
      const name = names[raw.trim().toLowerCase()] ?? raw.trim().toLowerCase();
      const preset = PRESET_VARS.find((p) => p.var.name === name)?.var;
      if (!preset) return match;
      if (!vars.includes(preset)) vars.push(preset);
      return `{{${name}}}`;
    });
    return { ...rest, stampText, stampVars: vars } as unknown as Annotation;
  }
  if (a.kind === "arrow" && "heads" in a) {
    const { heads, headStyle, ...rest } = a as { heads: string; headStyle: HeadStyle };
    const style = headStyle ?? "filled";
    return {
      ...rest,
      startHead: heads === "start" || heads === "both" ? style : "none",
      endHead: heads === "end" || heads === "both" ? style : "none",
    } as Annotation;
  }
  return a as unknown as Annotation;
}

/**
 * Scale for copied and shared images. `maxSize`: 0 = as captured,
 * -1 = screen size (Retina halved), else the longer side at most. Never
 * enlarges.
 */
export function exportScale(maxSize: number, pixelRatio: number, size: { width: number; height: number }): number {
  if (maxSize === -1) return 1 / Math.max(1, pixelRatio);
  if (maxSize > 0) return Math.min(1, maxSize / Math.max(size.width, size.height));
  return 1;
}

/** Rectangle spanned by two corner points. */
export function spanRect(a: { x: number; y: number }, b: { x: number; y: number }) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/**
 * Next marker label: one after the highest existing one of the same kind.
 * Numbers and letters count independently; letters run A–Z, then wrap to A.
 */
export function nextMarkerLabel(annotations: readonly Annotation[], kind: MarkerKind = "number"): string {
  const labels = annotations.filter((a): a is Marker => a.kind === "marker").map((m) => m.label);
  if (kind === "letter") {
    const codes = labels.filter((l) => /^[A-Z]$/.test(l)).map((l) => l.charCodeAt(0) - 65);
    const next = codes.length ? (Math.max(...codes) + 1) % 26 : 0;
    return String.fromCharCode(65 + next);
  }
  const numbers = labels.filter((l) => /^\d+$/.test(l)).map((l) => Number.parseInt(l, 10));
  return String(Math.max(0, ...numbers) + 1);
}

/** Sequence a marker label belongs to. */
export function markerKindOf(label: string): MarkerKind {
  return /^[A-Z]$/.test(label) ? "letter" : "number";
}

/** The same position in the other sequence: 2 ↔ B (letters wrap after Z). */
export function convertMarkerLabel(label: string, kind: MarkerKind): string {
  if (markerKindOf(label) === kind) return label;
  if (kind === "letter") {
    const n = Number.parseInt(label, 10);
    return Number.isFinite(n) && n > 0 ? String.fromCharCode(65 + ((n - 1) % 26)) : label;
  }
  return String(label.charCodeAt(0) - 64);
}

/** Readable text colour on top of `color` (hex #rrggbb). */
export function contrastColor(color: string): string {
  const r = Number.parseInt(color.slice(1, 3), 16);
  const g = Number.parseInt(color.slice(3, 5), 16);
  const b = Number.parseInt(color.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? "#212121" : "#ffffff";
}

let idCounter = 0;
/** Unique within the session, also next to annotations restored from Rust. */
export function newId(): string {
  idCounter += 1;
  return `a${Date.now().toString(36)}${idCounter}`;
}
