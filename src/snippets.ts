// Snippets window ("Textbausteine"): folders on the left, the snippet list
// in the middle, editing on the right. Statistics and settings replace list
// and editor. Own snippets are saved automatically (as espanso files);
// shared ones are read-only.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  type Library,
  type SharedSnippets,
  type Snippet,
  type Var,
  PRESET_VARS,
  TRIGGER_PREFIX,
  VALID_NAME,
  inputFields,
  loadLibrary,
  loadSharedSnippets,
  localDay,
  newId,
  render as renderSnippet,
  saveLibrary,
  snippetLabel,
  syncPresetVars,
  usedVars,
} from "./snippet-model";

const SAVE_DELAY_MS = 400;
/** Typing speed for "time saved" in the statistics. */
const CHARS_PER_MINUTE = 200;

type View =
  | { kind: "all" }
  | { kind: "folder"; id: string }
  | { kind: "shared"; folder: string | null }
  | { kind: "stats" }
  | { kind: "settings" };

interface StatsEntry {
  key: string;
  title: string;
  folder: string;
  count: number;
  chars: number;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let library: Library = { folders: [], snippets: [], settings: { sharedFolder: "", statsEnabled: true, expandEnabled: true } };
let shared: SharedSnippets = { snippets: [], status: "", ok: true };
let view: View = location.hash === "#einstellungen" ? { kind: "settings" } : { kind: "all" };
let selectedId: string | null = null;
let search = "";
let saveTimer: number | undefined;
let renamingFolder: string | null = null;
let statsDays = 30;

// -------------------------------------------------------------- saving ---

function scheduleSave() {
  $("saved").textContent = "Wird gespeichert …";
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void flushSave(), SAVE_DELAY_MS);
}

async function flushSave() {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  try {
    await saveLibrary(library);
    $("saved").textContent = "Gespeichert";
  } catch (e) {
    $("saved").textContent = `Nicht gespeichert: ${e}`;
  }
}

// --------------------------------------------------------------- model ---

const isShared = (s: Snippet) => s.id.startsWith("shared:");
const byTitle = (a: Snippet, b: Snippet) => snippetLabel(a).localeCompare(snippetLabel(b), "de");
const folderName = (id: string) => library.folders.find((f) => f.id === id)?.name ?? "";

function findSnippet(id: string | null): Snippet | undefined {
  return id ? [...library.snippets, ...shared.snippets].find((s) => s.id === id) : undefined;
}

/** Snippets of the current view, filtered by the search. */
function visibleSnippets(): Snippet[] {
  let list: Snippet[] = [];
  if (view.kind === "all") {
    list = [...library.snippets, ...shared.snippets];
  } else if (view.kind === "folder") {
    const id = view.id;
    list = library.snippets.filter((s) => s.folder === id);
  } else if (view.kind === "shared") {
    const folder = view.folder;
    list = shared.snippets.filter((s) => folder === null || s.folder === folder);
  }
  const q = search.trim().toLowerCase();
  if (q) {
    list = list.filter((s) => [s.title, s.trigger, s.text].some((field) => field.toLowerCase().includes(q)));
  }
  return list.sort(byTitle);
}

/** Problem with the trigger, or "" when fine. */
function triggerProblem(snippet: Snippet): string {
  const trigger = snippet.trigger.trim().toLowerCase();
  if (!trigger) return "";
  if (/\s/.test(trigger)) return "Das Kürzel darf keine Leerzeichen enthalten.";
  const other = [...library.snippets, ...shared.snippets].find(
    (s) => s.id !== snippet.id && s.trigger.trim().toLowerCase() === trigger,
  );
  return other ? `Das Kürzel hat schon „${snippetLabel(other)}“.` : "";
}

/** Problems in the text (field names espanso can't use, unknown variables). */
function textProblem(snippet: Snippet): string {
  const badFields = inputFields(snippet.text).filter((f) => !VALID_NAME.test(f));
  if (badFields.length) {
    return `Feldnamen nur aus Buchstaben, Ziffern und _ (statt Leerzeichen): ${badFields.map((f) => `[[${f}]]`).join(", ")}`;
  }
  const unknown = usedVars(snippet.text).filter((name) => !snippet.vars.some((v) => v.name === name));
  return unknown.length ? `Unbekannte Variable: ${unknown.map((n) => `{{${n}}}`).join(", ")}` : "";
}

