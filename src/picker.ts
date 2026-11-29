// Picker window: search a snippet, Enter inserts it into the app that was
// active before (see picker.rs / paste.rs). Most used snippets come first.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { askFields } from "./fields-dialog";
import {
  type Snippet,
  allTriggers,
  refreshClipboard,
  useProfile,
  triggerSpecs,
  choiceVars,
  inputFields,
  loadLibrary,
  loadSharedSnippets,
  recordUse,
  render,
  showSnippets,
  snippetLabel,
  statsKey,
} from "./snippet-model";

interface Choice {
  snippet: Snippet;
  folder: string;
  key: string;
  uses: number;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const search = $<HTMLInputElement>("search");

let choices: Choice[] = [];
let visible: Choice[] = [];
let selected = 0;
/** While the input fields dialog is open, losing focus must not close. */
let busy = false;

async function load() {
  const [library, shared, stats] = await Promise.all([
    loadLibrary(),
    loadSharedSnippets(),
    invoke<{ key: string; count: number }[]>("get_stats", { since: null }),
    useProfile(),
  ]);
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
  filter();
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
    const text = render(template, vars, Date.now(), values);
    await invoke("insert_text", { text: text + (separator ?? "") });
    recordUse(c.key, snippetLabel(c.snippet), c.folder, text.length - trigger.length);
  } catch (e) {
    console.error(e);
  } finally {
    busy = false;
  }
}

/** Trigger matches first, then title, then text. */
function filter() {
  const q = search.value.trim().toLowerCase();
  if (!q) {
    visible = choices;
  } else {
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
  }
  selected = 0;
  renderList();
}

function renderList() {
  const list = $("list");
  list.replaceChildren();
  visible.forEach((c, i) => {
    const item = document.createElement("button");
    item.className = "item";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(i === selected));
    item.tabIndex = -1;
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = snippetLabel(c.snippet);
    const trigger = document.createElement("span");
    trigger.className = "trigger";
    trigger.textContent = c.snippet.trigger;
    const folder = document.createElement("span");
    folder.className = "folder";
    folder.textContent = c.folder;
    item.append(title, trigger, folder);
    item.addEventListener("mousemove", () => {
      if (selected !== i) {
        selected = i;
        updateSelection();
      }
    });
    item.addEventListener("click", () => void insert());
    list.append(item);
  });
  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = choices.length ? "Nichts gefunden." : "Noch keine Bausteine.";
    list.append(empty);
  }
  updateSelection();
}

function updateSelection() {
  const items = $("list").querySelectorAll<HTMLElement>(".item");
  items.forEach((el, i) => el.setAttribute("aria-selected", String(i === selected)));
  items[selected]?.scrollIntoView({ block: "nearest" });

  const c = visible[selected];
  $("preview-title").textContent = c ? `${c.folder}${c.uses ? ` · ${c.uses}× verwendet` : ""}` : "";
  const preview = $("preview");
  preview.replaceChildren();
  if (!c) return;
  for (const part of render(c.snippet.text, c.snippet.vars).split(/(\[\[[^[\]\n]+\]\])/g)) {
    const field = /^\[\[([^[\]\n]+)\]\]$/.exec(part);
    if (field) {
      const mark = document.createElement("mark");
      mark.textContent = field[1].trim().replace(/_/g, " ");
      preview.append(mark);
    } else {
      preview.append(part);
    }
  }
}

async function insert() {
  const c = visible[selected];
  if (!c || busy) return;
  busy = true;
  try {
    const values = await askFields({ ...c.snippet, memory: c.key }, "Einfügen");
    if (values === null) {
      search.focus();
      return;
    }
    await refreshClipboard();
    const text = render(c.snippet.text, c.snippet.vars, Date.now(), values);
    await invoke("insert_text", { text });
    // Typed: nothing (picked from a list); saved: the whole text.
    recordUse(c.key, snippetLabel(c.snippet), c.folder, text.length);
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

search.addEventListener("input", filter);
window.addEventListener("keydown", (e) => {
  if (busy) return;
  if (e.key === "Escape") {
    e.preventDefault();
    close();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    selected = Math.max(0, Math.min(visible.length - 1, selected + step));
    updateSelection();
  } else if (e.key === "Enter") {
    e.preventDefault();
    void insert();
  }
});
$("manage").addEventListener("click", () => {
  close(false);
  void showSnippets();
});

// Clicking elsewhere closes the picker, like Spotlight.
void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
  if (!focused && !busy) close(false);
});

void listen<{ trigger: string; separator: string | null }>("expand", (e) =>
  void expand(e.payload.trigger, e.payload.separator),
);
// Snippets or settings changed (e.g. in the snippets window).
void listen("settings-changed", () => void load());

void listen("picker-shown", () => {
  search.value = "";
  search.focus();
  void load();
});

search.focus();
void load();
