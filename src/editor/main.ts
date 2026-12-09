// Editor controller: owns the documents (one per capture), the active tool
// and style, and wires tools, settings panel, film strip and keyboard.

import "../context-menu";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ask, save } from "@tauri-apps/plugin-dialog";
import { storedImageUrl } from "../images";
import { AnnotationCanvas, FONT_FAMILY, TEXT_LINE_HEIGHT, textPadding, type Point } from "./canvas";
import { History } from "./history";
import {
  type OrientOp,
  type Picture,
  compose,
  isIdentity,
  opMatrix,
  orientationOf,
  orientedPicture,
  pictureSize,
  transformAnnotation,
} from "./orientation";
import { askFields } from "../fields-dialog";
import { formatShortcut } from "../shortcut-format";
import {
  type EspansoField,
  type Snippet,
  type Var,
  BUILTIN_STAMPS,
  choiceVars,
  inputFields,
  loadLibrary,
  loadSharedSnippets,
  recordUse,
  refreshClipboard,
  useProfile,
  render as renderSnippet,
  resolveForStamp,
  getSettings,
  showSettings,
  showSnippets,
  snippetLabel,
  statsKey,
} from "../snippet-model";
import {
  type Annotation,
  type FrameShape,
  type Head,
  type Kind,
  type MarkerKind,
  type Rect,
  type RedactMode,
  type Size,
  type StampBackground,
  type StampClock,
  type Style,
  type TextBackground,
  type TextNote,
  COLORS,
  CROP_RATIOS,
  HIGHLIGHT_COLORS,
  TEXT_SIZE_RANGE,
  contrastColor,
  DEFAULT_STYLE,
  MAGNIFIER_COLOR,
  cropOf,
  defaultMagnifierRadius,
  fitRatio,
  stepTextSize,
  stepLineWidth,
  LINE_WIDTH_RANGE,
  textFontSize,
  migrate,
  newId,
  exportScale,
  nextMarkerLabel,
  fitMagnifiers,
  markerKindOf,
  convertMarkerLabel,
  spanRect,
  styleFor,
  translate,
} from "./model";

type Tool = "select" | Exclude<Kind, "orient">;

/** One capture with its annotations and undo history. */
interface Doc {
  id: number;
  /** The capture as taken. */
  original: HTMLImageElement;
  /** The capture as shown: rotated/mirrored per `orientationOf`. */
  image: Picture;
  /** Orientation `image` was made for (JSON of the matrix). */
  imageKey: string;
  history: History<readonly Annotation[]>;
  selectedIds: Set<string>;
  thumb: string;
  /** When the picture was taken (ms since 1970); null if unknown. */
  captureTime: number | null;
}

/** A capture as listed by the Rust store. */
interface CaptureInfo {
  id: number;
  time: number | null;
}

const IS_MAC = navigator.userAgent.includes("Mac");
const STAGE_MARGIN = 24;
const PATH_HEADER = "x-pasta-path";
const SAVE_DELAY_MS = 400;
const THUMB_SIZE = { width: 300, height: 152 };

const TOOL_NAMES: Record<Tool, string> = {
  select: "Auswählen",
  marker: "Nummer",
  text: "Text",
  arrow: "Pfeil",
  frame: "Rahmen",
  spotlight: "Betonen",
  redact: "Unkenntlich",
  magnifier: "Lupe",
  crop: "Zuschneiden",
  highlight: "Textmarker",
  stamp: "Stempel",
};

const TOOL_HINTS: Record<Tool, string> = {
  select: "Element anklicken, um es zu verschieben oder zu ändern. Mit Strg oder ⌘ einzelne Elemente zur Auswahl hinzufügen. Mit Strg+A oder ⌘A alle auswählen.",
  marker: "Klicken setzt die nächste Nummer. Ziehen setzt sie mit Zeigerlinie.",
  text: "Klicken und tippen. Esc übernimmt den Text, Doppelklick bearbeitet ihn.",
  arrow: "Ziehen zeichnet einen Pfeil. Die Endpunkte lassen sich danach einzeln verschieben.",
  frame: "Ziehen zeichnet einen Rahmen zum Einkreisen.",
  spotlight: "Ziehen markiert einen Bereich, der hell bleibt. Der Rest wird abgedunkelt.",
  redact: "Ziehen macht einen Bereich unkenntlich. Schwärzen ist am sichersten.",
  magnifier: "Klicken setzt eine Lupe. An den Ecken ziehen ändert die Größe.",
  highlight: "Ziehen markiert einen Bereich wie mit einem Leuchtstift. Die Schrift darunter bleibt lesbar.",
  stamp: "Klicken setzt einen Stempel. Datum und Uhrzeit sind die von jetzt oder die der Aufnahme. Eigene Vorlagen gibt es in den Einstellungen (⌘,).",
  crop: "Rahmen an den Anfassern anpassen oder verschieben. ↩ übernimmt, Esc bricht ab. Beschriftungen außerhalb bleiben erhalten.",
};

const SIZE_LABELS: Partial<Record<Kind, string>> = {
  spotlight: "Abdunklung (alle Bereiche)",
  redact: "Stärke",
  magnifier: "Ring",
};

/** A stamp on offer; `folder` and `key` are for the statistics. */
type StampChoice = {
  title: string;
  text: string;
  vars: Var[];
  trigger?: string;
  formFields?: Record<string, EspansoField> | null;
  folder: string;
  key: string;
};
const builtinChoices: StampChoice[] = BUILTIN_STAMPS.map((b) => ({ ...b, folder: "Stempel", key: `Stempel/${b.title}` }));
/** What the stamp tool offers: built-in stamps, then snippets by folder. */
let stampGroups: { title: string; choices: readonly StampChoice[] }[] = [{ title: "", choices: builtinChoices }];
let stampChoices: StampChoice[] = [...builtinChoices];

let docs: Doc[] = [];
let captureSync = Promise.resolve();
/** Captures ticked in the film strip for "Serie speichern". */
const picked = new Set<number>();
let doc: Doc | null = null;
let canvas: AnnotationCanvas | null = null;
let tool: Tool = "marker";
let style: Style = { ...DEFAULT_STYLE };
let editing: { draft: TextNote; isNew: boolean; textarea: HTMLTextAreaElement } | null = null;
let saveTimer: number | undefined;
/** Crop tool state: frame being edited and the tool to return to. */
let cropping: { rect: Rect; ratio: number | "original" | null; returnTo: Tool } | null = null;

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const stageArea = $<HTMLElement>("#stage-area");
const stageEl = $<HTMLDivElement>("#stage");

// ---------------------------------------------------------------- state ---

function annotations(): readonly Annotation[] {
  return doc?.history.present ?? [];
}

function selected(): Annotation | undefined {
  const ids = doc?.selectedIds;
  if (ids?.size === 1) return annotations().find((a) => ids.has(a.id));
}

/** The whole image, in image pixels. */
function imageArea(): Rect {
  return { x: 0, y: 0, ...(doc ? pictureSize(doc.image) : { width: 0, height: 0 }) };
}

/** Orientation the current canvas was built for. */
let canvasKey = "";

/** Brings the shown picture and canvas in line with the orientation entry (after rotating, undo, redo). */
function syncOrientation() {
  if (!doc) return;
  const matrix = orientationOf(annotations());
  const key = JSON.stringify(matrix);
  if (doc.imageKey !== key) {
    doc.image = orientedPicture(doc.original, matrix);
    doc.imageKey = key;
  }
  if (canvasKey !== key) createCanvas(doc);
}

function createCanvas(d: Doc) {
  canvas?.destroy();
  canvas = new AnnotationCanvas(stageEl, d.image, window.devicePixelRatio, {
    onBackgroundClick,
    onSelect: select,
    onTranslate,
    onUpdate: update,
    onEditText,
    onDraw,
  });
  canvasKey = d.imageKey;
  canvas.tool = tool;
  updateDraftFactory();
  layout();
}

