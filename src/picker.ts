// Picker window with two tabs:
// - "Bausteine": search a snippet, Enter inserts it into the app that was
//   active before (see picker.rs / paste.rs). Most used snippets come first.
// - "Verlauf": the clipboard history (history.rs); Enter pastes an entry.
// - "Emoji": all emojis, most used first (see picker-emoji.ts).
// The page also inserts snippets for triggers typed anywhere ("expand").

import "./context-menu";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { askFields } from "./fields-dialog";
import { SHORTCUT_DEFAULTS, formatModifiers } from "./shortcut-format";
import { emojiKey, loadEmojis, renderEmojis, resetEmojis } from "./picker-emoji";
import { storedImageUrl } from "./images";
import {
  type Snippet,
  allTriggers,
  choiceVars,
  getClipboardText,
  inputFields,
  CURSOR_MARK,
  cursorMark,
  loadLibrary,
  placeCursor,
  loadSharedSnippets,
  recordUse,
  refreshClipboard,
  render,
  showSnippets,
  snippetLabel,
  statsKey,
  triggerSpecs,
  useProfile,
} from "./snippet-model";

type Tab = "snippets" | "history" | "emoji";
const TABS: Tab[] = ["snippets", "history", "emoji"];
/** With modifiers held (as in the picker shortcut): letter → tab. */
const TAB_KEYS: Record<string, Tab> = { KeyB: "snippets", KeyV: "history", KeyE: "emoji" };
const PLACEHOLDERS: Record<Tab, string> = {
  snippets: "Baustein suchen …",
  history: "Verlauf durchsuchen …",
  emoji: "Emoji suchen … (z. B. daumen, herz, lachen)",
};

/** Built-in action: Untis substitution table on the clipboard → overview. */
interface Special {
  special: "untis";
}

interface Choice {
  snippet: Snippet;
  folder: string;
  key: string;
  uses: number;
}

/** A clipboard history entry (history.rs). */
interface Entry {
  id: number;
  kind: "text" | "image";
  text: string;
  width: number;
  height: number;
  time: number;
  pinned: boolean;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const search = $<HTMLInputElement>("search");
const IS_MAC = navigator.userAgent.includes("Mac");

let tab: Tab = "snippets";
let choices: Choice[] = [];
let entries: Entry[] = [];
/** Untis table on the clipboard, with a preview of its overview. */
let untis: { text: string; preview: string } | null = null;
/** Shown items of the current tab. */
let visible: (Choice | Entry | Special)[] = [];
let selected = 0;
/** While the input fields dialog is open, losing focus must not close. */
let busy = false;

// ------------------------------------------------------------ snippets ---

async function load() {
  const [library, shared, stats] = await Promise.all([
    loadLibrary(),
    loadSharedSnippets(),
    invoke<{ key: string; count: number }[]>("get_stats", { since: null }),
    useProfile(),
  ]);
  showTabHint(library.settings.shortcuts?.picker ?? SHORTCUT_DEFAULTS.picker);
  const uses = new Map(stats.map((s) => [s.key, s.count]));
  const folderName = (id: string) => library.folders.find((f) => f.id === id)?.name ?? "";
  const toChoice = (snippet: Snippet, folder: string): Choice => {
    const key = statsKey(folder, snippet);
    return { snippet, folder, key, uses: uses.get(key) ?? 0 };
  };
  choices = [
    ...library.snippets.map((s) => toChoice(s, folderName(s.folder))),
    ...shared.snippets.map((s) => toChoice(s, `Gemeinsam/${s.folder}`)),
  ]
    .filter((c) => c.snippet.text.trim() && !c.snippet.unsupported)
    // Most used first, then by title.
    .sort((a, b) => b.uses - a.uses || snippetLabel(a.snippet).localeCompare(snippetLabel(b.snippet), "de"));
  if (tab === "snippets") filter();
  // The expander (Rust) watches for these triggers.
  const triggers = choices.flatMap((c) => triggerSpecs(c.snippet));
  await invoke("set_triggers", { triggers, enabled: library.settings.expandEnabled });
}

/**
 * A trigger was typed somewhere; Rust has already deleted it. Asks for input
 * fields if needed (showing this window), then pastes the snippet.
 */
async function expand(trigger: string, separator: string | null) {
  const c = choices.find((x) => allTriggers(x.snippet).includes(trigger));
  if (!c) return;
  const { text: template, vars } = c.snippet;
  busy = true;
  try {
    let values: Record<string, string> = {};
    if (inputFields(template).length > 0 || choiceVars(template, vars).length > 0) {
      setTab("snippets");
      search.value = trigger;
      filter();
      await invoke("present_picker");
      const asked = await askFields({ ...c.snippet, memory: c.key }, "Einfügen");
      if (asked === null) {
        // Cancelled: put the trigger back where it was.
        await invoke("insert_text", { text: trigger + (separator ?? "") });
        return;
      }
      values = asked;
    }
    // Before inserting: insert_text replaces the clipboard.
    await refreshClipboard();
    const { text, back } = placeCursor(render(template, vars, Date.now(), values) + (separator ?? ""));
    await invoke("insert_text", { text, back });
    recordUse(c.key, snippetLabel(c.snippet), c.folder, text.length - trigger.length);
  } catch (e) {
    console.error(e);
  } finally {
    busy = false;
  }
}

async function insertSnippet(c: Choice) {
  const values = await askFields({ ...c.snippet, memory: c.key }, "Einfügen");
  if (values === null) {
    search.focus();
    return;
  }
  await refreshClipboard();
  const { text, back } = placeCursor(render(c.snippet.text, c.snippet.vars, Date.now(), values));
  await invoke("insert_text", { text, back });
  // Typed: nothing (picked from a list); saved: the whole text.
  recordUse(c.key, snippetLabel(c.snippet), c.folder, text.length);
}

// --------------------------------------------------------------- untis ---

const today = () => new Date().toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });

