// Generates src/emoji-data.json (German names and search terms) from
// emojibase-data. Run after updating emojibase-data:
//   node scripts/build-emoji.mjs
//
// Leaves out skin tone components and emojis newer than Unicode Emoji 15.1,
// which Windows 11 and older macOS fonts can't show.

import { readFileSync, writeFileSync } from "node:fs";

const read = (file) => JSON.parse(readFileSync(new URL(`../node_modules/emojibase-data/de/${file}`, import.meta.url)));
const MAX_VERSION = 15.1;
const COMPONENT_GROUP = 2;

const versions = new Map(read("data.json").map((e) => [e.hexcode, e.version]));
const groups = read("messages.json")
  .groups.filter((g) => g.order !== COMPONENT_GROUP)
  .map((g) => ({ id: g.order, name: g.message }));

const emojis = read("compact.json")
  .filter((e) => e.group !== undefined && e.group !== COMPONENT_GROUP)
  .filter((e) => (versions.get(e.hexcode) ?? 0) <= MAX_VERSION)
  .sort((a, b) => a.order - b.order)
  // [emoji, name, search terms, group]
  .map((e) => [e.unicode, e.label, (e.tags ?? []).join(" "), e.group]);

const out = new URL("../src/emoji-data.json", import.meta.url);
writeFileSync(out, JSON.stringify({ groups, emojis }));
console.log(`${emojis.length} emojis → src/emoji-data.json`);