/** Rotates or mirrors the capture together with everything drawn on it. */
function orient(op: OrientOp) {
  if (!doc || !canvas) return;
  finishEditing();
  if (cropping) applyCrop();
  const c = canvas;
  const { width, height } = pictureSize(doc.image);
  const step = opMatrix(op, width, height);
  const matrix = compose(step, orientationOf(annotations()));
  const moved = annotations()
    .filter((a) => a.kind !== "orient")
    .map((a) => transformAnnotation(a, step, c.boundsOf(a.id)));
  const next: Annotation[] = isIdentity(matrix)
    ? moved
    : [...moved, { kind: "orient", id: newId(), x: 0, y: 0, color: "#000000", size: "m", matrix }];
  // The new size must be known before committing (magnifiers are kept inside).
  doc.image = orientedPicture(doc.original, matrix);
  doc.imageKey = JSON.stringify(matrix);
  commit(next);
}

function commit(next: readonly Annotation[]) {
  if (!doc) return;
  doc.history.push(fitMagnifiers(next, imageArea()));
  refresh();
  scheduleSave();
}

function update(id: string, change: Partial<Annotation> | Partial<Style>) {
  const current = annotations().find((a) => a.id === id) as Record<string, unknown> | undefined;
  const changed = Object.entries(change).some(([k, v]) => current?.[k] !== v);
  if (!changed) {
    refresh();
    return;
  }
  commit(annotations().map((a) => (a.id === id ? ({ ...a, ...change } as Annotation) : a)));
}

function refresh() {
  syncOrientation();
  if (doc) {
    const ids = new Set(annotations().map((a) => a.id));
    for (const id of doc.selectedIds) if (!ids.has(id)) doc.selectedIds.delete(id);
  }
  canvas?.render(annotations(), doc?.selectedIds, editing?.isNew ? undefined : editing?.draft.id);
  updatePanels();
}

function select(id: string | null, toggle = false) {
  if (!doc) return;
  if (toggle && id) {
    if (!doc.selectedIds.delete(id)) doc.selectedIds.add(id);
  } else {
    doc.selectedIds = new Set(id ? [id] : []);
  }
  refreshSelection();
}

function refreshSelection() {
  lastNudge = null;
  const a = selected();
  if (a) style = { ...style, ...styleFor(a.kind, a as Partial<Style>) };
  if (a?.kind === "marker") style = { ...style, markerKind: markerKindOf(a.label) };
  updateDraftFactory();
  refresh();
}

function setTool(next: Tool) {
  finishEditing();
  if (tool === "crop" && next !== "crop") endCrop();
  const previous = tool;
  // The panel shows the selection's settings; a different tool should show
  // its own, so the selection ends (except for "select" or the same kind).
  const sel = selected();
  if (doc && next !== "select" && sel?.kind !== next) doc.selectedIds.clear();
  tool = next;
  stageEl.className = `tool-${tool}`;
  if (canvas) canvas.tool = tool;
  updateDraftFactory();
  if (next === "crop" && previous !== "crop") startCrop(previous);
  refresh();
}

// ------------------------------------------------------------- cropping ---

function startCrop(returnTo: Tool) {
  if (!canvas || !doc) return;
  doc.selectedIds.clear();
  const existing = cropOf(annotations());
  const full = imageArea();
  const initial = existing ? { x: existing.x, y: existing.y, width: existing.width, height: existing.height } : full;
  cropping = { rect: initial, ratio: null, returnTo: returnTo === "crop" ? "select" : returnTo };
  canvas.startCrop(initial, (r) => {
    if (!cropping) return;
    cropping.rect = r;
    placeCropBar();
  });
  $("#crop-bar").hidden = false;
  updateCropBar();
  placeCropBar();
}

function endCrop() {
  cropping = null;
  canvas?.endCrop();
  $("#crop-bar").hidden = true;
}

function setCropRatio(ratio: number | "original" | null) {
  if (!cropping || !canvas || !doc) return;
  cropping.ratio = ratio;
  const full = imageArea();
  const value = ratio === "original" ? full.width / full.height : ratio;
  canvas.setCrop(value ? fitRatio(cropping.rect, value, full) : cropping.rect, value);
  updateCropBar();
}

function resetCrop() {
  if (!cropping || !canvas || !doc) return;
  cropping.ratio = null;
  canvas.setCrop(imageArea(), null);
  updateCropBar();
}

function applyCrop() {
  if (!cropping || !doc) return;
  const r = cropping.rect;
  const full = imageArea();
  const whole = r.x <= 0 && r.y <= 0 && r.width >= full.width && r.height >= full.height;
  const rest = annotations().filter((a) => a.kind !== "crop");
  endCrop();
  commit(whole ? rest : [...rest, { kind: "crop", id: newId(), ...r, color: "#000000", size: "m" }]);
  // Afterwards the user looks at the result; returning to the tool used
  // before (e.g. Unkenntlich) felt like a jump. Cancelling still returns.
  setTool("select");
}

function cancelCrop() {
  if (!cropping) return;
  setTool(cropping.returnTo);
}

function updateCropBar() {
  document.querySelectorAll<HTMLElement>("[data-crop-ratio]").forEach((el) => {
    const value = el.dataset.cropRatio!;
    const current = cropping?.ratio;
    const on = value === "free" ? current === null : value === "original" ? current === "original" : Number(value) === current;
    el.setAttribute("aria-checked", String(on));
  });
}

/** Floating bar below the crop frame (above it if there is no room). */
function placeCropBar() {
  const bar = $<HTMLDivElement>("#crop-bar");
  const frame = canvas?.cropFrameOnScreen();
  if (!frame || !cropping) return;
  $("#crop-size").textContent = `${cropping.rect.width} × ${cropping.rect.height} px`;
  const stageRect = stageEl.getBoundingClientRect();
  const area = stageArea.getBoundingClientRect();
  // Far enough from the frame that its anchors stay free to grab.
  const gap = 24;
  const frameTop = stageRect.top + frame.y;
  const frameBottom = frameTop + frame.height;
  let top = frameBottom + gap;
  if (top + bar.offsetHeight > area.bottom - 4) {
    // No room below: above the frame, else inside it, clear of the bottom anchors.
    top = frameTop - gap - bar.offsetHeight;
    if (top < area.top + 4) top = frameBottom - gap - bar.offsetHeight;
  }
  let left = stageRect.left + frame.x + frame.width / 2 - bar.offsetWidth / 2;
  left = Math.min(Math.max(area.left + 4, left), area.right - bar.offsetWidth - 4);
  bar.style.top = `${top - area.top}px`;
  bar.style.left = `${left - area.left}px`;
}

/** Applies a style change to the defaults and to the selected annotation. */
function setStyle(change: Partial<Style>) {
  style = { ...style, ...change };
  updateDraftFactory();

  // While typing, the change applies to the text being edited.
  if (editing) {
    editing.draft = { ...editing.draft, ...styleFor("text", change) } as TextNote;
    styleTextarea();
    editing.textarea.focus();
    updatePanels();
    return;
  }

  // The dimming around spotlights is shared, so its strength applies to all.
  if (change.size && contextKind() === "spotlight" && annotations().some((x) => x.kind === "spotlight")) {
    const size = change.size;
    const next = annotations().map((x) => (x.kind === "spotlight" ? { ...x, size } : x));
    if (next.some((x, i) => x !== annotations()[i] && x.size !== annotations()[i].size)) commit(next);
    else updatePanels();
    return;
  }

  const a = selected();
  // The sequence of a selected marker: 2 becomes B and back.
  if (change.markerKind && a?.kind === "marker") {
    update(a.id, { label: convertMarkerLabel(a.label, change.markerKind) });
    return;
  }
  // A selected stamp switches to the moment of the new clock.
  if (change.stampClock && a?.kind === "stamp") {
    update(a.id, stampMoment(change.stampClock));
    return;
  }
  const relevant = a ? styleFor(a.kind, change) : {};
  if (a && Object.keys(relevant).length > 0) {
    update(a.id, relevant);
  } else {
    updatePanels();
  }
}

