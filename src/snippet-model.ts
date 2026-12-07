// Text snippets in the espanso format, shared by the editor (stamp tool)
// and the snippets window. Files are read and written in Rust
// (espanso.rs, snippets.rs); this module evaluates snippets.
//
// A snippet text uses espanso's syntax:
//   {{name}}   variable, defined in `vars` (date, random, echo, choice …)
//   [[Feld]]   input field, asked for when the snippet is used
//   $|$        cursor position after inserting
// and, as a Pasta extension espanso doesn't know:
//   $tab$ $enter$   key pressed between pieces of the text (paste.rs)

import { invoke } from "@tauri-apps/api/core";
import type { Shortcuts } from "./shortcut-format";

/** espanso variable: `{ name, type, params }`. */
export interface Var {
  name: string;
  type: string;
  params?: Record<string, unknown>;
}

export interface Folder {
  id: string;
  name: string;
  extra: Record<string, unknown>;
  source?: FolderSource | null;
}

interface FolderSource {
  fileName: string;
  name: string;
  contents: string;
}

export interface Snippet {
  id: string;
  title: string;
  /** Full trigger, e.g. "@@gruss"; empty = none. */
  trigger: string;
  text: string;
  vars: Var[];
  /** espanso `form_fields`: options per input field (see FieldOptions). */
  formFields: Record<string, EspansoField> | null;
  extra: Record<string, unknown>;
  /** Folder id for own snippets, folder (file) name for shared ones. */
  folder: string;
  /** Why Pasta can't use it; empty = fine. */
  unsupported: string;
  /** Further triggers (espanso `triggers` after the first); read-only. */
  aliases?: string[];
}

/** What the expander needs per trigger (espanso word options). */
export interface TriggerSpec {
  trigger: string;
  leftWord: boolean;
  rightWord: boolean;
}

/**
 * Triggers with espanso's word options: `word: true` = whole words only;
 * `left_word` / `right_word` = only the start / end must be a boundary.
 */
export function triggerSpecs(s: Pick<Snippet, "trigger" | "aliases" | "extra">): TriggerSpec[] {
  const word = s.extra?.word === true;
  const leftWord = word || s.extra?.left_word === true;
  const rightWord = word || s.extra?.right_word === true;
  return allTriggers(s).map((trigger) => ({ trigger, leftWord, rightWord }));
}

/** All triggers of a snippet: the main one and its aliases. */
export function allTriggers(s: Pick<Snippet, "trigger" | "aliases">): string[] {
  return [s.trigger, ...(s.aliases ?? [])].map((t) => t.trim()).filter(Boolean);
}

export function usableSnippet(snippet: Snippet): boolean {
  return !!snippet.text.trim() && !snippet.unsupported;
}

/** Group usable snippets by their case-sensitive main and alternative shortcuts. */
export function snippetsByTrigger(snippets: readonly Snippet[]): Map<string, Snippet[]> {
  const index = new Map<string, Snippet[]>();
  for (const snippet of snippets.filter(usableSnippet)) {
    for (const trigger of new Set(allTriggers(snippet))) {
      const matches = index.get(trigger);
      if (matches) matches.push(snippet);
      else index.set(trigger, [snippet]);
    }
  }
  return index;
}

/** One entry of espanso's `form_fields`, as stored in the file. */
export interface EspansoField {
  type?: string;
  default?: string;
  multiline?: boolean;
  /** List of strings, or one string with a value per line. */
  values?: string[] | string;
  separator?: string;
  [other: string]: unknown;
}

/** Kinds of input fields; all are espanso field types. */
export type FieldKind = "text" | "multiline" | "choice" | "list";

/** Options of an input field, ready to use. */
export interface FieldOptions {
  kind: FieldKind;
  default: string;
  values: string[];
  /** Joins the ticked values of a "list" field. */
  separator: string;
}

export const FIELD_KINDS: readonly { kind: FieldKind; title: string }[] = [
  { kind: "text", title: "Text" },
  { kind: "multiline", title: "Mehrzeilig" },
  { kind: "choice", title: "Auswahl" },
  { kind: "list", title: "Mehrfachauswahl" },
];

