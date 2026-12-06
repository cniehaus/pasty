// Settings window (⌘, / Ctrl+,): shortcuts, text snippets (typing, shared
// folder, files) and statistics. Changes are saved right away; other
// windows hear about them through the "settings-changed" event.

import "./context-menu";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  type ShortcutAction,
  SHORTCUT_DEFAULTS,
  formatShortcut,
  shortcutFromEvent,
} from "./shortcut-format";
import {
  type AppInfo,
  type Settings,
  type Var,
  PROFILE_FIELDS,
  VALID_NAME,
  getSettings,
  loadProfile,
  loadSharedSnippets,
  profileValue,
  saveProfile,
  updateSettings,
} from "./snippet-model";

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

// ------------------------------------------------------------- profile ---

/** All global variables of the profile file (also ones Pasta doesn't offer). */
let profile: Var[] = [];
let profileTimer: number | undefined;

/** Sets an echo variable; an empty value removes it. */
function setProfileValue(name: string, value: string) {
  const others = profile.filter((v) => v.name !== name);
  profile = value ? [...others, { name, type: "echo", params: { echo: value } }] : others;
  clearTimeout(profileTimer);
  profileTimer = window.setTimeout(() => void saveProfile(profile), 400);
}

function renderProfile() {
  const box = $("profile");
  box.replaceChildren();
  const fixed = PROFILE_FIELDS.map((f) => f.name);
  const extra = profile.filter((v) => v.type === "echo" && !fixed.includes(v.name)).map((v) => v.name);
  const rows = [
    ...PROFILE_FIELDS.map((f) => ({ name: f.name, title: f.title, example: f.example })),
    ...extra.map((name) => ({ name, title: name, example: "" })),
  ];
  for (const row of rows) {
    const label = document.createElement("label");
    label.textContent = row.title;
    label.htmlFor = `profile-${row.name}`;
    const input = document.createElement("input");
    input.id = `profile-${row.name}`;
    input.type = "text";
    input.placeholder = row.example ? `z. B. ${row.example}` : "";
    input.value = profileValue(profile, row.name);
    input.addEventListener("input", () => setProfileValue(row.name, input.value.trim()));
    const code = document.createElement("code");
    code.textContent = `{{${row.name}}}`;
    box.append(label, input, code);
  }
}

function addProfileField() {
  const input = $<HTMLInputElement>("new-profile-name");
  const error = $("profile-error");
  const name = input.value.trim();
  const taken = [...PROFILE_FIELDS.map((f) => f.name), ...profile.map((v) => v.name)];
  if (!VALID_NAME.test(name)) {
    error.textContent = "Nur Buchstaben, Ziffern und _ – ohne Leerzeichen.";
  } else if (taken.includes(name)) {
    error.textContent = `{{${name}}} gibt es schon.`;
  } else {
    error.textContent = "";
    // An empty value isn't stored, so start with a placeholder text.
    setProfileValue(name, "–");
    input.value = "";
    renderProfile();
    $<HTMLInputElement>(`profile-${name}`).select();
  }
  error.hidden = !error.textContent;
}

// ----------------------------------------------------------- shortcuts ---