/** What dragging on the background creates with the current tool. */
function updateDraftFactory() {
  if (!canvas) return;
  const { color, size } = style;
  switch (tool) {
    case "arrow":
      canvas.draftFactory = (s, e) => ({
        kind: "arrow",
        id: newId(),
        x: s.x,
        y: s.y,
        x2: e.x,
        y2: e.y,
        color,
        size,
        startHead: style.startHead,
        endHead: style.endHead,
        lineWidth: style.lineWidth,
      });
      break;
    case "frame":
      canvas.draftFactory = (s, e) => ({ kind: "frame", id: newId(), ...spanRect(s, e), color, size, shape: style.shape, lineWidth: style.lineWidth });
      break;
    case "redact":
      canvas.draftFactory = (s, e) => ({
        kind: "redact",
        id: newId(),
        ...spanRect(s, e),
        color,
        size,
        redactMode: style.redactMode,
      });
      break;
    case "highlight":
      canvas.draftFactory = (s, e) => ({
        kind: "highlight",
        id: newId(),
        ...spanRect(s, e),
        color,
        size,
        highlightColor: style.highlightColor,
      });
      break;
    case "spotlight":
      // One dimming for the whole image: a new area takes the existing strength.
      canvas.draftFactory = (s, e) => ({
        kind: "spotlight",
        id: newId(),
        ...spanRect(s, e),
        color,
        size: annotations().find((a) => a.kind === "spotlight")?.size ?? size,
        shape: style.shape,
      });
      break;
    case "marker":
      // Click: plain marker (onBackgroundClick). Drag: marker with pointer.
      canvas.draftFactory = (s, e) => ({
        kind: "marker",
        id: newId(),
        x: s.x,
        y: s.y,
        tx: e.x,
        ty: e.y,
        color,
        size,
        label: nextMarkerLabel(annotations(), style.markerKind),
      });
      break;
    default:
      canvas.draftFactory = null;
  }
}

/** Kind whose options the panel shows: the selection, else the tool. */
function contextKind(): Kind | "none" {
  if ((doc?.selectedIds.size ?? 0) > 1) return "none";
  return selected()?.kind ?? (tool === "select" ? "none" : tool);
}

function deleteSelected() {
  const ids = doc?.selectedIds;
  if (ids?.size) commit(annotations().filter((a) => !ids.has(a.id)));
}

function undo() {
  if (!doc) return;
  finishEditing();
  lastNudge = null;
  doc.history.undo();
  refresh();
  scheduleSave();
}

function redo() {
  if (!doc) return;
  finishEditing();
  lastNudge = null;
  doc.history.redo();
  refresh();
  scheduleSave();
}

// ------------------------------------------------------------ documents ---

async function loadDoc({ id, time }: CaptureInfo): Promise<Doc> {
  const image = new Image();
  image.crossOrigin = "anonymous"; // keeps the canvas exportable
  image.src = storedImageUrl(`capture-${id}.png`);
  await image.decode();

  let saved: Annotation[] = [];
  const json = await invoke<string | null>("load_annotations", { id });
  if (json) {
    try {
      saved = migrate(JSON.parse(json));
    } catch {
      saved = [];
    }
  }
  const matrix = orientationOf(saved);
  return {
    id,
    original: image,
    image: orientedPicture(image, matrix),
    imageKey: JSON.stringify(matrix),
    history: new History<readonly Annotation[]>(saved),
    selectedIds: new Set(),
    thumb: image.src,
    captureTime: time,
  };
}

function switchTo(next: Doc | null) {
  finishEditing();
  if (tool === "crop") {
    endCrop();
    tool = "select";
  }
  flushSave();
  canvas?.destroy();
  canvas = null;
  canvasKey = "";
  doc = next;

  $("#empty").hidden = !!next;
  stageEl.hidden = !next;
  if (next) createCanvas(next);
  refresh();
  // createCanvas() set it (TypeScript still assumes null from above).
  const created = canvas as AnnotationCanvas | null;
  if (created && next && next.history.present.length > 0) {
    next.thumb = created.thumbnail(THUMB_SIZE.width, THUMB_SIZE.height);
  }
  renderStrip();
}

async function removeDoc(id: number) {
  await invoke("remove_capture", { id });
  await syncCaptures(false);
}

/** Reuse the loaded documents (including undo history) still in the Rust store. */
function syncCaptures(selectNewest: boolean) {
  // Loading an image can outlast the next capture or removal.
  captureSync = captureSync.then(async () => {
    const captures = await invoke<CaptureInfo[]>("list_captures");
    const nextDocs: Doc[] = [];
    for (const capture of captures) {
      try {
        nextDocs.push(docs.find((d) => d.id === capture.id) ?? await loadDoc(capture));
      } catch (e) {
        toast(`Aufnahme konnte nicht geladen werden: ${e}`, true);
      }
    }

    const previousIndex = doc ? docs.indexOf(doc) : 0;
    docs = nextDocs;
    for (const id of picked) if (!docs.some((d) => d.id === id)) picked.delete(id);
    const index = selectNewest ? docs.length - 1 : Math.min(previousIndex, docs.length - 1);
    const next = !selectNewest && doc && docs.includes(doc) ? doc : docs[index] ?? null;
    if (!next || next !== doc) {
      switchTo(next);
    } else {
      updatePanels();
      renderStrip();
    }
  }).catch((e) => toast(`Aufnahmen konnten nicht geladen werden: ${e}`, true));
  return captureSync;
}

/** Persists annotations and refreshes the thumbnail, debounced. */
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushSave, SAVE_DELAY_MS);
}

function flushSave() {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!doc || !canvas) return;
  void invoke("save_annotations", { id: doc.id, json: JSON.stringify(doc.history.present) });
  doc.thumb = canvas.thumbnail(THUMB_SIZE.width, THUMB_SIZE.height);
  const img = document.querySelector<HTMLImageElement>(`.thumb[data-id="${doc.id}"] img`);
  if (img) img.src = doc.thumb;
}

function renderStrip() {
  const thumbs = $<HTMLDivElement>("#thumbs");
  thumbs.innerHTML = "";
  docs.forEach((d, i) => {
    const item = document.createElement("div");
    item.className = "thumb";
    item.dataset.id = String(d.id);
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(d === doc));
    item.setAttribute("aria-label", `Aufnahme ${i + 1}`);
    item.innerHTML =
      `<img alt="" draggable="false" src="${d.thumb}">` +
      `<input type="checkbox" class="pick" title="Für „Serie speichern“ auswählen" aria-label="Aufnahme ${i + 1} für die Serie auswählen">` +
      `<span class="series-number" aria-hidden="true" hidden></span>` +
      `<button class="remove" aria-label="Aufnahme entfernen">×</button>`;
    const pick = item.querySelector<HTMLInputElement>(".pick")!;
    pick.addEventListener("click", (e) => e.stopPropagation());
    pick.addEventListener("change", () => {
      if (pick.checked) picked.add(d.id);
      else picked.delete(d.id);
      updateSeriesSelection();
    });
    item.querySelector(".remove")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void removeDoc(d.id);
    });
    setupThumbDrag(thumbs, item);
    thumbs.append(item);
  });
  updateSeriesSelection();
  thumbs.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
}

/** Pointer distance (CSS pixels) before a press on a thumbnail becomes a drag. */
const STRIP_DRAG_THRESHOLD = 5;

/**
 * Drag a thumbnail sideways to change the order of the film strip. The
 * thumbnail follows the pointer; the others make room as it passes their
 * middle. Pointer events are captured on the (stable) strip, and the press
 * doesn't start WebKit's native image drag or a selection.
 */
