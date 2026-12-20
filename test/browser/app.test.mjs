// The app under `npm run dev` (icons as files), in headless Chrome, from a throwaway copy of the
// project: saving, duplicating and renaming change that copy, never src/icons.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { unzipSync } from "fflate";
import { editorOf, findChrome, projectCopy, ROOT, skipReason, sleep, startChrome, startVite } from "../helpers/harness.mjs";
import { PATHS } from "../fixtures/paths.mjs";
import { checkSvg } from "../../src/check-svg.js";

const skip = skipReason(findChrome() ? false : "Chrome not found (set CHROME_PATH)");
const ICON_COUNT = readdirSync(join(ROOT, "src/icons")).filter((f) => f.endsWith(".svg")).length;
const SVG_OPEN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">`;

let copy, vite, chrome;

before(async () => {
  if (skip) return;
  copy = await projectCopy();
  vite = await startVite(copy.dir);
  chrome = await startChrome();
});

after(async () => {
  vite?.stop();
  await chrome?.stop();
  await copy?.remove();
});

/** A fresh tab with the app loaded; closed (and checked for page errors) by the caller via done(). */
async function app(options) {
  const page = await chrome.newPage(options);
  await page.goto(vite.url);
  return { page, editor: editorOf(page), done: async () => {
    await page.close();
    assert.deepEqual(page.errors, [], "errors in the page");
  } };
}

const iconFile = (name) => join(copy.dir, "src/icons", `${name}.svg`);

