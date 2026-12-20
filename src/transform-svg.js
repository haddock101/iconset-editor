// Moving and scaling a shape (or one subpath of a path) by rewriting its coordinates: no
// transform attribute, so the set's stroke width stays 1 and every number stays editable.

import { Extent, sampleSegment, scanTags } from "./geometry.js";
import { applyEdits, formatNumber, parsePathData, parsePoints, PLAIN_NUMBER } from "./svg-source.js";

/**
 * The shape under the caret that can be moved and scaled, or null:
 *   { index, label, box: [x0, y0, x1, y1], uniform, subpaths, transform({ scale, origin, translate }) → edits }
 * In a path's d it's the subpath the caret is in (unless `whole`), elsewhere in an element the
 * whole element. `box` is the drawing's extent (curves measured along, not by their handles).
 * `uniform`: it can only be scaled the same both ways (a circle, a rotated arc).
 * transform maps p → origin + (p − origin) × scale + translate.
 */
export function shapeAt(text, caret, { whole = false } = {}) {
  const tags = scanTags(text);
  const index = tags.findIndex((t) => caret > t.start && caret < t.end);
  const tag = tags[index];
  if (!tag || index === 0 || tag.transformed) return null;
  const shape = shapeOf(tag, caret, whole);
  return shape && { index, ...shape };
}

function shapeOf(tag, caret, whole) {
  const attr = (name) => tag.attrs.find((a) => a.name === name);
  return tag.name === "path" ? pathShape(tag, attr("d"), caret, whole) : basicShape(tag, attr);
}

/** Elements that draw; fitKeyline must be able to move all of them. */
const DRAWN = new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "use", "image", "text"]);
const SIZE = 24;
const KEYLINE = 2;

/**
 * Fit the whole drawing inside the keyline (2–22): moved in if it fits, else scaled down evenly
 * around its center to 20 at its largest, then moved in. Returns { text, scale } (the same text
 * if it already fits), or null if something in it can't be moved (a transform, <use>, text…).
 */
export function fitKeyline(text) {
  const tags = scanTags(text).slice(1).filter((t) => DRAWN.has(t.name));
  const shapes = tags.map((t) => (t.transformed ? null : shapeOf(t, 0, true)));
  if (!shapes.length || shapes.includes(null)) return null;
  const box = shapes.reduce(
    (b, { box: [x0, y0, x1, y1] }) => [Math.min(b[0], x0), Math.min(b[1], y0), Math.max(b[2], x1), Math.max(b[3], y1)],
    [Infinity, Infinity, -Infinity, -Infinity],
  );
  const [lo, hi] = [KEYLINE, SIZE - KEYLINE];
  const room = hi - lo;
  const size = Math.max(box[2] - box[0], box[3] - box[1]);
  const s = size > room ? room / size : 1;
  const center = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  // Where the scaled box lands, and how far it must move to be inside.
  const half = [((box[2] - box[0]) * s) / 2, ((box[3] - box[1]) * s) / 2];
  const shift = [0, 1].map((k) => {
    const [from, to] = [center[k] - half[k], center[k] + half[k]];
    return from < lo ? lo - from : to > hi ? hi - to : 0;
  });
  if (s === 1 && !shift[0] && !shift[1]) return { text, scale: 1 };
  const t = { scale: [s, s], origin: center, translate: shift };
  return { text: applyEdits(text, shapes.flatMap((shape) => shape.transform(t)), 0).text, scale: s };
}

function pathShape(tag, d, caret, whole) {
  if (!d) return null;
  const segments = parsePathData(d.value, d.start);
  if (!segments.length) return null;
  const starts = segments.flatMap((s, i) => (s.upper === "M" ? [i] : []));
  if (starts[0] !== 0) starts.unshift(0);
  let [a, b] = [0, segments.length];
  let label = "path";
  if (!whole && starts.length > 1 && caret >= d.start && caret <= d.end) {
    const k = Math.max(0, segments.findLastIndex((s) => s.start <= caret));
    const n = starts.findLastIndex((i) => i <= k);
    [a, b] = [starts[n], starts[n + 1] ?? segments.length];
    label = `subpath ${n + 1} of ${starts.length}`;
  }
  const range = segments.slice(a, b);
  const box = new Extent();
  for (const s of range) {
    if (s.upper === "Z") continue;
    box.add(s.to);
    if (s.upper !== "M") sampleSegment(s, box);
  }
  if (box.empty) return null;
  // Non-uniform scaling keeps an arc an arc only if its ellipse is upright (or a circle).
  const uniform = range.some((s) => s.arc && s.arc.rx !== s.arc.ry && s.arc.rotation % 90 !== 0);

  const transform = (t) => pathEdits(segments, a, b, t);
  return { label, box: box.value(), uniform, subpaths: starts.length, transform };
}

