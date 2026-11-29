// Small modal asking for the input fields ([[Name]]) and choice variables
// of a snippet before it is used. Field kinds follow espanso's form_fields:
// text (optionally multiline), choice (drop-down), list (several ticks).
// The last value per field is offered again next time.

import "./fields-dialog.css";
import {
  type EspansoField,
  type Var,
  choiceValues,
  choiceVars,
  fieldOptions,
  inputFields,
} from "./snippet-model";

/** What the dialog needs from a snippet. */
export interface FieldSource {
  text: string;
  vars: readonly Var[];
  formFields?: Record<string, EspansoField> | null;
  /** Identifies the snippet for remembered values (trigger or title). */
  memory?: string;
}

const MEMORY_PREFIX = "pasta.field.";

function remembered(source: FieldSource, name: string): string | null {
  if (!source.memory) return null;
  try {
    return localStorage.getItem(`${MEMORY_PREFIX}${source.memory}.${name}`);
  } catch {
    return null;
  }
}

function remember(source: FieldSource, name: string, value: string) {
  if (!source.memory) return;
  try {
    localStorage.setItem(`${MEMORY_PREFIX}${source.memory}.${name}`, value);
  } catch {
    // Storage unavailable: just don't remember.
  }
}

/** A control and how to read its value. */
interface Control {
  name: string;
  element: HTMLElement;
  focus: () => void;
  value: () => string;
}

function textControl(initial: string, multiline: boolean): Omit<Control, "name"> {
  const input = multiline ? document.createElement("textarea") : document.createElement("input");
  if (input instanceof HTMLTextAreaElement) input.rows = 4;
  else input.type = "text";
  input.value = initial;
  return {
    element: input,
    // Select the suggestion, so typing replaces it.
    focus: () => {
      input.focus();
      input.select();
    },
    value: () => input.value,
  };
}

function selectControl(options: { label: string; value: string }[], initial: string): Omit<Control, "name"> {
  const select = document.createElement("select");
  for (const o of options) select.append(new Option(o.label, o.value, false, o.value === initial));
  return { element: select, focus: () => select.focus(), value: () => select.value };
}

function listControl(values: string[], initial: string, separator: string): Omit<Control, "name"> {
  const box = document.createElement("div");
  box.className = "fields-list";
  const ticked = new Set(initial ? initial.split(separator) : []);
  const boxes = values.map((value) => {
    const label = document.createElement("label");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = ticked.has(value);
    label.append(check, value);
    box.append(label);
    return { value, check };
  });
  return {
    element: box,
    focus: () => boxes[0]?.check.focus(),
    // Ticked values in the order written, like espanso.
    value: () => boxes.filter((b) => b.check.checked).map((b) => b.value).join(separator),
  };
}

/**
 * Asks for the input fields and choice variables of a snippet. Resolves to
 * their values by name, to {} when there is nothing to ask, or to null when
 * cancelled.
 */
export function askFields(source: FieldSource, confirmLabel = "Übernehmen"): Promise<Record<string, string> | null> {
  const fields = inputFields(source.text);
  const choices = choiceVars(source.text, source.vars);
  if (fields.length === 0 && choices.length === 0) return Promise.resolve({});

  const controls: Control[] = [];
  for (const name of fields) {
    const o = fieldOptions({ formFields: source.formFields ?? null }, name);
    const last = remembered(source, name);
    let control: Omit<Control, "name">;
    if (o.kind === "choice" && o.values.length > 0) {
      const initial = last !== null && o.values.includes(last) ? last : o.default || o.values[0];
      control = selectControl(o.values.map((v) => ({ label: v, value: v })), initial);
    } else if (o.kind === "list" && o.values.length > 0) {
      control = listControl(o.values, last ?? "", o.separator);
    } else {
      control = textControl(last ?? o.default, o.kind === "multiline");
    }
    controls.push({ name, ...control });
  }
  for (const v of choices) {
    const options = choiceValues(v);
    const last = remembered(source, v.name);
    controls.push({ name: v.name, ...selectControl(options, last ?? options[0]?.value ?? "") });
  }

  const dialog = document.createElement("dialog");
  dialog.className = "fields-dialog";
  const form = document.createElement("form");
  form.method = "dialog";
  const heading = document.createElement("h3");
  heading.textContent = "Bitte ausfüllen";
  form.append(heading);
  for (const c of controls) {
    const row = document.createElement(c.element instanceof HTMLDivElement ? "fieldset" : "label");
    const caption = document.createElement(row instanceof HTMLFieldSetElement ? "legend" : "span");
    caption.textContent = c.name.replace(/_/g, " ");
    row.append(caption, c.element);
    form.append(row);
  }

  const actions = document.createElement("div");
  actions.className = "fields-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Abbrechen";
  const ok = document.createElement("button");
  ok.type = "submit";
  ok.className = "primary";
  ok.textContent = confirmLabel;
  ok.title = "↩ (in mehrzeiligen Feldern ⌘↩ bzw. Strg+↩)";
  actions.append(cancel, ok);
  form.append(actions);
  dialog.append(form);
  document.body.append(dialog);

  return new Promise((resolve) => {
    let result: Record<string, string> | null = null;
    form.addEventListener("submit", () => {
      result = Object.fromEntries(controls.map((c) => [c.name, c.value()]));
      for (const [name, value] of Object.entries(result)) remember(source, name, value);
    });
    // Enter adds a line in multiline fields; Cmd/Ctrl+Enter inserts.
    form.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    cancel.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(result);
    });
    dialog.showModal();
    controls[0].focus();
  });
}