function setupThumbDrag(thumbs: HTMLDivElement, item: HTMLDivElement) {
  item.addEventListener("pointerdown", (down) => {
    if (down.button !== 0 || (down.target as HTMLElement).closest(".pick, .remove")) return;
    down.preventDefault();
    const startX = down.clientX;
    const grab = startX - item.getBoundingClientRect().left;
    let shift = 0;
    let dragging = false;
    thumbs.setPointerCapture(down.pointerId);

    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (!dragging) {
        if (Math.abs(e.clientX - startX) < STRIP_DRAG_THRESHOLD) return;
        dragging = true;
        item.classList.add("dragging");
      }
      // Scroll along near the edges of a long strip.
      const box = thumbs.getBoundingClientRect();
      if (e.clientX < box.left + 30) thumbs.scrollLeft -= 12;
      else if (e.clientX > box.right - 30) thumbs.scrollLeft += 12;
      // Insert before the first other thumbnail whose middle is right of the pointer.
      const others = [...thumbs.querySelectorAll<HTMLElement>(".thumb")].filter((t) => t !== item);
      const before = others.find((t) => {
        const r = t.getBoundingClientRect();
        return e.clientX < r.left + r.width / 2;
      });
      if (before) {
        if (item.nextElementSibling !== before) {
          thumbs.insertBefore(item, before);
          updateSeriesSelection();
        }
      } else if (thumbs.lastElementChild !== item) {
        thumbs.append(item);
        updateSeriesSelection();
      }
      // Follow the pointer from wherever the item sits in the layout now.
      const laidOut = item.getBoundingClientRect().left - shift;
      shift = e.clientX - grab - laidOut;
      item.style.transform = `translateX(${shift}px)`;
    };

    const end = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      thumbs.removeEventListener("pointermove", move);
      thumbs.removeEventListener("pointerup", end);
      thumbs.removeEventListener("pointercancel", end);
      thumbs.removeEventListener("lostpointercapture", end);
      if (thumbs.hasPointerCapture(e.pointerId)) thumbs.releasePointerCapture(e.pointerId);
      if (!dragging) {
        // A plain press: select it (the captured pointer sends no click to the item).
        if (e.type === "pointerup" && docOf(item) !== doc) switchTo(docOf(item));
        return;
      }
      item.classList.remove("dragging");
      item.style.transform = "";
      const order = [...thumbs.querySelectorAll<HTMLElement>(".thumb")].map((t) => Number(t.dataset.id));
      if (order.every((id, i) => docs[i]?.id === id)) return;
      docs = order.map((id) => docs.find((doc) => doc.id === id)!).filter(Boolean);
      // Queued with syncing, so a concurrent capture sees the new order.
      captureSync = captureSync
        .then(() => invoke<void>("reorder_captures", { ids: order }))
        .catch((err) => toast(`Reihenfolge konnte nicht gespeichert werden: ${err}`, true));
      renderStrip();
      updatePanels();
    };

    thumbs.addEventListener("pointermove", move);
    thumbs.addEventListener("pointerup", end);
    thumbs.addEventListener("pointercancel", end);
    thumbs.addEventListener("lostpointercapture", end);
  });
}

/** Document of a thumbnail element. */
function docOf(item: HTMLElement): Doc | null {
  return docs.find((x) => x.id === Number(item.dataset.id)) ?? null;
}

function updateSeriesSelection() {
  const button = $<HTMLButtonElement>("#save-series");
  const thumbs = $<HTMLDivElement>("#thumbs");
  const thumbnails = [...thumbs.querySelectorAll<HTMLElement>(".thumb")];
  const count = thumbnails.filter((item) => picked.has(Number(item.dataset.id))).length;
  thumbs.classList.toggle("picking", count > 0);
  let index = 0;
  for (const item of thumbnails) {
    const number = item.querySelector<HTMLElement>(".series-number")!;
    const checkbox = item.querySelector<HTMLInputElement>(".pick")!;
    const selected = picked.has(Number(item.dataset.id));
    checkbox.checked = selected;
    number.hidden = !selected;
    number.textContent = selected ? seriesNumber(++index, count) : "";
    if (selected) checkbox.setAttribute("aria-description", `Exportnummer ${number.textContent}`);
    else checkbox.removeAttribute("aria-description");
  }
  button.disabled = count === 0;
  $<HTMLButtonElement>("#clear-series").disabled = count === 0;
  button.textContent = count > 0 ? `Serie speichern (${count}) …` : "Serie speichern …";
}

// --------------------------------------------------------------- canvas ---

function onBackgroundClick(p: Point) {
  const { color, size } = style;
  if (tool === "marker") {
    commit([
      ...annotations(),
      { kind: "marker", id: newId(), x: p.x, y: p.y, color, size, label: nextMarkerLabel(annotations(), style.markerKind) },
    ]);
  } else if (tool === "text") {
    if (doc?.selectedIds.size) select(null);
    startEditing(
      {
        kind: "text",
        id: newId(),
        x: p.x,
        y: p.y,
        color,
        size,
        textBackground: style.textBackground,
        textSize: style.textSize,
        bold: style.bold,
        italic: style.italic,
        text: "",
      },
      true,
    );
  } else if (tool === "stamp") {
    void placeStamp(p);
  } else if (tool === "magnifier" && doc && canvas) {
    const id = newId();
    doc.selectedIds = new Set([id]);
    commit([
      ...annotations(),
      {
        kind: "magnifier",
        id,
        x: p.x,
        y: p.y,
        color: MAGNIFIER_COLOR,
        size,
        radius: defaultMagnifierRadius(canvas.pixelRatio),
        zoom: style.zoom,
        blurOutside: style.blurOutside,
      },
    ]);
  } else if (tool === "select") {
    select(null);
  }
  // Other tools create by dragging (onDraw).
}

function onDraw(annotation: Annotation) {
  // Markers are placed in series; keep them unselected like plain clicks.
  if (annotation.kind !== "marker" && doc) doc.selectedIds = new Set([annotation.id]);
  commit([...annotations(), annotation]);
}

const ARROW_STEPS: Record<string, [number, number]> = {
  arrowleft: [-1, 0],
  arrowright: [1, 0],
  arrowup: [0, -1],
  arrowdown: [0, 1],
};
/** Arrow-key nudges in quick succession share one undo step. */
let lastNudge: { snapshot: readonly Annotation[]; time: number } | null = null;

/** Moves the selection by one point (Shift: ten) with the arrow keys. */
function nudgeSelected(key: string, far: boolean): boolean {
  const ids = doc?.selectedIds;
  const step = ARROW_STEPS[key];
  if (!doc || !canvas || !ids?.size || !step) return false;
  const distance = (far ? 10 : 1) * canvas.pixelRatio;
  const next = fitMagnifiers(
    annotations().map((x) => (ids.has(x.id) ? translate(x, step[0] * distance, step[1] * distance) : x)),
    imageArea(),
  );
  const now = Date.now();
  if (lastNudge?.snapshot === doc.history.present && now - lastNudge.time < 1000 && doc.history.canUndo) doc.history.amend(next);
  else doc.history.push(next);
  lastNudge = { snapshot: next, time: now };
  refresh();
  scheduleSave();
  return true;
}

function onTranslate(ids: ReadonlySet<string>, dx: number, dy: number) {
  if (dx === 0 && dy === 0) return;
  commit(annotations().map((a) => (ids.has(a.id) ? translate(a, dx, dy) : a)));
}

function onEditText(id: string) {
  const a = annotations().find((x) => x.id === id);
  if (a?.kind === "text") {
    select(id);
    startEditing({ ...a }, false);
  }
}

function layout() {
  canvas?.fit(stageArea.clientWidth - 2 * STAGE_MARGIN, stageArea.clientHeight - 2 * STAGE_MARGIN);
}

// ----------------------------------------------------------------- zoom ---

/**
 * Zooms the view, keeping the image point under (clientX, clientY) in
 * place; without a point, around the middle of the visible area.
 */
function zoomTo(zoom: number, clientX?: number, clientY?: number) {
  if (!canvas || cropping) return;
  const area = stageArea.getBoundingClientRect();
  const x = clientX ?? area.left + area.width / 2;
  const y = clientY ?? area.top + area.height / 2;
  const before = stageEl.getBoundingClientRect();
  // Image point under the pointer, in stage pixels at the old scale.
  const fx = (x - before.left) / before.width;
  const fy = (y - before.top) / before.height;
  canvas.setZoom(zoom);
  refresh(); // hit areas and handles depend on the scale
  const after = stageEl.getBoundingClientRect();
  stageArea.scrollLeft += after.left + fx * after.width - x;
  stageArea.scrollTop += after.top + fy * after.height - y;
  styleTextarea();
}

const ZOOM_STEP = 1.25;