function basicShape(tag, attr) {
  const num = (name) => {
    const a = attr(name);
    if (!a) return 0;
    return PLAIN_NUMBER.test(a.value) ? parseFloat(a.value) : NaN;
  };
  // Set an attribute's value, adding it (after the tag name) if it isn't there.
  const set = (name, value) => {
    const a = attr(name);
    if (a) return { start: a.start, end: a.end, value: formatNumber(value) };
    const at = tag.start + 1 + tag.name.length;
    return { start: at, end: at, value: ` ${name}="${formatNumber(value)}"` };
  };
  const label = tag.name;
  switch (tag.name) {
    case "circle":
    case "ellipse": {
      const circle = tag.name === "circle";
      const [cx, cy, rx, ry] = circle ? [num("cx"), num("cy"), num("r"), num("r")] : ["cx", "cy", "rx", "ry"].map(num);
      if ([cx, cy, rx, ry].some(Number.isNaN)) return null;
      return {
        label,
        box: [cx - rx, cy - ry, cx + rx, cy + ry],
        uniform: circle,
        transform: (t) => {
          const c = mapper(t)([cx, cy]);
          const [sx, sy] = (t.scale ?? [1, 1]).map(Math.abs);
          const radii = circle ? [set("r", rx * sx)] : [set("rx", rx * sx), set("ry", ry * sy)];
          return [set("cx", c[0]), set("cy", c[1]), ...radii];
        },
      };
    }
    case "rect": {
      const [x, y, w, h] = ["x", "y", "width", "height"].map(num);
      if ([x, y, w, h].some(Number.isNaN)) return null;
      return {
        label,
        box: [x, y, x + w, y + h],
        uniform: false,
        transform: (t) => {
          const T = mapper(t);
          const [p, q] = [T([x, y]), T([x + w, y + h])];
          const [sx, sy] = (t.scale ?? [1, 1]).map(Math.abs);
          const corners = ["rx", "ry"].filter((n) => attr(n) && PLAIN_NUMBER.test(attr(n).value));
          return [
            set("x", Math.min(p[0], q[0])),
            set("y", Math.min(p[1], q[1])),
            set("width", Math.abs(q[0] - p[0])),
            set("height", Math.abs(q[1] - p[1])),
            ...corners.map((n) => set(n, num(n) * (n === "rx" ? sx : sy))),
          ];
        },
      };
    }
    case "line": {
      const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map(num);
      if ([x1, y1, x2, y2].some(Number.isNaN)) return null;
      return {
        label,
        box: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)],
        uniform: false,
        transform: (t) => {
          const T = mapper(t);
          const [p, q] = [T([x1, y1]), T([x2, y2])];
          return [set("x1", p[0]), set("y1", p[1]), set("x2", q[0]), set("y2", q[1])];
        },
      };
    }
    case "polyline":
    case "polygon": {
      const points = attr("points");
      const list = points ? parsePoints(points.value, points.start) : [];
      if (!list.length) return null;
      const box = new Extent();
      for (const { x, y } of list) box.add([x.value, y.value]);
      return {
        label,
        box: box.value(),
        uniform: false,
        transform: (t) => {
          const T = mapper(t);
          return list.flatMap(({ x, y }) => {
            const p = T([x.value, y.value]);
            return [
              { start: x.start, end: x.end, value: formatNumber(p[0]) },
              { start: y.start, end: y.end, value: formatNumber(p[1]) },
            ];
          });
        },
      };
    }
    default:
      return null;
  }
}


/**
 * Edits that map segments a..b of a path by t (as shapeAt's transform), keeping each command's
 * letter and form: relative values are rewritten from where the rounded values put the pen.
 */
