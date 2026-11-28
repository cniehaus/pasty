// Settings window: own stamp templates and the shared templates folder.

import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  type Settings,
  type Template,
  PLACEHOLDERS,
  SHARED_FILE,
  fillTemplate,
  loadSettings,
  loadSharedTemplates,
  saveSettings,
  templateLabel,
} from "./stamp";

const SAVE_DELAY_MS = 400;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let settings: Settings = { templates: [], sharedFolder: "" };
let saveTimer: number | undefined;
/** Textarea that placeholder chips insert into. */
let lastTextarea: HTMLTextAreaElement | null = null;

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveSettings(settings), SAVE_DELAY_MS);
}

function flushSave() {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  void saveSettings(settings);
}

// ------------------------------------------------------- own templates ---

function renderPlaceholders() {
  const box = $("placeholders");
  for (const p of PLACEHOLDERS) {
    const chip = document.createElement("button");
    chip.textContent = `{${p.name}}`;
    chip.title = `z. B. ${p.description}`;
    // Keep the focus (and cursor) in the textarea.
    chip.addEventListener("mousedown", (e) => e.preventDefault());
    chip.addEventListener("click", () => insertPlaceholder(`{${p.name}}`));
    box.append(chip);
  }
}

function insertPlaceholder(text: string) {
  const area = lastTextarea ?? document.querySelector<HTMLTextAreaElement>("#templates textarea");
  if (!area) return;
  area.focus();
  area.setRangeText(text, area.selectionStart, area.selectionEnd, "end");
  area.dispatchEvent(new Event("input"));
}

function renderTemplates() {
  const list = $("templates");
  list.replaceChildren();
  if (settings.templates.length === 0) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "Noch keine eigenen Vorlagen.";
    list.append(empty);
  }
  settings.templates.forEach((t, index) => {
    const card = document.createElement("div");
    card.className = "template";

    const name = document.createElement("input");
    name.className = "name";
    name.placeholder = "Name, z. B. Eingangsstempel";
    name.value = t.name;
    name.setAttribute("aria-label", "Name der Vorlage");

    const remove = document.createElement("button");
    remove.className = "remove";
    remove.textContent = "Löschen";

    const text = document.createElement("textarea");
    text.rows = Math.max(2, t.text.split("\n").length);
    text.placeholder = "Text, z. B. Eingegangen am {datum}";
    text.value = t.text;
    text.setAttribute("aria-label", "Text der Vorlage");

    const preview = document.createElement("div");
    preview.className = "preview";
    const updatePreview = () => (preview.textContent = fillTemplate(t.text) || "–");
    updatePreview();

    name.addEventListener("input", () => {
      t.name = name.value;
      scheduleSave();
    });
    text.addEventListener("input", () => {
      t.text = text.value;
      updatePreview();
      scheduleSave();
    });
    text.addEventListener("focus", () => (lastTextarea = text));
    remove.addEventListener("click", () => {
      settings.templates.splice(index, 1);
      lastTextarea = null;
      renderTemplates();
      scheduleSave();
    });

    card.append(name, remove, text, preview);
    list.append(card);
  });
}

function addTemplate() {
  settings.templates.push({ name: "", text: "" });
  renderTemplates();
  scheduleSave();
  const names = document.querySelectorAll<HTMLInputElement>("#templates .name");
  names[names.length - 1]?.focus();
}

async function exportTemplates() {
  const templates = settings.templates.filter((t) => t.text.trim());
  if (templates.length === 0) {
    showStatus("Es gibt noch keine eigenen Vorlagen zum Speichern.", true);
    return;
  }
  const folder = settings.sharedFolder.trim();
  const path = await save({
    defaultPath: folder ? `${folder}/${SHARED_FILE}` : SHARED_FILE,
    filters: [{ name: "Pasta-Vorlagen", extensions: ["json"] }],
  });
  if (!path) return;
  try {
    await invoke("export_templates", { path, templates });
    showStatus(`${templates.length} Vorlage(n) gespeichert in ${path}.`);
    if (folder) void reloadShared();
  } catch (e) {
    showStatus(`Speichern fehlgeschlagen: ${e}`, true);
  }
}

// ---------------------------------------------------- shared templates ---

function showStatus(message: string, error = false) {
  const status = $("status");
  status.textContent = message;
  status.classList.toggle("error", error);
}

function renderShared(templates: Template[]) {
  const list = $("shared");
  list.replaceChildren();
  for (const t of templates) {
    const card = document.createElement("div");
    card.className = "template";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = templateLabel(t);
    const preview = document.createElement("div");
    preview.className = "preview";
    preview.textContent = fillTemplate(t.text);
    card.append(name, preview);
    list.append(card);
  }
}

async function reloadShared() {
  if (!settings.sharedFolder.trim()) {
    showStatus("");
    renderShared([]);
    return;
  }
  showStatus("Wird gelesen …");
  const shared = await loadSharedTemplates();
  showStatus(shared.status, !shared.ok);
  renderShared(shared.templates);
}

async function setFolder(folder: string) {
  settings.sharedFolder = folder.trim();
  $<HTMLInputElement>("folder").value = settings.sharedFolder;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  // Save first: the shared templates are read from the saved folder.
  await saveSettings(settings);
  await reloadShared();
}

async function pickFolder() {
  const folder = await open({ directory: true, defaultPath: settings.sharedFolder || undefined });
  if (typeof folder === "string") await setFolder(folder);
}

// ---------------------------------------------------------------- init ---

async function init() {
  settings = await loadSettings();
  renderPlaceholders();
  renderTemplates();
  $<HTMLInputElement>("folder").value = settings.sharedFolder;

  $("add").addEventListener("click", addTemplate);
  $("export").addEventListener("click", () => void exportTemplates());
  $("pick").addEventListener("click", () => void pickFolder());
  $("reload").addEventListener("click", () => void reloadShared());
  $<HTMLInputElement>("folder").addEventListener("change", (e) => void setFolder((e.target as HTMLInputElement).value));
  window.addEventListener("beforeunload", flushSave);
  // Closing the window may not wait for a pending save.
  window.addEventListener("blur", flushSave);

  await reloadShared();
}

init().catch((e) => showStatus(`Einstellungen konnten nicht geladen werden: ${e}`, true));
