// Path data parsing and editing, checked on structure: what's written parses completely, and
// nodes that should stay put do. (That shapes stay the same is checked in the browser tests,
// which can measure paths.)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyEdits,
  convertSegment,
  deleteSegment,
  numberAt,
  parsePathData,
  parsePoints,
  scanElements,
  SEGMENT_TYPES,
  splitSegment,
} from "../../src/svg-source.js";
import { PATHS } from "../fixtures/paths.mjs";


const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

/** Run an operation on command k of d, as the editor does (d inside a path tag at offset 9). */
function apply(op, d, k, ...args) {
  const text = `<path d="${d}"/>`;
  const result = op(parsePathData(d, 9), k, ...args, text, d);
  if (!result) return null;
  return applyEdits(text, result.edits, 0).text.match(/d="([^"]*)"/)[1];
}

function parsedFully(d) {
  const segments = parsePathData(d);
  assert.equal(segments.at(-1)?.end ?? 0, d.trimEnd().length, `doesn't parse to the end: ${d}`);
  return segments;
}

describe("parsing", () => {
  it("reads commands, implicit repeats, glued numbers and arc flags", () => {
    const s = parsePathData("M2 2 6 2a2 2 0 012 2M1.5-2.5.5.5");
    assert.deepEqual(s.map((x) => x.letter), ["M", "L", "a", "M", "L"]);
    assert.deepEqual(s[2].params.map((p) => p.value), [2, 2, 0, 0, 1, 2, 2]);
    assert.deepEqual(s[2].to, [8, 4]);
    assert.deepEqual(s[4].to, [0.5, 0.5]);
  });

  it("knows absolute geometry of relative and smooth commands", () => {
    const s = parsePathData("m2 12c0-6 6-6 6 0s6 6 6 0");
    assert.deepEqual(s[1].to, [8, 12]);
    assert.deepEqual(s[2].to, [14, 12]);
    assert.deepEqual(s[2].controls[0].at, [14, 18]);
  });

  it("finds attribute value positions", () => {
    const text = `<svg viewBox="0 0 24 24"><circle cx='12' r="3"/></svg>`;
    const circle = scanElements(text).find((e) => e.name === "circle");
    for (const a of circle.attrs) assert.equal(text.slice(a.start, a.end), a.value);
  });

  it("reads points and the number at the caret", () => {
    assert.deepEqual(parsePoints("1,2 3 4").map(({ x, y }) => [x.value, y.value]), [[1, 2], [3, 4]]);
    assert.deepEqual(numberAt("M10.25 4", 3), { start: 1, end: 6, value: 10.25, decimals: 2 });
  });
});

describe("applyEdits", () => {
  it("keeps numbers apart and maps the caret", () => {
    assert.equal(applyEdits("M10-5", [{ start: 3, end: 5, value: "5" }], 0).text, "M10 5");
    assert.equal(applyEdits("M1 .5", [{ start: 1, end: 2, value: "2" }], 0).text, "M2 .5");
    const { text, caret } = applyEdits("M1 1L2 2", [{ start: 1, end: 2, value: "100" }], 7);
    assert.equal(text, "M100 1L2 2");
    assert.equal(caret, 9);
  });
});

describe("changing a command's type", () => {
  it("parses completely and keeps every other node in place", () => {
    let runs = 0;
    for (const d of PATHS) {
      const before = parsePathData(d);
      before.forEach((seg, k) => {
        const types = seg.upper === "M" ? ["M"] : SEGMENT_TYPES;
        for (const type of types) {
          for (const relative of [false, true]) {
            const out = apply(convertSegment, d, k, type, relative);
            const after = parsedFully(out);
            runs++;
            const extra = after.length - before.length; // an arc can become several curves
            before.forEach((s, j) => {
              if (j === k) return;
              assert.ok(near(after[j > k ? j + extra : j].to, s.to), `${d} [${k}→${type}${relative ? " rel" : ""}]: node ${j} moved: ${out}`);
            });
            if (type !== "H" && type !== "V") {
              assert.ok(near(after[k + extra].to, seg.to), `${d} [${k}→${type}]: its own end moved: ${out}`);
            }
          }
        }
      });
    }
    assert.ok(runs > 300, `only ${runs} conversions`);
  });

  it("writes known results", () => {
    assert.equal(apply(convertSegment, PATHS[0], 2, "C", false), "M4 4L20 4C20 14.667 14.667 20 4 20A8 8 0 0 1 4 4Z");
    assert.equal(apply(convertSegment, PATHS[2], 1, "C", false), "M2 2 C3.333 2 4.667 2 6 2 L6 6 10 10");
  });
});

describe("split and delete", () => {
  it("split adds one node; delete removes one and leaves the rest in place", () => {
    for (const d of PATHS) {
      const before = parsePathData(d);
      before.forEach((seg, k) => {
        const split = apply(splitSegment, d, k);
        if (seg.upper === "M") assert.equal(split, null);
        else assert.equal(parsedFully(split).length, before.length + 1, `split ${d} [${k}]: ${split}`);

        const deleted = apply(deleteSegment, d, k);
        const after = parsedFully(deleted);
        assert.equal(after.length, before.length - 1, `delete ${d} [${k}]: ${deleted}`);
        before
          .filter((_, j) => j !== k)
          .forEach((s, j) => {
            if (k === 0 && before[j + 1]?.upper === "Z") return; // the closing point follows the new start
            assert.ok(near(after[j].to, s.to), `delete ${d} [${k}]: node moved: ${deleted}`);
          });
      });
    }
  });
});