// ------------------------------------------------------------- sidebar ---

function folderButton(label: string, count: number | null, current: boolean, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "folder";
  button.setAttribute("aria-current", String(current));
  button.innerHTML = `<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></svg>`;
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = label;
  button.append(name);
  if (count !== null) {
    const badge = document.createElement("span");
    badge.className = "count";
    badge.textContent = String(count);
    button.append(badge);
  }
  button.addEventListener("click", onClick);
  return button;
}

function renderSidebar() {
  const own = $("folders");
  own.replaceChildren(
    folderButton("Alle Bausteine", library.snippets.length + shared.snippets.length, view.kind === "all", () =>
      setView({ kind: "all" }),
    ),
  );
  for (const folder of library.folders) {
    if (renamingFolder === folder.id) {
      own.append(renameField(folder.id, folder.name));
      continue;
    }
    const count = library.snippets.filter((s) => s.folder === folder.id).length;
    const current = view.kind === "folder" && view.id === folder.id;
    const button = folderButton(folder.name, count, current, () => setView({ kind: "folder", id: folder.id }));
    button.title = "Doppelklick zum Umbenennen";
    button.addEventListener("dblclick", () => startRename(folder.id));
    own.append(button);
  }

  const sharedList = $("shared-folders");
  sharedList.replaceChildren();
  if (library.settings.sharedFolder.trim()) {
    const title = document.createElement("div");
    title.className = "group-title";
    title.textContent = "Gemeinsam";
    sharedList.append(title);
    const names = [...new Set(shared.snippets.map((s) => s.folder))].sort((a, b) => a.localeCompare(b, "de"));
    if (names.length > 1) {
      sharedList.append(
        folderButton("Alle gemeinsamen", shared.snippets.length, view.kind === "shared" && view.folder === null, () =>
          setView({ kind: "shared", folder: null }),
        ),
      );
    }
    for (const name of names) {
      const count = shared.snippets.filter((s) => s.folder === name).length;
      sharedList.append(
        folderButton(name, count, view.kind === "shared" && view.folder === name, () =>
          setView({ kind: "shared", folder: name }),
        ),
      );
    }
  }

  $("open-stats").setAttribute("aria-current", String(view.kind === "stats"));
  $("open-settings").setAttribute("aria-current", String(view.kind === "settings"));
}

function renameField(id: string, current: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "folder";
  row.setAttribute("aria-current", "true");
  const input = document.createElement("input");
  input.value = current;
  input.setAttribute("aria-label", "Ordnername");
  let done = false;
  const finish = (apply: boolean) => {
    if (done) return;
    done = true;
    const folder = library.folders.find((f) => f.id === id);
    if (apply && folder && input.value.trim()) {
      folder.name = input.value.trim();
      scheduleSave();
    }
    renamingFolder = null;
    render();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  row.append(input);
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
  return row;
}

function startRename(id: string) {
  renamingFolder = id;
  renderSidebar();
}

function addFolder() {
  const folder = { id: newId(), name: "Neuer Ordner", extra: {} };
  library.folders.push(folder);
  scheduleSave();
  view = { kind: "folder", id: folder.id };
  selectedId = null;
  renamingFolder = folder.id;
  render();
}

function deleteFolder() {
  if (view.kind !== "folder" || library.folders.length <= 1) return;
  const id = view.id;
  if (library.snippets.some((s) => s.folder === id)) return;
  library.folders = library.folders.filter((f) => f.id !== id);
  scheduleSave();
  setView({ kind: "all" });
}

// ---------------------------------------------------------------- list ---

function renderList() {
  const list = $("snippet-list");
  list.replaceChildren();
  const snippets = visibleSnippets();
  const showFolder = view.kind === "all" || (view.kind === "shared" && view.folder === null);

  for (const s of snippets) {
    const item = document.createElement("button");
    item.className = "snippet";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(s.id === selectedId));

    const title = document.createElement("span");
    title.className = "title";
    title.textContent = snippetLabel(s);
    const badge = document.createElement("span");
    if (s.trigger.trim()) {
      badge.className = "badge";
      badge.textContent = s.trigger.trim();
    }
    const excerpt = document.createElement("span");
    excerpt.className = "excerpt";
    excerpt.textContent = s.unsupported ? "Nicht unterstützt" : s.text.replace(/\s+/g, " ").trim() || "–";
    const where = document.createElement("span");
    where.className = "where";
    if (showFolder) where.textContent = isShared(s) ? s.folder : folderName(s.folder);
    item.append(title, badge, excerpt, where);
    item.addEventListener("click", () => select(s.id));
    list.append(item);
  }

  if (snippets.length === 0) {
    const empty = document.createElement("div");
    empty.className = "list-empty";
    empty.textContent = search.trim() ? "Nichts gefunden." : "Noch keine Bausteine.";
    list.append(empty);
  }

  $("list-title").textContent =
    view.kind === "folder" ? folderName(view.id) : view.kind === "shared" ? (view.folder ?? "Alle gemeinsamen") : "Alle Bausteine";
  $<HTMLButtonElement>("add-snippet").disabled = view.kind === "shared";

  const total = library.snippets.length + shared.snippets.length;
  $("list-count").textContent =
    view.kind === "all" ? `${total} insgesamt` : `${snippets.length} in diesem Ordner · ${total} insgesamt`;

  $("folder-actions").hidden = view.kind !== "folder";
  if (view.kind === "folder") {
    const id = view.id;
    const hasSnippets = library.snippets.some((s) => s.folder === id);
    const deleteButton = $<HTMLButtonElement>("delete-folder");
    deleteButton.disabled = hasSnippets || library.folders.length <= 1;
    deleteButton.title = hasSnippets
      ? "Erst die Bausteine löschen oder in einen anderen Ordner verschieben."
      : library.folders.length <= 1
        ? "Mindestens ein Ordner bleibt bestehen."
        : "";
  }
}

