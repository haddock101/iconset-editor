// Applying transform attributes to the coordinates themselves (for Clean up): the set draws
// without transforms, so every number stays editable, the checker can measure it and strokes
// keep the set's width.

import { formatNumber } from "./svg-source.js";
import { transformPathData } from "./transform-svg.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const IDENTITY = [1, 0, 0, 1, 0, 0];
const EPSILON = 1e-9;
const NUMBER = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(px)?\s*$/i;

/** Geometry attributes of each shape (all must be plain numbers to move it). */
const SHAPES = {
  path: ["d"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  polyline: ["points"],
  polygon: ["points"],
};
/** Not drawn, so nothing to move (Clean up removes most of them anyway). */
const INERT = new Set(["title", "desc", "metadata", "style"]);

/** A transform list as one matrix [a b c d e f]; throws on one it can't read. */
export function parseTransform(list) {
  let m = IDENTITY;
  const rad = (deg) => (deg * Math.PI) / 180;
  const fns = [...list.matchAll(/(\w+)\s*\(([^)]*)\)/g)];
  if (!fns.length && list.trim()) throw new Error("unreadable transform");
  for (const [, name, args] of fns) {
    const v = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    let t;
    switch (name) {
      case "matrix":
        t = v;
        break;
      case "translate":
        t = [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0];
        break;
      case "scale":
        t = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
        break;
      case "rotate": {
        const [cos, sin] = [Math.cos(rad(v[0])), Math.sin(rad(v[0]))];
        const [cx, cy] = [v[1] ?? 0, v[2] ?? 0];
        t = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
        break;
      }
      case "skewX":
        t = [1, 0, Math.tan(rad(v[0])), 1, 0, 0];
        break;
      case "skewY":
        t = [1, Math.tan(rad(v[0])), 0, 1, 0, 0];
        break;
      default:
        throw new Error(`unknown transform ${name}`);
    }
    if (t.length !== 6 || t.some((n) => !Number.isFinite(n))) throw new Error("unreadable transform");
    m = multiply(m, t);
  }
  return m;
}

export function multiply(p, q) {
  return [
    p[0] * q[0] + p[2] * q[1],
    p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3],
    p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4],
    p[1] * q[4] + p[3] * q[5] + p[5],
  ];
}

const isIdentity = (m) => m.every((v, i) => Math.abs(v - IDENTITY[i]) < EPSILON);
const axisAligned = (m) => Math.abs(m[1]) < EPSILON && Math.abs(m[2]) < EPSILON;
/** Rotation (or a mirror) with the same scale both ways: a circle stays a circle. */
const similar = ([a, b, c, d]) => (Math.abs(a - d) < EPSILON && Math.abs(b + c) < EPSILON) || (Math.abs(a + d) < EPSILON && Math.abs(b - c) < EPSILON);

/** A shape's outline as path data (to transform it when it can't stay a circle, ellipse or rect). */
export function shapePathData(name, v) {
  const f = formatNumber;
  if (name === "circle" || name === "ellipse") {
    const [cx, cy] = [v.cx, v.cy];
    const [rx, ry] = name === "circle" ? [v.r, v.r] : [v.rx, v.ry];
    return `M${f(cx - rx)},${f(cy)}A${f(rx)},${f(ry)},0,1,0,${f(cx + rx)},${f(cy)}A${f(rx)},${f(ry)},0,1,0,${f(cx - rx)},${f(cy)}Z`;
  }
  if (name === "rect") {
    const { x, y, width: w, height: h } = v;
    // Corner radii as SVG reads them: one missing means the other, both at most half the side.
    let rx = v.rx ?? v.ry ?? 0;
    let ry = v.ry ?? v.rx ?? 0;
    rx = Math.min(Math.abs(rx), w / 2);
    ry = Math.min(Math.abs(ry), h / 2);
    if (!rx || !ry) return `M${f(x)},${f(y)}H${f(x + w)}V${f(y + h)}H${f(x)}Z`;
    const arc = (ex, ey) => `A${f(rx)},${f(ry)},0,0,1,${f(ex)},${f(ey)}`;
    // Sides the corners use up entirely are left out (they'd be zero-length segments).
    const [h1, v1] = [w > 2 * rx, h > 2 * ry];
    return (
      `M${f(x + rx)},${f(y)}${h1 ? `H${f(x + w - rx)}` : ""}${arc(x + w, y + ry)}${v1 ? `V${f(y + h - ry)}` : ""}${arc(x + w - rx, y + h)}` +
      `${h1 ? `H${f(x + rx)}` : ""}${arc(x, y + h - ry)}${v1 ? `V${f(y + ry)}` : ""}${arc(x + rx, y)}Z`
    );
  }
  return null;
}