describe("grid", { skip }, () => {
  it("shows every icon, filters by search, and / focuses the search", async () => {
    const { page, done } = await app();
    assert.equal(await page.js(`document.querySelectorAll('.icon-card').length`), ICON_COUNT);
    assert.equal(await page.js(`document.querySelector('.search-count').textContent`), `${ICON_COUNT} icons`);

    await page.js(`document.body.focus()`);
    await page.key("/", { code: "Slash", keyCode: 191 });
    assert.equal(await page.js(`document.activeElement.id`), "icon-search");
    assert.equal(await page.js(`document.getElementById('icon-search').value`), "", "the / isn't typed");

    const search = (q) =>
      page.js(`(() => { const i = document.getElementById('icon-search'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input'));
        return [...document.querySelectorAll('.icon-card:not([hidden])')].map(c => c.dataset.name); })()`);
    assert.deepEqual(await search("chevron up"), ["chevron-up"]);
    assert.deepEqual(await search("CHEVRON-UP"), ["chevron-up"]);
    assert.deepEqual(await search("garbage"), ["trash"], "finds icons by their tags");
    assert.deepEqual(await search("impossible trav"), ["travel-too-fast"], "words of a tag, even part of one");
    assert.match(await page.js(`document.querySelector('[data-name=trash]').title`), /^Tags: delete, remove, bin, garbage/);
    assert.deepEqual(await search("zzqx"), []);
    assert.match(await page.js(`document.querySelector('.search-empty').textContent`), /No icon names or tags contain “zzqx”/);
    await page.key("Escape", { keyCode: 27 });
    assert.equal(await page.js(`document.querySelectorAll('.icon-card:not([hidden])').length`), ICON_COUNT, "Esc clears");
    await done();
  });

  it("exports every icon or the ones shown: SVG files, sprite, PNG, React", async () => {
    const { page, done } = await app();
    const downloads = await mkdtemp(join(tmpdir(), "iconset-dl-"));
    await page.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
    /** Pick a format (and run extra setup in the dialog), download, and return the file. */
    const exportAs = async (format, setup = "") => {
      const finished = new Promise((resolve) => page.on((d) => d.method === "Browser.downloadProgress" && d.params.state === "completed" && resolve()));
      await page.js(`(() => { document.getElementById('export-button').click(); const f = document.querySelector('.export-form');
        f.elements.format.value = ${JSON.stringify(format)}; f.dispatchEvent(new Event('change')); ${setup}
        f.requestSubmit(); })()`);
      await Promise.race([finished, sleep(20000)]);
      assert.equal(await page.js(`document.getElementById('export').open`), false, "the dialog closes");
      const [file] = (await readdir(downloads)).filter((f) => !f.endsWith(".crdownload"));
      const data = await readFile(join(downloads, file));
      await rm(join(downloads, file));
      return { file, data };
    };

    let { file, data } = await exportAs("svg");
    assert.equal(file, "iconset-editor.zip");
    let zip = unzipSync(data);
    assert.equal(Object.keys(zip).filter((n) => n.endsWith(".svg")).length, ICON_COUNT);
    assert.equal(new TextDecoder().decode(zip["iconset-editor/bell.svg"]), readFileSync(join(ROOT, "src/icons/bell.svg"), "utf8"));
    const tags = JSON.parse(new TextDecoder().decode(zip["iconset-editor/tags.json"]));
    assert.deepEqual(tags, JSON.parse(readFileSync(join(ROOT, "src/tags.json"), "utf8")), "with the tags");

    // With a search, the icons it shows are picked.
    await page.js(`(() => { const i = document.getElementById('icon-search'); i.value = 'chevron'; i.dispatchEvent(new Event('input')); })()`);
    ({ file, data } = await exportAs("sprite", `f.elements.prefix.value = 'fi-';`));
    assert.equal(file, "iconset-editor-sprite.svg");
    assert.deepEqual([...data.toString().matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]), ["fi-chevron-down", "fi-chevron-left", "fi-chevron-right", "fi-chevron-up"]);

    ({ file, data } = await exportAs("png", `for (const b of f.querySelectorAll('[name=size]')) b.checked = ['16', '64'].includes(b.value); f.elements.color.value = '#ff0000'; f.elements.strokeWidth.value = '2';`));
    zip = unzipSync(data);
    const pngs = Object.keys(zip).filter((n) => n.endsWith(".png")).sort();
    assert.equal(pngs.length, 8);
    assert.equal(pngs[0], "iconset-editor-png/16/chevron-down.png");
    const png = zip["iconset-editor-png/64/chevron-down.png"];
    const view = new DataView(png.buffer, png.byteOffset);
    assert.deepEqual([view.getUint32(16), view.getUint32(20)], [64, 64], "64 × 64 pixels");
    const ink = await page.js(`(async () => {
      const img = new Image(); img.src = 'data:image/png;base64,${Buffer.from(png).toString("base64")}'; await img.decode();
      const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 }); const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, 64, 64).data; let red = 0, other = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) (d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60 ? red++ : other++);
      return { red, other }; })()`);
    assert.ok(ink.red > 30 && ink.other === 0, `drawn in the chosen color: ${JSON.stringify(ink)}`);

    await page.js(`(() => { const i = document.getElementById('icon-search'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
    ({ file, data } = await exportAs("react"));
    zip = unzipSync(data);
    assert.equal(file, "iconset-editor-react.zip");
    assert.equal(Object.keys(zip).filter((n) => n.endsWith(".jsx")).length, ICON_COUNT);
    assert.match(new TextDecoder().decode(zip["iconset-editor-react/index.d.ts"]), /export declare const BellIcon: Icon;/);
    assert.equal(await page.js(`JSON.parse(localStorage.getItem('iconset-editor.export')).format`), "react", "remembers the choice");
    await rm(downloads, { recursive: true });
    await done();
  });
});

describe("editor", { skip }, () => {
  it("previews, flags invalid markup, saves to the file and updates the grid without a reload", async () => {
    const { page, editor, done } = await app();
    await page.js(`window.__sameDocument = true`);
    await editor.open("bell");
    assert.equal(await page.js(`document.querySelectorAll('.editor-sizes svg').length`), 4);
    const original = await editor.code();

    await editor.setCode(original.replace("</svg>", "<path d='M1 1'></svg>"));
    assert.notEqual(await page.js(`document.querySelector('.editor-error').textContent`), "");
    assert.equal(await page.js(`document.querySelector('[data-action=save]').disabled`), true);

    const changed = original.replace("</svg>", `  <circle cx="12" cy="12" r="2"/>\n</svg>`);
    await editor.setCode(changed);
    assert.equal(await editor.status(), "Unsaved changes");
    await page.js(`document.querySelector('.editor-code').dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true }))`);
    await page.waitFor(`document.querySelector('.editor-status').textContent.startsWith('Saved')`);
    assert.equal(await editor.status(), "Saved to src/icons/bell.svg");
    assert.equal(readFileSync(iconFile("bell"), "utf8"), `${changed.trim()}\n`);
    await page.waitFor(`document.querySelector('[data-name=bell] svg circle')`);
    assert.equal(await page.js(`window.__sameDocument`), true, "no page reload");
    assert.equal(await editor.isOpen(), true);

    page.answers.push(true);
    await editor.setCode(changed + " ");
    await page.key("Escape", { keyCode: 27 });
    await sleep(200);
    assert.match(page.dialogs.at(-1), /Discard unsaved changes/);
    assert.equal(await editor.isOpen(), false);
    await done();
  });

  it("edits tags: Save writes src/tags.json, search finds them, rename takes them along", async () => {
    const { page, editor, done } = await app();
    const tagsFile = () => JSON.parse(readFileSync(join(copy.dir, "src/tags.json"), "utf8"));
    const setTags = (text) => page.js(`(() => { const t = document.querySelector('.editor-tags-input'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); })()`);
    await editor.open("user");
    assert.equal(await page.js(`document.querySelector('.editor-tags-input').value`), "person, account, profile, member");
    await setTags("person, teammate; boss");
    await editor.action("save");
    assert.match(await editor.status(), /“teammate; boss” isn't a tag/);
    await setTags("Person, Teammate");
    assert.equal(await editor.status(), "Unsaved changes");
    await editor.action("revert");
    assert.equal(await page.js(`document.querySelector('.editor-tags-input').value`), "person, account, profile, member", "Revert brings back the tags");
    assert.equal(await editor.status(), "");
    await setTags("Person, Teammate");
    await page.js(`document.querySelector('.editor-tags-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await page.waitFor(`document.querySelector('.editor-status').textContent.startsWith('Tags saved')`);
    assert.equal(await editor.status(), "Tags saved to src/tags.json");
    assert.deepEqual(tagsFile().user, ["person", "teammate"]);
    assert.equal(readFileSync(iconFile("user"), "utf8"), readFileSync(join(ROOT, "src/icons/user.svg"), "utf8"), "the drawing isn't touched");
    await page.waitFor(`document.querySelector('[data-name=user]').dataset.search.includes('teammate')`);

    await editor.action("rename");
    await editor.answer("user-solo");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'user-solo'`);
    await page.waitFor(`document.querySelector('[data-name=user-solo]')?.dataset.search.includes('teammate')`);
    assert.deepEqual([tagsFile().user, tagsFile()["user-solo"]], [undefined, ["person", "teammate"]]);
    await editor.action("rename");
    await editor.answer("user");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'user'`);
    await page.waitFor(`document.querySelector('[data-name=user]')?.dataset.search.includes('teammate')`);
    await done();
  });

  it("keeps one size whatever the properties panel shows, and fits the largest panel", async () => {
    const { page, editor, done } = await app({ width: 1300, height: 900 });
    const size = () => page.js(`(() => { const r = document.getElementById('editor').getBoundingClientRect(); const p = document.querySelector('.editor-preview');
      return { width: Math.round(r.width), height: Math.round(r.height), scrolls: p.scrollHeight > p.clientHeight }; })()`);
    await editor.open("bell");
    const opened = await size();
    for (const [needle, offset] of [["c0,7", 2], ["A6,6", 1], ["<path", 2], ["</svg", 0]]) {
      await editor.caretAt(needle, offset);
      assert.deepEqual(await size(), { ...opened, scrolls: false }, `caret at ${needle}`);
    }
    await page.js(`document.querySelector('.editor-status').textContent = 'A long message. '.repeat(20)`);
    assert.equal((await size()).height, opened.height, "a long status doesn't change the size");
    await done();
  });

  it("dev save endpoint refuses bad names, unknown icons and other sites", async () => {
    const put = (name, headers = {}) =>
      fetch(`${vite.url}__iconset/icons/${name}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Origin: vite.url.slice(0, -1), ...headers },
        body: JSON.stringify({ svg: "<svg></svg>" }),
      }).then((r) => r.status);
    assert.equal(await put("..%2Fmain"), 400);
    assert.equal(await put("nope"), 404);
    assert.equal(await put("bell", { Origin: "https://example.com" }), 403);
  });

  it("asks for names in a plain in-page field: duplicate, rename, new icon", async () => {
    const { page, editor, done } = await app();
    await editor.open("bell-off");
    await editor.action("duplicate");
    await page.waitFor("document.querySelector('.ask-dialog')?.open");
    const field = await page.js(`(() => { const i = document.querySelector('.ask-dialog input'); return { value: i.value, focused: document.activeElement === i,
      plain: [i.getAttribute('autocapitalize'), i.getAttribute('autocorrect'), i.spellcheck, i.getAttribute('autocomplete')].join() }; })()`);
    assert.deepEqual(field, { value: "bell-off-copy", focused: true, plain: "off,off,false,off" });
    await editor.answer("", "cancel");
    assert.equal(await editor.name(), "bell-off", "cancel does nothing");

    await editor.action("duplicate");
    await editor.answer("Bell Test", "enter");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'bell-test'`);
    assert.equal(await editor.status(), "Created src/icons/bell-test.svg");
    assert.ok(existsSync(iconFile("bell-test")));

    await editor.action("duplicate");
    await editor.answer("bell-off");
    assert.equal(await editor.status(), "An icon named “bell-off” already exists.");

    await editor.action("rename");
    await editor.answer("bell-test-renamed");
    await page.waitFor(`document.querySelector('.editor-name').textContent === 'bell-test-renamed'`);
    assert.ok(existsSync(iconFile("bell-test-renamed")) && !existsSync(iconFile("bell-test")));
    await sleep(500); // file watcher
    assert.equal(await editor.isOpen(), true, "renaming the file doesn't reload the page");
    await editor.close();

    await page.click("#new-icon");
    await editor.answer("brand-new");
    assert.equal(await editor.name(), "brand-new");
    assert.equal(await editor.status(), "New icon, not saved yet");
    await editor.close();
    assert.ok(!existsSync(iconFile("brand-new")), "closing an unsaved new icon writes nothing");
    await done();
  });

  it("Esc in a name question closes only the question", async () => {
    const { page, editor, done } = await app();
    await editor.open("bell");
    await page.click('#editor [data-action="rename"]'); // a real click, as a user's
    await page.waitFor("document.querySelector('.ask-dialog')?.open");
    await page.key("Escape", { keyCode: 27 });
    await sleep(200);
    assert.equal(await page.js(`document.querySelector('.ask-dialog').open`), false);
    assert.equal(await editor.isOpen(), true);
    await done();
  });

  it("text fields don't autocorrect or capitalize", async () => {
    const { page, editor, done } = await app();
    await editor.open("bell");
    await editor.caretAt("c0,7", 2);
    const fields = await page.js(`[...document.querySelectorAll('#icon-search, .editor-code, [name=email], .node-props input[type=text]')]
      .map(e => [e.getAttribute('autocapitalize'), e.getAttribute('autocorrect'), e.spellcheck].join())`);
    assert.ok(fields.length >= 9);
    for (const f of fields) assert.equal(f, "off,off,false");
    await done();
  });
});