/** Options of input field `name` (espanso defaults if none are set). */
export function fieldOptions(s: Pick<Snippet, "formFields">, name: string): FieldOptions {
  const f = s.formFields?.[name] ?? {};
  const raw = f.values ?? [];
  const values = (Array.isArray(raw) ? raw.map(String) : String(raw).split("\n")).map((v) => v.trim()).filter(Boolean);
  const kind: FieldKind =
    f.type === "choice" ? "choice" : f.type === "list" ? "list" : f.multiline ? "multiline" : "text";
  return { kind, default: f.default != null ? String(f.default) : "", values, separator: f.separator ?? ", " };
}

/**
 * Stores the options of field `name` in espanso's shape, keeping keys Pasta
 * doesn't edit. Plain text fields without default take no entry.
 */
export function setFieldOptions(s: Pick<Snippet, "formFields">, name: string, options: FieldOptions) {
  const { type: _t, default: _d, multiline: _m, values: _v, separator, ...other } = s.formFields?.[name] ?? {};
  const entry: EspansoField = { ...other };
  // The separator only applies to "list" fields.
  if (options.kind === "list" && separator !== undefined) entry.separator = separator;
  if (options.kind === "choice" || options.kind === "list") {
    entry.type = options.kind;
    entry.values = options.values;
  }
  if (options.kind === "multiline") entry.multiline = true;
  if (options.default && options.kind !== "list") entry.default = options.default;
  const fields = { ...(s.formFields ?? {}) };
  if (Object.keys(entry).length > 0) fields[name] = entry;
  else delete fields[name];
  s.formFields = Object.keys(fields).length > 0 ? fields : null;
}

export interface Settings {
  sharedFolder: string;
  statsEnabled: boolean;
  /** Replace triggers (@@…) while typing. */
  expandEnabled: boolean;
  /** Global shortcuts; changed only via `set_shortcut` (Rust). */
  shortcuts: Shortcuts;
  /** Clipboard history (history.rs). */
  historyEnabled: boolean;
  historyDays: number;
  historyMax: number;
  /** Troubleshooting: detailed log, log and restart entries in menus. */
  debugMode: boolean;
  /** Apps whose copies are not recorded in the history. */
  historyExcluded: AppInfo[];
  /** Copied/shared images: 0 = as captured, -1 = screen size, else the longer side at most. */
  copyMaxSize: number;
}

/** A running app (apps.rs): bundle id on macOS, program name on Windows. */
export interface AppInfo {
  id: string;
  name: string;
}

export interface Library {
  folders: Folder[];
  snippets: Snippet[];
  settings: Settings;
}

export interface SharedSnippets {
  snippets: Snippet[];
  status: string;
  ok: boolean;
}

export const TRIGGER_PREFIX = "@@";
const DEFAULT_LOCALE = "de-DE";

const dateVar = (name: string, format: string, extra: Record<string, unknown> = {}): Var => ({
  name,
  type: "date",
  params: { format, locale: DEFAULT_LOCALE, ...extra },
});

/** Variables offered in the snippets window. Add new ones here. */
export const PRESET_VARS: readonly { title: string; example: string; var: Var }[] = [
  { title: "Datum", example: "28.11.2026", var: dateVar("datum", "%d.%m.%Y") },
  { title: "Uhrzeit", example: "14:05", var: dateVar("uhrzeit", "%H:%M") },
  { title: "Langes Datum", example: "Samstag, 28. November 2026", var: dateVar("datum_lang", "%A, %-d. %B %Y") },
  { title: "Wochentag", example: "Samstag", var: dateVar("wochentag", "%A") },
  { title: "Jahr", example: "2026", var: dateVar("jahr", "%Y") },
  { title: "Datum morgen", example: "29.11.2026", var: dateVar("morgen", "%d.%m.%Y", { offset: 86400 }) },
  { title: "Zwischenablage", example: "was gerade kopiert ist", var: { name: "clipboard", type: "clipboard" } },
];

// ------------------------------------------------------------- profile ---

/**
 * Profile fields offered in the settings. Stored as espanso global_vars
 * (`type: echo`) in pasta-profil.yml; usable in every snippet, also in
 * shared ones, e.g. {{name}}. Other global vars in that file are kept.
 */
export const PROFILE_FIELDS: readonly { name: string; title: string; example: string }[] = [
  { name: "name", title: "Name", example: "Maria Muster" },
  { name: "vorname", title: "Vorname", example: "Maria" },
  { name: "nachname", title: "Nachname", example: "Muster" },
  { name: "anrede", title: "Anrede", example: "Frau" },
  { name: "funktion", title: "Funktion", example: "Schulleitung" },
  { name: "kuerzel", title: "Kürzel", example: "MU" },
  { name: "email", title: "E-Mail", example: "m.muster@schule.de" },
  { name: "telefon", title: "Telefon", example: "04402 1234-0" },
  { name: "schule", title: "Schule", example: "Muster-Gymnasium" },
];

