// Settings window (⌘, / Ctrl+,): shortcuts, text snippets (typing, shared
// folder, files) and statistics. Changes are saved right away; other
// windows hear about them through the "settings-changed" event.

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  type ShortcutAction,
  SHORTCUT_DEFAULTS,
  formatShortcut,
  shortcutFromEvent,
} from "./shortcut-format";
import { type Settings, getSettings, loadSharedSnippets, updateSettings } from "./snippet-model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let settings: Settings;

async function save() {
  try {
    await updateSettings(settings);
  } catch (e) {
    showFilesStatus(`Nicht gespeichert: ${e}`);
  }
}

function showFilesStatus(message: string) {
  $("files-status").textContent = message;
}

// ----------------------------------------------------------- shortcuts ---

const SHORTCUT_TITLES: Record<ShortcutAction, string> = {
  capture: "Bereich aufnehmen",
  fullScreen: "Ganzen Bildschirm aufnehmen",
  picker: "Baustein einfügen",
};
/** Stops the recording that is in progress, if any. */
let stopRecording: (() => void) | null = null;

function renderShortcuts() {
  const box = $("shortcuts");
  box.replaceChildren();
  for (const action of Object.keys(SHORTCUT_TITLES) as ShortcutAction[]) {
    const label = document.createElement("span");
    label.textContent = SHORTCUT_TITLES[action];
    const field = document.createElement("button");
    field.className = "shortcut-field";
    field.textContent = formatShortcut(settings.shortcuts[action]);
    field.addEventListener("click", () => recordShortcut(action, field));
    const reset = document.createElement("button");
    reset.className = "link";
    reset.textContent = "Standard";
    reset.addEventListener("click", () => void applyShortcut(action, SHORTCUT_DEFAULTS[action]));
    const off = document.createElement("button");
    off.className = "link";
    off.textContent = "Aus";
    off.addEventListener("click", () => void applyShortcut(action, ""));
    box.append(label, field, reset, off);
  }
}

async function applyShortcut(action: ShortcutAction, accelerator: string) {
  const error = $("shortcut-error");
  try {
    await invoke("set_shortcut", { action, accelerator });
    settings.shortcuts[action] = accelerator;
    error.hidden = true;
  } catch (e) {
    error.textContent = `${formatShortcut(accelerator)}: ${e}`;
    error.hidden = false;
  }
  renderShortcuts();
}

/** Waits for a key combination; the current shortcuts are paused meanwhile. */
function recordShortcut(action: ShortcutAction, field: HTMLButtonElement) {
  stopRecording?.();
  field.classList.add("recording");
  field.textContent = "Kürzel drücken …";
  void invoke("pause_shortcuts", { paused: true });

  const onKey = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") {
      stop();
      return;
    }
    const accelerator = shortcutFromEvent(e);
    if (accelerator) {
      stop(false);
      void applyShortcut(action, accelerator);
    }
  };
  const stop = (resume = true) => {
    window.removeEventListener("keydown", onKey, true);
    field.removeEventListener("blur", onBlur);
    stopRecording = null;
    if (resume) {
      void invoke("pause_shortcuts", { paused: false });
      renderShortcuts();
    }
  };
  const onBlur = () => stop();
  window.addEventListener("keydown", onKey, true);
  field.addEventListener("blur", onBlur);
  stopRecording = () => stop();
}

// ------------------------------------------------------- shared folder ---

async function reloadShared() {
  const status = $("shared-status");
  if (!settings.sharedFolder.trim()) {
    status.textContent = "";
    return;
  }
  status.textContent = "Wird gelesen …";
  const shared = await loadSharedSnippets();
  status.textContent = shared.status;
  status.classList.toggle("error", !shared.ok);
}

async function setSharedFolder(folder: string) {
  settings.sharedFolder = folder.trim();
  $<HTMLInputElement>("shared-folder").value = settings.sharedFolder;
  $<HTMLButtonElement>("copy-to-shared").disabled = !settings.sharedFolder;
  // Save first: the shared snippets are read from the saved folder.
  await save();
  await reloadShared();
}

async function pickSharedFolder() {
  const folder = await open({ directory: true, defaultPath: settings.sharedFolder || undefined });
  if (typeof folder === "string") await setSharedFolder(folder);
}

// --------------------------------------------------------------- files ---

async function importFiles() {
  const picked = await open({ multiple: true, filters: [{ name: "espanso-Dateien", extensions: ["yml", "yaml"] }] });
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (paths.length === 0) return;
  try {
    const names = await invoke<string[]>("import_files", { paths });
    showFilesStatus(`Übernommen als Ordner: ${names.join(", ")}`);
  } catch (e) {
    showFilesStatus(`Übernehmen fehlgeschlagen: ${e}`);
  }
}

async function copyToShared() {
  try {
    const count = await invoke<number>("copy_to_shared");
    showFilesStatus(`${count} Datei(en) in den gemeinsamen Ordner kopiert.`);
    await reloadShared();
  } catch (e) {
    showFilesStatus(String(e));
  }
}

// ---------------------------------------------------------------- init ---

async function init() {
  settings = await getSettings();
  settings.shortcuts = { ...SHORTCUT_DEFAULTS, ...settings.shortcuts };
  renderShortcuts();
  $<HTMLInputElement>("shared-folder").value = settings.sharedFolder;
  $<HTMLButtonElement>("copy-to-shared").disabled = !settings.sharedFolder.trim();
  $<HTMLInputElement>("expand-enabled").checked = settings.expandEnabled;
  $<HTMLInputElement>("stats-enabled").checked = settings.statsEnabled;

  $("pick-folder").addEventListener("click", () => void pickSharedFolder());
  $("reload-shared").addEventListener("click", () => void reloadShared());
  $<HTMLInputElement>("shared-folder").addEventListener("change", (e) =>
    void setSharedFolder((e.target as HTMLInputElement).value),
  );
  $("open-match-folder").addEventListener("click", () => void invoke("open_match_folder"));
  $("import").addEventListener("click", () => void importFiles());
  $("copy-to-shared").addEventListener("click", () => void copyToShared());
  $<HTMLInputElement>("expand-enabled").addEventListener("change", (e) => {
    settings.expandEnabled = (e.target as HTMLInputElement).checked;
    void save();
  });
  $<HTMLInputElement>("stats-enabled").addEventListener("change", (e) => {
    settings.statsEnabled = (e.target as HTMLInputElement).checked;
    void save();
  });

  await reloadShared();
}

init().catch((e) => {
  document.body.textContent = `Einstellungen konnten nicht geladen werden: ${e}`;
});
