// Run the checker's Fix all on the icon files in src/icons (as the editor's Fix all button does,
// minus Clean up and Fit, which need a browser).
//   npm run fix-icons             list what it would fix, per icon
//   npm run fix-icons -- --apply  write the fixed files (review with git diff, then commit)
// Send the result to the site with npm run push-icons.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { checkSvg, fixAll } from "../src/check-svg.js";

const DIR = new URL("../src/icons/", import.meta.url);
const apply = process.argv.includes("--apply");

const files = (await readdir(DIR)).filter((f) => f.endsWith(".svg")).sort();
let icons = 0;
let fixes = 0;
const left = {};
for (const file of files) {
  const before = await readFile(new URL(file, DIR), "utf8");
  const { text, fixed } = fixAll(before);
  for (const { rule } of checkSvg(text)) left[rule] = (left[rule] ?? 0) + 1;
  if (text === before) continue;
  icons++;
  fixes += fixed;
  const rules = {};
  for (const { rule, fix } of checkSvg(before)) if (fix?.auto) rules[rule] = (rules[rule] ?? 0) + 1;
  console.log(`${file.padEnd(32)} ${fixed} fix${fixed === 1 ? "" : "es"} (${Object.entries(rules).map(([r, n]) => `${n} ${r}`).join(", ")})`);
  if (apply) await writeFile(new URL(file, DIR), text);
}
console.log(`\n${apply ? "Fixed" : "Would fix"} ${icons} of ${files.length} icons (${fixes} fixes).`);
const rest = Object.entries(left).map(([r, n]) => `${n} ${r}`).join(", ");
console.log(rest ? `Left for you to decide: ${rest}.` : "Nothing left to fix.");
if (!apply && icons) console.log("Run with --apply to write them.");
