import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { shapeAt } from "../../src/transform-svg.js";
import { applyEdits, parsePathData, scanElements } from "../../src/svg-source.js";

const ICON_DIR = new URL("../../src/icons/", import.meta.url);
const icons = readdirSync(ICON_DIR)
  .filter((f) => f.endsWith(".svg"))
  .map((f) => [f, readFileSync(new URL(f, ICON_DIR), "utf8")]);

const OPEN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">`;
const icon = (body) => `${OPEN}${body}</svg>`;
/** Transform the shape at `needle` (+ offset) and return the new markup. */
function apply(text, needle, t, options) {
  const shape = shapeAt(text, text.indexOf(needle) + 1, options);
  return applyEdits(text, shape.transform(t), 0).text;
}
const map = ({ scale = [1, 1], origin = [0, 0], translate = [0, 0] }) => ([x, y]) => [
  origin[0] + (x - origin[0]) * scale[0] + translate[0],
  origin[1] + (y - origin[1]) * scale[1] + translate[1],
];
/** A path's points, absolute: ends and curve controls (arcs: also radii and sweep). */
const points = (s) => [s.to, ...(s.cubic ?? []), ...(s.quad ? [s.quad] : [])];
// Each value is written to 3 decimals: an end point is within half a step on each axis (no drift
// along the path), a control point reflected by an S or T from two rounded points within a bit more.
const close = (p, q, what, tolerance) => assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < tolerance, `${what}: ${p} vs ${q}`);

describe("shapeAt", () => {
  it("measures the drawing: the subpath under the caret, or the whole path", () => {
    const text = icon('<path d="M4,4H8V8M12,12a2,2,0,0,0,4,0"/>');
    const first = shapeAt(text, text.indexOf("H8"));
    assert.equal(first.label, "subpath 1 of 2");
    assert.deepEqual(first.box, [4, 4, 8, 8]);
    const arc = shapeAt(text, text.indexOf("a2"));
    assert.equal(arc.label, "subpath 2 of 2");
    assert.deepEqual(arc.box.map((n) => Math.round(n * 100) / 100), [12, 12, 16, 14]); // the arc bulges to y = 14
    assert.equal(shapeAt(text, text.indexOf("H8"), { whole: true }).label, "path");
    assert.equal(shapeAt(text, text.indexOf("<path") + 2).label, "path");
  });

  it("refuses the root, transformed shapes and things without geometry", () => {
    const text = icon('<g transform="rotate(45)"><path d="M4,4H8"/></g><use href="#a"/>');
    assert.equal(shapeAt(text, 2), null);
    assert.equal(shapeAt(text, text.indexOf("M4")), null);
    assert.equal(shapeAt(text, text.indexOf("<use") + 2), null);
  });

  it("moves one subpath, keeping a relative subpath after it in place", () => {
    const text = icon('<path d="M4,4h4v4m4,4h2"/>');
    assert.equal(apply(text, "h4", { translate: [1, -0.5] }), icon('<path d="M5,3.5h4v4m3,4.5h2"/>'));
  });

  it("scales, writing relative values as differences and arc radii scaled", () => {
    const text = icon('<path d="M4,4c0,2,2,4,4,4a2,2,0,0,1,4,0"/>');
    assert.equal(
      apply(text, "M4", { scale: [2, 2], origin: [4, 4] }, { whole: true }),
      icon('<path d="M4,4c0,4,4,8,8,8a4,4,0,0,1,8,0"/>'),
    );
  });

  it("mirrors an arc's sweep when flipped", () => {
    const text = icon('<path d="M4,12A4,4,0,0,1,12,12"/>');
    assert.equal(apply(text, "M4", { scale: [-1, 1], origin: [8, 12] }), icon('<path d="M12,12A4,4,0,0,0,4,12"/>'));
  });

  it("says when only uniform scaling keeps an arc an arc", () => {
    const at = (body) => shapeAt(icon(body), OPEN.length + 3);
    assert.equal(at('<path d="M4,4A4,2,30,0,1,12,12"/>').uniform, true);
    assert.equal(at('<path d="M4,4A4,2,90,0,1,12,12"/>').uniform, false);
    assert.equal(at('<circle cx="12" cy="12" r="4"/>').uniform, true);
  });

  it("moves and scales basic shapes, adding attributes they leave out", () => {
    assert.equal(apply(icon('<circle cx="12" cy="12" r="4"/>'), "<circle", { scale: [1.5, 1.5], origin: [8, 8] }), icon('<circle cx="14" cy="14" r="6"/>'));
    assert.equal(
      apply(icon('<rect width="4" height="2" rx="1"/>'), "<rect", { scale: [2, 3], translate: [1, 1] }),
      icon('<rect y="1" x="1" width="8" height="6" rx="2"/>'),
    );
    assert.equal(apply(icon('<rect x="4" y="4" width="4" height="2"/>'), "<rect", { scale: [-1, 1], origin: [6, 5] }), icon('<rect x="4" y="4" width="4" height="2"/>'));
    assert.equal(apply(icon('<line x1="2" y1="2" x2="4" y2="6"/>'), "<line", { translate: [0.5, 0] }), icon('<line x1="2.5" y1="2" x2="4.5" y2="6"/>'));
    assert.equal(apply(icon('<polyline points="2,2 4,6 6,2"/>'), "<polyline", { scale: [1, 0.5], origin: [0, 2] }), icon('<polyline points="2,2 4,4 6,2"/>'));
  });

  it("on every subpath of every icon: the subpath maps exactly, everything else stays put", () => {
    for (const [file, text] of icons) {
      for (const el of scanElements(text)) {
        const d = el.attrs.find((a) => a.name === "d");
        if (!d) continue;
        const before = parsePathData(d.value);
        const starts = before.flatMap((s, i) => (s.upper === "M" ? [i] : []));
        for (const [n, start] of starts.entries()) {
          const shape = shapeAt(text, d.start + before[start].start + 1);
          const scale = shape.uniform ? [1.25, 1.25] : [1.25, 0.8];
          const t = { scale, origin: [shape.box[0], shape.box[1]], translate: [0.5, -1] };
          const after = parsePathData(applyEdits(text, shape.transform(t), 0).text.slice(d.start).match(/^[^"]*/)[0]);
          assert.equal(after.length, before.length, `${file}`);
          const end = starts[n + 1] ?? before.length;
          const T = map(t);
          before.forEach((s, i) => {
            const inside = (i >= start && i < end) || starts.length === 1;
            const [p, q] = [points(s), points(after[i])];
            p.forEach((point, j) => close(q[j], inside ? T(point) : point, `${file} subpath ${n + 1}, segment ${i}`, j === 0 ? 0.00075 : 0.0025));
          });
        }
      }
    }
  });
});
