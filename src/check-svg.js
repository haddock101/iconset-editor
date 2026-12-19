// The icon checker: what in an icon's markup breaks the set's conventions. Works on the text
// (no DOM), so every issue can point at the place in the markup it's about, and so it runs in
// Node for the tests and for the whole set at once.

import { DROP_ATTRIBUTES, DROP_ELEMENTS, ROOT_ATTRIBUTES, SET_VIEWBOX } from "./clean-svg.js";
import { arcCenter, parsePathData, parsePoints, PLAIN_NUMBER } from "./svg-source.js";

const SIZE = 24;
const KEYLINE = 2; // drawing stays this far inside the canvas
const GRID = 0.5; // nodes snap to this
const DOT = 0.1; // a subpath smaller than this is a dot
const NEAR = 0.05; // ... and one this close to it was probably meant to be on it
const DECIMALS = 3; // more than this is export noise (the set itself uses up to 3)
const EPSILON = 1e-6;

/** Elements that draw with the set's stroke. */
const SHAPES = new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);
/** Elements that are fine to have but have no geometry of their own to check. */
const NEUTRAL = new Set(["g", "defs", "use", "symbol", "clipPath", "mask"]);

/**
 * Check an icon. Returns issues sorted by position:
 *   { level: "error" | "warning", rule, message, start, end }
 * where start/end is the range of the markup it's about (to select in the editor).
 *   error:   the icon is broken or draws something wrong (outside the canvas, a shape drawn
 *            twice, unreadable path data, wrong viewBox, nothing drawn).
 *   warning: it draws, but doesn't follow the set (keyline, grid, precision, paint attributes…).
 */