/** Offers the overview when the clipboard holds a copied Untis table. */
async function checkUntis() {
  await refreshClipboard();
  const text = getClipboardText();
  const preview = text.includes("Vtr-Nr.")
    ? await invoke<string | null>("untis_overview", { text, day: today() })
    : null;
  untis = preview ? { text, preview } : null;
  if (tab === "snippets") filter();
}

async function insertUntis() {
  if (!untis) return;
  const values = await askFields(
    { text: "[[Tag]]", vars: [], formFields: { Tag: { default: today() } } },
    "Einfügen",
  );
  if (values === null) {
    search.focus();
    return;
  }
  const text = await invoke<string | null>("untis_overview", { text: untis.text, day: values.Tag ?? "" });
  if (text) await invoke("insert_text", { text });
}

// ------------------------------------------------------------- history ---

async function loadHistory() {
  const list = await invoke<Entry[]>("history_list");
  // Pinned first, then newest first.
  entries = list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.time - a.time);
  if (tab === "history") filter();
}

/** "vor 5 min", "gestern 14:05", "28.11. 09:12". */
function when(time: number): string {
  const d = new Date(time);
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return "gerade eben";
  if (minutes < 60) return `vor ${minutes} min`;
  const clock = d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `heute ${clock}`;
  const yesterday = new Date(today.getTime() - 86400000);
  if (d.toDateString() === yesterday.toDateString()) return `gestern ${clock}`;
  return `${d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })} ${clock}`;
}

const entryTitle = (e: Entry) =>
  e.kind === "image" ? `Bild · ${e.width} × ${e.height}` : e.text.replace(/\s+/g, " ").trim();

const imageUrl = (e: Entry) => storedImageUrl(`history-${e.id}.png`);

async function pinEntry(e: Entry) {
  await invoke("history_pin", { id: e.id, pinned: !e.pinned });
  await loadHistory();
}

/** Image entry → editor, to annotate it. */
async function openInEditor(e: Entry) {
  if (e.kind !== "image") return;
  close(false);
  await invoke("history_open_editor", { id: e.id });
}

/** Text entry → new snippet in the snippets window. */
async function saveAsSnippet(e: Entry) {
  if (e.kind !== "text") return;
  close(false);
  await invoke("new_snippet_from_text", { text: e.text });
}

async function deleteEntry(e: Entry) {
  const index = selected;
  await invoke("history_delete", { id: e.id });
  await loadHistory();
  selected = Math.max(0, Math.min(index, visible.length - 1));
  updateSelection();
}

/** Footer hint for switching tabs, e.g. "⌘⇧ + B/V/E". */
function showTabHint(pickerShortcut: string) {
  const mods = formatModifiers(pickerShortcut) || formatModifiers(SHORTCUT_DEFAULTS.picker);
  $("tab-keys").textContent = `${mods}B/V/E`;
}

/**
 * Cmd/Ctrl together with Shift or Alt plus B, V or E switches the tab, so
 * holding the picker shortcut's modifiers and pressing a letter goes
 * straight to Bausteine, Verlauf or Emoji. Plain letters stay search text.
 */
function tabKey(e: KeyboardEvent): Tab | null {
  if (!(e.metaKey || e.ctrlKey) || !(e.shiftKey || e.altKey)) return null;
  return TAB_KEYS[e.code] ?? null;
}