function setupZoom() {
  // ⌘/Ctrl + wheel and trackpad pinch (arrives as wheel with ctrlKey).
  stageArea.addEventListener(
    "wheel",
    (e) => {
      if (!canvas || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomTo(canvas.zoom * Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY);
    },
    { passive: false },
  );
  // The text field is placed in window coordinates.
  stageArea.addEventListener("scroll", styleTextarea);
  $("#zoom-fit").addEventListener("click", () => zoomTo(1));
  $("#zoom-in").addEventListener("click", () => canvas && zoomTo(canvas.zoom * ZOOM_STEP));
  $("#zoom-out").addEventListener("click", () => canvas && zoomTo(canvas.zoom / ZOOM_STEP));
}

// --------------------------------------------------------- text editing ---

function startEditing(draft: TextNote, isNew: boolean) {
  if (!canvas) return;
  if (editing) finishEditing();

  const textarea = document.createElement("textarea");
  textarea.className = "text-editor";
  textarea.value = draft.text;
  textarea.spellcheck = true;
  editing = { draft, isNew, textarea };
  styleTextarea();

  const autosize = () => autosizeTextarea(textarea);
  textarea.addEventListener("input", autosize);
  textarea.addEventListener("blur", () => finishEditing());
  textarea.addEventListener("keydown", (e) => {
    e.stopPropagation();
    // ⌘+ / ⌘− (Ctrl on Windows): font size while typing.
    if ((IS_MAC ? e.metaKey : e.ctrlKey) && ["+", "=", "-"].includes(e.key)) {
      e.preventDefault();
      setStyle({ textSize: stepTextSize(style.textSize, e.key === "-" ? -1 : 1) });
      return;
    }
    if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      finishEditing();
    }
  });

  document.body.append(textarea);
  refresh();
  autosize();
  textarea.focus();
  textarea.select();
}

/** Places and styles the text field like the text it will become. */
function styleTextarea() {
  if (!editing || !canvas) return;
  const { draft, textarea } = editing;
  const scale = canvas.viewScale;
  const origin = canvas.viewOrigin;
  const stageRect = stageEl.getBoundingClientRect();
  const fs = textFontSize(draft, canvas.pixelRatio) * scale;
  const pad = textPadding(draft, canvas.pixelRatio) * scale;
  Object.assign(textarea.style, {
    left: `${stageRect.left + (draft.x - origin.x) * scale - 1}px`,
    top: `${stageRect.top + (draft.y - origin.y) * scale - 1}px`,
    font: `${draft.italic ? "italic " : ""}${draft.bold ? "bold " : ""}${fs}px ${FONT_FAMILY}`,
    lineHeight: String(TEXT_LINE_HEIGHT),
    padding: `${pad}px`,
    color: draft.textBackground === "color" ? contrastColor(draft.color) : draft.color,
    background:
      draft.textBackground === "white" ? "#ffffff" : draft.textBackground === "color" ? draft.color : "",
    // Approximates the white outline of the "halo" background.
    textShadow: draft.textBackground === "halo" ? "0 0 2px #fff, 0 0 3px #fff, 0 0 4px #fff" : "",
  });
  autosizeTextarea(textarea);
}

function autosizeTextarea(textarea: HTMLTextAreaElement) {
  textarea.style.width = "0";
  textarea.style.height = "0";
  textarea.style.width = `${textarea.scrollWidth}px`;
  textarea.style.height = `${textarea.scrollHeight}px`;
}

function finishEditing() {
  if (!editing) return;
  const { draft, isNew, textarea } = editing;
  editing = null;
  textarea.remove();

  const text = textarea.value.replace(/\s+$/, "");
  if (isNew) {
    if (text && doc) {
      doc.selectedIds = new Set([draft.id]);
      commit([...annotations(), { ...draft, text }]);
    } else {
      refresh();
    }
  } else if (!text) {
    commit(annotations().filter((a) => a.id !== draft.id));
  } else {
    // Style may have been changed while typing; `update` skips no-ops.
    const { color, textSize, textBackground, bold, italic } = draft;
    update(draft.id, { text, color, textSize, textBackground, bold, italic });
  }
}

// --------------------------------------------------------------- output ---

/** The result as PNG; `forMail` applies the size setting (copying, sharing). */
async function renderPng(forMail = false): Promise<Uint8Array> {
  // An open crop frame is what the user sees as the result; take it over.
  if (cropping) applyCrop();
  if (!canvas) throw new Error("Keine Aufnahme geöffnet");
  const scale = forMail ? outputScale((await getSettings().catch(() => null))?.copyMaxSize ?? 0) : 1;
  const blob = await canvas.exportPng(scale);
  return new Uint8Array(await blob.arrayBuffer());
}

/** Scale for the size setting of the open capture (see `exportScale`). */
function outputScale(maxSize: number): number {
  return canvas ? exportScale(maxSize, canvas.pixelRatio, canvas.outputSize) : 1;
}

function defaultFileName(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `Pasta ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}.png`;
}

async function copyToClipboard() {
  finishEditing();
  try {
    await invoke("copy_png", await renderPng(true));
    toast("In die Zwischenablage kopiert");
  } catch (e) {
    toast(`Kopieren fehlgeschlagen: ${e}`, true);
  }
}

async function saveTo(path: string) {
  finishEditing();
  try {
    const written = await invoke<string>("save_png", await renderPng(), {
      headers: { [PATH_HEADER]: encodeURIComponent(path) },
    });
    toast(`Gespeichert: ${written}`);
  } catch (e) {
    toast(`Speichern fehlgeschlagen: ${e}`, true);
  }
}

async function saveAs() {
  finishEditing();
  if (!doc) return;
  const path = await save({
    defaultPath: defaultFileName(),
    filters: [{ name: "PNG-Bild", extensions: ["png"] }],
  });
  if (path) await saveTo(path);
}

/**
 * Saves the ticked captures in strip order as "Name-001.png", "Name-002.png" …
 * The name comes from a save dialog; existing files are only overwritten
 * after asking.
 */