function select(id: string | null) {
  selectedId = id;
  renderList();
  renderEditor();
}

function addSnippet() {
  if (view.kind !== "all" && view.kind !== "folder") return;
  const folder = view.kind === "folder" ? view.id : library.folders[0].id;
  const snippet: Snippet = {
    id: newId(),
    title: "",
    trigger: "",
    text: "",
    vars: [],
    formFields: null,
    extra: {},
    folder,
    unsupported: "",
  };
  library.snippets.push(snippet);
  scheduleSave();
  search = "";
  $<HTMLInputElement>("search").value = "";
  select(snippet.id);
  renderSidebar();
  $("title").focus();
}

function deleteSnippet() {
  const s = findSnippet(selectedId);
  if (!s || isShared(s)) return;
  library.snippets = library.snippets.filter((x) => x.id !== s.id);
  scheduleSave();
  select(null);
  renderSidebar();
}

/** Copies a shared snippet into the first own folder (without trigger,
 *  which the shared one keeps). */
function copyShared() {
  const s = findSnippet(selectedId);
  if (!s) return;
  const folder = library.folders[0].id;
  const copy: Snippet = { ...structuredClone(s), id: newId(), folder, trigger: "" };
  library.snippets.push(copy);
  scheduleSave();
  view = { kind: "folder", id: folder };
  selectedId = copy.id;
  render();
}

// -------------------------------------------------------------- editor ---

/** The fixed "@@" is shown for empty triggers and those starting with it;
 *  imported ones like ":gruss" are shown as they are. */
const usesPrefix = (s: Snippet) => !s.trigger || s.trigger.startsWith(TRIGGER_PREFIX);

function renderEditor() {
  const s = findSnippet(selectedId);
  $("empty").hidden = !!s;
  $("editor").hidden = !s;
  renderPlaceholders(s);
  if (!s) return;

  const readonly = isShared(s);
  $("readonly-note").hidden = !readonly;
  $("unsupported-note").hidden = !s.unsupported;
  $("unsupported-note").textContent = s.unsupported ? `Pasta kann diesen Baustein nicht verwenden: ${s.unsupported}` : "";
  $("edit-heading").textContent = readonly ? "Gemeinsamer Baustein" : "Baustein bearbeiten";

  const title = $<HTMLInputElement>("title");
  const trigger = $<HTMLInputElement>("trigger");
  const text = $<HTMLTextAreaElement>("text");
  const folder = $<HTMLSelectElement>("folder");
  title.value = s.title;
  $("trigger-prefix").hidden = !usesPrefix(s);
  trigger.value = usesPrefix(s) ? s.trigger.slice(TRIGGER_PREFIX.length) : s.trigger;
  text.value = s.text;
  for (const el of [title, trigger, text]) el.readOnly = readonly;

  folder.replaceChildren();
  if (readonly) {
    folder.append(new Option(s.folder, ""));
  } else {
    for (const f of library.folders) folder.append(new Option(f.name, f.id, false, f.id === s.folder));
  }
  folder.disabled = readonly;
  $("delete-snippet").hidden = readonly;
  updateDerived(s);
}

