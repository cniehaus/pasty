import { expect, test, type Page } from "@playwright/test";
import type { FieldSource } from "../../src/fields-dialog";

// The dialog asking for input fields and choices before a snippet is used
// (src/fields-dialog.ts).

const units = "/tests/browser/fixtures/units.ts";
type Units = typeof import("./fixtures/units");

declare global {
  interface Window {
    asked: Promise<Record<string, string> | null>;
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/fixtures/units.html");
});

/** Opens the dialog; the answer is read later with `answer`. */
async function ask(page: Page, source: FieldSource, label?: string) {
  await page.evaluate(async ({ url, source, label }) => {
    const { askFields } = await import(url) as Units;
    window.asked = askFields(source, label);
  }, { url: units, source, label });
}

const answer = (page: Page) => page.evaluate(() => window.asked);
const stored = (page: Page) => page.evaluate(() => Object.fromEntries(
  Object.keys(localStorage).filter((k) => k.startsWith("pasta.field.")).map((k) => [k, localStorage.getItem(k)]),
));

test("nothing to ask resolves at once without a dialog", async ({ page }) => {
  await ask(page, { text: "Kein Feld, nur {{datum}}", vars: [{ name: "datum", type: "date" }] });
  expect(await answer(page)).toEqual({});
  await expect(page.locator("dialog")).toHaveCount(0);
});

test("text fields start with the default, selected, and Enter confirms", async ({ page }) => {
  await ask(page, {
    text: "Hallo [[Ihr_Name]], [[Thema]] [[Ihr_Name]]",
    vars: [],
    formFields: { Ihr_Name: { default: "Team" } },
    memory: ";brief",
  }, "Einfügen");
  const dialog = page.locator("dialog.fields-dialog");
  await expect(dialog.getByRole("heading")).toHaveText("Bitte ausfüllen");
  // Each field once, underscores shown as spaces.
  await expect(dialog.locator("label > span")).toHaveText(["Ihr Name", "Thema"]);
  await expect(dialog.getByRole("button", { name: "Einfügen" })).toBeVisible();
  const name = dialog.getByRole("textbox", { name: "Ihr Name" });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("Team");
  await page.keyboard.type("Maria"); // replaces the selected suggestion
  await dialog.getByRole("textbox", { name: "Thema" }).fill("Zeugnisse");
  await page.keyboard.press("Enter");
  expect(await answer(page)).toEqual({ Ihr_Name: "Maria", Thema: "Zeugnisse" });
  await expect(page.locator("dialog")).toHaveCount(0);
  expect(await stored(page)).toEqual({ "pasta.field.;brief.Ihr_Name": "Maria", "pasta.field.;brief.Thema": "Zeugnisse" });

  // Next time, the last values are suggested instead of the default.
  await ask(page, { text: "[[Ihr_Name]]", vars: [], formFields: { Ihr_Name: { default: "Team" } }, memory: ";brief" });
  await expect(page.getByRole("textbox", { name: "Ihr Name" })).toHaveValue("Maria");
  await expect(page.getByRole("button", { name: "Übernehmen" })).toBeVisible();
  await page.getByRole("button", { name: "Abbrechen" }).click();
  expect(await answer(page)).toBeNull();
});

test("multiline fields take Enter as a new line; Ctrl+Enter confirms", async ({ page }) => {
  await ask(page, { text: "[[Text]]", vars: [], formFields: { Text: { multiline: true } } });
  const text = page.locator("dialog textarea");
  await expect(text).toBeFocused();
  await page.keyboard.type("Zeile 1");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Zeile 2");
  await expect(page.locator("dialog")).toHaveCount(1);
  await page.keyboard.press("Control+Enter");
  expect(await answer(page)).toEqual({ Text: "Zeile 1\nZeile 2" });
});

test("choices, lists and choice variables", async ({ page }) => {
  const source: FieldSource = {
    text: "[[Klasse]] [[Fächer]] {{art}}",
    vars: [{ name: "art", type: "choice", params: { values: [{ label: "Brief", id: "b" }, { label: "Mail", id: "m" }] } }],
    formFields: {
      Klasse: { type: "choice", values: ["5a", "5b", "6a"], default: "5b" },
      Fächer: { type: "list", values: "Deutsch\nMathe\nEnglisch", separator: " + " },
    },
    memory: "plan",
  };
  await ask(page, source);
  const dialog = page.locator("dialog");
  await expect(dialog.getByRole("combobox", { name: "Klasse" })).toHaveValue("5b");
  await expect(dialog.locator("fieldset legend")).toHaveText("Fächer");
  await expect(dialog.getByRole("combobox", { name: "art" })).toHaveValue("b");
  await dialog.getByRole("combobox", { name: "Klasse" }).selectOption("6a");
  // Ticked in another order: the result keeps the written order.
  await dialog.getByRole("checkbox", { name: "Englisch" }).check();
  await dialog.getByRole("checkbox", { name: "Deutsch" }).check();
  await dialog.getByRole("combobox", { name: "art" }).selectOption({ label: "Mail" });
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  expect(await answer(page)).toEqual({ Klasse: "6a", Fächer: "Deutsch + Englisch", art: "m" });

  // Remembered: the choice, the ticks and the variable.
  await ask(page, source);
  await expect(dialog.getByRole("combobox", { name: "Klasse" })).toHaveValue("6a");
  await expect(dialog.getByRole("checkbox", { name: "Deutsch" })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Mathe" })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Englisch" })).toBeChecked();
  await expect(dialog.getByRole("combobox", { name: "art" })).toHaveValue("m");
  await page.keyboard.press("Escape");
  expect(await answer(page)).toBeNull();
});

test("a remembered value that is no longer offered falls back to the default", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("pasta.field.k.Klasse", "7c"));
  await ask(page, {
    text: "[[Klasse]]", vars: [], memory: "k",
    formFields: { Klasse: { type: "choice", values: ["5a", "5b"] } },
  });
  // Without a default, the first value.
  await expect(page.getByRole("combobox", { name: "Klasse" })).toHaveValue("5a");
});

test("cancelling remembers nothing, and without a memory key nothing is stored", async ({ page }) => {
  await ask(page, { text: "[[Name]]", vars: [], memory: "x" });
  await page.keyboard.type("Geheim");
  await page.getByRole("button", { name: "Abbrechen" }).click();
  expect(await answer(page)).toBeNull();
  await ask(page, { text: "[[Name]]", vars: [] });
  await page.keyboard.type("Ohne");
  await page.keyboard.press("Enter");
  expect(await answer(page)).toEqual({ Name: "Ohne" });
  expect(await stored(page)).toEqual({});
});

test("a choice field without values and a list without values become text fields", async ({ page }) => {
  await ask(page, {
    text: "[[A]] [[B]]", vars: [],
    formFields: { A: { type: "choice", default: "frei" }, B: { type: "list" } },
  });
  await expect(page.getByRole("textbox", { name: "A" })).toHaveValue("frei");
  await expect(page.getByRole("textbox", { name: "B" })).toHaveValue("");
  await page.keyboard.press("Enter");
  expect(await answer(page)).toEqual({ A: "frei", B: "" });
});
