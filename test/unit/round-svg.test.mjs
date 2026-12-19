import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { roundSvg } from "../../src/round-svg.js";
import { parsePathData, parsePoints, scanElements } from "../../src/svg-source.js";

const ICON_DIR = new URL("../../src/icons/", import.meta.url);
const icons = readdirSync(ICON_DIR)
  .filter((f) => f.endsWith(".svg"))
  .map((f) => [f, readFileSync(new URL(f, ICON_DIR), "utf8")]);

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`;
const SIZE_ATTRS = new Set(["r", "rx", "ry", "width", "height"]);

/** Every absolute position in the markup: path points (ends and controls), polyline points, shape attributes. */
function coordinates(text) {
  return scanElements(text).flatMap((el) =>
    el.attrs.flatMap((a) => {
      if (a.name === "d") return parsePathData(a.value).flatMap((s) => [s.to, ...(s.controls ?? []).map((c) => c.at)].filter(Boolean)).map((p) => ({ p }));
      if (a.name === "points") return parsePoints(a.value).map(({ x, y }) => ({ p: [x.value, y.value] }));
      if (/^(x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height)$/.test(a.name) && /^\s*[-\d.]+\s*$/.test(a.value)) {
        return [{ p: [parseFloat(a.value), 0], size: SIZE_ATTRS.has(a.name) }];
      }
      return [];
    }),
  );
}

describe("roundSvg", () => {
  it("rounds every icon at every precision: on the grid, within half a step, idempotent", () => {
    for (const [name, text] of icons) {
      const before = coordinates(text);
      for (const decimals of [0, 1, 2, 3]) {
        const step = 10 ** -decimals;
        const { text: out } = roundSvg(text, decimals);
        const after = coordinates(out);
        assert.equal(after.length, before.length, `${name} @${decimals}: number of points`);
        after.forEach(({ p }, k) => {
          for (const i of [0, 1]) {
            const was = before[k].p[i];
            const bumped = before[k].size && p[i] === step && was > 0 && was < step / 2; // sizes never become 0
            if (!bumped) assert.ok(Math.abs(p[i] - was) <= step / 2 + 1e-9, `${name} @${decimals}: ${was} → ${p[i]}`);
            assert.ok(Math.abs(p[i] / step - Math.round(p[i] / step)) < 1e-6, `${name} @${decimals}: ${p[i]} not a multiple of ${step}`);
          }
        });
        assert.equal(roundSvg(out, decimals).changed, 0, `${name} @${decimals}: rounding twice changes more`);
      }
    }
  });

  it("doesn't let relative commands drift", () => {
    const long = svg(`<path d="m0.04 0.04 ${Array(40).fill("l0.33 0.27").join(" ")}"/>`);
    const end = (text) => parsePathData(text.match(/d="([^"]*)"/)[1]).at(-1).to;
    const [x, y] = end(long);
    for (const decimals of [0, 1, 2]) {
      const [rx, ry] = end(roundSvg(long, decimals).text);
      const half = 10 ** -decimals / 2 + 1e-9;
      assert.ok(Math.abs(rx - x) <= half && Math.abs(ry - y) <= half, `@${decimals}: ${[x, y]} → ${[rx, ry]}`);
    }
  });

  it("keeps radii and sizes above 0", () => {
    const { text } = roundSvg(svg(`<path d="M2 2a0.3 0.3 0 0 1 0.6 0"/><circle cx="3.3" cy="3.3" r="0.2"/>`), 0);
    assert.match(text, /a1 1 0 0 1 1 0/);
    assert.match(text, /r="1"/);
  });

  it("keeps numbers apart where they were written without separators", () => {
    const { text } = roundSvg(svg(`<path d="M1.25-2.75L3.5.5h-.25v.125z"/>`), 0);
    assert.equal(text.match(/d="([^"]*)"/)[1], "M1-3L4 1h-1v0z");
  });

  it("leaves viewBox, stroke widths, transforms and percentages alone", () => {
    const input = `<svg viewBox="0 0 24.5 24.5" stroke-width="1.25"><g transform="translate(0.33 0.66)"><rect x="10%" y="1.26" width="4.44" height="2"/></g></svg>`;
    const { text, changed } = roundSvg(input, 1);
    assert.equal(changed, 2);
    assert.equal(text, `<svg viewBox="0 0 24.5 24.5" stroke-width="1.25"><g transform="translate(0.33 0.66)"><rect x="10%" y="1.3" width="4.4" height="2"/></g></svg>`);
  });

  it("maps the caret through the edits", () => {
    const input = svg(`<path d="M1.234 5.678L9 9"/>`);
    const caret = input.indexOf("L9");
    const { text, caret: moved } = roundSvg(input, 1, caret);
    assert.equal(text.slice(moved, moved + 2), "L9");
  });
});