/** Parts that follow the text: count, preview, checks. */
function updateDerived(s: Snippet) {
  $("char-count").textContent = `${s.text.length} Zeichen`;

  // Preview: variables filled in, input fields marked.
  const preview = $("preview");
  preview.replaceChildren();
  const filled = renderSnippet(s.text, s.vars);
  if (!filled.trim()) {
    preview.textContent = "–";
  } else {
    for (const part of filled.split(/(\[\[[^[\]\n]+\]\])/g)) {
      const field = /^\[\[([^[\]\n]+)\]\]$/.exec(part);
      if (field) {
        const mark = document.createElement("mark");
        mark.textContent = field[1].trim().replace(/_/g, " ");
        mark.title = "Eingabefeld – wird beim Einfügen abgefragt";
        preview.append(mark);
      } else {
        preview.append(part);
      }
    }
  }

  const problem = triggerProblem(s);
  const hint = $("trigger-hint");
  hint.classList.toggle("error", !!problem);
  hint.textContent =
    problem ||
    "Das Kürzel irgendwo tippen – Pasta ersetzt es durch den Baustein. Oder ⌘⇧Leertaste (Windows: Strg+Umschalt+Leertaste) und suchen.";

  const textIssue = isShared(s) ? "" : textProblem(s);
  $("text-problem").hidden = !textIssue;
  $("text-problem").textContent = textIssue;
}

function editSelected(change: Partial<Snippet>) {
  const s = findSnippet(selectedId);
  if (!s || isShared(s)) return;
  Object.assign(s, change);
  if ("text" in change) s.vars = syncPresetVars(s.text, s.vars);
  scheduleSave();
  updateDerived(s);
  renderList();
  if ("folder" in change) renderSidebar();
  if ("text" in change) renderPlaceholders(s);
}

/** Variable cards: presets, input field, and the snippet's own variables. */
function renderPlaceholders(s: Snippet | undefined) {
  const box = $("placeholders");
  box.replaceChildren();
  const enabled = !!s && !isShared(s);
  const card = (name: string, description: string, code: string, insert: () => void) => {
    const button = document.createElement("button");
    button.className = "placeholder";
    button.disabled = !enabled;
    button.innerHTML = `<span class="name"></span><span class="plus">+</span><span class="description"></span><code></code>`;
    button.querySelector(".name")!.textContent = name;
    button.querySelector(".description")!.textContent = description;
    button.querySelector("code")!.textContent = code;
    // Keep the cursor in the text field.
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", insert);
    box.append(button);
  };
  for (const p of PRESET_VARS) {
    card(p.title, `z. B. ${p.example}`, `{{${p.var.name}}}`, () => insertAtCursor(`{{${p.var.name}}}`));
  }
  card("Eingabefeld", "Wird beim Einfügen abgefragt, z. B. Name oder Thema", "[[Name]]", () =>
    insertAtCursor("[[Feldname]]", "Feldname"),
  );
  // Variables defined in the snippet itself (e.g. from espanso files).
  const presetNames = PRESET_VARS.map((p) => p.var.name);
  for (const v of s?.vars.filter((x: Var) => !presetNames.includes(x.name)) ?? []) {
    card(v.name, `Variable dieses Bausteins (${v.type})`, `{{${v.name}}}`, () => insertAtCursor(`{{${v.name}}}`));
  }
}

/** Inserts into the text at the cursor; selects `select` within it, if given. */
function insertAtCursor(snippetText: string, select?: string) {
  const text = $<HTMLTextAreaElement>("text");
  if (text.readOnly) return;
  text.focus();
  const start = text.selectionStart;
  text.setRangeText(snippetText, start, text.selectionEnd, "end");
  if (select) {
    const at = start + snippetText.indexOf(select);
    text.setSelectionRange(at, at + select.length);
  }
  editSelected({ text: text.value });
}

