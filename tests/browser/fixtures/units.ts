// Pure modules under test, loaded into the page by Vite (the specs import
// this file inside `page.evaluate`, so the code runs in the real browser).

export * as orientation from "../../../src/editor/orientation";
export * as model from "../../../src/editor/model";
export { History } from "../../../src/editor/history";
export * as snippets from "../../../src/snippet-model";
export * as shortcuts from "../../../src/shortcut-format";
export { askFields } from "../../../src/fields-dialog";
