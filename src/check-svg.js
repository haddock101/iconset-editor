// The icon checker: what in an icon's markup breaks the set's conventions. Works on the text
// (no DOM), so every issue can point at the place in the markup it's about, and so it runs in
// Node for the tests and for the whole set at once.

import { DROP_ATTRIBUTES, DROP_ELEMENTS, ROOT_ATTRIBUTES, SET_VIEWBOX } from "./clean-svg.js";
import { roundSvg } from "./round-svg.js";
import {
  applyEdits,
  arcCenter,
  deleteSegment,
  formatNumber,
  moveNode,
  parsePathData,
  parsePoints,
  PLAIN_NUMBER,
  shiftEdits,
} from "./svg-source.js";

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
 *   { level: "error" | "warning", rule, message, start, end, fix? }
 * where start/end is the range of the markup it's about (to select in the editor), and fix, when
 * there is one: { label, title, auto, apply(text) → text } or, for fixes that need the DOM,
 * { label, title, auto, action: "cleanUp" | "fit" } for the editor to run. apply works on the
 * text that was checked. auto: Fix all includes it (everything but fitting a viewBox).
 *   error:   the icon is broken or draws something wrong (outside the canvas, a shape drawn
 *            twice, unreadable path data, wrong viewBox, nothing drawn).
 *   warning: it draws, but doesn't follow the set (keyline, grid, precision, paint attributes…).
 */
export function checkSvg(text) {
  const issues = [];
  const add = (level, rule, message, start, end, fix) => {
    const issue = { level, rule, message, start, end };
    if (fix) issue.fix = fix;
    issues.push(issue);
    return issue;
  };
  const tags = scanTags(text);
  const root = tags[0];
  if (!root || root.name !== "svg") {
    add("error", "root", "The markup must start with an <svg> element.", 0, Math.min(text.length, 1));
    return issues;
  }

  checkRoot(root, add);
  const remove = (tag) => edited(removeElement(text, tag));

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
      add("warning", "extra", `${label} isn't part of the drawing. Clean up removes it.`, tag.start, tag.end, CLEAN_UP);
      continue;
    }
    if (!SHAPES.has(tag.name) && !NEUTRAL.has(tag.name)) {
      add("warning", "element", `${label} doesn't follow the set's stroke style; draw it with paths and shapes.`, tag.start, tag.end);
      continue;
    }
    for (const attr of tag.attrs) {
      if (attr.name === "id" && referenced.has(attr.value)) continue;
      if (DROP_ATTRIBUTES.has(attr.name) || attr.name.includes(":") || attr.name.startsWith("data-")) {
        add("warning", "paint", `${attr.name} on ${label} overrides the set's look. Clean up removes it.`, attr.nameStart, attr.end + 1, CLEAN_UP);
      }
    }
    if (!SHAPES.has(tag.name)) continue;
    drawn++;

    const signature = `${tag.name} ${tag.attrs.map((a) => `${a.name}=${a.value.trim()}`).sort().join(" ")}`;
    if (seen.has(signature)) {
      const fix = { label: "Delete", title: "Delete this copy", auto: true, apply: remove(tag) };
      add("error", "duplicate", `This ${label} is the same as the one on line ${seen.get(signature)}: it's drawn twice.`, tag.start, tag.end, fix);
      continue;
    }
    seen.set(signature, lineOf(text, tag.start));

    if (tag.transformed) {
      add("warning", "transform", `${label} is transformed, so its points can't be checked; the set writes coordinates directly.`, tag.start, tag.end);
      continue;
    }
    const shape = shapeGeometry(text, tag, add, remove);
    if (!shape) continue;
    checkExtent(shape.extent, label, tag, add);
    checkNodes(text, shape.nodes, add);
    checkPrecision(text, shape.numbers, add);
  }
  if (!drawn) add("error", "empty", "The icon draws nothing.", root.start, root.end);

  return issues.sort((a, b) => a.start - b.start || (a.level === "error" ? -1 : 1));
}

const CLEAN_UP = { label: "Clean up", title: "Clean up the markup (as the Clean up button)", auto: true, action: "cleanUp" };

/** A fix that applies edits to the checked text. */
const edited = (edits) => (text) => applyEdits(text, edits, 0).text;

/** Edits that delete an element (and its line, when it's alone on it). */
function removeElement(text, tag) {
  let end = tag.end;
  if (!text.slice(tag.start, tag.end).endsWith("/>")) {
    const close = text.indexOf(`</${tag.name}>`, tag.end);
    if (close >= 0) end = close + tag.name.length + 3;
  }
  const lineStart = text.lastIndexOf("\n", tag.start - 1) + 1;
  const lineEnd = text.indexOf("\n", end);
  if (!text.slice(lineStart, tag.start).trim() && !text.slice(end, lineEnd < 0 ? text.length : lineEnd).trim() && lineStart > 0) {
    return [{ start: lineStart - 1, end: lineEnd < 0 ? text.length : lineEnd, value: "" }];
  }
  return [{ start: tag.start, end, value: "" }];
}