// ---------------------------------------------------------- statistics ---

async function renderStats() {
  document.querySelectorAll<HTMLElement>("#stats-period [data-days]").forEach((b) => {
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(Number(b.dataset.days) === statsDays));
  });
  const since = statsDays > 0 ? localDay(new Date(Date.now() - (statsDays - 1) * 86400000)) : null;
  const entries = await invoke<StatsEntry[]>("get_stats", { since });

  const uses = entries.reduce((n, e) => n + e.count, 0);
  const chars = entries.reduce((n, e) => n + e.chars, 0);
  $("total-uses").textContent = uses.toLocaleString("de-DE");
  $("total-chars").textContent = chars.toLocaleString("de-DE");
  const minutes = chars / CHARS_PER_MINUTE;
  $("total-time").textContent = minutes < 60 ? `${Math.round(minutes)} min` : `${(minutes / 60).toLocaleString("de-DE", { maximumFractionDigits: 1 })} h`;

  const rows = $("stats-rows");
  rows.replaceChildren();
  for (const e of entries.slice(0, 50)) {
    const tr = document.createElement("tr");
    const cells = [e.title, e.folder, e.count.toLocaleString("de-DE"), e.chars.toLocaleString("de-DE")];
    cells.forEach((value, i) => {
      const td = document.createElement("td");
      td.textContent = value;
      if (i === 1) td.className = "muted";
      if (i >= 2) td.className = "number";
      tr.append(td);
    });
    rows.append(tr);
  }
  $("stats-empty").hidden = entries.length > 0;
  $("stats-off").hidden = library.settings.statsEnabled;
}

/** Asks once more before deleting: the button turns into "Wirklich löschen?". */
function clearStats() {
  const button = $<HTMLButtonElement>("clear-stats");
  if (button.dataset.confirm !== "true") {
    button.dataset.confirm = "true";
    button.textContent = "Wirklich löschen?";
    window.setTimeout(() => {
      button.dataset.confirm = "";
      button.textContent = "Statistik löschen";
    }, 4000);
    return;
  }
  button.dataset.confirm = "";
  button.textContent = "Statistik löschen";
  void invoke("clear_stats").then(renderStats);
}

// ------------------------------------------------------------ settings ---

async function reloadShared() {
  const status = $("shared-status");
  if (library.settings.sharedFolder.trim()) status.textContent = "Wird gelesen …";
  shared = await loadSharedSnippets();
  status.textContent = shared.status;
  status.classList.toggle("error", !shared.ok);
  if (selectedId?.startsWith("shared:") && !findSnippet(selectedId)) selectedId = null;
  render();
}

async function setSharedFolder(folder: string) {
  library.settings.sharedFolder = folder.trim();
  $<HTMLInputElement>("shared-folder").value = library.settings.sharedFolder;
  // Save first: the shared snippets are read from the saved folder.
  clearTimeout(saveTimer);
  saveTimer = undefined;
  await saveLibrary(library);
  await reloadShared();
}

async function pickSharedFolder() {
  const folder = await open({ directory: true, defaultPath: library.settings.sharedFolder || undefined });
  if (typeof folder === "string") await setSharedFolder(folder);
}

async function importFiles() {
  const status = $("files-status");
  const picked = await open({ multiple: true, filters: [{ name: "espanso-Dateien", extensions: ["yml", "yaml"] }] });
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (paths.length === 0) return;
  await flushSave();
  try {
    const names = await invoke<string[]>("import_files", { paths });
    library = await loadLibrary();
    status.textContent = `Übernommen als Ordner: ${names.join(", ")}`;
    render();
  } catch (e) {
    status.textContent = `Übernehmen fehlgeschlagen: ${e}`;
  }
}

async function copyToShared() {
  const status = $("files-status");
  await flushSave();
  try {
    const count = await invoke<number>("copy_to_shared");
    status.textContent = `${count} Datei(en) in den gemeinsamen Ordner kopiert.`;
    await reloadShared();
  } catch (e) {
    status.textContent = String(e);
  }
}

// ---------------------------------------------------------------- view ---