// ---------------------------------------------------------------- list ---

const isEntry = (item: Choice | Entry | Special): item is Entry => "kind" in item;
const isSpecial = (item: Choice | Entry | Special): item is Special => "special" in item;

function setTab(next: Tab) {
  tab = next;
  search.placeholder = PLACEHOLDERS[tab];
  $("body").hidden = tab === "emoji";
  $("emoji-view").hidden = tab !== "emoji";
  $("collect-hint").hidden = tab !== "emoji";
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) =>
    b.setAttribute("aria-selected", String(b.dataset.tab === tab)),
  );
  $("manage").hidden = tab !== "snippets";
  filter();
}

function filter() {
  const q = search.value.trim().toLowerCase();
  if (tab === "emoji") {
    renderEmojis(q);
    // First use: show the table once it is loaded.
    void loadEmojis().then(() => {
      if (tab === "emoji" && search.value.trim().toLowerCase() === q) renderEmojis(q);
    });
    return;
  }
  if (tab === "history") {
    visible = q ? entries.filter((e) => e.kind === "text" && e.text.toLowerCase().includes(q)) : entries;
  } else if (!q) {
    visible = untis ? [{ special: "untis" }, ...choices] : choices;
  } else {
    // Trigger matches first, then title, then text.
    const score = (c: Choice) => {
      const s = c.snippet;
      if (allTriggers(s).some((t) => t.toLowerCase().includes(q))) return 3;
      if (snippetLabel(s).toLowerCase().includes(q)) return 2;
      if (s.text.toLowerCase().includes(q) || c.folder.toLowerCase().includes(q)) return 1;
      return 0;
    };
    visible = choices
      .map((c) => ({ c, s: score(c) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.c);
    if (untis && ["vertretung", "untis"].some((w) => w.includes(q) || q.includes(w))) {
      visible = [{ special: "untis" }, ...visible];
    }
  }
  selected = 0;
  renderList();
}

function listItem(item: Choice | Entry | Special): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "item";
  button.setAttribute("role", "option");
  button.tabIndex = -1;
  const span = (className: string, text: string) => {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    return el;
  };
  if (isSpecial(item)) {
    button.append(
      span("title", "Vertretungsübersicht einfügen"),
      span("trigger", ""),
      span("folder", "aus der Untis-Kopie in der Zwischenablage"),
    );
  } else if (isEntry(item)) {
    if (item.kind === "image") {
      const img = document.createElement("img");
      img.className = "thumb";
      img.src = imageUrl(item);
      img.alt = "";
      button.classList.add("with-thumb");
      button.append(img);
    }
    button.append(
      span("title", entryTitle(item)),
      span("pinned", item.pinned ? "angeheftet" : ""),
      span("folder", when(item.time)),
    );
  } else {
    button.append(
      span("title", snippetLabel(item.snippet)),
      span("trigger", item.snippet.trigger),
      span("folder", item.folder),
    );
  }
  return button;
}

function renderList() {
  const list = $("list");
  list.replaceChildren();
  visible.forEach((item, i) => {
    const button = listItem(item);
    button.addEventListener("mousemove", () => {
      if (selected !== i) {
        selected = i;
        updateSelection();
      }
    });
    button.addEventListener("click", () => void insert());
    list.append(button);
  });
  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    const all = tab === "history" ? entries : choices;
    empty.textContent =
      search.value.trim() && all.length
        ? "Nichts gefunden."
        : tab === "history"
          ? "Noch nichts kopiert – oder der Verlauf ist in den Einstellungen ausgeschaltet."
          : "Noch keine Bausteine.";
    list.append(empty);
  }
  updateSelection();
}

function updateSelection() {
  const items = $("list").querySelectorAll<HTMLElement>(".item");
  items.forEach((el, i) => el.setAttribute("aria-selected", String(i === selected)));
  items[selected]?.scrollIntoView({ block: "nearest" });

  const item = visible[selected];
  const preview = $("preview");
  preview.replaceChildren();
  $("entry-actions").hidden = !item || !isEntry(item);
  if (!item) {
    $("preview-title").textContent = "";
    return;
  }
  if (isSpecial(item)) {
    $("preview-title").textContent = "Vorschau – ↩ fragt nach dem Tag";
    preview.textContent = untis?.preview ?? "";
    return;
  }
  if (isEntry(item)) {
    $("preview-title").textContent = when(item.time);
    $("pin").textContent = item.pinned ? "Lösen" : "Anheften";
    $("open-editor").hidden = item.kind !== "image";
    $("to-snippet").hidden = item.kind !== "text";
    if (item.kind === "image") {
      const img = document.createElement("img");
      img.src = imageUrl(item);
      img.alt = entryTitle(item);
      preview.append(img);
    } else {
      preview.textContent = item.text;
    }
    return;
  }
  $("preview-title").textContent = `${item.folder}${item.uses ? ` · ${item.uses}× verwendet` : ""}`;
  for (const part of render(item.snippet.text, item.snippet.vars).split(/(\[\[[^[\]\n]+\]\]|\$\|\$)/g)) {
    const field = /^\[\[([^[\]\n]+)\]\]$/.exec(part);
    if (part === CURSOR_MARK) {
      preview.append(cursorMark());
    } else if (field) {
      const mark = document.createElement("mark");
      mark.textContent = field[1].trim().replace(/_/g, " ");
      preview.append(mark);
    } else {
      preview.append(part);
    }
  }
}

