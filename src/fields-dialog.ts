// Small modal asking for the input fields ([[Name]]) and choices of a
// snippet before it is used.

import { type Var, choiceValues, choiceVars, inputFields } from "./snippet-model";

/**
 * Asks for the input fields and choice variables of a snippet. Resolves to
 * their values by name, to {} when there is nothing to ask, or to null when
 * cancelled.
 */
export function askFields(text: string, vars: readonly Var[], confirmLabel = "Übernehmen"): Promise<Record<string, string> | null> {
  const fields = inputFields(text);
  const choices = choiceVars(text, vars);
  if (fields.length === 0 && choices.length === 0) return Promise.resolve({});

  const dialog = document.createElement("dialog");
  dialog.className = "fields-dialog";
  const form = document.createElement("form");
  form.method = "dialog";

  const heading = document.createElement("h3");
  heading.textContent = "Bitte ausfüllen";
  form.append(heading);

  const controls: { name: string; control: HTMLInputElement | HTMLSelectElement }[] = [];
  const row = (name: string, control: HTMLInputElement | HTMLSelectElement) => {
    const label = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = name.replace(/_/g, " ");
    label.append(caption, control);
    form.append(label);
    controls.push({ name, control });
  };
  for (const name of fields) {
    const input = document.createElement("input");
    input.type = "text";
    row(name, input);
  }
  for (const v of choices) {
    const select = document.createElement("select");
    for (const option of choiceValues(v)) select.append(new Option(option.label, option.value));
    row(v.name, select);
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
  actions.append(cancel, ok);
  form.append(actions);
  dialog.append(form);
  document.body.append(dialog);

  return new Promise((resolve) => {
    let result: Record<string, string> | null = null;
    form.addEventListener("submit", () => {
      result = Object.fromEntries(controls.map(({ name, control }) => [name, control.value]));
    });
    cancel.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(result);
    });
    dialog.showModal();
    controls[0].control.focus();
  });
}