function setView(next: View) {
  view = next;
  const current = findSnippet(selectedId);
  if (!current || !visibleSnippets().includes(current)) selectedId = null;
  render();
}

function render() {
  const wide = view.kind === "settings" || view.kind === "stats";
  $("list-pane").hidden = wide;
  $("edit-pane").hidden = wide;
  $("settings-pane").hidden = view.kind !== "settings";
  $("stats-pane").hidden = view.kind !== "stats";
  renderSidebar();
  if (view.kind === "stats") void renderStats();
  if (!wide) {
    renderList();
    renderEditor();
  }
  $<HTMLButtonElement>("copy-to-shared").disabled = !library.settings.sharedFolder.trim();
}

// ---------------------------------------------------------------- init ---

async function init() {
  library = await loadLibrary();
  $<HTMLInputElement>("shared-folder").value = library.settings.sharedFolder;
  $<HTMLInputElement>("stats-enabled").checked = library.settings.statsEnabled;
  $<HTMLInputElement>("expand-enabled").checked = library.settings.expandEnabled;

  $("add-folder").addEventListener("click", addFolder);
  $("add-snippet").addEventListener("click", addSnippet);
  $("delete-snippet").addEventListener("click", deleteSnippet);
  $("copy-shared").addEventListener("click", copyShared);
  $("rename-folder").addEventListener("click", () => view.kind === "folder" && startRename(view.id));
  $("delete-folder").addEventListener("click", deleteFolder);
  $("open-stats").addEventListener("click", () => setView({ kind: "stats" }));
  $("open-settings").addEventListener("click", () => setView({ kind: "settings" }));
  $<HTMLInputElement>("search").addEventListener("input", (e) => {
    search = (e.target as HTMLInputElement).value;
    renderList();
  });
  $<HTMLInputElement>("title").addEventListener("input", (e) => editSelected({ title: (e.target as HTMLInputElement).value }));
  $<HTMLInputElement>("trigger").addEventListener("input", (e) => {
    const s = findSnippet(selectedId);
    if (!s) return;
    const input = e.target as HTMLInputElement;
    if (usesPrefix(s)) {
      // The prefix is fixed; don't store it twice when typed or pasted.
      if (input.value.startsWith(TRIGGER_PREFIX)) input.value = input.value.slice(TRIGGER_PREFIX.length);
      editSelected({ trigger: input.value ? TRIGGER_PREFIX + input.value : "" });
    } else {
      editSelected({ trigger: input.value });
    }
  });
  $<HTMLTextAreaElement>("text").addEventListener("input", (e) => editSelected({ text: (e.target as HTMLTextAreaElement).value }));
  $<HTMLSelectElement>("folder").addEventListener("change", (e) => editSelected({ folder: (e.target as HTMLSelectElement).value }));
  $("pick-folder").addEventListener("click", () => void pickSharedFolder());
  $("reload-shared").addEventListener("click", () => void reloadShared());
  $<HTMLInputElement>("shared-folder").addEventListener("change", (e) =>
    void setSharedFolder((e.target as HTMLInputElement).value),
  );
  $("open-match-folder").addEventListener("click", () => void invoke("open_match_folder"));
  $("import").addEventListener("click", () => void importFiles());
  $("copy-to-shared").addEventListener("click", () => void copyToShared());
  $<HTMLInputElement>("expand-enabled").addEventListener("change", (e) => {
    library.settings.expandEnabled = (e.target as HTMLInputElement).checked;
    scheduleSave();
  });
  $<HTMLInputElement>("stats-enabled").addEventListener("change", (e) => {
    library.settings.statsEnabled = (e.target as HTMLInputElement).checked;
    scheduleSave();
  });
  document.querySelectorAll<HTMLElement>("#stats-period [data-days]").forEach((b) =>
    b.addEventListener("click", () => {
      statsDays = Number(b.dataset.days);
      void renderStats();
    }),
  );
  $("clear-stats").addEventListener("click", clearStats);

  window.addEventListener("beforeunload", () => void flushSave());
  // Closing the window may not wait for a pending save.
  window.addEventListener("blur", () => void flushSave());
  await listen("show-settings", () => setView({ kind: "settings" }));

  render();
  await reloadShared();
}

init().catch((e) => {
  document.body.textContent = `Textbausteine konnten nicht geladen werden: ${e}`;
});
