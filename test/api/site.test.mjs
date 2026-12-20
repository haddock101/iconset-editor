// The site with its icon database: the PHP API (api/) on a throwaway MySQL database, and the app
// talking to it in headless Chrome. Needs php, mysql/mysqldump and Chrome; skipped otherwise.
//
// MySQL: connects as TEST_DB_USER (default root) / TEST_DB_PASS (default none) on TEST_DB_HOST
// (default 127.0.0.1), creates the database TEST_DB_NAME (default iconset_test) and drops it at
// the end. Never point this at a database you want to keep.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { editorOf, findChrome, hasCommand, projectCopy, ROOT, skipReason, sleep, startApi, startChrome, startVite } from "../helpers/harness.mjs";

const DB = {
  host: process.env.TEST_DB_HOST ?? "127.0.0.1",
  user: process.env.TEST_DB_USER ?? "root",
  pass: process.env.TEST_DB_PASS ?? "",
  name: process.env.TEST_DB_NAME ?? "iconset_test",
};
const EDITOR = "editor@example.com";
const PASSWORD = "secret-pass-1";

function mysql(sql, database = "") {
  return execFileSync("mysql", ["-h", DB.host, "-u", DB.user, "-N", "-B", "-e", sql, ...(database ? [database] : [])], {
    env: { ...process.env, MYSQL_PWD: DB.pass },
  })
    .toString()
    .trim();
}

function why() {
  if (!findChrome()) return "Chrome not found (set CHROME_PATH)";
  for (const command of ["php", "mysql", "mysqldump"]) if (!hasCommand(command)) return `${command} not found`;
  const ok = spawnSync("mysql", ["-h", DB.host, "-u", DB.user, "-e", "SELECT 1"], { env: { ...process.env, MYSQL_PWD: DB.pass } });
  if (ok.status !== 0) return `can't connect to MySQL as ${DB.user}@${DB.host} (set TEST_DB_USER / TEST_DB_PASS)`;
  return false;
}
const skip = skipReason(why());

let api, copy, vite, chrome;
const apiEnv = () => ({
  DB_HOST: DB.host,
  DB_PORT: "3306",
  DB_NAME: DB.name,
  DB_USER: DB.user,
  DB_PASS: DB.pass,
  EDITOR_EMAILS: `${EDITOR},second@example.com`,
});

function resetDatabase() {
  mysql(`DROP DATABASE IF EXISTS \`${DB.name}\`; CREATE DATABASE \`${DB.name}\` CHARACTER SET utf8mb4`);
}

before(async () => {
  if (skip) return;
  resetDatabase();
  api = await startApi(apiEnv());
  copy = await projectCopy();
  vite = await startVite(copy.dir, { VITE_API_URL: api.url });
  chrome = await startChrome();
});

after(async () => {
  vite?.stop();
  api?.stop();
  await chrome?.stop();
  await copy?.remove();
  if (!skip) mysql(`DROP DATABASE IF EXISTS \`${DB.name}\``);
});