const SHORTCUT_TITLES: Record<ShortcutAction, string> = {
  capture: "Bereich aufnehmen",
  fullScreen: "Ganzen Bildschirm aufnehmen",
  lastRegion: "Letzten Bereich erneut aufnehmen",
  picker: "Baustein einfügen",
  history: "Zwischenablage-Verlauf",
  emoji: "Emoji einfügen",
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

/** Saves a shortcut; false (with a message) if Pasta refused it. */
async function applyShortcut(action: ShortcutAction, accelerator: string): Promise<boolean> {
  const error = $("shortcut-error");
  let ok = false;
  try {
    await invoke("set_shortcut", { action, accelerator });
    settings.shortcuts[action] = accelerator;
    error.hidden = true;
    ok = true;
  } catch (e) {
    error.textContent = `${formatShortcut(accelerator)}: ${e}`;
    error.hidden = false;
  }
  renderShortcuts();
  return ok;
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
      // Saving registers all shortcuts again; a refused one doesn't.
      stop(false);
      void applyShortcut(action, accelerator).then((ok) => {
        if (!ok) void invoke("pause_shortcuts", { paused: false });
      });
    }
  };
  const stop = (resume = true) => {
    window.removeEventListener("keydown", onKey, true);
    field.removeEventListener("blur", onBlur);
    stopRecording = null;
    if (resume) {
      void invoke("pause_shortcuts", { paused: false });
      // Only this field: redrawing all would replace the one being clicked
      // (stopping is often caused by a click on another field).
      field.classList.remove("recording");
      field.textContent = formatShortcut(settings.shortcuts[action]);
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

// ----------------------------------------------------- clipboard history ---

function setupHistory() {
  const enabled = $<HTMLInputElement>("history-enabled");
  const days = $<HTMLInputElement>("history-days");
  const max = $<HTMLInputElement>("history-max");
  enabled.checked = settings.historyEnabled;
  days.value = String(settings.historyDays);
  max.value = String(settings.historyMax);
  enabled.addEventListener("change", () => {
    settings.historyEnabled = enabled.checked;
    void save();
  });
  const number = (input: HTMLInputElement, min: number, maxValue: number, fallback: number) => {
    const n = Math.round(Number(input.value));
    const value = Number.isFinite(n) ? Math.min(maxValue, Math.max(min, n)) : fallback;
    input.value = String(value);
    return value;
  };
  days.addEventListener("change", () => {
    settings.historyDays = number(days, 1, 365, 7);
    void save();
  });
  max.addEventListener("change", () => {
    settings.historyMax = number(max, 10, 2000, 200);
    void save();
  });
  void setupExcluded();
  // Asks once more: the button turns into "Wirklich löschen?".
  const clear = $<HTMLButtonElement>("history-clear");
  clear.addEventListener("click", () => {
    if (clear.dataset.confirm !== "true") {
      clear.dataset.confirm = "true";
      clear.textContent = "Wirklich löschen?";
      window.setTimeout(() => {
        clear.dataset.confirm = "";
        clear.textContent = "Verlauf löschen";
      }, 4000);
      return;
    }
    clear.dataset.confirm = "";
    clear.textContent = "Verlauf löschen";
    void invoke("history_clear").then(() => ($("history-status").textContent = "Gelöscht (angeheftete Einträge bleiben)."));
  });
}

/** Apps whose copies the history leaves out. */
async function setupExcluded() {
  const list = $("history-excluded");
  const choice = $<HTMLSelectElement>("excluded-choice");
  const render = () => {
    list.replaceChildren();
    for (const app of settings.historyExcluded) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = app.name;
      const remove = document.createElement("button");
      remove.className = "link";
      remove.textContent = "Entfernen";
      remove.addEventListener("click", () => {
        settings.historyExcluded = settings.historyExcluded.filter((a) => a.id !== app.id);
        render();
        void save();
      });
      li.append(name, remove);
      list.append(li);
    }
    if (!settings.historyExcluded.length) {
      const li = document.createElement("li");
      li.className = "none";
      li.textContent = "Keine Programme ausgeschlossen.";
      list.append(li);
    }
  };
  const fillChoice = async () => {
    const apps = await invoke<AppInfo[]>("running_apps");
    const excluded = new Set(settings.historyExcluded.map((a) => a.id));
    choice.replaceChildren();
    const placeholder = new Option("Programm wählen …", "");
    placeholder.disabled = true;
    placeholder.selected = true;
    choice.append(placeholder);
    for (const app of apps.filter((a) => !excluded.has(a.id))) choice.append(new Option(app.name, app.id));
    return apps;
  };
  let apps = await fillChoice();
  // Apps started meanwhile show up when the list is opened again.
  choice.addEventListener("focus", () => void fillChoice().then((a) => (apps = a)));
  $("excluded-add").addEventListener("click", () => {
    const app = apps.find((a) => a.id === choice.value);
    if (!app) return;
    settings.historyExcluded = [...settings.historyExcluded, app];
    render();
    void save();
    void fillChoice().then((a) => (apps = a));
  });
  render();
}

// ---------------------------------------------------------------- init ---

async function init() {
  settings = await getSettings();
  profile = await loadProfile();
  renderProfile();
  $("add-profile").addEventListener("click", addProfileField);
  $<HTMLInputElement>("new-profile-name").addEventListener("keydown", (e) => {
    if (e.key === "Enter") addProfileField();
  });
  window.addEventListener("blur", () => {
    if (profileTimer !== undefined) {
      clearTimeout(profileTimer);
      profileTimer = undefined;
      void saveProfile(profile);
    }
  });
  settings.shortcuts = { ...SHORTCUT_DEFAULTS, ...settings.shortcuts };
  renderShortcuts();
  $<HTMLInputElement>("shared-folder").value = settings.sharedFolder;
  $<HTMLButtonElement>("copy-to-shared").disabled = !settings.sharedFolder.trim();
  $<HTMLInputElement>("expand-enabled").checked = settings.expandEnabled;
  $<HTMLInputElement>("stats-enabled").checked = settings.statsEnabled;
  $<HTMLInputElement>("debug-mode").checked = settings.debugMode;
  setupHistory();
  const copySize = $<HTMLSelectElement>("copy-max-size");
  copySize.value = String(settings.copyMaxSize ?? 0);
  copySize.addEventListener("change", () => {
    settings.copyMaxSize = Number(copySize.value);
    void save();
  });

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
  $<HTMLInputElement>("debug-mode").addEventListener("change", (e) => {
    settings.debugMode = (e.target as HTMLInputElement).checked;
    void save();
  });

  await reloadShared();
}

init().catch((e) => {
  document.body.textContent = `Einstellungen konnten nicht geladen werden: ${e}`;
});
