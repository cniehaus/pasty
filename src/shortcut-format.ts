// Global shortcuts as accelerator strings ("CmdOrCtrl+Shift+2"), shared
// with Rust (shortcuts.rs): showing them and recording new ones.

export type ShortcutAction = "capture" | "fullScreen" | "lastRegion" | "picker" | "history" | "emoji";

export type Shortcuts = Record<ShortcutAction, string>;

const IS_MAC = navigator.userAgent.includes("Mac");

/** Same as `Shortcuts::default()` in shortcuts.rs. */
export const SHORTCUT_DEFAULTS: Shortcuts = {
  capture: "CmdOrCtrl+Shift+2",
  fullScreen: "CmdOrCtrl+Shift+1",
  lastRegion: "CmdOrCtrl+Alt+Shift+2",
  picker: IS_MAC ? "CmdOrCtrl+Shift+Space" : "Ctrl+Alt+Space",
  // Off: reached from the picker (its modifiers + V or E).
  history: "",
  emoji: "",
};

/** Modifiers of an accelerator for display ("⌘⇧", "Strg+Alt+"). */
export function formatModifiers(accelerator: string): string {
  const mods = accelerator.split("+").slice(0, -1).join("+");
  if (!mods) return "";
  return formatShortcut(`${mods}+X`).slice(0, -1);
}

/** "⌘⇧2" on macOS, "Strg+Umschalt+2" on Windows; "Aus" when empty. */
export function formatShortcut(accelerator: string): string {
  if (!accelerator) return "Aus";
  const parts = accelerator.split("+").map((token) => {
    switch (token.trim().toUpperCase()) {
      case "CMDORCTRL":
      case "COMMANDORCONTROL":
        return IS_MAC ? "⌘" : "Strg";
      case "CMD":
      case "COMMAND":
      case "SUPER":
        return IS_MAC ? "⌘" : "Win";
      case "CTRL":
      case "CONTROL":
        return IS_MAC ? "⌃" : "Strg";
      case "ALT":
      case "OPTION":
        return IS_MAC ? "⌥" : "Alt";
      case "SHIFT":
        return IS_MAC ? "⇧" : "Umschalt";
      case "SPACE":
        return "Leertaste";
      case "PERIOD":
        return ".";
      case "COMMA":
        return ",";
      case "MINUS":
        return "-";
      case "SLASH":
        return "/";
      case "SEMICOLON":
        return ";";
      default:
        return token.replace(/^(Key|Digit)/, "").replace(/^Arrow/, "Pfeil ");
    }
  });
  return IS_MAC ? parts.join("") : parts.join("+");
}

const KEYS = /^(Key[A-Z]|Digit\d|F\d{1,2}|Space|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Minus|Equal|Backquote|Arrow(Up|Down|Left|Right))$/;

/**
 * Accelerator for a key press, or null while only modifiers are held or
 * the combination is unsuitable (needs Cmd/Ctrl/Alt, except F-keys).
 */
export function shortcutFromEvent(e: KeyboardEvent): string | null {
  if (!KEYS.test(e.code)) return null;
  const modifiers: string[] = [];
  if (e.metaKey) modifiers.push(IS_MAC ? "Cmd" : "Super");
  if (e.ctrlKey) modifiers.push("Ctrl");
  if (e.altKey) modifiers.push("Alt");
  if (e.shiftKey) modifiers.push("Shift");
  const strong = e.metaKey || e.ctrlKey || e.altKey;
  if (!strong && !/^F\d/.test(e.code)) return null;
  return [...modifiers, e.code].join("+");
}
