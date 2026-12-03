// Windows: replaces WebView2's own right-click menu (Edge items like
// "Kennwörter importieren", "Neu laden", "Drucken" and no "Wiederholen")
// with a small one for text fields. Elsewhere there is no menu. macOS
// keeps its native menu, which fits there.
//
// Imported once by each page's entry script.

import { invoke } from "@tauri-apps/api/core";

type TextField = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

interface Item {
  label: string;
  keys: string;
  enabled: boolean;
  run: () => void | Promise<void>;
}

const TEXT_INPUT_TYPES = ["text", "search", "email", "url", "tel", "number", "password", ""];

function textField(target: EventTarget | null): TextField | null {
  if (target instanceof HTMLTextAreaElement) return target;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.includes(target.type) ? target : null;
  if (target instanceof HTMLElement) return target.closest<HTMLElement>("[contenteditable]:not([contenteditable=false])");
  return null;
}

function hasSelection(field: TextField): boolean {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    try {
      return (field.selectionStart ?? 0) !== (field.selectionEnd ?? 0);
    } catch {
      // Inputs like "number" have no selection API.
      return false;
    }
  }
  return !(window.getSelection()?.isCollapsed ?? true);
}

function readOnly(field: TextField): boolean {
  return (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && (field.readOnly || field.disabled);
}

function items(field: TextField): Item[] {
  const selected = hasSelection(field);
  const editable = !readOnly(field);
  // execCommand is deprecated but still the only way that keeps the
  // field's own undo history intact.
  const exec = (command: string) => () => void document.execCommand(command);
  return [
    { label: "Rückgängig", keys: "Strg+Z", enabled: editable, run: exec("undo") },
    { label: "Wiederholen", keys: "Strg+Umschalt+Z", enabled: editable, run: exec("redo") },
    { label: "", keys: "", enabled: false, run: () => {} },
    { label: "Ausschneiden", keys: "Strg+X", enabled: editable && selected, run: exec("cut") },
    { label: "Kopieren", keys: "Strg+C", enabled: selected, run: exec("copy") },
    {
      label: "Einfügen",
      keys: "Strg+V",
      enabled: editable,
      run: async () => {
        const text = await invoke<string>("clipboard_text");
        if (text) document.execCommand("insertText", false, text);
      },
    },
    { label: "", keys: "", enabled: false, run: () => {} },
    {
      label: "Alles auswählen",
      keys: "Strg+A",
      enabled: true,
      run: () => {
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
        else document.execCommand("selectAll");
      },
    },
  ];
}

const STYLE = `
.pasta-menu {
  --menu-bg: #ffffff; --menu-text: #1f1f23; --menu-muted: #8a8a92;
  --menu-line: #dcdce1; --menu-hover: rgb(30 136 229 / 0.12);
  position: fixed; z-index: 2147483647; min-width: 220px; padding: 4px;
  background: var(--menu-bg); color: var(--menu-text);
  border: 1px solid var(--menu-line); border-radius: 8px;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.18);
  font: 13px system-ui, "Segoe UI", sans-serif;
}
@media (prefers-color-scheme: dark) {
  .pasta-menu {
    --menu-bg: #2b2b30; --menu-text: #ececf0; --menu-muted: #8d8d96;
    --menu-line: #3d3d44; --menu-hover: rgb(30 136 229 / 0.3);
  }
}
.pasta-menu button {
  display: flex; justify-content: space-between; gap: 24px; width: 100%;
  padding: 6px 10px; border: 0; border-radius: 5px; background: none;
  color: inherit; font: inherit; text-align: left; cursor: default;
}
.pasta-menu button:not(:disabled):hover { background: var(--menu-hover); }
.pasta-menu button:disabled { color: var(--menu-muted); }
.pasta-menu .keys { color: var(--menu-muted); }
.pasta-menu hr { margin: 4px 6px; border: 0; border-top: 1px solid var(--menu-line); }
`;

let menu: HTMLElement | null = null;

function close() {
  menu?.remove();
  menu = null;
}

function open(field: TextField, x: number, y: number) {
  close();
  menu = document.createElement("div");
  menu.className = "pasta-menu";
  menu.setAttribute("role", "menu");
  // Keep the focus (and selection) in the text field.
  menu.addEventListener("mousedown", (e) => e.preventDefault());
  for (const item of items(field)) {
    if (!item.label) {
      menu.append(document.createElement("hr"));
      continue;
    }
    const button = document.createElement("button");
    button.setAttribute("role", "menuitem");
    button.disabled = !item.enabled;
    const label = document.createElement("span");
    label.textContent = item.label;
    const keys = document.createElement("span");
    keys.className = "keys";
    keys.textContent = item.keys;
    button.append(label, keys);
    button.addEventListener("click", () => {
      close();
      field.focus();
      void item.run();
    });
    menu.append(button);
  }
  document.body.append(menu);
  // Keep it inside the window.
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
}

if (!navigator.userAgent.includes("Mac")) {
  const style = document.createElement("style");
  style.textContent = STYLE;
  document.head.append(style);

  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const field = textField(e.target);
    if (field) open(field, e.clientX, e.clientY);
    else close();
  });
  document.addEventListener("mousedown", (e) => {
    if (menu && !menu.contains(e.target as Node)) close();
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (menu && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    },
    true,
  );
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
}
