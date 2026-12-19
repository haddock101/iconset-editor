// Fitting pasted SVG into the set's 24×24 grid. The scale is written into the coordinates
// themselves (path data, shape attributes, points), not wrapped in a scale() transform, so
// strokes keep their width: a 512-unit icon doesn't end up with hair-thin lines.

import { formatAttributes, parseSvgMarkup, serialize } from "./clean-svg.js";
import { formatNumber, parsePathData } from "./svg-source.js";

const SIZE = 24;
const KEYLINE = 20; // content without a viewBox is fitted inside the 2px keyline

/** Which values of each path command are x and y coordinates; the rest are lengths or flags. */
const PATH_VALUES = {
  M: ["x", "y"],
  L: ["x", "y"],
  T: ["x", "y"],
  H: ["x"],
  V: ["y"],
  C: ["x", "y", "x", "y", "x", "y"],
  S: ["x", "y", "x", "y"],
  Q: ["x", "y", "x", "y"],
  A: ["len", "len", "keep", "keep", "keep", "x", "y"],
  Z: [],
};

/** Attributes per element: points (x/y pairs) and lengths. */
const SHAPE_ATTRIBUTES = {
  circle: { points: [["cx", "cy"]], lengths: ["r"] },
  ellipse: { points: [["cx", "cy"]], lengths: ["rx", "ry"] },
  rect: { points: [["x", "y"]], lengths: ["width", "height", "rx", "ry"] },
  line: { points: [["x1", "y1"], ["x2", "y2"]], lengths: [] },
  use: { points: [["x", "y"]], lengths: ["width", "height"] },
  image: { points: [["x", "y"]], lengths: ["width", "height"] },
  text: { points: [["x", "y"]], lengths: ["font-size"] },
};

/** Containers whose content is placed by whatever uses it, so it's only scaled, not moved. */
const REFERENCED = new Set(["defs", "symbol", "marker", "pattern"]);

/**
 * If `text` is an SVG whose viewBox isn't 0 0 24 24, return it scaled (uniformly, centered) to
 * fill 24×24: `{ svg, from }`. Returns null when there's nothing to do or it can't be done safely
 * (then the paste goes in as it is).
 */
export function fitToGrid(text) {
  const parsed = parseSvgMarkup(text);
  if (parsed.error) return null;
  const root = parsed.svg;

  let box = viewBoxOf(root);
  let target = SIZE;
  if (!box) {
    box = contentBox(text);
    target = KEYLINE;
  }
  if (!box || !(box[2] > 0) || !(box[3] > 0)) return null;
  if (box.join(" ") === `0 0 ${SIZE} ${SIZE}`) return null;

  const scale = target / Math.max(box[2], box[3]);
  const offset = [
    (SIZE - box[2] * scale) / 2 - box[0] * scale,
    (SIZE - box[3] * scale) / 2 - box[1] * scale,
  ];
  try {
    scaleLength(root, "stroke-width", scale);
    for (const child of root.children) fit(child, scale, offset);
  } catch {
    return null; // something we couldn't rewrite faithfully: leave the paste alone
  }

  for (const name of ["width", "height", "x", "y", "viewBox", "enable-background"]) root.removeAttribute(name);
  const attributes = [...root.attributes].map(({ name, value }) => [name, value]);
  attributes.splice(attributes.findIndex(([name]) => name === "xmlns") + 1, 0, ["viewBox", `0 0 ${SIZE} ${SIZE}`]);
  const body = [...root.children].map((child) => serialize(child, "  ")).join("\n");
  return {
    svg: `<svg${formatAttributes(attributes)}>\n${body ? `${body}\n` : ""}</svg>`,
    from: box.map(formatNumber).join(" "),
  };
}