describe("clean up, round and paste", { skip }, () => {
  it("Clean up leaves the set alone and normalizes a messy export", async () => {
    const { page, editor, done } = await app();
    const changed = await page.js(`(async () => {
      const { cleanSvg } = await import('/src/clean-svg.js'); const { ICONS } = await import('/src/icons.js');
      const squash = (t) => t.replace(/>\\s+</g, '><');
      return ICONS.filter(i => squash(cleanSvg(i.svg).svg) !== squash(i.svg)).map(i => i.name);
    })()`);
    assert.deepEqual(changed, [], "Clean up would change these icons beyond line breaks");

    const messy = readFileSync(new URL("../fixtures/messy-export.svg", import.meta.url), "utf8");
    await editor.open("bell");
    await editor.setCode(messy);
    await editor.action("cleanUp");
    const cleaned = await editor.code();
    assert.ok(cleaned.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">`), cleaned);
    assert.doesNotMatch(cleaned, /style|class=|metadata|<title|inkscape|#FF0000|stroke-miterlimit|xlink:/);
    assert.match(cleaned, /<circle id="dot"/, "referenced ids stay");
    assert.match(cleaned, /<use [^>]*href="#dot"/, "xlink:href becomes href");
    await editor.action("cleanUp");
    assert.match(await editor.status(), /^Already clean/);
    await done();
  });

  it("Clean up applies transforms to the coordinates without changing the drawing", async () => {
    const { page, editor, done } = await app();
    const ROOT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">`;
    // Rotations, moves and mirrors only (no scaling), so the strokes look the same afterwards.
    const transformed = ROOT + [
      `<g transform="translate(1 1)"><g transform="rotate(30 10 10)"><rect x="4" y="4" width="8" height="5" rx="1.5"/><line x1="4" y1="12" x2="12" y2="12"/></g></g>`,
      `<path transform="rotate(90 12 12)" d="M15,3l3,3-3,3m3-3h-6a3,2 0 0 0-3,2"/>`,
      `<circle transform="scale(-1 1) translate(-24 0)" cx="6" cy="18" r="2.5"/>`,
      `<ellipse transform="rotate(45 18 18)" cx="18" cy="18" rx="3" ry="1.5"/>`,
      `<polyline transform="matrix(0 -1 1 0 0 24)" points="2,2 4,6 6,2"/>`,
    ].join("") + "</svg>";
    const kept = ROOT + `<defs><circle id="d" cx="0" cy="0" r="2"/></defs><use href="#d" transform="translate(5 5)"/>` +
      `<g transform="rotate(10)"><path d="M2,2h4"/><use href="#d" x="9" y="9"/></g><path transform="scale(2" d="M1,1h2"/></svg>`;

    const results = await page.js(`(async () => {
      const { cleanSvg } = await import('/src/clean-svg.js');
      const raster = (svgText) => new Promise((res) => {
        const t = svgText.replace('<svg', '<svg width="240" height="240"');
        const img = new Image(); img.onload = () => { const c = Object.assign(document.createElement('canvas'), { width: 240, height: 240 }); const g = c.getContext('2d'); g.drawImage(img, 0, 0); res(g.getImageData(0, 0, 240, 240).data); };
        img.src = 'data:image/svg+xml,' + encodeURIComponent(t);
      });
      const input = ${JSON.stringify(transformed)};
      const cleaned = cleanSvg(input);
      const [a, b] = [await raster(input), await raster(cleaned.svg)];
      let diff = 0, ink = 0;
      for (let i = 3; i < a.length; i += 4) { if (a[i] > 40 || b[i] > 40) ink++; if (Math.abs(a[i] - b[i]) > 64) diff++; }
      return { cleaned, diff: diff / ink, kept: cleanSvg(${JSON.stringify(kept)}) };
    })()`);
    const { svg, notes } = results.cleaned;
    assert.doesNotMatch(svg, /transform|<g/, svg);
    assert.match(svg, /<path d="M/, "the rotated rect and ellipse become paths");
    assert.match(svg, /<circle cx="18" cy="18" r="2.5"/, "a mirrored circle stays a circle");
    assert.deepEqual(notes, ["Applied 6 transforms to the coordinates."]);
    assert.ok(results.diff < 0.005, `${(results.diff * 100).toFixed(2)}% of the drawing differs:\n${svg}`);

    const keptSvg = results.kept.svg;
    assert.match(keptSvg, /<use href="#d" transform="translate\(5 5\)"/, "a <use> keeps its transform");
    assert.match(keptSvg, /<g transform="rotate\(10\)">/, "so does a group with a <use> in it");
    assert.match(keptSvg, /<circle id="d" cx="0" cy="0" r="2"/, "what a <use> draws stays as it is");
    assert.match(keptSvg, /transform="scale\(2"/, "an unreadable transform stays");
    assert.deepEqual(results.kept.notes, ["Kept 3 transforms that couldn't be applied to the coordinates."]);

    // In the editor: the checker offers Clean up for a transformed shape, and it clears the finding.
    await editor.open("bell");
    await editor.setCode(ROOT + `<path transform="translate(2 0)" d="M4,4h6"/></svg>`);
    assert.match(await page.js(`document.querySelector('.check-list').textContent`), /is transformed[^]*Clean up/);
    await editor.action("cleanUp");
    assert.match(await editor.code(), /<path d="M6,4h6"\/>/);
    assert.match(await editor.status(), /Applied a transform to the coordinates/);
    await done();
  });

  it("Round rounds to the chosen precision, remembers it, and ⌘Z undoes it", async () => {
    const { page, editor, done } = await app();
    await editor.open("bell");
    const original = await editor.code();
    assert.equal(await page.js(`document.querySelector('.round-decimals').selectedOptions[0].textContent`), "0.1");
    await editor.action("round");
    assert.match(await editor.code(), /M10\.3,21a2,2,0,0,0,3\.4,0/);
    assert.match(await editor.status(), /^Rounded 2 numbers to multiples of 0\.1/);
    await editor.action("round");
    assert.match(await editor.status(), /already a multiple of 0\.1/);
    await page.key("z", { code: "KeyZ", keyCode: 90, modifiers: 4, commands: ["undo"] });
    assert.equal(await editor.code(), original);
    await page.js(`(() => { const s = document.querySelector('.round-decimals'); s.value = '0'; s.dispatchEvent(new Event('change')); })()`);
    assert.equal(await page.js(`localStorage.getItem('iconset-editor.round')`), "0");
    await done();
  });

  it("fits pasted SVG to 24×24 without changing how it looks", async () => {
    const { page, editor, done } = await app();
    const samples = {
      feather48: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none" stroke="black" stroke-width="2" stroke-linecap="round"><path d="m8 24h32m-16-16v32"/><circle cx="24" cy="24" r="20"/></svg>`,
      offsetWide: `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -5 100 50" fill="none" stroke="black" stroke-width="3"><g transform="rotate(20 40 20)"><rect width="30" height="15" rx="3"/><polygon points="40,5 60,5 50,25"/></g><path d="M-5 40 A10 10 0 0 0 15 40 V30 H70 l10-10z"/><line x1="0" y1="0" x2="80" y2="40"/></svg>`,
      sizeOnly: `<svg xmlns="http://www.w3.org/2000/svg" width="64px" height="64px"><g><path fill="none" stroke="#000" stroke-width="4" d="M8,32c0-13.3,10.7-24,24-24s24,10.7,24,24S45.3,56,32,56S8,45.3,8,32z"/><ellipse fill="none" stroke="#000" stroke-width="4" cx="32" cy="32" rx="8" ry="12"/></g></svg>`,
      useDefs: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none" stroke="black" stroke-width="6"><defs><circle id="d" cx="0" cy="0" r="10"/></defs><use href="#d" x="30" y="30"/><use href="#d" x="70" y="70"/><path d="M10 90 L90 10"/></svg>`,
    };
    const results = await page.js(`(async () => {
      const { fitToGrid } = await import('/src/fit-svg.js');
      const raster = (svgText) => new Promise((res) => {
        let t = svgText.replace(/^[\\s\\S]*?(<svg)/, '$1').replace(/<svg([^>]*?)>/, (m, a) => '<svg' + a.replace(/\\s(width|height)="[^"]*"/g, '') + ' width="240" height="240">');
        if (!/viewBox/.test(t)) t = t.replace('<svg', '<svg viewBox="0 0 64 64"');
        const img = new Image(); img.onload = () => { const c = Object.assign(document.createElement('canvas'), { width: 240, height: 240 }); const g = c.getContext('2d'); g.drawImage(img, 0, 0); res(g.getImageData(0, 0, 240, 240).data); };
        img.src = 'data:image/svg+xml,' + encodeURIComponent(t);
      });
      const out = {};
      for (const [name, text] of Object.entries(${JSON.stringify(samples)})) {
        const r = fitToGrid(text);
        if (!r) { out[name] = null; continue; }
        const [a, b] = [await raster(text), await raster(r.svg)];
        let diff = 0, ink = 0;
        for (let i = 3; i < a.length; i += 4) { if (a[i] > 40 || b[i] > 40) ink++; if (Math.abs(a[i] - b[i]) > 64) diff++; }
        out[name] = { diff: diff / ink, viewBox: r.svg.match(/viewBox="([^"]*)"/)?.[1] };
      }
      out.already24 = fitToGrid('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1"/></svg>');
      out.percent = fitToGrid('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="10%" width="5" height="5"/></svg>');
      return out;
    })()`);
    for (const name of Object.keys(samples)) {
      assert.ok(results[name], `${name} wasn't fitted`);
      assert.equal(results[name].viewBox, "0 0 24 24", name);
      assert.ok(results[name].diff < 0.005, `${name}: ${(results[name].diff * 100).toFixed(2)}% of the drawing differs`);
    }
    assert.equal(results.already24, null, "a 24×24 SVG is left as it is");
    assert.equal(results.percent, null, "percentages can't be scaled: left as pasted");

    await editor.open("bell");
    await page.js(`(() => { const t = document.querySelector('.editor-code'); t.focus(); t.select();
      const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(samples.feather48)});
      t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    assert.match(await editor.code(), /viewBox="0 0 24 24"/);
    assert.match(await editor.status(), /^Resized from viewBox “0 0 48 48” to 24×24/);
    await page.key("z", { code: "KeyZ", keyCode: 90, modifiers: 4 });
    assert.match(await editor.code(), /viewBox="0 0 24 24"[^]*M18,8c0,7/, "⌘Z brings back what was there");
    await done();
  });
});

describe("node properties", { skip }, () => {
  it("shows the command under the caret, edits it from fields, and drags its handles", async () => {
    const { page, editor, done } = await app();
    const panel = () => page.js(`({ title: document.querySelector('.node-props-title').textContent,
      fields: [...document.querySelectorAll('.prop')].map(l => l.textContent + '=' + (l.querySelector('input').type === 'checkbox' ? l.querySelector('input').checked : l.querySelector('input').value)),
      handles: document.querySelectorAll('.handle').length })`);
    const d = async () => (await editor.code()).match(/d="([^"]*)"/)[1];
    async function drag(handle, dx, dy) {
      const r = await page.js(`JSON.parse(JSON.stringify(document.querySelector('.handle[data-handle="${handle}"]').getBoundingClientRect()))`);
      const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
      await page.mouse(x, y, { type: "mousePressed" });
      for (let k = 1; k <= 4; k++) await page.mouse(x + (dx * k) / 4, y + (dy * k) / 4, { type: "mouseMoved" });
      await page.mouse(x + dx, y + dy, { type: "mouseReleased" });
      await sleep(50);
    }
    const unit = async () => (await page.js(`document.querySelector('.editor-canvas').getBoundingClientRect().width`)) / 24;

    await editor.open("bell");
    await editor.caretAt("c0,7", 2);
    let p = await panel();
    assert.match(p.title, /Curve \(c, relative\)/);
    assert.deepEqual(p.fields.slice(0, 6), ["X1=0", "Y1=7", "X2=3", "Y2=9", "X=3", "Y=9"]);

    await page.js(`(() => { const i = document.querySelectorAll('.prop input')[4]; i.focus(); i.value = '4'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.match(await d(), /^M18,8c0,7,3,9,4,9/);

    // Dragging a node of a relative path moves only that node: the next command is compensated
    await editor.setCode(`${SVG_OPEN}\n  <path d="M4 4l4 0l0 4l4 0"/>\n</svg>`);
    await editor.caretAt("l4 0l", 2);
    await drag(0, 0, 2 * (await unit()));
    assert.equal(await d(), "M4 4l4 2l0 2l4 0");

    // Shapes and points
    await editor.setCode(`${SVG_OPEN}\n  <rect width="16" height="20" rx="2" x="4" y="2"/>\n  <circle cx="12" cy="18" r="1"/>\n  <polyline points="2 2 6 6 10 2"/>\n</svg>`);
    await editor.caretAt("<rect", 2);
    p = await panel();
    assert.ok(p.fields.includes("width=16") && p.handles > 0, JSON.stringify(p));
    await editor.caretAt("6 6", 1);
    await drag(1, await unit(), await unit());
    assert.match(await editor.code(), /points="2 2 7 7 10 2"/);

    // Numbers written without separators stay apart when edited
    await editor.setCode(`${SVG_OPEN}\n  <path d="M4-5L10.5.5"/>\n</svg>`);
    await editor.caretAt("M4", 1);
    await page.js(`(() => { const i = document.querySelectorAll('.prop input')[1]; i.focus(); i.value = '5'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.equal(await d(), "M4 5L10.5.5");

    // Clicking a shape in the preview selects it in the markup
    await editor.setCode(`${SVG_OPEN}\n  <line x1="2" y1="12" x2="22" y2="12"/>\n  <path d="M4 4H20V8"/>\n</svg>`);
    const c = await page.js(`JSON.parse(JSON.stringify(document.querySelector('.editor-canvas').getBoundingClientRect()))`);
    await page.mouse(c.x + (c.width * 8) / 24, c.y + c.height / 2);
    await sleep(50);
    assert.match((await panel()).title, /^line/);
    await done();
  });

  it("type changes, split and delete keep the drawing", async () => {
    const { page, editor, done } = await app();
    const problems = await page.js(`(async () => {
      const m = await import('/src/svg-source.js');
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.body.appendChild(document.createElementNS(NS, 'svg'));
      const sample = (d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); const L = p.getTotalLength(); const pts = []; for (let i = 0; i <= 300; i++) { const q = p.getPointAtLength(L * i / 300); pts.push([q.x, q.y]); } p.remove(); return pts; };
      const distance = (a, b) => Math.max(...[[a, b], [b, a]].map(([x, y]) => Math.max(...x.map(p => Math.min(...y.map(q => Math.hypot(p[0] - q[0], p[1] - q[1])))))));
      const apply = (fn, d, k, ...args) => { const text = '<path d="' + d + '"/>'; const r = m[fn](m.parsePathData(d, 9), k, ...args, text, d); return r && m.applyEdits(text, r.edits, 0).text.match(/d="([^"]*)"/)[1]; };
      const problems = [];
      for (const d of ${JSON.stringify(PATHS)}) {
        m.parsePathData(d).forEach((seg, k) => {
          // Exact conversions: to its own type, and anything to a cubic curve
          for (const type of [seg.upper, ...(['Q', 'T', 'A', 'L', 'S'].includes(seg.upper) ? ['C'] : [])]) {
            for (const rel of [false, true]) {
              if (type === 'Z') continue;
              const out = apply('convertSegment', d, k, type, rel);
              const h = distance(sample(d), sample(out));
              if (h > 0.02) problems.push(d + ' [' + k + '→' + type + (rel ? ' rel' : '') + '] moved by ' + h.toFixed(3) + ': ' + out);
            }
          }
          const split = apply('splitSegment', d, k);
          if (split) { const h = distance(sample(d), sample(split)); if (h > 0.02) problems.push('split ' + d + ' [' + k + '] moved by ' + h.toFixed(3)); }
        });
      }
      return problems;
    })()`);
    assert.deepEqual(problems, []);

    // In the editor: H → C, then relative; split; delete
    await editor.open("bell");
    await editor.caretAt("H3", 1);
    await page.js(`document.querySelector('.type-button[data-type=C]').click()`);
    assert.match(await editor.code(), /9C\d/);
    assert.match(await page.js(`document.querySelector('.node-props-title').textContent`), /Curve \(C/);
    await editor.caretAt("c0,7", 2);
    await page.js(`document.querySelector('[data-op=split]').click()`);
    const afterSplit = (await editor.code()).match(/d="([^"]*)"/)[1];
    assert.equal(afterSplit.match(/[a-zA-Z]/g).length, 8, afterSplit); // bell's 7 commands + 1
    await page.js(`document.querySelector('[data-op=delete]').click()`);
    assert.equal((await editor.code()).match(/d="([^"]*)"/)[1].match(/[a-zA-Z]/g).length, 7);
    await done();
  });
});

describe("checker", { skip }, () => {
  it("badges icons that need work, filters the grid to them, and lists what's wrong in the editor", async () => {
    const { page, editor, done } = await app();
    // Other tests add icons to the project copy: go by its files.
    const dir = join(copy.dir, "src/icons");
    const files = readdirSync(dir).filter((f) => f.endsWith(".svg"));
    const total = files.length;
    await page.waitFor(`document.querySelectorAll('.icon-card').length === ${total}`);
    const needsWork = files.filter((f) => checkSvg(readFileSync(join(dir, f), "utf8")).length).length;
    assert.equal(await page.js(`document.querySelectorAll('.icon-check').length`), needsWork);

    const filter = (value) => page.js(`(() => { const f = document.getElementById('icon-filter'); f.value = '${value}'; f.dispatchEvent(new Event('change')); return document.querySelector('.search-count').textContent; })()`);
    assert.equal(await filter("work"), `${needsWork} of ${total}`);
    assert.equal(await page.js(`[...document.querySelectorAll('.icon-card')].filter(c => !c.hidden && !c.querySelector('.icon-check')).length`), 0);
    assert.equal(await filter("errors"), `0 of ${total}`);
    assert.equal(await page.js(`document.querySelector('.search-empty').textContent`), "No icons with errors.");
    await filter("all");

    await editor.open("bell");
    assert.equal(await page.js(`document.querySelector('.check-list').textContent`), "No problems found.");
    const broken = `${SVG_OPEN}\n  <path d="M4,4L20,20"/>\n  <circle cx="12" cy="12" r="11"/>\n  <path d="M4,4L20,20"/>\n</svg>`;
    await editor.setCode(broken);
    assert.equal(await page.js(`document.querySelector('.check-summary').textContent`), "1 error, 4 warnings");
    const items = await page.js(`[...document.querySelectorAll('.check-item')].map(b => [b.dataset.level, b.textContent])`);
    assert.deepEqual(items.map(([level]) => level), ["warning", "warning", "warning", "warning", "error"]);
    assert.match(items[4][1], /^L4This <path> is the same as the one on line 2/);

    // Clicking a finding selects what it's about and shows it under Properties.
    await page.click(".check-item[data-level=error]");
    assert.deepEqual(
      await page.js(`(() => { const t = document.querySelector('.editor-code'); return [document.activeElement === t, t.value.slice(t.selectionStart, t.selectionEnd)]; })()`),
      [true, '<path d="M4,4L20,20"/>'],
    );
    assert.equal(await page.js(`document.querySelector('.node-props-title').textContent`), "path");

    // Fixing it updates the list.
    await editor.setCode(broken.replace(/\n  <path d="M4,4L20,20"\/>\n<\/svg>/, "\n</svg>").replace('r="11"', 'r="8"'));
    assert.equal(await page.js(`document.querySelector('.check-list').textContent`), "No problems found.");
    assert.equal(await page.js(`document.querySelector('.check-summary').textContent`), "");
    await done();
  });
});

describe("checker fixes", { skip }, () => {
  it("fixes one finding, or all of them in one undo step", async () => {
    const { page, editor, done } = await app();
    await editor.open("bell");
    const messy = `${SVG_OPEN}\n  <path d="M5.95,10v4m2.55-4v4h0"/>\n  <path d="M5.95,10v4m2.55-4v4h0"/>\n</svg>`;
    await editor.setCode(messy);
    const fixes = () => page.js(`[...document.querySelectorAll('.check-fix')].map(b => b.textContent)`);
    assert.deepEqual(await fixes(), ["Snap", "Delete", "Delete"]);
    assert.equal(await page.js(`document.querySelector('[data-action=fixAll]').textContent`), "Fix all (3)");

    // One fix: the snap. Undo takes it back.
    await page.click(".check-fix");
    assert.equal(await editor.code(), messy.replace('M5.95,10v4m2.55-4v4h0"/>\n  <path', 'M6,10v4m2.5-4v4h0"/>\n  <path'));
    assert.match(await editor.status(), /^Move it to 6, 10: done/);
    await page.click('[data-action="undo"]');
    assert.equal(await editor.code(), messy);

    // Fix all: the copy and the h0 go first, then the snap; one step to undo.
    await page.click('[data-action="fixAll"]');
    assert.equal(await editor.code(), `${SVG_OPEN}\n  <path d="M6,10v4m2.5-4v4"/>\n</svg>`);
    assert.equal(await page.js(`document.querySelector('.check-list').textContent`), "No problems found.");
    assert.equal(await page.js(`document.querySelector('[data-action=fixAll]').hidden`), true);
    assert.match(await editor.status(), /^Fixed 3 findings/);
    await page.click('[data-action="undo"]');
    assert.equal(await editor.code(), messy);

    // Clean up and Fit run as the editor's own.
    await editor.setCode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path d="M8,8H40" stroke="red"/></svg>`);
    assert.deepEqual((await fixes()).sort(), ["Clean up", "Clean up", "Clean up", "Clean up", "Clean up", "Clean up", "Fit"]);
    await page.click('.check-fix[title^="Scale"]');
    assert.match(await editor.code(), /^<svg[^>]*viewBox="0 0 24 24"/);
    await page.click('[data-action="fixAll"]');
    assert.deepEqual(await fixes(), []);
    await done();
  });
});

describe("move and scale", { skip }, () => {
  it("moves and scales a subpath or a whole path by dragging its box, typing in its fields and flipping", async () => {
    const { page, editor, done } = await app();
    await editor.open("bell");
    const original = await editor.code();
    const d = async () => (await editor.code()).match(/ d="([^"]*)"/)[1];
    const box = () => page.js(`[...document.querySelectorAll('.box-fields [data-box]')].map(i => i.value)`);
    const drag = async (selector, dx, dy) => {
      const r = await page.js(`JSON.parse(JSON.stringify(document.querySelector('${selector}').getBoundingClientRect()))`);
      const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
      await page.mouse(x, y, { type: "mousePressed" });
      for (let k = 1; k <= 4; k++) await page.mouse(x + (dx * k) / 4, y + (dy * k) / 4, { type: "mouseMoved" });
      await page.mouse(x + dx, y + dy, { type: "mouseReleased" });
      await sleep(100);
    };

    // The clapper: subpath 2 of 2.
    await editor.caretAt("M10.27", 2);
    assert.equal(await page.js(`document.querySelector('.box-toggle').hidden`), false);
    await page.click(".box-toggle");
    assert.equal(await page.js(`document.querySelector('.node-props-title').textContent`), "subpath 2 of 2 · move & scale");
    assert.deepEqual(await box(), ["10.27", "21", "3.46", "0.996"]);
    assert.equal(await page.js(`document.querySelectorAll('.box-handle').length`), 4);

    // Dragging inside the box moves it, its top left corner snapping to the grid; the bell stays.
    const unit = await page.js(`document.querySelector('.editor-canvas').getBoundingClientRect().width / 24`);
    await drag(".box-move", -unit * 2.2, -unit);
    assert.equal(await d(), "M18,8c0,7,3,9,3,9H3s3-2,3-9A6,6,0,0,1,18,8M8,20a2,2,0,0,0,3.46,0");
    await page.click('[data-action="undo"]');
    assert.equal(await editor.code(), original, "the whole drag is one step");

    // Typing a width scales from the top left corner, keeping the ratio; one step per field.
    await page.click('.box-fields [data-box="w"]');
    await page.js(`(() => { const i = document.querySelector('.box-fields [data-box="w"]'); i.value = '6.9'; i.dispatchEvent(new Event('input', { bubbles: true })); i.value = '6.92'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.equal(await d(), "M18,8c0,7,3,9,3,9H3s3-2,3-9A6,6,0,0,1,18,8M10.27,21a4,4,0,0,0,6.92,0");
    await page.click('[data-action="undo"]');
    assert.equal(await editor.code(), original);

    // Whole path, flipped upside down: the arc's sweep turns with it.
    await page.click(".box-whole-input");
    assert.equal(await page.js(`document.querySelector('.node-props-title').textContent`), "path · move & scale");
    await page.click('[data-flip="y"]');
    // Mirrored around the middle of the drawing (y 2 to 21.996, the clapper's arc bottom).
    assert.equal(await d(), "M18,15.996c0,-7,3,-9,3,-9H3s3,2,3,9A6,6,0,0,0,18,15.996M10.27,2.996a2,2,0,0,1,3.46,0");
    await page.click('[data-flip="y"]');
    // Back where it started (a separator written before a minus sign stays: "3,-2").
    assert.equal((await d()).replace(/,(?=-)/g, ""), original.match(/ d="([^"]*)"/)[1], "flipping twice");

    // A circle only scales the same both ways.
    await editor.setCode(`${SVG_OPEN}\n  <circle cx="12" cy="12" r="4"/>\n</svg>`);
    await editor.caretAt("<circle", 2);
    assert.deepEqual(await page.js(`(() => { const i = document.querySelector('.box-lock input'); return [i.checked, i.disabled]; })()`), [true, true]);

    // Off again: the usual handles and fields are back.
    await page.click(".box-toggle");
    assert.equal(await page.js(`document.querySelectorAll('.box-handle').length`), 0);
    assert.equal(await page.js(`document.querySelector('.node-props-title').textContent`), "circle");
    await done();
  });
});

describe("compare", { skip }, () => {
  it("draws another icon, or the saved version, faintly behind the one being edited", async () => {
    const { page, editor, done } = await app();
    await editor.open("android");
    const state = () => page.js(`[document.querySelector('.compare-toggle').textContent, document.querySelector('.editor-compare').innerHTML.includes('<svg')]`);
    assert.deepEqual(await state(), ["Compare", false]);

    // Another icon, by name (typed in a plain field: no capitals or corrections).
    await page.click(".compare-toggle");
    assert.equal(await page.js(`document.activeElement.className`), "compare-name");
    assert.deepEqual(await page.js(`(() => { const i = document.querySelector('.compare-name'); return [i.getAttribute('autocapitalize'), i.spellcheck, document.querySelectorAll('#compare-names option').length > 100]; })()`), ["off", false, true]);
    await page.js(`(() => { const i = document.querySelector('.compare-name'); i.value = 'android-alt'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.deepEqual(await state(), ["vs android-alt", true]);
    const altSvg = readFileSync(join(copy.dir, "src/icons/android-alt.svg"), "utf8");
    assert.equal(await page.js(`document.querySelectorAll('.editor-compare svg *').length`), (altSvg.match(/<(path|line|circle|rect|polyline|polygon|ellipse)\b/g) ?? []).length);

    // Escape closes the menu, not the editor.
    await page.key("Escape", { code: "Escape", keyCode: 27 });
    assert.equal(await page.js(`document.querySelector('.compare-menu').hidden`), true);
    assert.equal(await editor.isOpen(), true);

    // The saved version: what an edit changed.
    await page.click(".compare-toggle");
    await page.click(".compare-saved");
    assert.deepEqual(await state(), ["vs saved", true]);
    const saved = await page.js(`document.querySelector('.editor-compare').innerHTML`);
    await editor.setCode((await editor.code()).replace('r="0.15"', 'r="2"'));
    assert.equal(await page.js(`document.querySelector('.editor-compare').innerHTML`), saved, "the saved version stays as saved");

    // Off; and another icon opens without it.
    await page.click(".compare-toggle");
    await page.click(".compare-off");
    assert.deepEqual(await state(), ["Compare", false]);
    await page.click(".compare-toggle");
    await page.click(".compare-saved");
    page.answers.push(true); // discard the edit when closing
    await editor.close();
    await editor.open("bell");
    assert.deepEqual(await state(), ["Compare", false]);
    await done();
  });
});

describe("undo", { skip }, () => {
  const CMD = 4; // ⌘ (Meta) in DevTools modifiers
  const SHIFT = 8;

  it("undoes and redoes property edits as whole steps, with the buttons and ⌘Z / ⇧⌘Z", async () => {
    const { page, editor, done } = await app();
    const d = async () => (await editor.code()).match(/d="([^"]*)"/)[1];
    const undoKey = () => page.key("z", { code: "KeyZ", keyCode: 90, modifiers: CMD });
    const redoKey = () => page.key("z", { code: "KeyZ", keyCode: 90, modifiers: CMD | SHIFT });
    const buttons = () => page.js(`[document.querySelector('[data-action=undo]').disabled, document.querySelector('[data-action=redo]').disabled]`);
    const field = (i) => `document.querySelectorAll('.prop input')[${i}]`;

    await editor.open("bell");
    const original = await d();
    assert.deepEqual(await buttons(), [true, true], "nothing to undo or redo on open");

    // Typing into a field, character by character: one step
    await editor.caretAt("c0,7", 2);
    for (const value of ["1", "12", "12."]) {
      await page.js(`(() => { const i = ${field(4)}; i.focus(); i.value = '${value}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    }
    await page.js(`(() => { const i = ${field(4)}; i.value = '12.5'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.match(await d(), /^M18,8c0,7,3,9,12\.5,9/);
    // ↑ three times in another field: one step
    await page.js(`${field(5)}.focus()`);
    for (let k = 0; k < 3; k++) await page.key("ArrowUp", { keyCode: 38 });
    assert.match(await d(), /^M18,8c0,7,3,9,12\.5,12/);
    assert.deepEqual(await buttons(), [false, true]);

    await undoKey(); // from inside the field
    assert.match(await d(), /^M18,8c0,7,3,9,12\.5,9H/, "the three steps of ↑ undo together");
    await page.click('[data-action="undo"]');
    assert.equal(await d(), original, "the typing undoes in one go");
    assert.deepEqual(await buttons(), [true, false]);
    await redoKey();
    assert.match(await d(), /^M18,8c0,7,3,9,12\.5,9H/);
    await page.click('[data-action="redo"]');
    assert.match(await d(), /^M18,8c0,7,3,9,12\.5,12/);

    // A drag, however many moves: one step (the first control point, which is on the canvas)
    const before = await d();
    const r = await page.js(`JSON.parse(JSON.stringify(document.querySelector('.handle[data-handle="0"]').getBoundingClientRect()))`);
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    await page.mouse(x, y, { type: "mousePressed" });
    for (let k = 1; k <= 10; k++) {
      await page.mouse(x + k * 3, y + k * 2, { type: "mouseMoved" });
      await sleep(150); // slower than the 1 s merge window in total
    }
    await page.mouse(x + 30, y + 20, { type: "mouseReleased" });
    assert.notEqual(await d(), before);
    await undoKey();
    assert.equal(await d(), before, "the whole drag undoes in one step");

    // Type change and split are a step each; the caret comes back
    await editor.caretAt("H3", 1);
    await page.js(`document.querySelector('.type-button[data-type=C]').click()`);
    await page.js(`document.querySelector('[data-op=split]').click()`);
    await undoKey();
    await undoKey();
    assert.equal(await d(), before);
    assert.equal(await page.js(`(() => { const t = document.querySelector('.editor-code'); return t.value.slice(t.selectionStart - 1, t.selectionStart + 1); })()`), "H3");

    // ⌥↑ nudges on one number: one step
    await editor.caretAt("A6,6", 1);
    for (let k = 0; k < 4; k++) await page.key("ArrowUp", { keyCode: 38, modifiers: 1 });
    assert.match(await d(), /A10,6/);
    await undoKey();
    assert.match(await d(), /A6,6/);
    await done();
  });

  it("undoes Round, Clean up, Revert, a pasted SVG and typing; a new icon starts a new history", async () => {
    const { page, editor, done } = await app();
    const undoKey = () => page.key("z", { code: "KeyZ", keyCode: 90, modifiers: CMD });
    await editor.open("bell");
    const original = await editor.code();

    await editor.action("round");
    await editor.action("cleanUp");
    const cleaned = await editor.code();
    await editor.action("revert");
    assert.equal(await editor.code(), original);
    await undoKey();
    assert.equal(await editor.code(), cleaned, "Revert undoes");
    await undoKey();
    await undoKey();
    assert.equal(await editor.code(), original, "Clean up and Round undo");

    // Typing in the markup: a burst is one step
    await page.js(`(() => { const t = document.querySelector('.editor-code'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); })()`);
    await page.send("Input.insertText", { text: "<" });
    await page.send("Input.insertText", { text: "!" });
    await page.send("Input.insertText", { text: "-- x -->" });
    assert.ok((await editor.code()).endsWith("<!-- x -->"));
    await undoKey();
    assert.equal(await editor.code(), original);

    await editor.close();
    await editor.open("calendar");
    assert.equal(await page.js(`document.querySelector('[data-action=undo]').disabled`), true, "a fresh history per icon");
    await done();
  });
});

describe("phones", { skip }, () => {
  it("the editor fills the screen, has 16px fields and doesn't pop up the keyboard", async () => {
    const { page, editor, done } = await app({ width: 393, height: 852, mobile: true, scale: 3, touch: true });
    assert.equal(await page.js(`matchMedia('(pointer: coarse)').matches`), true);
    assert.ok((await page.js(`document.documentElement.scrollWidth`)) <= 393, "no sideways scrolling");
    await editor.open("bell");
    const r = await page.js(`JSON.parse(JSON.stringify(document.getElementById('editor').getBoundingClientRect()))`);
    assert.deepEqual([r.left, r.top, r.width, r.height].map(Math.round), [0, 0, 393, 852]);
    assert.notEqual(await page.js(`document.activeElement.className`), "editor-code");
    await editor.caretAt("c0,7", 2);
    const sizes = await page.js(`[...document.querySelectorAll('#editor textarea, #editor select, #editor input:not([type=checkbox]), #icon-search')].map(e => parseFloat(getComputedStyle(e).fontSize))`);
    assert.ok(sizes.length >= 8 && sizes.every((s) => s >= 16), `font sizes: ${sizes}`);
    await done();
  });
});