export function checkSvg(text) {
  const issues = [];
  const add = (level, rule, message, start, end) => issues.push({ level, rule, message, start, end });
  const tags = scanTags(text);
  const root = tags[0];
  if (!root || root.name !== "svg") {
    add("error", "root", "The markup must start with an <svg> element.", 0, Math.min(text.length, 1));
    return issues;
  }

  checkRoot(root, add);

  const referenced = new Set();
  for (const tag of tags) {
    for (const { name, value } of tag.attrs) {
      if (name.endsWith("href") && value.startsWith("#")) referenced.add(value.slice(1));
      for (const [, id] of value.matchAll(/url\(\s*['"]?#([^'")\s]+)/g)) referenced.add(id);
    }
  }

  const seen = new Map(); // element signature → its line, to find shapes drawn twice
  let drawn = 0;
  for (const tag of tags.slice(1)) {
    const label = `<${tag.name}>`;
    if (DROP_ELEMENTS.has(tag.name)) {
      add("warning", "extra", `${label} isn't part of the drawing. Clean up removes it.`, tag.start, tag.end);
      continue;
    }
    if (!SHAPES.has(tag.name) && !NEUTRAL.has(tag.name)) {
      add("warning", "element", `${label} doesn't follow the set's stroke style; draw it with paths and shapes.`, tag.start, tag.end);
      continue;
    }
    for (const attr of tag.attrs) {
      if (attr.name === "id" && referenced.has(attr.value)) continue;
      if (DROP_ATTRIBUTES.has(attr.name) || attr.name.includes(":") || attr.name.startsWith("data-")) {
        add("warning", "paint", `${attr.name} on ${label} overrides the set's look. Clean up removes it.`, attr.nameStart, attr.end + 1);
      }
    }
    if (!SHAPES.has(tag.name)) continue;
    drawn++;

    const signature = `${tag.name} ${tag.attrs.map((a) => `${a.name}=${a.value.trim()}`).sort().join(" ")}`;
    if (seen.has(signature)) {
      add("error", "duplicate", `This ${label} is the same as the one on line ${seen.get(signature)}: it's drawn twice.`, tag.start, tag.end);
      continue;
    }
    seen.set(signature, lineOf(text, tag.start));

    if (tag.transformed) {
      add("warning", "transform", `${label} is transformed, so its points can't be checked; the set writes coordinates directly.`, tag.start, tag.end);
      continue;
    }
    const shape = shapeGeometry(tag, add);
    if (!shape) continue;
    checkExtent(shape.extent, label, tag, add);
    checkNodes(shape.nodes, add);
    checkPrecision(shape.numbers, add);
  }
  if (!drawn) add("error", "empty", "The icon draws nothing.", root.start, root.end);

  return issues.sort((a, b) => a.start - b.start || (a.level === "error" ? -1 : 1));
}

/** Count issues by level: { error, warning }. */
export function summarize(issues) {
  const counts = { error: 0, warning: 0 };
  for (const { level } of issues) counts[level]++;
  return counts;
}

function checkRoot(root, add) {
  const attr = (name) => root.attrs.find((a) => a.name === name);
  const viewBox = attr("viewBox");
  const value = viewBox?.value.trim().replace(/[\s,]+/g, " ");
  if (value !== SET_VIEWBOX) {
    const where = viewBox ? [viewBox.start, viewBox.end] : [root.start, root.end];
    add("error", "viewbox", `The viewBox is ${viewBox ? `"${value}"` : "missing"}; the set uses "${SET_VIEWBOX}".`, ...where);
  }
  for (const [name, expected] of ROOT_ATTRIBUTES) {
    if (name === "viewBox" || name === "xmlns") continue;
    const found = attr(name);
    if (found?.value.trim() === expected) continue;
    const where = found ? [found.start, found.end] : [root.start, root.end];
    const message = found ? `${name}="${found.value}" on <svg>; the set uses "${expected}".` : `<svg> has no ${name}="${expected}".`;
    add("warning", "root", `${message} Clean up fixes it.`, ...where);
  }
  for (const found of root.attrs) {
    if (found.name === "style" || found.name === "class") {
      add("warning", "root", `${found.name} on <svg> overrides the set's look. Clean up removes it.`, found.nameStart, found.end + 1);
    }
  }
}

/**
 * A shape's points and reach: nodes (points a designer places: path end points, centers,
 * corners) as [{ x, y, start, end }], the extent of its drawing as [minX, minY, maxX, maxY],
 * and every number in it (for precision). Null if there's nothing to check.
 */
function shapeGeometry(tag, add) {
  const attr = (name) => tag.attrs.find((a) => a.name === name);
  const numbers = [];
  const num = (name, fallback = 0) => {
    const a = attr(name);
    if (!a || !PLAIN_NUMBER.test(a.value)) return { value: fallback, start: tag.start, end: tag.end, missing: !a };
    const offset = a.value.length - a.value.trimStart().length;
    const raw = a.value.trim();
    const n = { value: parseFloat(raw), start: a.start + offset, end: a.start + offset + raw.length, raw };
    numbers.push(n);
    return n;
  };
  const label = `<${tag.name}>`;
  const box = new Extent();
  const nodes = [];
  const node = (x, y, start, end) => nodes.push({ x, y, start, end });

  switch (tag.name) {
    case "path": {
      const d = attr("d");
      if (!d || !d.value.trim()) {
        add("error", "empty", `${label} has no path data.`, tag.start, tag.end);
        return null;
      }
      const segments = parsePathData(d.value, d.start);
      const readTo = segments.at(-1)?.end ?? d.start;
      if (d.value.slice(readTo - d.start).trim()) {
        add("error", "syntax", "The path data can't be read from here on; browsers stop drawing at this point.", readTo, d.end);
      }
      const still = (s) => same(s.from, s.to) && (!s.cubic || s.cubic.every((c) => same(c, s.to))) && (!s.quad || same(s.quad, s.to));
      const straight = (s) => !s || ["M", "L", "H", "V", "Z"].includes(s.upper);
      // Subpaths: a tiny one (like "M12,17h.01") is a dot, drawn on purpose by the round caps.
      const subpaths = [];
      for (const s of segments) {
        if (s.upper === "M" || !subpaths.length) subpaths.push([]);
        subpaths.at(-1).push(s);
      }
      for (const sub of subpaths) {
        const reach = new Extent();
        for (const s of sub) {
          if (s.upper === "Z") continue;
          const where = { start: s.start, end: s.end };
          reach.add(s.to, where);
          if (s.upper !== "M") sampleSegment(s, reach, where);
        }
        const [x0, y0, x1, y1] = reach.value();
        const dot = !reach.empty && x1 - x0 < DOT && y1 - y0 < DOT;
        sub.forEach((s, k) => {
          for (const p of s.params) numbers.push({ ...p, raw: d.value.slice(p.start - d.start, p.end - d.start) });
          if (s.upper === "Z" || dot) return;
          // Grid: only corners where straight lines meet; curves and arcs place their points freely.
          // A subpath's start is reached by its closing command, or the one before a zero-length Z
          // (whose end is the same point, so it isn't checked twice).
          const last = sub.at(-1);
          const closed = last.upper === "Z" && sub.length > 1;
          const shortZ = closed && same(last.from, last.to);
          const repeat = shortZ && k === sub.length - 2;
          const incoming = k > 0 ? s : closed ? (shortZ ? sub.at(-2) : last) : null;
          if (!repeat && straight(incoming) && straight(sub[k + 1])) {
            const end = s.endParams.filter((i) => i !== null).map((i) => s.params[i]);
            node(...s.to, end[0].start, end.at(-1).end);
          }
          if (s.upper !== "M" && still(s)) add("warning", "zero", `This ${s.letter} command doesn't go anywhere; delete it.`, s.start, s.end);
        });
        box.merge(reach);
      }
      break;
    }
    case "circle":
    case "ellipse": {
      const cx = num("cx");
      const cy = num("cy");
      const rx = tag.name === "circle" ? num("r") : num("rx");
      const ry = tag.name === "circle" ? rx : num("ry");
      if (!(rx.value > 0) || !(ry.value > 0)) add("warning", "zero", `${label} has no size, so it draws nothing.`, tag.start, tag.end);
      node(cx.value, cy.value, cx.start, cy.end);
      box.add([cx.value - rx.value, cy.value - ry.value]);
      box.add([cx.value + rx.value, cy.value + ry.value]);
      break;
    }
    case "rect": {
      const [x, y, w, h] = [num("x"), num("y"), num("width"), num("height")];
      if (!(w.value > 0) || !(h.value > 0)) add("warning", "zero", `${label} has no size, so it draws nothing.`, tag.start, tag.end);
      node(x.value, y.value, x.start, y.end);
      node(x.value + w.value, y.value + h.value, w.start, h.end);
      box.add([x.value, y.value]);
      box.add([x.value + w.value, y.value + h.value]);
      num("rx");
      num("ry");
      break;
    }
    case "line": {
      const [x1, y1, x2, y2] = [num("x1"), num("y1"), num("x2"), num("y2")];
      if (x1.value === x2.value && y1.value === y2.value) {
        add("warning", "zero", `${label} has no length; a dot is drawn as a zero-length line only on purpose.`, tag.start, tag.end);
      }
      node(x1.value, y1.value, x1.start, y1.end);
      node(x2.value, y2.value, x2.start, y2.end);
      box.add([x1.value, y1.value]);
      box.add([x2.value, y2.value]);
      break;
    }
    case "polyline":
    case "polygon": {
      const points = attr("points");
      const list = points ? parsePoints(points.value, points.start) : [];
      if (list.length < 2) {
        add("error", "empty", `${label} needs at least two points.`, tag.start, tag.end);
        return null;
      }
      for (const { x, y } of list) {
        for (const p of [x, y]) numbers.push({ ...p, raw: points.value.slice(p.start - points.start, p.end - points.start) });
        node(x.value, y.value, x.start, y.end);
        box.add([x.value, y.value], { start: x.start, end: y.end });
      }
      break;
    }
  }
  return { nodes, extent: box.empty ? null : box, numbers };
}

/** One issue per side the shape crosses, at the command or point that reaches furthest. */
function checkExtent(extent, label, tag, add) {
  if (!extent) return;
  const SIDES = [
    ["x", "left of"],
    ["y", "above"],
    ["x", "right of"],
    ["y", "below"],
  ];
  const beyond = (i, lo, hi) => (i < 2 ? extent.box[i] < lo - 0.01 : extent.box[i] > hi + 0.01);
  extent.box.forEach((value, i) => {
    const [axis, side] = SIDES[i];
    const { start, end } = extent.where[i] ?? tag;
    const at = `${label} reaches ${axis} = ${short(value)}`;
    if (beyond(i, 0, SIZE)) add("error", "canvas", `${at}, ${side} the canvas: that part is cut off.`, start, end);
    else if (beyond(i, KEYLINE, SIZE - KEYLINE)) add("warning", "keyline", `${at}, ${side} the keyline (${KEYLINE}–${SIZE - KEYLINE}).`, start, end);
  });
}

function checkNodes(nodes, add) {
  for (const { x, y, start, end } of nodes) {
    // Only near misses (11.98 for 12): a point well off the grid is placed there on purpose.
    const miss = (n) => {
      const gap = Math.abs(n - Math.round(n / GRID) * GRID);
      return gap > EPSILON && gap <= NEAR;
    };
    if (miss(x) || miss(y)) {
      const snap = (n) => (miss(n) ? short(Math.round(n / GRID) * GRID) : short(n));
      add("warning", "grid", `The corner ${short(x)}, ${short(y)} is just off the grid; ${snap(x)}, ${snap(y)}?`, start, end);
    }
  }
}

/** One issue per shape, at its first over-precise number: exports tend to have them all. */
function checkPrecision(numbers, add) {
  const long = numbers.filter(({ raw }) => (raw?.match(/\.(\d+)/)?.[1].replace(/0+$/, "").length ?? 0) > DECIMALS);
  if (!long.length) return;
  const what = long.length === 1 ? `${long[0].raw} has` : `${long.length} numbers, like ${long[0].raw}, have`;
  add("warning", "precision", `${what} more than ${DECIMALS} decimals. Round fixes it.`, long[0].start, long[0].end);
}

/** The reach of a drawn segment: its end points plus points along curves and arcs. */
function sampleSegment(s, box, where) {
  const STEPS = 24;
  if (s.cubic) {
    const [p0, [c1, c2], p3] = [s.from, s.cubic, s.to];
    for (let i = 1; i < STEPS; i++) {
      const t = i / STEPS;
      const u = 1 - t;
      box.add([0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * p3[k]), where);
    }
  } else if (s.quad) {
    const [p0, q, p2] = [s.from, s.quad, s.to];
    for (let i = 1; i < STEPS; i++) {
      const t = i / STEPS;
      const u = 1 - t;
      box.add([0, 1].map((k) => u * u * p0[k] + 2 * u * t * q[k] + t * t * p2[k]), where);
    }
  } else if (s.arc) {
    const arc = arcCenter(s.from, s.arc, s.to);
    if (!arc) return;
    const steps = Math.max(STEPS, Math.ceil((Math.abs(arc.dtheta) / Math.PI) * 90));
    for (let i = 1; i < steps; i++) box.add(arc.at(arc.theta + (arc.dtheta * i) / steps), where);
  }
}

/** A bounding box that remembers which part of the markup reaches each side (`where`). */
class Extent {
  constructor() {
    this.box = [Infinity, Infinity, -Infinity, -Infinity];
    this.where = [null, null, null, null];
  }
  add([x, y], where = null) {
    const b = this.box;
    const set = (i, v, more) => {
      if (more) [b[i], this.where[i]] = [v, where];
    };
    set(0, x, x < b[0]);
    set(1, y, y < b[1]);
    set(2, x, x > b[2]);
    set(3, y, y > b[3]);
  }
  merge(other) {
    for (let i = 0; i < 4; i++) {
      if (i < 2 ? other.box[i] < this.box[i] : other.box[i] > this.box[i]) {
        this.box[i] = other.box[i];
        this.where[i] = other.where[i];
      }
    }
  }
  get empty() {
    return this.box[0] === Infinity;
  }
  value() {
    return this.box;
  }
}

/**
 * Start tags in document order with their attributes (as scanElements, plus where each
 * attribute's name starts) and whether a transform applies to them, from their own transform
 * attribute or an enclosing element's.
 */
function scanTags(text) {
  const tags = [];
  const open = []; // enclosing elements: whether each one is transformed
  const pattern =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/[^>]*>|<([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  for (const m of text.matchAll(pattern)) {
    if (m[0].startsWith("</")) {
      open.pop();
      continue;
    }
    if (!m[1]) continue;
    const attrsStart = m.index + 1 + m[1].length;
    const attrs = [];
    for (const a of m[2].matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const value = a[2] ?? a[3];
      const start = attrsStart + a.index + a[0].length - 1 - value.length;
      attrs.push({ name: a[1], value, start, end: start + value.length, nameStart: attrsStart + a.index });
    }
    const transformed = open.at(-1) || attrs.some((a) => a.name === "transform" && a.value.trim());
    tags.push({ name: m[1], start: m.index, end: m.index + m[0].length, attrs, transformed });
    if (!m[0].endsWith("/>")) open.push(transformed);
  }
  return tags;
}

const same = (a, b) => Math.abs(a[0] - b[0]) < EPSILON && Math.abs(a[1] - b[1]) < EPSILON;
const short = (n) => String(Math.round(n * 100) / 100 + 0);
const lineOf = (text, offset) => text.slice(0, offset).split("\n").length;