async function saveSeries() {
  finishEditing();
  const series = docs.filter((d) => picked.has(d.id));
  if (series.length === 0) return;
  const chosen = await save({
    title: "Serie speichern",
    defaultPath: defaultFileName(),
    filters: [{ name: "PNG-Bild", extensions: ["png"] }],
  });
  if (!chosen) return;
  const paths = seriesPaths(chosen, series.length);
  try {
    const existing = await invoke<string[]>("existing_files", { paths });
    if (existing.length > 0) {
      const names = existing.map(fileName);
      const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} und ${names.length - 3} weitere` : names.join(", ");
      const overwrite = await ask(
        `${existing.length === 1 ? "Diese Datei gibt es schon" : "Diese Dateien gibt es schon"}: ${list}.\n\nÜberschreiben?`,
        { title: "Serie speichern", kind: "warning", okLabel: "Überschreiben", cancelLabel: "Abbrechen" },
      );
      if (!overwrite) return;
    }
    for (const [i, d] of series.entries()) {
      await invoke("save_png", await renderDocPng(d), {
        headers: { [PATH_HEADER]: encodeURIComponent(paths[i]) },
      });
    }
    const first = fileName(paths[0]);
    toast(series.length === 1 ? `Gespeichert: ${paths[0]}` : `${series.length} Bilder gespeichert: ${first} … ${fileName(paths.at(-1)!)}`);
  } catch (e) {
    toast(`Speichern der Serie fehlgeschlagen: ${e}`, true);
  }
}

/** "…/Name.png" → "…/Name-001.png", "…/Name-002.png" … (at least 3 digits). */
function seriesPaths(chosen: string, count: number): string[] {
  const base = chosen.replace(/\.png$/i, "");
  return Array.from({ length: count }, (_, i) => `${base}-${seriesNumber(i + 1, count)}.png`);
}

function seriesNumber(position: number, count: number): string {
  return String(position).padStart(Math.max(3, String(count).length), "0");
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** PNG of any capture: the open one as shown, others rendered off-screen. */
async function renderDocPng(d: Doc): Promise<Uint8Array> {
  if (d === doc) return renderPng();
  const host = document.createElement("div");
  host.style.cssText = "position: fixed; left: -100000px; top: 0; visibility: hidden;";
  document.body.append(host);
  const annotations = d.history.present;
  const off = new AnnotationCanvas(host, orientedPicture(d.original, orientationOf(annotations)), window.devicePixelRatio, {
    onBackgroundClick() {},
    onSelect() {},
    onTranslate() {},
    onUpdate() {},
    onEditText() {},
    onDraw() {},
  });
  try {
    off.fit(400, 300);
    off.render(annotations);
    return new Uint8Array(await (await off.exportPng()).arrayBuffer());
  } finally {
    off.destroy();
    host.remove();
  }
}

/** Opens the system share sheet (Mail, messengers, AirDrop …) for the image. */
async function shareImage() {
  finishEditing();
  if (!doc) return;
  try {
    const png = await renderPng(true);
    const r = $<HTMLButtonElement>("#share").getBoundingClientRect();
    await invoke("share_png", png, {
      headers: {
        [PATH_HEADER]: encodeURIComponent(defaultFileName()),
        "x-pasta-anchor": [r.left, r.top, r.width, r.height].join(","),
      },
    });
  } catch (e) {
    toast(`Teilen fehlgeschlagen: ${e}`, true);
  }
}

let printUrl: string | undefined;

/** Prints only the annotated image (the page's print styles hide the rest). */
async function printImage() {
  finishEditing();
  if (!doc) return;
  try {
    if (cropping) applyCrop();
    if (!canvas) return;
    const blob = await canvas.exportPng();
    const img = $<HTMLImageElement>("#print-image");
    if (printUrl) URL.revokeObjectURL(printUrl);
    printUrl = URL.createObjectURL(blob);
    img.src = printUrl;
    await img.decode();
    // Native print dialog; window.print() does nothing in WKWebView.
    await invoke("print_editor");
  } catch (e) {
    toast(`Drucken fehlgeschlagen: ${e}`, true);
  }
}

let toastTimer: number | undefined;
function toast(message: string, error = false) {
  const el = $<HTMLDivElement>("#toast");
  el.textContent = message;
  el.classList.toggle("error", error);
  el.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("visible"), error ? 5000 : 2500);
}

// --------------------------------------------------------------- panels ---

function buildPanels() {
  const colors = $<HTMLDivElement>("#colors");
  for (const c of COLORS) {
    const button = document.createElement("button");
    button.className = "swatch";
    button.dataset.color = c.value;
    button.title = c.name;
    button.setAttribute("aria-label", c.name);
    button.innerHTML = `<span style="background:${c.value}"></span>`;
    colors.append(button);
  }

  const highlightColors = $<HTMLDivElement>("#highlight-colors");
  for (const c of HIGHLIGHT_COLORS) {
    const button = document.createElement("button");
    button.className = "swatch";
    button.dataset.highlightColor = c.value;
    button.title = c.name;
    button.setAttribute("aria-label", c.name);
    button.innerHTML = `<span style="background:${c.value}"></span>`;
    highlightColors.append(button);
  }

  const on = (selector: string, handler: (el: HTMLElement) => void) =>
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => el.addEventListener("click", () => handler(el)));

  on("[data-tool]", (el) => setTool(el.dataset.tool as Tool));
  on("[data-color]", (el) => setStyle({ color: el.dataset.color }));
  on("[data-highlight-color]", (el) => setStyle({ highlightColor: el.dataset.highlightColor }));
  on("[data-size]", (el) => setStyle({ size: el.dataset.size as Size }));
  on("[data-start-head]", (el) => setStyle({ startHead: el.dataset.startHead as Head }));
  on("[data-end-head]", (el) => setStyle({ endHead: el.dataset.endHead as Head }));
  on("[data-shape]", (el) => setStyle({ shape: el.dataset.shape as FrameShape }));
  on("[data-marker-kind]", (el) => setStyle({ markerKind: el.dataset.markerKind as MarkerKind }));
  on("[data-redact-mode]", (el) => setStyle({ redactMode: el.dataset.redactMode as RedactMode }));
  on("[data-zoom]", (el) => setStyle({ zoom: Number(el.dataset.zoom) }));
  $("#stamp-templates").addEventListener("click", (e) => {
    const button = (e.target as HTMLElement).closest<HTMLElement>("[data-stamp-choice]");
    const choice = button && stampChoices[Number(button.dataset.stampChoice)];
    if (choice) void chooseStamp(choice);
  });
  $("#edit-templates").addEventListener("click", () => void showSnippets());
  on("[data-stamp-background]", (el) => setStyle({ stampBackground: el.dataset.stampBackground as StampBackground }));
  on("[data-stamp-clock]", (el) => setStyle({ stampClock: el.dataset.stampClock as StampClock }));
  on("[data-text-background]", (el) => setStyle({ textBackground: el.dataset.textBackground as TextBackground }));
  $("#bold").addEventListener("click", () => setStyle({ bold: !style.bold }));
  $("#text-smaller").addEventListener("click", () => setStyle({ textSize: stepTextSize(style.textSize, -1) }));
  $("#text-larger").addEventListener("click", () => setStyle({ textSize: stepTextSize(style.textSize, 1) }));
  $<HTMLInputElement>("#text-size").addEventListener("change", (e) => {
    const value = Math.round(Number((e.target as HTMLInputElement).value));
    if (Number.isFinite(value)) setStyle({ textSize: Math.min(TEXT_SIZE_RANGE.max, Math.max(TEXT_SIZE_RANGE.min, value)) });
  });
  $("#line-thinner").addEventListener("click", () => setStyle({ lineWidth: stepLineWidth(style.lineWidth, -1) }));
  $("#line-thicker").addEventListener("click", () => setStyle({ lineWidth: stepLineWidth(style.lineWidth, 1) }));
  $<HTMLInputElement>("#line-width").addEventListener("change", (e) => {
    const value = Math.round(Number((e.target as HTMLInputElement).value));
    if (Number.isFinite(value)) setStyle({ lineWidth: Math.min(LINE_WIDTH_RANGE.max, Math.max(LINE_WIDTH_RANGE.min, value)) });
  });
  $("#italic").addEventListener("click", () => setStyle({ italic: !style.italic }));
  $<HTMLInputElement>("#blur-outside").addEventListener("change", (e) =>
    setStyle({ blurOutside: (e.target as HTMLInputElement).checked }),
  );
  $("#undo").addEventListener("click", undo);
  $("#redo").addEventListener("click", redo);
  $("#copy").addEventListener("click", () => void copyToClipboard());
  $("#save").addEventListener("click", () => void saveTo(defaultFileName()));
  $("#save-as").addEventListener("click", () => void saveAs());
  $("#share").addEventListener("click", () => void shareImage());
  $("#settings").addEventListener("click", () => void showSettings());
  $("#print").addEventListener("click", () => void printImage());
  $("#delete").addEventListener("click", deleteSelected);
  setupHelpMenu();
  setupOrientMenu("#rotate", "#rotate-menu");
  setupOrientMenu("#flip", "#flip-menu");
  $("#crop-apply").addEventListener("click", applyCrop);
  $("#crop-cancel").addEventListener("click", cancelCrop);
  $("#crop-reset").addEventListener("click", resetCrop);
  const ratios = $<HTMLDivElement>("#crop-ratios");
  for (const r of CROP_RATIOS) {
    const b = document.createElement("button");
    b.dataset.cropRatio = r.ratio === null ? "free" : String(r.ratio);
    b.textContent = r.label;
    b.title = r.title;
    b.setAttribute("role", "radio");
    b.addEventListener("click", () => setCropRatio(r.ratio));
    ratios.append(b);
  }
  $("#new-capture").addEventListener("click", () => void invoke("start_capture"));
  $("#save-series").addEventListener("click", () => void saveSeries());
  $("#clear-series").addEventListener("click", () => {
    picked.clear();
    updateSeriesSelection();
  });
  $("#empty-capture").addEventListener("click", () => void invoke("start_capture"));

  // Buttons must not steal keyboard focus from the editor shortcuts.
  document.querySelectorAll("button").forEach((b) => b.addEventListener("mousedown", (e) => e.preventDefault()));

  setupTooltips();
}

/** Small menu under the rotate or the flip button. */
function setupOrientMenu(buttonId: string, menuId: string) {
  const button = $<HTMLButtonElement>(buttonId);
  const menu = $<HTMLDivElement>(menuId);
  const setOpen = (open: boolean) => {
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  menu.querySelectorAll<HTMLElement>("[data-keys]").forEach((el) => {
    el.textContent = IS_MAC ? `⌘${el.dataset.keys}` : `Strg+${el.dataset.keys}`;
  });
  button.addEventListener("click", () => setOpen(menu.hasAttribute("hidden")));
  menu.querySelectorAll<HTMLButtonElement>("[data-orient]").forEach((item) =>
    item.addEventListener("click", () => {
      setOpen(false);
      orient(item.dataset.orient as OrientOp);
    }),
  );
  document.addEventListener("click", (e) => {
    if (!menu.hidden && !button.contains(e.target as Node) && !menu.contains(e.target as Node)) setOpen(false);
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) setOpen(false);
  });
}

function setupHelpMenu() {
  const button = $<HTMLButtonElement>("#help");
  const menu = $<HTMLDivElement>("#help-menu");
  const setOpen = (open: boolean) => {
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  const commands: Record<string, string> = {
    guide: "open_help",
    logs: "open_logs",
    about: "show_about",
  };
  const actions: Record<string, () => void> = {
    snippets: () => void showSnippets(),
    settings: () => void showSettings(),
  };

  // "Protokoll öffnen" only in debug mode.
  const logs = menu.querySelector<HTMLElement>('[data-help="logs"]')!;
  const showDebug = () => void getSettings().then((s) => (logs.hidden = !s.debugMode)).catch(() => {});
  showDebug();
  void listen("settings-changed", showDebug);

  button.addEventListener("click", () => setOpen(menu.hasAttribute("hidden")));
  menu.querySelectorAll<HTMLButtonElement>("[data-help]").forEach((item) =>
    item.addEventListener("click", () => {
      setOpen(false);
      const action = actions[item.dataset.help!];
      if (action) action();
      else void invoke(commands[item.dataset.help!]);
    }),
  );
  document.addEventListener("click", (e) => {
    if (!menu.hidden && !button.contains(e.target as Node) && !menu.contains(e.target as Node)) setOpen(false);
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) setOpen(false);
  });
}

const TOOLTIP_DELAY_MS = 400;

/**
 * Custom tooltips from the `title` attributes. Native ones don't reliably
 * show in the webview of a menu bar app, and these look the same everywhere.
 */
function setupTooltips() {
  const tip = $<HTMLDivElement>("#tooltip");
  let timer: number | undefined;

  const hide = () => {
    clearTimeout(timer);
    tip.classList.remove("visible");
  };

  document.querySelectorAll<HTMLElement>("[title]").forEach((el) => {
    let text = el.title;
    if (!IS_MAC) text = text.replace("⇧⌘", "Strg+Umschalt+").replace("⌘", "Strg+");
    el.dataset.tooltip = text;
    el.removeAttribute("title");
    if (!el.hasAttribute("aria-label") && el.tagName === "BUTTON") el.setAttribute("aria-label", text);

    el.addEventListener("mouseenter", () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        tip.textContent = el.dataset.tooltip!;
        const r = el.getBoundingClientRect();
        tip.style.left = "0px";
        tip.classList.add("visible");
        const left = Math.min(
          Math.max(4, r.left + r.width / 2 - tip.offsetWidth / 2),
          window.innerWidth - tip.offsetWidth - 4,
        );
        const below = r.bottom + 6 + tip.offsetHeight < window.innerHeight;
        tip.style.left = `${left}px`;
        tip.style.top = `${below ? r.bottom + 6 : r.top - tip.offsetHeight - 6}px`;
      }, TOOLTIP_DELAY_MS);
    });
    el.addEventListener("mouseleave", hide);
    el.addEventListener("mousedown", hide);
  });
}

function updatePanels() {
  const check = (selector: string, isOn: (el: HTMLElement) => boolean) =>
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      el.setAttribute("role", "radio");
      el.setAttribute("aria-checked", String(isOn(el)));
    });
  check("[data-tool]", (el) => el.dataset.tool === tool);
  check("[data-color]", (el) => el.dataset.color === style.color);
  check("[data-highlight-color]", (el) => el.dataset.highlightColor === style.highlightColor);
  check("[data-size]", (el) => el.dataset.size === style.size);
  check("[data-start-head]", (el) => el.dataset.startHead === style.startHead);
  check("[data-end-head]", (el) => el.dataset.endHead === style.endHead);
  check("[data-zoom]", (el) => Number(el.dataset.zoom) === style.zoom);
  check("[data-shape]", (el) => el.dataset.shape === style.shape);
  check("[data-redact-mode]", (el) => el.dataset.redactMode === style.redactMode);
  check("[data-marker-kind]", (el) => el.dataset.markerKind === style.markerKind);
  check("[data-stamp-choice]", (el) => stampChoices[Number(el.dataset.stampChoice)]?.text === style.stampText);
  // Previews show the selected stamp's moment, else the one a new stamp gets.
  const current = selected();
  const moment = current?.kind === "stamp" ? current : stampMoment(style.stampClock);
  const stampTime = moment.time;
  check("[data-stamp-clock]", (el) => el.dataset.stampClock === moment.stampClock);
  const captureClock = $<HTMLButtonElement>('[data-stamp-clock="capture"]');
  captureClock.disabled = doc?.captureTime == null;
  captureClock.title = captureClock.disabled
    ? "Für dieses Bild ist keine Aufnahmezeit bekannt (z. B. aus dem Verlauf geöffnet)."
    : "Datum und Uhrzeit, zu denen das Bild aufgenommen wurde";
  document.querySelectorAll<HTMLElement>("[data-stamp-choice] .preview").forEach((el) => {
    const choice = stampChoices[Number(el.parentElement!.dataset.stampChoice)];
    if (choice) el.textContent = renderSnippet(choice.text, choice.vars, stampTime);
  });
  check("[data-stamp-background]", (el) => el.dataset.stampBackground === style.stampBackground);
  check("[data-text-background]", (el) => el.dataset.textBackground === style.textBackground);
  $("#bold").setAttribute("aria-pressed", String(style.bold));
  const sizeInput = $<HTMLInputElement>("#text-size");
  if (document.activeElement !== sizeInput) sizeInput.value = String(style.textSize);
  const lineInput = $<HTMLInputElement>("#line-width");
  if (document.activeElement !== lineInput) lineInput.value = String(style.lineWidth);
  $("#italic").setAttribute("aria-pressed", String(style.italic));
  $<HTMLInputElement>("#blur-outside").checked = style.blurOutside;

  const kind = contextKind();
  document.querySelectorAll<HTMLElement>("[data-for]").forEach((el) => {
    el.hidden = !el.dataset.for!.split(" ").includes(kind);
  });
  // Hide a section (and its heading) when none of its rows apply.
  document.querySelectorAll<HTMLElement>(".props-section").forEach((section) => {
    section.hidden = !section.querySelector("[data-for]:not([hidden])");
  });

  const sel = selected();
  const count = doc?.selectedIds.size ?? 0;
  let title = TOOL_NAMES[tool];
  let hint = TOOL_HINTS[tool];
  if (count > 1) {
    title = `Ausgewählt: ${count} Elemente`;
    hint = "Ziehen oder Pfeiltasten verschieben die Auswahl. Entf löscht sie, Esc hebt sie auf.";
  } else if (sel) {
    title = `Ausgewählt: ${TOOL_NAMES[sel.kind as Tool]}`;
    hint = "Änderungen gelten für das ausgewählte Element. Pfeiltasten verschieben es (mit ⇧ weiter), Entf löscht es, Esc hebt die Auswahl auf.";
  }
  $("#props-title").textContent = title;
  $("#props-hint").textContent = hint;
  $("#size-label").textContent = (kind !== "none" && SIZE_LABELS[kind]) || "Größe";
  $("#delete").hidden = count === 0;

  $<HTMLButtonElement>("#undo").disabled = !doc?.history.canUndo;
  $<HTMLButtonElement>("#redo").disabled = !doc?.history.canRedo;
  for (const id of ["#copy", "#save", "#save-as", "#share", "#print", "#rotate", "#flip"]) $<HTMLButtonElement>(id).disabled = !doc;

  const index = doc ? docs.indexOf(doc) : -1;
  $("#zoom").hidden = !canvas;
  if (canvas) {
    $("#zoom-level").textContent = `${canvas.zoomPercent} %`;
    const fitted = canvas.zoom <= 1;
    $<HTMLButtonElement>("#zoom-out").disabled = fitted || !!cropping;
    $<HTMLButtonElement>("#zoom-fit").disabled = fitted || !!cropping;
    $<HTMLButtonElement>("#zoom-in").disabled = !!cropping;
  }
  $("#doc-title").textContent = doc
    ? `Aufnahme ${index + 1} von ${docs.length} · ${canvas?.outputSize.width ?? imageArea().width} × ${canvas?.outputSize.height ?? imageArea().height} px${cropOf(annotations()) ? " (zugeschnitten)" : ""}`
    : "";
}

// ------------------------------------------------------------- keyboard ---

const TOOL_KEYS: Record<string, Tool> = {
  v: "select",
  n: "marker",
  t: "text",
  a: "arrow",
  r: "frame",
  b: "spotlight",
  u: "redact",
  l: "magnifier",
  c: "crop",
  h: "highlight",
  s: "stamp",
};

window.addEventListener("keydown", (e) => {
  if (editing) return;
  // Typing in a settings field (e.g. font size) is not a shortcut.
  if (e.target instanceof HTMLInputElement && e.target.type !== "checkbox") {
    if (e.key === "Enter" || e.key === "Escape") e.target.blur();
    return;
  }
  if (cropping) {
    if (e.key === "Enter") {
      e.preventDefault();
      applyCrop();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      cancelCrop();
      return;
    }
  }
  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  const key = e.key.toLowerCase();

  if (mod && (key === "+" || key === "=")) {
    e.preventDefault();
    if (canvas) zoomTo(canvas.zoom * ZOOM_STEP);
    return;
  }
  if (mod && key === "-") {
    e.preventDefault();
    if (canvas) zoomTo(canvas.zoom / ZOOM_STEP);
    return;
  }
  if (mod && key === "0") {
    e.preventDefault();
    zoomTo(1);
    return;
  }
  if (mod && key === "a" && !e.shiftKey && !e.altKey && doc && !cropping) {
    e.preventDefault();
    doc.selectedIds = new Set(annotations().filter((a) => a.kind !== "crop" && a.kind !== "orient").map((a) => a.id));
    refreshSelection();
  } else if (mod && key === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
  } else if (mod && key === "y" && !IS_MAC) {
    e.preventDefault();
    redo();
  } else if (mod && key === "c") {
    e.preventDefault();
    void copyToClipboard();
  } else if (mod && key === "p") {
    e.preventDefault();
    void printImage();
  } else if (mod && !e.shiftKey && (key === "l" || key === "r")) {
    // As in Preview (Vorschau).
    e.preventDefault();
    orient(key === "l" ? "left" : "right");
  } else if (mod && key === ",") {
    e.preventDefault();
    void showSettings();
  } else if (mod && key === "s") {
    e.preventDefault();
    void (e.shiftKey ? saveAs() : saveTo(defaultFileName()));
  } else if (mod || e.altKey) {
    return;
  } else if (key === "delete" || key === "backspace") {
    e.preventDefault();
    deleteSelected();
  } else if (ARROW_STEPS[key] && !cropping) {
    if (nudgeSelected(key, e.shiftKey)) e.preventDefault();
  } else if (key === "escape") {
    select(null);
  } else if (TOOL_KEYS[key]) {
    setTool(TOOL_KEYS[key]);
  } else if (key === "enter") {
    const a = selected();
    if (a?.kind === "text") onEditText(a.id);
  }
});

// --------------------------------------------------------------- stamps ---

/** Stamp the current style refers to (for the statistics). */
function currentStampChoice(): StampChoice | undefined {
  return stampChoices.find((c) => c.text === style.stampText);
}

/**
 * Clock and moment for a stamp on the current capture: the capture time if
 * asked for and known, else now.
 */
function stampMoment(clock: StampClock): { stampClock: StampClock; time: number } {
  const captureTime = doc?.captureTime;
  return clock === "capture" && captureTime != null
    ? { stampClock: "capture", time: captureTime }
    : { stampClock: "now", time: Date.now() };
}

/** Places a stamp; input fields and choices are asked for first. */
async function placeStamp(p: Point) {
  const choice = currentStampChoice();
  const values = await askFields(
    { text: style.stampText, vars: style.stampVars, formFields: choice?.formFields, memory: choice?.key },
    "Stempeln",
  );
  if (values === null) return;
  await refreshClipboard();
  const { text, vars } = resolveForStamp(style.stampText, style.stampVars, values);
  const { color, size } = style;
  const { stampClock, time } = stampMoment(style.stampClock);
  commit([
    ...annotations(),
    {
      kind: "stamp",
      id: newId(),
      x: p.x,
      y: p.y,
      color,
      size,
      stampText: text,
      stampVars: vars,
      stampBackground: style.stampBackground,
      stampClock,
      time,
    },
  ]);
  if (choice) recordUse(choice.key, snippetLabel(choice), choice.folder, renderSnippet(text, vars, time).length);
}

/**
 * Picks the stamp content. For a selected stamp whose new snippet has input
 * fields, asks for them; the stamp then stores the filled-in text.
 */
async function chooseStamp(choice: StampChoice) {
  const sel = selected();
  if (sel?.kind === "stamp" && (inputFields(choice.text).length > 0 || choiceVars(choice.text, choice.vars).length > 0)) {
    const values = await askFields({ ...choice, memory: choice.key });
    if (values === null) return;
    style = { ...style, stampText: choice.text, stampVars: choice.vars };
    await refreshClipboard();
    const { text, vars } = resolveForStamp(choice.text, choice.vars, values);
    update(sel.id, { stampText: text, stampVars: vars });
    return;
  }
  setStyle({ stampText: choice.text, stampVars: choice.vars });
}

/** Loads own and shared snippets and rebuilds the stamp list. */
async function loadStampTemplates() {
  const [library, shared] = await Promise.all([loadLibrary(), loadSharedSnippets(), useProfile()]);
  const capture = library.settings.shortcuts?.capture;
  $("#new-capture").title = capture ? `Neue Aufnahme (${formatShortcut(capture)})` : "Neue Aufnahme";
  const usable = (s: Snippet) => s.text.trim() && !s.unsupported;
  const toChoice = (folder: string) => (s: Snippet): StampChoice => ({ ...s, folder, key: statsKey(folder, s) });
  stampGroups = [
    { title: "", choices: builtinChoices },
    ...library.folders.map((f) => ({
      title: f.name,
      choices: library.snippets.filter((s) => s.folder === f.id && usable(s)).map(toChoice(f.name)),
    })),
  ];
  for (const folder of [...new Set(shared.snippets.map((s) => s.folder))]) {
    stampGroups.push({
      title: `Gemeinsam · ${folder}`,
      choices: shared.snippets.filter((s) => s.folder === folder && usable(s)).map(toChoice(`Gemeinsam/${folder}`)),
    });
  }
  renderStampTemplates();
}

function renderStampTemplates() {
  const list = $("#stamp-templates");
  list.replaceChildren();
  stampChoices = stampGroups.flatMap((g) => g.choices);
  for (const group of stampGroups) {
    if (group.choices.length === 0) continue;
    if (group.title) {
      const heading = document.createElement("span");
      heading.className = "choice-heading";
      heading.textContent = group.title;
      list.append(heading);
    }
    for (const choice of group.choices) {
      const button = document.createElement("button");
      button.dataset.stampChoice = String(stampChoices.indexOf(choice));
      const name = document.createElement("span");
      name.textContent = snippetLabel(choice);
      const preview = document.createElement("span");
      preview.className = "preview";
      button.append(name, preview);
      list.append(button);
    }
  }
  updatePanels();
}

// ----------------------------------------------------------------- init ---

async function init() {
  buildPanels();
  setTool(tool);

  renderStampTemplates();
  void loadStampTemplates().catch((e) => toast(`Textbausteine konnten nicht geladen werden: ${e}`, true));
  await listen("settings-changed", () => void loadStampTemplates());

  await listen("capture-added", () => void syncCaptures(true));
  await syncCaptures(true);

  setupZoom();
  window.addEventListener("resize", () => {
    finishEditing();
    layout();
    refresh(); // hit areas depend on the display scale
    placeCropBar();
  });
  window.addEventListener("beforeunload", flushSave);
}

init().catch((e) => toast(`Editor konnte nicht starten: ${e}`, true));
