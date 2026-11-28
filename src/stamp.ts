// Stamp templates and their placeholders, shared by the editor and the
// settings window. A template is text with placeholders such as {datum};
// they are filled in with the moment the stamp was placed.

import { invoke } from "@tauri-apps/api/core";

export interface Template {
  name: string;
  text: string;
}

export interface SharedTemplates {
  templates: Template[];
  /** Message for the settings window; empty when no folder is set. */
  status: string;
  ok: boolean;
}

export interface Settings {
  templates: Template[];
  sharedFolder: string;
}

/** File name looked up in the shared folder (see settings.rs). */
export const SHARED_FILE = "Pasta-Vorlagen.json";

/** Always available; the first one is the default. */
export const BUILTIN_TEMPLATES: readonly Template[] = [
  { name: "Datum und Uhrzeit", text: "{datum}, {uhrzeit}" },
  { name: "Uhrzeit", text: "{uhrzeit}" },
  { name: "Datum", text: "{datum}" },
  { name: "Langes Datum", text: "{datum-lang}" },
];

/** Placeholder name → value at `date`. Add new placeholders here. */
export const PLACEHOLDERS: readonly { name: string; description: string; value: (date: Date) => string }[] = [
  { name: "datum", description: "28.11.2026", value: (d) => format(d, { day: "2-digit", month: "2-digit", year: "numeric" }) },
  { name: "uhrzeit", description: "14:05", value: (d) => format(d, { hour: "2-digit", minute: "2-digit" }) },
  {
    name: "datum-lang",
    description: "Samstag, 28. November 2026",
    value: (d) => format(d, { weekday: "long", day: "numeric", month: "long", year: "numeric" }),
  },
  { name: "wochentag", description: "Samstag", value: (d) => format(d, { weekday: "long" }) },
  { name: "jahr", description: "2026", value: (d) => String(d.getFullYear()) },
];

function format(date: Date, options: Intl.DateTimeFormatOptions): string {
  return date.toLocaleString("de-DE", options);
}

/** Fills in the placeholders; unknown ones stay as typed. */
export function fillTemplate(text: string, time: number = Date.now()): string {
  const date = new Date(time);
  return text.replace(/\{([^{}]+)\}/g, (match, name: string) => {
    const placeholder = PLACEHOLDERS.find((p) => p.name === name.trim().toLowerCase());
    return placeholder ? placeholder.value(date) : match;
  });
}

/** Label for a template in lists: its name, else its first line. */
export function templateLabel(t: Template): string {
  return t.name.trim() || t.text.split("\n")[0] || "Ohne Namen";
}

export const loadSettings = () => invoke<Settings>("get_settings");
export const saveSettings = (settings: Settings) => invoke("set_settings", { settings });
export const loadSharedTemplates = () => invoke<SharedTemplates>("shared_templates");