/** Whether everything in el can take a transform into its coordinates. */
function canBake(el, keep) {
  if (INERT.has(el.localName)) return true;
  if (keep.has(el.id)) return false; // a <use> elsewhere draws it with today's coordinates
  if (el.hasAttribute("transform")) {
    try {
      parseTransform(el.getAttribute("transform"));
    } catch {
      return false;
    }
  }
  if (el.localName === "g") return [...el.children].every((child) => canBake(child, keep));
  const attrs = SHAPES[el.localName];
  if (!attrs) return false; // <use>, <text>, <image>…: their own geometry can't be rewritten here
  // Clip paths, masks, filters and gradients sit in the shape's own coordinates: they'd stay behind.
  if ([...el.attributes].some(({ value }) => /url\(/.test(value))) return false;
  return attrs.every((n) => n === "d" || n === "points" || !el.hasAttribute(n) || NUMBER.test(el.getAttribute(n)));
}

/**
 * Apply every transform under root to the coordinates where it can be done, groups passing
 * theirs on to what's inside. Elements whose id is in keep (something points at them) stay as
 * they are. Returns { applied, kept, scaled }: how many transform attributes
 * went, how many had to stay, and whether one of them scaled (its strokes now draw at the set's
 * width instead).
 */
export function bakeTransforms(root, keep = new Set()) {
  const result = { applied: 0, kept: 0, scaled: false, keep };
  for (const child of [...root.children]) bake(child, IDENTITY, result);
  delete result.keep;
  return result;
}

function bake(el, parent, result) {
  const { keep } = result;
  const own = el.hasAttribute("transform") ? safeParse(el.getAttribute("transform")) : IDENTITY;
  if (!own) {
    result.kept++;
    return;
  }
  const m = multiply(parent, own);
  if (el.localName === "g") {
    if (!canBake(el, keep)) {
      // Something inside can't move: the group keeps its transform; what's inside may still
      // lose its own.
      if (el.hasAttribute("transform")) result.kept++;
      for (const child of [...el.children]) bake(child, IDENTITY, result);
      return;
    }
    if (el.hasAttribute("transform")) {
      el.removeAttribute("transform");
      result.applied++;
    }
    for (const child of [...el.children]) bake(child, m, result);
    return;
  }
  if (isIdentity(m)) {
    if (el.hasAttribute("transform")) {
      el.removeAttribute("transform");
      result.applied++;
    }
    return;
  }
  if (!canBake(el, keep) || !bakeShape(el, m)) {
    // Only reached with a transform of its own (a group passes one on only when all can take it).
    result.kept++;
    return;
  }
  if (el.hasAttribute("transform")) result.applied++;
  el.removeAttribute("transform");
  if (Math.abs(Math.abs(m[0] * m[3] - m[1] * m[2]) - 1) > 1e-6) result.scaled = true;
}

function safeParse(list) {
  try {
    return parseTransform(list);
  } catch {
    return null;
  }
}

/** Rewrite a shape's geometry under m; false if it couldn't be done (it's left as it was). */
function bakeShape(el, m) {
  const num = (n, fallback = 0) => (el.hasAttribute(n) ? parseFloat(el.getAttribute(n)) : fallback);
  const set = (n, v) => el.setAttribute(n, formatNumber(v));
  const P = ([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const name = el.localName;

  switch (name) {
    case "path": {
      const d = transformPathData(el.getAttribute("d") ?? "", m);
      if (d === null) return false;
      el.setAttribute("d", d);
      return true;
    }
    case "line": {
      const [p, q] = [P([num("x1"), num("y1")]), P([num("x2"), num("y2")])];
      [["x1", p[0]], ["y1", p[1]], ["x2", q[0]], ["y2", q[1]]].forEach(([n, v]) => set(n, v));
      return true;
    }
    case "polyline":
    case "polygon": {
      const numbers = (el.getAttribute("points") ?? "").match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [];
      const points = [];
      for (let i = 0; i + 1 < numbers.length; i += 2) points.push(P([parseFloat(numbers[i]), parseFloat(numbers[i + 1])]));
      el.setAttribute("points", points.map((p) => p.map(formatNumber).join(",")).join(" "));
      return true;
    }
    case "circle":
      if (similar(m)) {
        const c = P([num("cx"), num("cy")]);
        set("cx", c[0]);
        set("cy", c[1]);
        set("r", num("r") * Math.hypot(m[0], m[1]));
        return true;
      }
      if (axisAligned(m)) {
        const ellipse = replaceWith(el, "ellipse", ["cx", "cy", "r"]);
        const c = P([num("cx"), num("cy")]);
        ellipse.setAttribute("cx", formatNumber(c[0]));
        ellipse.setAttribute("cy", formatNumber(c[1]));
        ellipse.setAttribute("rx", formatNumber(num("r") * Math.abs(m[0])));
        ellipse.setAttribute("ry", formatNumber(num("r") * Math.abs(m[3])));
        return true;
      }
      return toPath(el, m);
    case "ellipse":
      if (axisAligned(m)) {
        const c = P([num("cx"), num("cy")]);
        set("cx", c[0]);
        set("cy", c[1]);
        set("rx", num("rx") * Math.abs(m[0]));
        set("ry", num("ry") * Math.abs(m[3]));
        return true;
      }
      return toPath(el, m);
    case "rect":
      if (axisAligned(m)) {
        const [p, q] = [P([num("x"), num("y")]), P([num("x") + num("width"), num("y") + num("height")])];
        const hasCorners = el.hasAttribute("rx") || el.hasAttribute("ry");
        const [rx, ry] = [num("rx", num("ry")), num("ry", num("rx"))];
        set("x", Math.min(p[0], q[0]));
        set("y", Math.min(p[1], q[1]));
        set("width", Math.abs(q[0] - p[0]));
        set("height", Math.abs(q[1] - p[1]));
        if (hasCorners) {
          set("rx", rx * Math.abs(m[0]));
          set("ry", ry * Math.abs(m[3]));
        }
        return true;
      }
      return toPath(el, m);
    default:
      return false;
  }
}

/** A circle, ellipse or rect that a rotation or skew turns into something else: as a path. */
function toPath(el, m) {
  const attrs = SHAPES[el.localName];
  const v = Object.fromEntries(attrs.filter((n) => el.hasAttribute(n)).map((n) => [n, parseFloat(el.getAttribute(n))]));
  for (const n of ["x", "y", "cx", "cy"]) v[n] ??= 0;
  const d = shapePathData(el.localName, v);
  const transformed = d && transformPathData(d, m);
  if (!transformed) return false;
  const path = replaceWith(el, "path", attrs);
  path.setAttribute("d", transformed);
  return true;
}

/** Swap el for a new element of another kind, keeping its other attributes (in their order). */
function replaceWith(el, name, drop) {
  const next = el.ownerDocument.createElementNS(SVG_NS, name);
  for (const { name: n, value } of el.attributes) if (!drop.includes(n) && n !== "transform") next.setAttribute(n, value);
  el.replaceWith(next);
  return next;
}