/** Profile variables and other global ones, used when a snippet has no own definition. */
let globalVars: Var[] = [];

export function setGlobalVars(vars: Var[]) {
  globalVars = vars;
}

export function getGlobalVars(): readonly Var[] {
  return globalVars;
}

/** Value of a profile variable (echo), or "". */
export function profileValue(vars: readonly Var[], name: string): string {
  const v = vars.find((x) => x.name === name);
  return v?.type === "echo" ? String(v.params?.echo ?? "") : "";
}

export const loadProfile = () => invoke<Var[]>("get_profile");
export const saveProfile = (vars: Var[]) => invoke("save_profile", { vars });

/** Loads the profile into the global variables. */
export async function useProfile() {
  setGlobalVars(await loadProfile());
}

// ----------------------------------------------------------- clipboard ---

/** Clipboard text for {{clipboard}}; read with refreshClipboard() before use. */
let clipboardText: string | null = null;

export async function refreshClipboard() {
  clipboardText = await invoke<string>("clipboard_text");
}

const preset = (name: string) => PRESET_VARS.find((p) => p.var.name === name)?.var;

/** Date/time stamps that are always available; the first is the default. */
export const BUILTIN_STAMPS: readonly { title: string; text: string; vars: Var[] }[] = [
  { title: "Datum und Uhrzeit", text: "{{datum}}, {{uhrzeit}}", vars: [preset("datum")!, preset("uhrzeit")!] },
  { title: "Uhrzeit", text: "{{uhrzeit}}", vars: [preset("uhrzeit")!] },
  { title: "Datum", text: "{{datum}}", vars: [preset("datum")!] },
  { title: "Langes Datum", text: "{{datum_lang}}", vars: [preset("datum_lang")!] },
];

const VAR_PATTERN = /\{\{\s*([^{}\s]+)\s*\}\}/g;
const FIELD_PATTERN = /\[\[([^[\]\n]+)\]\]/g;
/** espanso allows letters, digits and underscores in names. */
export const VALID_NAME = /^[\p{L}\p{N}_]+$/u;