/**
 * The order Fix all goes in: what removes things first (a snap shouldn't carry its move over
 * into a command that's about to be deleted), then the markup, then numbers, then snaps.
 */
const FIX_ORDER = ["duplicate", "syntax", "empty", "zero", "extra", "paint", "root", "precision", "grid"];

/**
 * Apply every fix Fix all includes, one at a time (each on the text the last one left), until
 * none is left. `run(fix, text)` runs one fix; the default only knows apply (and skips Clean up
 * and Fit, which need the DOM), the editor's also does those. Returns { text, fixed } (how many
 * fixes changed something).
 */
export function fixAll(text, run = (fix, t) => (fix.apply ? fix.apply(t) : t)) {
  const tried = new Set(); // fixes that changed nothing, so they aren't tried again
  let fixed = 0;
  for (let round = 0; round < 500; round++) {
    const issue = checkSvg(text)
      .filter((i) => i.fix?.auto && !tried.has(`${i.rule}|${i.message}`))
      .sort((a, b) => FIX_ORDER.indexOf(a.rule) - FIX_ORDER.indexOf(b.rule))[0];
    if (!issue) break;
    const next = run(issue.fix, text) ?? text;
    if (next === text) tried.add(`${issue.rule}|${issue.message}`);
    else fixed++;
    text = next;
  }
  return { text, fixed };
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
    const fix = { label: "Fit", title: "Scale the drawing to fill 24×24 (as for a pasted SVG)", auto: false, action: "fit" };
    add("error", "viewbox", `The viewBox is ${viewBox ? `"${value}"` : "missing"}; the set uses "${SET_VIEWBOX}".`, ...where, fix);
  }
  for (const [name, expected] of ROOT_ATTRIBUTES) {
    if (name === "viewBox" || name === "xmlns") continue;
    const found = attr(name);
    if (found?.value.trim() === expected) continue;
    const where = found ? [found.start, found.end] : [root.start, root.end];
    const message = found ? `${name}="${found.value}" on <svg>; the set uses "${expected}".` : `<svg> has no ${name}="${expected}".`;
    add("warning", "root", `${message} Clean up fixes it.`, ...where, CLEAN_UP);
  }
  for (const found of root.attrs) {
    if (found.name === "style" || found.name === "class") {
      add("warning", "root", `${found.name} on <svg> overrides the set's look. Clean up removes it.`, found.nameStart, found.end + 1, CLEAN_UP);
    }
  }
}

/**
 * A shape's points and reach: nodes (points a designer places: path end points, centers,
 * corners) as [{ x, y, start, end, move(p) → edits }], the extent of its drawing as [minX, minY, maxX, maxY],
 * and every number in it (for precision). Null if there's nothing to check.
 */