function pathEdits(segments, a, b, t) {
    t = { ...IDENTITY, ...t };
    const T = mapper(t);
    const [sx, sy] = t.scale;
    const edits = [];
    // Values are written rounded (3 decimals); relative ones count from where the rounded values
    // put the pen, so rounding errors don't add up along the path.
    const put = (s, i, value) => {
      const text = formatNumber(value);
      edits.push({ start: s.params[i].start, end: s.params[i].end, value: text });
      return parseFloat(text);
    };
    const pair = (s, i, p, cur) => {
      const o = s.relative ? cur : [0, 0];
      return [o[0] + put(s, i, p[0] - o[0]), o[1] + put(s, i + 1, p[1] - o[1])];
    };
    let pen = segments[a].from; // outside the range nothing moves
    let subpathStart = pen;
    for (let i = a; i < b; i++) {
      const s = segments[i];
      const cur = pen;
      const to = T(s.to);
      switch (s.upper) {
        case "M":
          pen = subpathStart = pair(s, 0, to, cur);
          break;
        case "L":
        case "T":
          pen = pair(s, 0, to, cur);
          break;
        case "H":
          pen = [(s.relative ? cur[0] : 0) + put(s, 0, to[0] - (s.relative ? cur[0] : 0)), cur[1]];
          break;
        case "V":
          pen = [cur[0], (s.relative ? cur[1] : 0) + put(s, 0, to[1] - (s.relative ? cur[1] : 0))];
          break;
        case "C":
          pair(s, 0, T(s.cubic[0]), cur);
          pair(s, 2, T(s.cubic[1]), cur);
          pen = pair(s, 4, to, cur);
          break;
        case "S":
          pair(s, 0, T(s.cubic[1]), cur);
          pen = pair(s, 2, to, cur);
          break;
        case "Q":
          pair(s, 0, T(s.quad), cur);
          pen = pair(s, 2, to, cur);
          break;
        case "A": {
          const across = Math.abs(s.arc.rotation % 180) === 90; // rx runs vertically
          put(s, 0, s.arc.rx * Math.abs(across ? sy : sx));
          put(s, 1, s.arc.ry * Math.abs(across ? sx : sy));
          if (sx * sy < 0) put(s, 4, 1 - s.arc.sweep); // mirrored: the arc turns the other way
          pen = pair(s, 5, to, cur);
          break;
        }
        case "Z":
          pen = subpathStart;
          break;
      }
    }
    // The subpath after it, if written relative, started from this one's end: keep it in place.
    const next = segments[b];
    if (next?.relative && next.upper === "M") pair(next, 0, next.to, pen);
    return edits;
  }

/**
 * A path's d under the affine matrix m = [a b c d e f] (x' = a·x + c·y + e, y' = b·x + d·y + f).
 * A scale and translation keeps every command as it's written; a rotation or skew rewrites the
 * path in absolute commands (H / V become L, S / T become C / Q, arcs get their new radii and
 * angle). Null if the path data can't be read to the end.
 */
export function transformPathData(d, m) {
  const segments = parsePathData(d);
  const readTo = segments.at(-1)?.end ?? 0;
  if (d.slice(readTo).trim()) return null;
  const [a, b, c, dd, e, f] = m;
  if (Math.abs(b) < 1e-12 && Math.abs(c) < 1e-12) {
    return applyEdits(d, pathEdits(segments, 0, segments.length, { scale: [a, dd], origin: [0, 0], translate: [e, f] }), 0).text;
  }
  const P = ([x, y]) => [a * x + c * y + e, b * x + dd * y + f];
  const pt = (p) => P(p).map(formatNumber).join(",");
  const flip = a * dd - b * c < 0;
  return segments
    .map((s) => {
      switch (s.upper) {
        case "M":
          return `M${pt(s.to)}`;
        case "L":
        case "H":
        case "V":
          return `L${pt(s.to)}`;
        case "C":
        case "S":
          return `C${pt(s.cubic[0])},${pt(s.cubic[1])},${pt(s.to)}`;
        case "Q":
        case "T":
          return `Q${pt(s.quad)},${pt(s.to)}`;
        case "A": {
          const { rx, ry, rotation, large, sweep } = s.arc;
          const [rxN, ryN, angle] = transformEllipse(m, rx, ry, rotation);
          return `A${[rxN, ryN, angle].map(formatNumber).join(",")},${large},${flip ? 1 - sweep : sweep},${pt(s.to)}`;
        }
        default:
          return "Z";
      }
    })
    .join("");
}

/**
 * An ellipse (radii rx, ry, turned by rotation degrees) under m: its new radii and rotation.
 * The ellipse is A·(cos t, sin t) with A = M·R(rotation)·diag(rx, ry); a 2×2 SVD of A,
 * A = R(φ)·diag(sx, sy)·R(θ), gives the new axes.
 */
function transformEllipse([a, b, c, d], rx, ry, rotation) {
  const r = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(r), Math.sin(r)];
  // A = M · R · D, row-major [[p, q], [u, v]].
  const p = (a * cos + c * sin) * rx;
  const q = (-a * sin + c * cos) * ry;
  const u = (b * cos + d * sin) * rx;
  const v = (-b * sin + d * cos) * ry;
  const E = (p + v) / 2;
  const F = (p - v) / 2;
  const G = (u + q) / 2;
  const H = (u - q) / 2;
  const Q = Math.hypot(E, H);
  const R = Math.hypot(F, G);
  const phi = (Math.atan2(H, E) + Math.atan2(G, F)) / 2;
  let angle = ((phi * 180) / Math.PI) % 360;
  if (angle < 0) angle += 360;
  return [Q + R, Math.abs(Q - R), Math.abs(Q - R) < 1e-9 ? 0 : angle];
}

const IDENTITY = { scale: [1, 1], origin: [0, 0], translate: [0, 0] };

/** p → origin + (p − origin) × scale + translate. */
function mapper({ scale = [1, 1], origin = [0, 0], translate = [0, 0] }) {
  return ([x, y]) => [origin[0] + (x - origin[0]) * scale[0] + translate[0], origin[1] + (y - origin[1]) * scale[1] + translate[1]];
}