/** Input fields ([[Name]]), each once, in order. */
export function inputFields(text: string): string[] {
  const names: string[] = [];
  for (const [, raw] of text.matchAll(FIELD_PATTERN)) {
    const name = raw.trim();
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** Names of the variables used in the text ({{name}}). */
export function usedVars(text: string): string[] {
  return [...new Set([...text.matchAll(VAR_PATTERN)].map((m) => m[1]))];
}

/** Choice variables: asked for like input fields. */
export function choiceVars(text: string, vars: readonly Var[]): Var[] {
  const used = usedVars(text);
  return vars.filter((v) => v.type === "choice" && used.includes(v.name));
}

/** Values offered by a choice variable (strings or `{ label, id }`). */
export function choiceValues(v: Var): { label: string; value: string }[] {
  const values = (v.params?.values ?? []) as unknown[];
  return values.map((x) =>
    typeof x === "object" && x !== null
      ? { label: String((x as { label?: unknown }).label ?? ""), value: String((x as { id?: unknown }).id ?? "") }
      : { label: String(x), value: String(x) },
  );
}

/**
 * Keeps `vars` in step with the text: adds definitions for preset variables
 * that are used, drops unused ones that are exactly a preset.
 */
export function syncPresetVars(text: string, vars: readonly Var[]): Var[] {
  const used = usedVars(text);
  const isPreset = (v: Var) => JSON.stringify(v) === JSON.stringify(preset(v.name));
  const kept = vars.filter((v) => used.includes(v.name) || !isPreset(v));
  for (const name of used) {
    const p = preset(name);
    if (p && !kept.some((v) => v.name === name)) kept.push(p);
  }
  return kept;
}

/**
 * Fills in variables and input fields. Dates use `time`; `values` holds
 * input fields and choices. Unknown variables (e.g. global ones) stay.
 */
export function render(text: string, vars: readonly Var[], time = Date.now(), values: Record<string, string> = {}): string {
  return text
    .replace(FIELD_PATTERN, (match, raw: string) => values[raw.trim()] ?? match)
    .replace(VAR_PATTERN, (match, name: string) => {
      const v = findVar(vars, name);
      return v ? (evaluate(v, time, values) ?? match) : match;
    });
}

/** espanso's cursor mark: after inserting, the cursor goes here. */
export const CURSOR_MARK = "$|$";

/** Pasta extension: keys pressed between the pieces of a snippet. */
export const KEY_MARKS = {
  "$tab$": { label: "⇥ Tab", title: "Pasta drückt hier Tab, z. B. um ins nächste Feld zu springen" },
  "$enter$": { label: "↵ Enter", title: "Pasta drückt hier die Eingabetaste (in Chat-Programmen wird damit abgeschickt)" },
} as const;

type KeyMark = keyof typeof KEY_MARKS;

const isKeyMark = (part: string): part is KeyMark => Object.hasOwn(KEY_MARKS, part);

/** The text without key marks, e.g. for a stamp or a character count. */
export function withoutKeyMarks(text: string, tab = "", enter = ""): string {
  return text.replaceAll("$tab$", tab).replaceAll("$enter$", enter);
}

/**
 * Removes the cursor mark from a rendered text and counts the characters
 * after it: the cursor moves back that far after pasting. Characters as
 * the user sees them (an emoji or "é" is one arrow key press). Only within
 * the last piece: a key mark after it (another field) means no move.
 */
export function placeCursor(text: string): { text: string; back: number } {
  const at = text.indexOf(CURSOR_MARK);
  if (at < 0) return { text, back: 0 };
  const after = text.slice(at + CURSOR_MARK.length).replaceAll(CURSOR_MARK, "");
  const result = text.slice(0, at) + after;
  if (Object.keys(KEY_MARKS).some((mark) => after.includes(mark))) return { text: result, back: 0 };
  const segments = [...new Intl.Segmenter("de", { granularity: "grapheme" }).segment(after)];
  return { text: result, back: segments.length };
}

/** How previews show the cursor mark. */
export function cursorMark(): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "cursor-mark";
  mark.title = "Hier steht der Cursor nach dem Einfügen ($|$)";
  return mark;
}

const PREVIEW_PARTS = /(\[\[[^[\]\n]+\]\]|\$\|\$|\$tab\$|\$enter\$)/g;

/**
 * Shows a rendered snippet: input fields highlighted, the cursor position
 * and pressed keys marked.
 */
export function appendPreview(preview: HTMLElement, text: string, fieldTitle = "") {
  for (const part of text.split(PREVIEW_PARTS)) {
    const field = /^\[\[([^[\]\n]+)\]\]$/.exec(part);
    if (part === CURSOR_MARK) {
      preview.append(cursorMark());
    } else if (isKeyMark(part)) {
      const key = document.createElement("kbd");
      key.className = "key-mark";
      key.textContent = KEY_MARKS[part].label;
      key.title = KEY_MARKS[part].title;
      preview.append(key);
    } else if (field) {
      const mark = document.createElement("mark");
      mark.textContent = field[1].trim().replace(/_/g, " ");
      if (fieldTitle) mark.title = fieldTitle;
      preview.append(mark);
    } else if (part) {
      preview.append(part);
    }
  }
}

/** The snippet's own definition, else a global one (profile). */
function findVar(vars: readonly Var[], name: string): Var | undefined {
  return vars.find((x) => x.name === name) ?? globalVars.find((x) => x.name === name);
}

/**
 * Fills in everything except date variables, which stay so a stamp can
 * show its moment in any format. Returns the text and the remaining vars.
 */
export function resolveForStamp(text: string, vars: readonly Var[], values: Record<string, string>): { text: string; vars: Var[] } {
  const dates = vars.filter((v) => v.type === "date");
  // A stamp is text on the picture: Tab becomes a space, Enter a new line.
  const resolved = withoutKeyMarks(text, " ", "\n")
    .replaceAll(CURSOR_MARK, "")
    .replace(FIELD_PATTERN, (match, raw: string) => values[raw.trim()] ?? match)
    .replace(VAR_PATTERN, (match, name: string) => {
      const v = findVar(vars, name);
      if (!v || v.type === "date") return match;
      return evaluate(v, Date.now(), values) ?? match;
    });
  const used = usedVars(resolved);
  return { text: resolved, vars: dates.filter((v) => used.includes(v.name)) };
}

/**
 * `time` moved by espanso's `offset` in seconds. Whole days move in the
 * calendar, so "tomorrow" stays the next day when the clocks change (a day
 * may have 23 or 25 hours); the rest moves in seconds.
 */
function shiftDate(time: number, offsetSeconds: number): Date {
  const d = new Date(time);
  if (!Number.isFinite(offsetSeconds)) return d;
  const days = Math.trunc(offsetSeconds / 86400);
  d.setDate(d.getDate() + days);
  d.setTime(d.getTime() + (offsetSeconds - days * 86400) * 1000);
  return d;
}

function evaluate(v: Var, time: number, values: Record<string, string>): string | null {
  const p = v.params ?? {};
  switch (v.type) {
    case "date":
      return strftime(String(p.format ?? "%x"), shiftDate(time, Number(p.offset ?? 0)), String(p.locale ?? DEFAULT_LOCALE));
    case "echo":
      return String(p.echo ?? "");
    case "random": {
      const choices = (p.choices ?? []) as unknown[];
      return choices.length ? String(choices[Math.floor(Math.random() * choices.length)]) : "";
    }
    case "choice":
      return values[v.name] ?? null;
    case "clipboard":
      return clipboardText;
    default:
      // global, shell, script …: not evaluated here.
      return null;
  }
}

/** espanso/chrono date format (strftime), the commonly used part. */
export function strftime(format: string, d: Date, locale: string): string {
  const pad = (n: number, width = 2, fill = "0") => String(n).padStart(width, fill);
  const name = (options: Intl.DateTimeFormatOptions) => d.toLocaleString(locale, options);
  const hour12 = d.getHours() % 12 || 12;
  const dayOfYear = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 0)) / 86400000);
  const codes: Record<string, () => string> = {
    Y: () => String(d.getFullYear()),
    y: () => pad(d.getFullYear() % 100),
    m: () => pad(d.getMonth() + 1),
    d: () => pad(d.getDate()),
    e: () => pad(d.getDate(), 2, " "),
    H: () => pad(d.getHours()),
    I: () => pad(hour12),
    M: () => pad(d.getMinutes()),
    S: () => pad(d.getSeconds()),
    p: () => (d.getHours() < 12 ? "AM" : "PM"),
    A: () => name({ weekday: "long" }),
    a: () => name({ weekday: "short" }),
    B: () => name({ month: "long" }),
    b: () => name({ month: "short" }),
    h: () => name({ month: "short" }),
    j: () => pad(dayOfYear, 3),
    F: () => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    D: () => `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${pad(d.getFullYear() % 100)}`,
    T: () => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    R: () => `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    x: () => d.toLocaleDateString(locale),
    X: () => d.toLocaleTimeString(locale),
    v: () => `${pad(d.getDate(), 2, " ")}-${d.toLocaleString("en-US", { month: "short" })}-${d.getFullYear()}`,
    "%": () => "%",
  };
  // %-d etc.: no padding.
  return format.replace(/%(-?)([a-zA-Z%])/g, (match, noPad: string, code: string) => {
    const value = codes[code]?.();
    if (value === undefined) return match;
    return noPad ? value.replace(/^[0 ]+(?=.)/, "") : value;
  });
}

/** Title for lists: label, else trigger, else the first line of the text. */
export function snippetLabel(s: { title: string; text: string; trigger?: string }): string {
  return s.title.trim() || s.trigger?.trim() || s.text.split("\n")[0] || "Ohne Titel";
}

/** Key for the statistics: folder and trigger (or title). */
export function statsKey(folder: string, s: { title: string; text: string; trigger?: string }): string {
  return `${folder}/${s.trigger?.trim() || snippetLabel(s)}`;
}

/** Local date as "2026-11-28" (days in the statistics). */
export function localDay(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Counts one use for the statistics (ignored when switched off). */
export function recordUse(key: string, title: string, folder: string, chars: number) {
  void invoke("record_use", { day: localDay(), key, title, folder, chars: Math.max(0, Math.round(chars)) }).catch(() => {});
}

export function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export const loadLibrary = () => invoke<Library>("get_library");
export const saveLibrary = (library: Library, deleted: Folder[]) =>
  invoke<{ saved: [string, FolderSource][]; deleted: string[]; error: string | null }>(
    "save_library",
    { library, deleted },
  );
export const loadSharedSnippets = () => invoke<SharedSnippets>("shared_snippets");
export const showSnippets = () => invoke("show_snippets");
export const showSettings = () => invoke("show_settings");
export const getSettings = () => invoke<Settings>("get_settings");
export const updateSettings = (settings: Settings) => invoke("update_settings", { settings });