async function insert() {
  const item = visible[selected];
  if (!item || busy) return;
  busy = true;
  try {
    if (isSpecial(item)) await insertUntis();
    else if (isEntry(item)) await invoke("insert_history", { id: item.id });
    else await insertSnippet(item);
  } catch (e) {
    console.error(e);
  } finally {
    busy = false;
  }
}

/** `restore`: give the focus back to the previous app (Esc). */
function close(restore = true) {
  void invoke("hide_picker", { restore });
}

// ---------------------------------------------------------------- init ---

search.addEventListener("input", filter);
window.addEventListener("keydown", (e) => {
  if (busy) return;
  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  const item = visible[selected];
  if (e.key === "Escape") {
    e.preventDefault();
    close();
  } else if (tabKey(e)) {
    // Also keeps Ctrl+Alt+E (AltGr+E) from typing "€".
    e.preventDefault();
    setTab(tabKey(e)!);
  } else if (e.key === "Tab") {
    e.preventDefault();
    const step = e.shiftKey ? TABS.length - 1 : 1;
    setTab(TABS[(TABS.indexOf(tab) + step) % TABS.length]);
  } else if (tab === "emoji") {
    if (emojiKey(e, !search.value)) e.preventDefault();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    selected = Math.max(0, Math.min(visible.length - 1, selected + step));
    updateSelection();
  } else if (e.key === "Enter") {
    e.preventDefault();
    void insert();
  } else if (mod && e.key.toLowerCase() === "p" && item && isEntry(item)) {
    e.preventDefault();
    void pinEntry(item);
  } else if (mod && e.key.toLowerCase() === "o" && item && isEntry(item)) {
    e.preventDefault();
    void openInEditor(item);
  } else if (mod && e.key.toLowerCase() === "s" && item && isEntry(item)) {
    e.preventDefault();
    void saveAsSnippet(item);
  } else if (mod && e.key === "Backspace" && item && isEntry(item)) {
    e.preventDefault();
    void deleteEntry(item);
  }
});
document.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) =>
  b.addEventListener("click", () => {
    setTab(b.dataset.tab as Tab);
    search.focus();
  }),
);
$("pin").addEventListener("click", () => {
  const item = visible[selected];
  if (item && isEntry(item)) void pinEntry(item);
});
$("open-editor").addEventListener("click", () => {
  const item = visible[selected];
  if (item && isEntry(item)) void openInEditor(item);
});
$("to-snippet").addEventListener("click", () => {
  const item = visible[selected];
  if (item && isEntry(item)) void saveAsSnippet(item);
});
$("delete").addEventListener("click", () => {
  const item = visible[selected];
  if (item && isEntry(item)) void deleteEntry(item);
});
$("manage").addEventListener("click", () => {
  close(false);
  void showSnippets();
});

// Clicking elsewhere closes the picker, like Spotlight. Without the focus,
// no text field may keep it: a blinking caret makes WebKit redraw the
// hidden window all the time (high energy use).
let lastFocused: HTMLElement | null = null;
void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
  if (focused) {
    (lastFocused ?? search).focus();
    return;
  }
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  lastFocused?.blur();
  if (!busy) close(false);
});

void listen<{ trigger: string; separator: string | null }>("expand", (e) =>
  void expand(e.payload.trigger, e.payload.separator),
);
// Snippets or settings changed (e.g. in the snippets window).
void listen("settings-changed", () => void load());
void listen("history-changed", () => void loadHistory());

void listen<Tab>("picker-shown", (e) => {
  search.value = "";
  resetEmojis();
  setTab(TABS.includes(e.payload) ? e.payload : "snippets");
  search.focus();
  void load();
  void loadHistory();
  void checkUntis();
});

setTab("snippets");
void load();
void loadHistory();