/** Map an element (and its content) by p → p * scale + offset. */
function fit(el, scale, offset) {
  if (REFERENCED.has(el.localName)) offset = [0, 0];

  // An element with a transform keeps it; only its translation is mapped, and everything inside
  // is just scaled: M(T(p)) = s·(A·p + b) + t = A·(s·p) + (s·b + t).
  const transform = el.getAttribute("transform");
  if (transform) {
    const [a, b, c, d, e, f] = parseTransform(transform);
    const [e2, f2] = [e * scale + offset[0], f * scale + offset[1]];
    el.setAttribute(
      "transform",
      a === 1 && b === 0 && c === 0 && d === 1
        ? `translate(${formatNumber(e2)} ${formatNumber(f2)})`
        : `matrix(${[a, b, c, d].map(precise).join(" ")} ${formatNumber(e2)} ${formatNumber(f2)})`,
    );
    offset = [0, 0];
  }

  scaleLength(el, "stroke-width", scale);
  const shape = SHAPE_ATTRIBUTES[el.localName];
  if (shape) {
    for (const [x, y] of shape.points) {
      setNumber(el, x, (v) => v * scale + offset[0]);
      setNumber(el, y, (v) => v * scale + offset[1]);
    }
    for (const name of shape.lengths) scaleLength(el, name, scale);
  }
  if (el.hasAttribute("d")) el.setAttribute("d", fitPathData(el.getAttribute("d"), scale, offset));
  if (el.hasAttribute("points")) el.setAttribute("points", fitPoints(el.getAttribute("points"), scale, offset));

  for (const child of el.children) fit(child, scale, offset);
}

function fitPathData(d, scale, offset) {
  const segments = parsePathData(d);
  const parsedTo = segments.at(-1)?.end ?? 0;
  if (d.slice(parsedTo).trim()) throw new Error("path data we can't read"); // don't drop the rest

  return segments
    .map((s, k) => {
      // A relative move that starts the path is from (0, 0): it's absolute in all but name.
      const absolute = !s.relative || (k === 0 && s.upper === "M");
      const values = s.params.map((p, i) => {
        const role = PATH_VALUES[s.upper][i];
        if (role === "keep") return p.value;
        if (role === "len" || !absolute) return p.value * scale;
        return p.value * scale + offset[role === "x" ? 0 : 1];
      });
      return s.letter + values.map(formatNumber).join(" ");
    })
    .join(" ");
}

function fitPoints(points, scale, offset) {
  const numbers = points.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [];
  return numbers.map((n, i) => formatNumber(parseFloat(n) * scale + offset[i % 2])).join(" ");
}

/** Set a numeric attribute through fn; a missing one counts as 0. Units other than px can't be mapped. */
function setNumber(el, name, fn) {
  const value = el.getAttribute(name) ?? "0";
  if (!/^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(px)?\s*$/i.test(value)) throw new Error(`can't map ${name}="${value}"`);
  const result = formatNumber(fn(parseFloat(value)));
  if (el.hasAttribute(name) || result !== "0") el.setAttribute(name, result); // don't add x="0"
}

function scaleLength(el, name, scale) {
  if (el.hasAttribute(name)) setNumber(el, name, (v) => v * scale);
}

function viewBoxOf(root) {
  const viewBox = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  if (viewBox?.length === 4 && viewBox.every(Number.isFinite)) return viewBox;
  const [width, height] = ["width", "height"].map((n) => parseFloat(root.getAttribute(n)));
  return width > 0 && height > 0 ? [0, 0, width, height] : null;
}

/** For an SVG with no viewBox or size: the bounding box of what it draws. */
function contentBox(text) {
  const holder = document.createElement("div");
  holder.style.cssText = "position:absolute;visibility:hidden;width:0;height:0;overflow:hidden";
  const parsed = parseSvgMarkup(text);
  if (parsed.error) return null;
  holder.append(document.importNode(parsed.svg, true));
  document.body.append(holder);
  try {
    const { x, y, width, height } = holder.firstChild.getBBox();
    return width > 0 || height > 0 ? [x, y, Math.max(width, 1e-6), Math.max(height, 1e-6)] : null;
  } finally {
    holder.remove();
  }
}

/** A transform list as one matrix [a b c d e f]. */
function parseTransform(list) {
  let m = [1, 0, 0, 1, 0, 0];
  const multiply = (p, q) => [
    p[0] * q[0] + p[2] * q[1],
    p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3],
    p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4],
    p[1] * q[4] + p[3] * q[5] + p[5],
  ];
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

const precise = (n) => String(Math.round(n * 1e6) / 1e6 + 0);
