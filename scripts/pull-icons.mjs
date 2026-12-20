// Export the icon database into src/icons, so git (and the bundled fallback) follow the site.
//   npm run pull-icons                      from https://iconset.shse.se/api
//   ICONSET_API=http://127.0.0.1:8787 npm run pull-icons
// Writes every icon the database has, and removes files of icons deleted there. Tags the database
// has for an icon go into src/tags.json (icons it has none for keep theirs).
// Files the database has never heard of are left alone (run Import on the site for those).
import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { formatTagsFile } from "../src/tags.js";

const API = (process.env.ICONSET_API ?? "https://iconset.shse.se/api").replace(/\/$/, "");
const DIR = new URL("../src/icons/", import.meta.url);
const TAGS_FILE = new URL("../src/tags.json", import.meta.url);
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

const res = await fetch(`${API}/icons`);
if (!res.ok) throw new Error(`${API}/icons answered ${res.status}`);
const { icons, deleted } = await res.json();

const local = new Set((await readdir(DIR)).filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4)));
const counts = { added: 0, changed: 0, removed: 0, unchanged: 0 };

for (const { name, svg } of icons) {
  if (!NAME.test(name)) continue;
  const file = new URL(`${name}.svg`, DIR);
  const text = `${svg.trim()}\n`;
  const before = local.has(name) ? await readFile(file, "utf8") : null;
  if (before === text) {
    counts.unchanged++;
    continue;
  }
  await writeFile(file, text);
  counts[before === null ? "added" : "changed"]++;
  console.log(`${before === null ? "added  " : "changed"} ${name}`);
}

for (const name of deleted) {
  if (!NAME.test(name) || !local.has(name)) continue;
  await unlink(new URL(`${name}.svg`, DIR));
  counts.removed++;
  console.log(`removed ${name}`);
}

const tagsBefore = await readFile(TAGS_FILE, "utf8").catch(() => "{}");
const tags = JSON.parse(tagsBefore);
for (const icon of icons) if (NAME.test(icon.name) && icon.tags) tags[icon.name] = icon.tags;
for (const name of deleted) delete tags[name];
const tagsAfter = formatTagsFile(tags);
if (tagsAfter !== tagsBefore) {
  await writeFile(TAGS_FILE, tagsAfter);
  console.log("changed src/tags.json");
}

const unknown = [...local].filter((n) => !icons.some((i) => i.name === n) && !deleted.includes(n));
console.log(
  `${counts.added} added, ${counts.changed} changed, ${counts.removed} removed, ${counts.unchanged} unchanged` +
    (unknown.length ? `; ${unknown.length} local only (not imported yet)` : ""),
);