/** JSON request to the API: [status, body]. */
async function call(method, path, body, token) {
  const res = await fetch(api.url + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return [res.status, await res.json().catch(() => null)];
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 4h16"/></svg>`;
const SVG2 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 4h16v16"/></svg>`;

describe("API", { skip }, () => {
  let token;
  before(async () => {
    resetDatabase();
    const [status, body] = await call("POST", "/auth/register", { email: EDITOR, password: PASSWORD });
    assert.equal(status, 201);
    token = body.token;
  });

  it("only listed editors can register; edits need a sign-in", async () => {
    const [status, body] = await call("POST", "/auth/register", { email: "nobody@example.com", password: PASSWORD });
    assert.equal(status, 403);
    assert.match(body.error, /not one of them/);
    assert.equal((await call("POST", "/icons", { name: "a", svg: SVG }))[0], 401);
    assert.equal((await call("GET", "/icons/a/revisions"))[0], 401);
    assert.deepEqual((await call("GET", "/auth/me", null, token))[1], { id: 1, email: EDITOR, editor: true });
  });

  it("imports, saves with conflict detection, deletes and brings back", async () => {
    let [, body] = await call("POST", "/icons/import", { icons: [{ name: "alpha", svg: SVG }, { name: "beta", svg: SVG }] }, token);
    assert.equal(body.imported, 2);
    [, body] = await call("POST", "/icons/import", { icons: [{ name: "alpha", svg: SVG2 }, { name: "gamma", svg: SVG }] }, token);
    assert.deepEqual([body.imported, body.skipped], [1, 1], "import never overwrites");

    const alpha = body => body.icons.find((i) => i.name === "alpha");
    const base = alpha((await call("GET", "/icons"))[1]).revision;
    [, body] = await call("PUT", "/icons/alpha", { svg: SVG2, base_revision: 999 }, token);
    assert.match(body.error, /Someone else changed/);
    assert.equal(body.current.revision, base);
    let status;
    [status, body] = await call("PUT", "/icons/alpha", { svg: SVG2, base_revision: base }, token);
    assert.equal(status, 200);
    assert.ok(body.revision > base);
    [, body] = await call("PUT", "/icons/alpha", { svg: SVG2, base_revision: body.revision }, token);
    assert.equal((await call("GET", "/icons/alpha/revisions", null, token))[1].revisions.length, 2, "an unchanged save adds no revision");

    const beta = (await call("GET", "/icons"))[1].icons.find((i) => i.name === "beta");
    assert.equal((await call("DELETE", "/icons/beta", { base_revision: beta.revision }, token))[0], 200);
    [, body] = await call("GET", "/icons");
    assert.deepEqual(body.deleted, ["beta"]);
    assert.equal((await call("POST", "/icons", { name: "beta", svg: SVG2 }, token))[0], 201, "a deleted name can be used again");
    const history = (await call("GET", "/icons/beta/revisions", null, token))[1].revisions;
    assert.deepEqual(history.map((r) => r.deleted), [false, true, false]);
    assert.equal(history[0].author, EDITOR);
  });

  it("refuses unsafe markup and bad names", async () => {
    for (const svg of [
      `<svg onload="alert(1)"></svg>`,
      `<svg><script>x</script></svg>`,
      `<svg><a href="javascript:x"/></svg>`,
      `<svg><style>*{}</style></svg>`,
      `<svg><foreignObject/></svg>`,
      `<!DOCTYPE svg><svg></svg>`,
      `<path/>`,
    ]) {
      const [status] = await call("POST", "/icons", { name: "unsafe", svg }, token);
      assert.equal(status, 400, svg);
    }
    for (const name of ["../etc", "Bad Name", "-x", "a".repeat(65)]) {
      assert.equal((await call("POST", "/icons", { name, svg: SVG }, token))[0], 400, name);
    }
    assert.equal((await call("POST", "/icons", { name: "alpha", svg: SVG }, token))[0], 409);
  });

  it("renames with the history, and back", async () => {
    let [status, body] = await call("POST", "/icons/alpha/rename", { to: "delta" }, token);
    assert.equal(status, 200);
    assert.equal(body.name, "delta");
    [, body] = await call("GET", "/icons");
    assert.ok(body.deleted.includes("alpha") && body.icons.some((i) => i.name === "delta"));
    const notes = (await call("GET", "/icons/delta/revisions", null, token))[1].revisions.map((r) => r.note);
    assert.deepEqual(notes, ['Renamed from "alpha"', null, "Imported from the built-in set"]);
    assert.deepEqual((await call("GET", "/icons/alpha/revisions", null, token))[1].revisions.map((r) => r.note), ['Renamed to "delta"']);

    assert.equal((await call("POST", "/icons/delta/rename", { to: "gamma" }, token))[0], 409, "taken");
    assert.equal((await call("POST", "/icons/delta/rename", { to: "delta" }, token))[0], 400, "same name");
    assert.equal((await call("POST", "/icons/nope/rename", { to: "zeta" }, token))[0], 404);
    assert.equal((await call("POST", "/icons/delta/rename", { to: "zeta" }))[0], 401);
    [status, body] = await call("POST", "/icons/delta/rename", { to: "alpha" }, token);
    assert.equal(status, 200, "renaming back onto a name that only has rename entries");
    assert.equal((await call("GET", "/icons/alpha/revisions", null, token))[1].revisions.length, 5);
    assert.equal((await call("POST", "/icons/import", { icons: [{ name: "delta", svg: SVG }] }, token))[1].imported, 0, "the old name stays known");
  });

  it("keeps tags apart from the revisions; they follow a rename", async () => {
    let [, body] = await call("GET", "/icons");
    assert.equal(body.icons.find((i) => i.name === "gamma").tags, null, "no tags yet: the bundled ones apply");
    let [status] = await call("PUT", "/icons/gamma/tags", { tags: ["x"] });
    assert.equal(status, 401);
    [status, body] = await call("PUT", "/icons/gamma/tags", { tags: ["  Trash  Can ", "bin", "trash can", "", "Ärende"] }, token);
    assert.equal(status, 200);
    assert.deepEqual(body.tags, ["trash can", "bin", "ärende"], "lowercased, spaces collapsed, no duplicates");
    assert.equal((await call("GET", "/icons/gamma/revisions", null, token))[1].revisions.length, 1, "no new revision");
    for (const tags of [["semi;colon"], ["a".repeat(41)], "bin", [1], Array.from({ length: 31 }, (_, i) => `t${i}`)]) {
      assert.equal((await call("PUT", "/icons/gamma/tags", { tags }, token))[0], 400, JSON.stringify(tags));
    }
    assert.equal((await call("PUT", "/icons/beta-nope/tags", { tags: [] }, token))[0], 404);

    [status, body] = await call("POST", "/icons/gamma/rename", { to: "epsilon" }, token);
    assert.deepEqual(body.tags, ["trash can", "bin", "ärende"]);
    [status, body] = await call("POST", "/icons", { name: "zeta", svg: SVG, tags: ["new"] }, token);
    assert.deepEqual([status, body.tags], [201, ["new"]]);
    [, body] = await call("GET", "/icons");
    assert.deepEqual(body.icons.find((i) => i.name === "epsilon").tags, ["trash can", "bin", "ärende"]);

    // A database made before tags existed gets the table on the next request.
    mysql("DROP TABLE icon_tags", DB.name);
    [status, body] = await call("GET", "/icons");
    assert.equal(status, 200);
    assert.equal(body.icons.find((i) => i.name === "epsilon").tags, null);
  });

  it("backup.php dumps the database, and the dump restores", async () => {
    const dir = await mkdtemp(join(tmpdir(), "iconset-backup-"));
    const out = execFileSync("php", [join(ROOT, "api/backup.php"), dir], { env: { ...process.env, ...apiEnv() } }).toString();
    assert.match(out, /backup ok: iconset-\d{4}-\d\d-\d\d\.sql\.gz/);
    const [file] = await readdir(dir);
    const restore = `${DB.name}_restore`;
    mysql(`DROP DATABASE IF EXISTS \`${restore}\`; CREATE DATABASE \`${restore}\``);
    try {
      execFileSync("sh", ["-c", `gzip -dc "${join(dir, file)}" | mysql -h "${DB.host}" -u "${DB.user}" "${restore}"`], { env: { ...process.env, MYSQL_PWD: DB.pass } });
      const count = (db) => mysql("SELECT (SELECT COUNT(*) FROM icons), (SELECT COUNT(*) FROM icon_revisions), (SELECT COUNT(*) FROM users)", db);
      assert.equal(count(restore), count(DB.name));
    } finally {
      mysql(`DROP DATABASE IF EXISTS \`${restore}\``);
      await rm(dir, { recursive: true });
    }
    const failedDir = await mkdtemp(join(tmpdir(), "iconset-backup-"));
    try {
      const failed = spawnSync("php", [join(ROOT, "api/backup.php"), failedDir], { env: { ...process.env, ...apiEnv(), DB_PASS: "wrong-password" } });
      assert.equal(failed.status, 1, "a failed dump exits with an error");
      assert.match(failed.stderr.toString(), /backup failed/);
      assert.deepEqual(await readdir(failedDir), [], "and leaves no partial file");
    } finally {
      await rm(failedDir, { recursive: true });
    }
  });
});

describe("site in the browser", { skip }, () => {
  let page, editor;
  before(async () => {
    resetDatabase();
    page = await chrome.newPage();
    editor = editorOf(page);
    await page.goto(vite.url);
  });
  after(async () => {
    await page?.close();
    assert.deepEqual(page?.errors ?? [], [], "errors in the page");
  });

  const pageState = () =>
    page.js(`({ cards: document.querySelectorAll('.icon-card').length,
      account: document.querySelector('.account').textContent.replace(/\\s+/g, ' ').trim(),
      newIcon: !document.getElementById('new-icon').hidden,
      banner: document.querySelector('.import-banner').hidden ? '' : document.querySelector('.import-text').textContent })`);
  const submitAccount = (email, password) =>
    page.js(`(() => { const f = document.querySelector('.account-form'); if (${JSON.stringify(email)} !== null) f.elements.email.value = ${JSON.stringify(email)}; f.elements.password.value = ${JSON.stringify(password)}; f.requestSubmit(); })()`);
  const accountMessage = () => page.js(`document.querySelector('.account-message').textContent`);
  const history = () => page.js(`[...document.querySelectorAll('.history-item')].map(b => ({ id: +b.dataset.revision, disabled: b.disabled, text: b.textContent.replace(/\\s+/g, ' ').trim(), thumb: !!b.querySelector('.history-thumb svg') }))`);
  const save = async () => {
    await editor.action("save");
    await page.waitFor(`!/^(Unsaved|New icon)/.test(document.querySelector('.editor-status').textContent) && document.querySelector('.editor-status').textContent !== ''`);
    await sleep(100);
  };

  it("signed out: shows the built-in icons, read only", async () => {
    const state = await pageState();
    assert.equal(state.account, "Sign in");
    assert.equal(state.newIcon, false);
    assert.equal(state.banner, "");
    await editor.open("bell");
    assert.deepEqual(await editor.visibleActions(), ["revert", "round", "cleanUp", "download", "copy"]);
    assert.equal(await editor.status(), "Sign in to save changes");
    await editor.close();
  });

  it("creating an account is for editors only", async () => {
    await page.click("#account-button");
    await submitAccount(EDITOR, PASSWORD);
    await page.waitFor(`document.querySelector('.account-message').textContent`);
    assert.equal(await accountMessage(), "Wrong email or password");
    await page.js(`document.querySelector('[data-mode=register]').click()`);
    await submitAccount("outsider@example.com", PASSWORD);
    await page.waitFor(`document.querySelector('.account-message').textContent`);
    assert.match(await accountMessage(), /not one of them/);
    await submitAccount(EDITOR, PASSWORD);
    await page.waitFor(`!document.getElementById('account').open`);
    const state = await pageState();
    assert.equal(state.account, `${EDITOR} Sign out`);
    assert.equal(state.newIcon, true);
    assert.match(state.banner, /^\d+ built-in icons are not in the icon database yet/);
  });

  it("saves a built-in icon (importing it first), with history and thumbnails", async () => {
    await editor.open("bell");
    assert.deepEqual(await editor.visibleActions(), ["remove", "rename", "history", "revert", "round", "cleanUp", "duplicate", "download", "copy", "save"]);
    await editor.setCode((await editor.code()).replace("</svg>", `  <circle cx="12" cy="12" r="2"/>\n</svg>`));
    await save();
    assert.equal(await editor.status(), "Saved as revision 2");
    await editor.action("history");
    await page.waitFor(`document.querySelectorAll('.history-item').length === 2`);
    const items = await history();
    assert.match(items[0].text, /^#2 .*Current/);
    assert.match(items[1].text, /Imported from the built-in set/);
    assert.ok(items.every((i) => i.thumb), "every revision has a thumbnail");
  });

  it("asks before replacing someone else's save", async () => {
    const token = await page.js(`localStorage.getItem('iconset-editor.token')`);
    await call("PUT", "/icons/bell", { svg: SVG, base_revision: 2 }, token); // someone else
    await editor.setCode((await editor.code()).replace('r="2"', 'r="3"'));
    page.answers.push(false);
    await editor.action("save");
    await page.waitFor(`document.querySelector('.editor-status').textContent.startsWith('Not saved')`);
    assert.match(page.dialogs.at(-1), /was saved by someone else after you opened it \(revision 3/);
    page.answers.push(true);
    await save();
    assert.equal(await editor.status(), "Saved as revision 4");
  });

  it("loads an old revision from History and saves it as current", async () => {
    await page.waitFor(`document.querySelectorAll('.history-item').length === 4`);
    // Compare: revision 1 drawn faintly behind the current one.
    await page.js(`document.querySelector('.history-item[data-revision="1"]').parentElement.querySelector('.history-compare').click()`);
    assert.equal(await page.js(`document.querySelector('.compare-toggle').textContent`), "vs #1");
    assert.equal(await page.js(`document.querySelectorAll('.editor-compare svg').length`), 1);
    await page.js(`document.querySelector('.history-item[data-revision="1"]').click()`);
    assert.equal(await editor.status(), "Loaded revision 1. Save to make it current.");
    assert.equal(await page.js(`document.querySelector('.history-item[data-revision="1"]').classList.contains('is-loaded')`), true);
    await save();
    assert.equal(await editor.status(), "Saved as revision 5");
    await page.waitFor(`document.querySelectorAll('.history-item').length === 5`);
  });

  it("renames with the history, and back", async () => {
    await editor.action("rename");
    await editor.answer("bell-ring");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'bell-ring'`);
    assert.equal(await editor.status(), "Renamed from “bell”; the history came along.");
    await page.waitFor(`document.querySelectorAll('.history-item').length === 6`);
    assert.match((await history())[0].text, /Renamed from "bell"/);
    assert.equal(await page.js(`!!document.querySelector('[data-name=bell]')`), false, "the old name is gone from the grid");
    await editor.action("rename");
    await editor.answer("bell");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'bell'`);
    await editor.close();
  });

  it("edits tags: saved apart from the drawing, found by search, carried by rename and duplicate", async () => {
    const tags = () => page.js(`document.querySelector('.editor-tags-input').value`);
    const searchFor = (text) => page.js(`(() => { const s = document.getElementById('icon-search'); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input')); return [...document.querySelectorAll('.icon-card:not([hidden])')].map(c => c.dataset.name); })()`);
    await editor.open("bell");
    assert.equal(await tags(), "notification, alarm, alert, reminder, ring", "the bundled tags until the database has some");
    const revisions = mysql("SELECT COUNT(*) FROM icon_revisions WHERE icon = 'bell'", DB.name);
    await page.js(`(() => { const t = document.querySelector('.editor-tags-input'); t.value = 'Notification,  Ding Dong ,'; t.dispatchEvent(new Event('input')); })()`);
    assert.equal(await editor.status(), "Unsaved changes");
    await save();
    assert.equal(await editor.status(), "Tags saved");
    assert.equal(await tags(), "notification, ding dong");
    assert.equal(mysql("SELECT COUNT(*) FROM icon_revisions WHERE icon = 'bell'", DB.name), revisions, "no new revision");
    assert.equal(mysql("SELECT tags FROM icon_tags WHERE icon = 'bell'", DB.name), '["notification","ding dong"]');
    await editor.close();
    assert.deepEqual(await searchFor("dong"), ["bell"]);

    // A built-in icon's tags (from src/tags.json) come along when it's renamed.
    await editor.open("trash");
    await editor.action("rename");
    await editor.answer("bin-icon");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'bin-icon'`);
    await page.waitFor(`document.querySelector('[data-name=bin-icon]')?.dataset.search.includes('garbage')`);
    await editor.action("rename");
    await editor.answer("trash");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'trash'`);
    await editor.close();
    assert.deepEqual(await searchFor("garbage"), ["trash"]);
    await searchFor("");
  });

  it("duplicates, imports the rest, deletes and brings back", async () => {
    await editor.open("bell-off");
    await editor.action("duplicate");
    await editor.answer("bell-two");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'bell-two'`);
    assert.match(await editor.status(), /^Created “bell-two” \(revision \d+\)$/);
    assert.equal(mysql("SELECT tags FROM icon_tags WHERE icon = 'bell-two'", DB.name), '["mute","silent","notifications off","quiet","disabled"]', "the copy gets the tags");
    await editor.close();

    await page.click("#import-missing");
    await page.waitFor(`document.querySelector('.import-banner').hidden`);
    const cards = (await pageState()).cards;
    assert.equal(mysql("SELECT COUNT(*) FROM icons WHERE deleted = 0", DB.name), String(cards));

    await editor.open("bell-two");
    page.answers.push(true);
    await editor.action("remove");
    await page.waitFor(`!document.getElementById('editor').open`);
    assert.equal((await pageState()).cards, cards - 1);

    await page.click("#new-icon");
    await editor.answer("bell-two");
    assert.match(await editor.status(), /was deleted before: its old revisions are in History/);
    await editor.action("history");
    await page.waitFor(`document.querySelectorAll('.history-item').length === 2`);
    const [deletion, earlier] = await history();
    assert.equal(deletion.disabled, true);
    await page.js(`document.querySelector('.history-item[data-revision="${earlier.id}"]').click()`);
    await save();
    assert.match(await editor.status(), /^Saved as revision \d+$/);
    assert.equal((await pageState()).cards, cards);
    await editor.close();
  });

  it("defuses unsafe markup that got into the database anyway", async () => {
    mysql(`UPDATE icon_revisions r JOIN icons i ON i.revision_id = r.id SET r.svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="window.pwned=1"><a href="javascript:window.pwned=2"><circle cx="12" cy="12" r="5"/></a><script>window.pwned=3</script></svg>' WHERE i.name = 'bell-two'`, DB.name);
    await page.goto(vite.url);
    await page.waitFor(`document.querySelector('.account-email').textContent`);
    assert.equal((await pageState()).account, `${EDITOR} Sign out`, "still signed in after a reload");
    const card = await page.js(`document.querySelector('[data-name=bell-two]').innerHTML`);
    assert.doesNotMatch(card, /onload|javascript|script/);
    assert.equal(await page.js(`window.pwned`), undefined);
  });

  it("signs out, and resets a forgotten password from the emailed link", async () => {
    await page.click("#account-button");
    await page.waitFor(`document.querySelector('#account-button').textContent === 'Sign in'`);
    assert.equal((await pageState()).newIcon, false);

    const token = "ab".repeat(32);
    const userId = mysql(`SELECT id FROM users WHERE email = '${EDITOR}'`, DB.name);
    mysql(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ('${createHash("sha256").update(token).digest("hex")}', ${userId}, NOW() + INTERVAL 1 HOUR)`, DB.name);
    await page.send("Page.navigate", { url: `${vite.url}#reset=${token}` });
    await page.waitFor(`document.getElementById('account')?.open`);
    assert.equal(await page.js(`document.querySelector('#account h2').textContent`), "Choose a new password");
    assert.equal(await page.js(`location.hash`), "", "the token leaves the address bar");
    await submitAccount(null, "a-new-password");
    await page.waitFor(`document.querySelector('#account-button').textContent === 'Sign out'`);
    await page.click("#account-button");
    await page.waitFor(`document.querySelector('#account-button').textContent === 'Sign in'`);
    await page.click("#account-button");
    await submitAccount(EDITOR, "a-new-password");
    await page.waitFor(`document.querySelector('#account-button').textContent === 'Sign out'`);
  });
});
