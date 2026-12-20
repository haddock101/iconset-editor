import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { multiply, parseTransform, shapePathData } from "../../src/bake-transforms.js";
import { transformPathData } from "../../src/transform-svg.js";
import { arcCenter, parsePathData } from "../../src/svg-source.js";

const near = (a, b, what, tolerance = 2e-3) =>
  assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < tolerance), `${what}: ${a} vs ${b}`);
const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Points along path data, by walking each segment (lines, curves and arcs, all absolute). */
function sample(d, steps = 16) {
  const out = [];
  for (const s of parsePathData(d)) {
    if (s.upper === "M") {
      out.push(s.to);
      continue;
    }
    const p0 = s.from;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (s.cubic) {
        const [c1, c2] = s.cubic;
        const u = 1 - t;
        out.push([0, 1].map((k) => u ** 3 * p0[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t ** 3 * s.to[k]));
      } else if (s.quad) {
        const u = 1 - t;
        out.push([0, 1].map((k) => u * u * p0[k] + 2 * u * t * s.quad[k] + t * t * s.to[k]));
      } else if (s.arc) {
        const arc = arcCenter(p0, s.arc, s.to);
        out.push(arc ? arc.at(arc.theta + arc.dtheta * t) : s.to);
      } else {
        out.push([0, 1].map((k) => p0[k] + (s.to[k] - p0[k]) * t));
      }
    }
  }
  return out;
}

/** The transformed data draws the original's points moved by m (same order, so same direction). */
function assertMoved(d, m) {
  const out = transformPathData(d, m);
  assert.ok(out, `${d} could be read`);
  const expected = sample(d).map((p) => apply(m, p));
  const actual = sample(out);
  assert.equal(actual.length, expected.length, out);
  actual.forEach((p, i) => near(p, expected[i], `${out} point ${i}`));
  return out;
}

describe("parseTransform", () => {
  it("reads every function, chained left to right", () => {
    near(parseTransform("translate(3 4)"), [1, 0, 0, 1, 3, 4], "translate");
    near(parseTransform("scale(2)"), [2, 0, 0, 2, 0, 0], "scale");
    near(parseTransform("rotate(90 12 12)"), [0, 1, -1, 0, 24, 0], "rotate about a point");
    near(parseTransform("matrix(1,2,3,4,5,6)"), [1, 2, 3, 4, 5, 6], "matrix");
    near(parseTransform("skewX(45)"), [1, 0, 1, 1, 0, 0], "skewX");
    near(parseTransform("translate(10,0) scale(2)"), multiply([1, 0, 0, 1, 10, 0], [2, 0, 0, 2, 0, 0]), "chain");
    near(apply(parseTransform("translate(10,0) scale(2)"), [1, 1]), [12, 2], "scale first, then translate");
  });

  it("refuses what it can't read", () => {
    assert.throws(() => parseTransform("spin(3)"));
    assert.throws(() => parseTransform("rotate(x)"));
    assert.throws(() => parseTransform("nonsense"));
  });
});

describe("transformPathData", () => {
  const d = "M4,4h6v3l2,2c1,0 2,1 2,2s-1,2-2,2q-2,0-3,1t-2,2a3,2 0 0 1 -4,0zm10,1H20V9";

  it("moves and scales on the axes in place, relative commands staying relative", () => {
    const out = assertMoved(d, [2, 0, 0, -1, 1, 20]);
    assert.match(out, /h12v-3/);
  });

  it("rotates, scales unevenly and skews every command, arcs included", () => {
    assertMoved(d, parseTransform("rotate(90 12 12)"));
    assertMoved(d, parseTransform("rotate(30) scale(1.5 0.5)"));
    assertMoved(d, parseTransform("skewX(20) translate(1 2)"));
    assertMoved(d, parseTransform("scale(-1 1) rotate(-45 12 12)")); // a mirror: arcs sweep the other way
  });

  it("gives up on path data it can't read to the end", () => {
    assert.equal(transformPathData("M0,0L5", [0, 1, -1, 0, 0, 0]), null);
  });
});

describe("shapePathData", () => {
  it("draws circles, ellipses and rects as paths", () => {
    near(sample(shapePathData("circle", { cx: 12, cy: 12, r: 5 }))[8], [12, 17], "circle bottom", 0.01);
    assert.equal(shapePathData("rect", { x: 2, y: 3, width: 4, height: 5 }), "M2,3H6V8H2Z");
    assert.match(shapePathData("rect", { x: 2, y: 3, width: 4, height: 5, rx: 9 }), /^M4,3A2,2.5,0,0,1,6,5.5A2/); // radii clamped to half of each side, no zero-length sides
  });
});