function shapeGeometry(text, tag, add, remove) {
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
  const node = (x, y, start, end, move, movable = [true, true]) => nodes.push({ x, y, start, end, move, movable });
  const set = (n, value) => ({ start: n.start, end: n.end, value: formatNumber(value) });
  const deleteShape = { label: "Delete", title: `Delete the ${label}`, auto: true, apply: remove(tag) };

  switch (tag.name) {
    case "path": {
      const d = attr("d");
      if (!d || !d.value.trim()) {
        add("error", "empty", `${label} has no path data.`, tag.start, tag.end, deleteShape);
        return null;
      }
      const segments = parsePathData(d.value, d.start);
      const readTo = segments.at(-1)?.end ?? d.start;
      if (d.value.slice(readTo - d.start).trim()) {
        const fix = { label: "Remove", title: "Remove the part that isn't drawn anyway", auto: true, apply: edited([{ start: readTo, end: d.end, value: "" }]) };
        add("error", "syntax", "The path data can't be read from here on; browsers stop drawing at this point.", readTo, d.end, fix);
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
          // Commands that go nowhere don't count (they're findings of their own).
          const last = sub.at(-1);
          const closed = last.upper === "Z" && sub.length > 1;
          const shortZ = closed && same(last.from, last.to);
          let before = sub.length - 2;
          while (before > 0 && still(sub[before])) before--;
          const repeat = shortZ && k >= before;
          const incoming = k > 0 ? s : closed ? (shortZ ? sub[before] : last) : null;
          const outgoing = sub.slice(k + 1).find((t) => t.upper === "Z" || !still(t));
          if (!repeat && !(k > 0 && still(s)) && straight(incoming) && straight(outgoing)) {
            const end = s.endParams.filter((i) => i !== null).map((i) => s.params[i]);
            // A start closed by a zero-length Z: the command before it ends there too, and moves along.
            const also = k === 0 && shortZ ? [segments.indexOf(sub[before])] : [];
            const move = (p) => {
              const shifts = new Map();
              for (const i of [segments.indexOf(s), ...also]) moveNode(segments, i, p, shifts);
              return shiftEdits(shifts);
            };
            // An H or V carries its other coordinate over from the point before: it can't move that way.
            node(...s.to, end[0].start, end.at(-1).end, move, [s.upper !== "V", s.upper !== "H"]);
          }
          if (s.upper !== "M" && still(s)) {
            const { edits } = deleteSegment(segments, segments.indexOf(s), text, d.value);
            const fix = { label: "Delete", title: `Delete the ${s.letter} command; nothing moves`, auto: true, apply: edited(edits) };
            add("warning", "zero", `This ${s.letter} command doesn't go anywhere.`, s.start, s.end, fix);
          }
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
      if (!(rx.value > 0) || !(ry.value > 0)) add("warning", "zero", `${label} has no size, so it draws nothing.`, tag.start, tag.end, deleteShape);
      node(cx.value, cy.value, cx.start, cy.end, (p) => [set(cx, p[0]), set(cy, p[1])]);
      box.add([cx.value - rx.value, cy.value - ry.value]);
      box.add([cx.value + rx.value, cy.value + ry.value]);
      break;
    }
    case "rect": {
      const [x, y, w, h] = [num("x"), num("y"), num("width"), num("height")];
      if (!(w.value > 0) || !(h.value > 0)) add("warning", "zero", `${label} has no size, so it draws nothing.`, tag.start, tag.end, deleteShape);
      // Its corner moves the rect; the far corner changes its size.
      node(x.value, y.value, x.start, y.end, (p) => [set(x, p[0]), set(y, p[1])]);
      node(x.value + w.value, y.value + h.value, w.start, h.end, (p) => [set(w, p[0] - x.value), set(h, p[1] - y.value)]);
      box.add([x.value, y.value]);
      box.add([x.value + w.value, y.value + h.value]);
      num("rx");
      num("ry");
      break;
    }
    case "line": {
      const [x1, y1, x2, y2] = [num("x1"), num("y1"), num("x2"), num("y2")];
      // A zero-length line is a dot, drawn by the round caps: nothing to say.
      node(x1.value, y1.value, x1.start, y1.end, (p) => [set(x1, p[0]), set(y1, p[1])]);
      node(x2.value, y2.value, x2.start, y2.end, (p) => [set(x2, p[0]), set(y2, p[1])]);
      box.add([x1.value, y1.value]);
      box.add([x2.value, y2.value]);
      break;
    }
    case "polyline":
    case "polygon": {
      const points = attr("points");
      const list = points ? parsePoints(points.value, points.start) : [];
      if (list.length < 2) {
        add("error", "empty", `${label} needs at least two points.`, tag.start, tag.end, deleteShape);
        return null;
      }
      for (const { x, y } of list) {
        for (const p of [x, y]) numbers.push({ ...p, raw: points.value.slice(p.start - points.start, p.end - points.start) });
        node(x.value, y.value, x.start, y.end, (p) => [set(x, p[0]), set(y, p[1])]);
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

function checkNodes(text, nodes, add) {
  for (const { x, y, start, end, move, movable } of nodes) {
    // Only near misses (11.98 for 12): a point well off the grid is placed there on purpose.
    const miss = (n) => {
      const gap = Math.abs(n - Math.round(n / GRID) * GRID);
      return gap > EPSILON && gap <= NEAR + EPSILON;
    };
    if (miss(x) || miss(y)) {
      const snap = (n) => (miss(n) ? Math.round(n / GRID) * GRID : n);
      const to = `${short(snap(x))}, ${short(snap(y))}`;
      const can = (!miss(x) || movable[0]) && (!miss(y) || movable[1]);
      const fix = can ? { label: "Snap", title: `Move it to ${to}`, auto: true, apply: edited(move([snap(x), snap(y)])) } : null;
      add("warning", "grid", `The corner ${short(x)}, ${short(y)} is just off the grid; ${to}?`, start, end, fix);
    }
  }
}

/** One issue per shape, at its first over-precise number: exports tend to have them all. */
function checkPrecision(text, numbers, add) {
  const long = numbers.filter(({ raw }) => (raw?.match(/\.(\d+)/)?.[1].replace(/0+$/, "").length ?? 0) > DECIMALS);
  if (!long.length) return;
  const what = long.length === 1 ? `${long[0].raw} has` : `${long.length} numbers, like ${long[0].raw}, have`;
  const fix = { label: "Round", title: `Round the icon to ${DECIMALS} decimals`, auto: true, apply: (t) => roundSvg(t, DECIMALS).text };
  add("warning", "precision", `${what} more than ${DECIMALS} decimals.`, long[0].start, long[0].end, fix);
}

/** The reach of a drawn segment: its end points plus points along curves and arcs. */
export function sampleSegment(s, box, where) {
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
export class Extent {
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
export function scanTags(text) {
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
