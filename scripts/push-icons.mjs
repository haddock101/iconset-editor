// Send icons edited in src/icons to the icon database (the opposite of pull-icons), as new
// revisions by your editor account.
//   npm run push-icons                         list what differs from https://iconset.shse.se/api
//   npm run push-icons -- --apply              sign in and save those icons
//   npm run push-icons -- --apply --note "…"   with a note in their history
//   ICONSET_API=http://127.0.0.1:8787 npm run push-icons -- --apply
// Only icons the database has (and hasn't deleted) are sent: new ones are added on the site, so
// they're never created by accident. And only if the site's version is one that git has seen
// (committed at some point, e.g. by pull-icons): an icon changed on the site independently is
// reported and skipped, never overwritten (pull-icons first, and compare).
// Tags from src/tags.json are sent for icons the database has no tags for yet; where it has other
// tags than the file, they were edited on the site and are reported, not overwritten (pull-icons).
// Sign-in: asks for email and password, or reads ICONSET_EMAIL / ICONSET_PASSWORD.
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";

const API = (process.env.ICONSET_API ?? "https://iconset.shse.se/api").replace(/\/$/, "");
const DIR = new URL("../src/icons/", import.meta.url);
const TAGS = JSON.parse(await readFile(new URL("../src/tags.json", import.meta.url), "utf8"));
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const note = args.includes("--note") ? args[args.indexOf("--note") + 1] : "Pushed from src/icons";

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const { status, data } = await call("GET", "/icons");
if (status !== 200) throw new Error(`${API}/icons answered ${status}`);
const live = new Map(data.icons.map((icon) => [icon.name, icon]));

const git = (...args) => execFileSync("git", args, { stdio: ["ignore", "pipe", "ignore"] }).toString();

/** Whether this markup was ever committed as the icon's file. */
function inHistory(name, svg) {
  const path = `src/icons/${name}.svg`;
  try {
    return git("log", "--format=%H", "--", path)
      .split("\n")
      .filter(Boolean)
      .some((commit) => git("show", `${commit}:${path}`).trim() === svg);
  } catch {
    return false;
  }
}

const changed = [];
const changedOnSite = [];
for (const file of (await readdir(DIR)).filter((f) => f.endsWith(".svg")).sort()) {
  const name = file.slice(0, -4);
  const icon = live.get(name);
  if (!icon) continue;
  const svg = (await readFile(new URL(file, DIR), "utf8")).trim();
  if (svg === icon.svg.trim()) continue;
  if (!inHistory(name, icon.svg.trim())) changedOnSite.push(name);
  else changed.push({ name, svg, base: icon.revision });
}

const newTags = [];
const tagsOnSite = [];
for (const [name, tags] of Object.entries(TAGS)) {
  const icon = live.get(name);
  if (!icon || !tags.length || JSON.stringify(icon.tags) === JSON.stringify(tags)) continue;
  if (icon.tags == null) newTags.push({ name, tags });
  else tagsOnSite.push(name);
}

if (changedOnSite.length) {
  console.log(`Changed on the site, so not pushed (pull-icons first, and compare):\n  ${changedOnSite.join("\n  ")}\n`);
}
if (tagsOnSite.length) {
  console.log(`Tags edited on the site, so not pushed (pull-icons first):\n  ${tagsOnSite.join("\n  ")}\n`);
}
if (!changed.length && !newTags.length) {
  console.log(changedOnSite.length || tagsOnSite.length ? "Nothing else to push." : "src/icons and src/tags.json match the icon database: nothing to push.");
  process.exit(0);
}
if (changed.length) {
  console.log(`${changed.length} icon${changed.length === 1 ? "" : "s"} differ from ${API}:\n  ${changed.map((c) => c.name).join("\n  ")}`);
}
if (newTags.length) {
  console.log(`${newTags.length} icon${newTags.length === 1 ? " has" : "s have"} tags the site doesn't have yet.`);
}
if (!apply) {
  console.log("\nRun `npm run push-icons -- --apply` to save them (icons as new revisions).");
  process.exit(0);
}

const email = process.env.ICONSET_EMAIL ?? (await ask("Editor email: "));
const password = process.env.ICONSET_PASSWORD ?? (await ask("Password: ", { hidden: true }));
const login = await call("POST", "/auth/login", { email, password });
if (login.status !== 200) {
  console.error(`Sign-in failed: ${login.data.error ?? login.status}`);
  process.exit(1);
}
const token = login.data.token;

let saved = 0;
let tagged = 0;
try {
  for (const { name, svg, base } of changed) {
    const { status, data } = await call("PUT", `/icons/${name}`, { svg, base_revision: base, note }, token);
    if (status === 200) {
      saved++;
      console.log(`saved    ${name} (revision ${data.revision})`);
    } else if (status === 409) {
      console.log(`skipped  ${name}: changed on the site meanwhile (run pull-icons and compare)`);
    } else {
      console.log(`failed   ${name}: ${data.error ?? status}`);
    }
  }
  for (const { name, tags } of newTags) {
    const { status, data } = await call("PUT", `/icons/${name}/tags`, { tags }, token);
    if (status === 200) tagged++;
    else console.log(`failed   tags of ${name}: ${data.error ?? status}`);
  }
} finally {
  await call("POST", "/auth/logout", null, token);
}
if (changed.length) console.log(`${saved} of ${changed.length} icons saved.`);
if (newTags.length) console.log(`Tags of ${tagged} of ${newTags.length} icons saved.`);
if (saved < changed.length || tagged < newTags.length) process.exitCode = 1;

/** Read a line from the terminal; hidden: don't echo it (for the password). */
async function ask(question, { hidden = false } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    rl._writeToOutput = (text) => {
      if (text.includes(question)) process.stdout.write(question);
    };
  }
  const answer = await rl.question(question);
  rl.close();
  if (hidden) process.stdout.write("\n");
  return answer.trim();
}
