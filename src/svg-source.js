// Reading SVG markup *with positions*, so the editor can tell what the text cursor is in and write
// single values back into the text: elements and their attributes, the commands of a path's `d`,
// and the points of a polyline/polygon.

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
export const PLAIN_NUMBER = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)\s*$/;

/**
 * Every start tag in document order: { name, start, end, attrs: [{ name, value, start, end }] },
 * where start/end are offsets in the text (an attribute's are its value's, inside the quotes).
 */
export function scanElements(text) {
  const elements = [];
  const tags =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/[^>]*>|<([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  for (const m of text.matchAll(tags)) {
    if (!m[1]) continue; // comment, declaration or end tag
    const attrsStart = m.index + 1 + m[1].length;
    const attrs = [];
    for (const a of m[2].matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const value = a[2] ?? a[3];
      const start = attrsStart + a.index + a[0].length - 1 - value.length;
      attrs.push({ name: a[1], value, start, end: start + value.length });
    }
    elements.push({ name: m[1], start: m.index, end: m.index + m[0].length, attrs });
  }
  return elements;
}

// ---------- Path data ----------

const PARAM_COUNT = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/** What each command's values are called, for the properties panel. */
export const SEGMENT_LABELS = {
  M: ["X", "Y"],
  L: ["X", "Y"],
  H: ["X"],
  V: ["Y"],
  C: ["X1", "Y1", "X2", "Y2", "X", "Y"],
  S: ["X2", "Y2", "X", "Y"],
  Q: ["X1", "Y1", "X", "Y"],
  T: ["X", "Y"],
  A: ["RX", "RY", "Rotation", "Large arc", "Sweep", "X", "Y"],
  Z: [],
};

export const SEGMENT_NAMES = {
  M: "Move",
  L: "Line",
  H: "Horizontal line",
  V: "Vertical line",
  C: "Curve",
  S: "Smooth curve",
  Q: "Quadratic curve",
  T: "Smooth quadratic",
  A: "Arc",
  Z: "Close",
};

/**
 * Parse a path's `d` (found at offset `base` in the text) into segments:
 * { letter, start, end, params: [{ start, end, value }] } plus geometry (see pathGeometry).
 * Implicit repeats ("M1 2 3 4" = M then L) become their own segments.
 */
export function parsePathData(d, base = 0) {
  const segments = [];
  let i = 0;
  let letter = null;
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i])) i++;
  };
  const read = (flag) => {
    skip();
    if (flag) {
      // Arc flags are a single 0 or 1 and may be written without separators: "a2 2 0 012 2".
      if (d[i] !== "0" && d[i] !== "1") return null;
      i++;
      return { start: base + i - 1, end: base + i, value: Number(d[i - 1]) };
    }
    const m = NUMBER.exec(d.slice(i));
    if (!m) return null;
    const param = { start: base + i, end: base + i + m[0].length, value: parseFloat(m[0]) };
    i += m[0].length;
    return param;
  };

  for (;;) {
    skip();
    if (i >= d.length) break;
    const start = base + i;
    if (/[a-zA-Z]/.test(d[i])) {
      letter = d[i++];
      if (!(letter.toLowerCase() in PARAM_COUNT)) break;
      if (letter === "z" || letter === "Z") {
        segments.push({ letter, start, end: base + i, params: [] });
        continue;
      }
    } else if (!letter || letter === "z" || letter === "Z") {
      break; // numbers with no command: invalid, stop here
    } else if (letter === "M" || letter === "m") {
      letter = letter === "M" ? "L" : "l"; // extra pairs after a move are lines
    }
    const params = [];
    const lower = letter.toLowerCase();
    for (let k = 0; k < PARAM_COUNT[lower]; k++) {
      const param = read(lower === "a" && (k === 3 || k === 4));
      if (!param) break;
      params.push(param);
    }
    if (params.length < PARAM_COUNT[lower]) break; // incomplete: stop here
    segments.push({ letter, start, end: params.at(-1).end, params });
  }
  pathGeometry(segments);
  return segments;
}

/**
 * Adds absolute geometry to each segment: from, to, the control points it's written with
 * (`controls`: [{ at, params: [ix, iy], tie: [point it pulls] }]) and `draw`, an absolute path
 * that draws just this segment (for highlighting).
 */
function pathGeometry(segments) {
  let cur = [0, 0];
  let subpathStart = [0, 0];
  let lastCubic = null; // second control point of the previous C/S, for S's reflection
  let lastQuad = null; // control point of the previous Q/T, for T's reflection
  const fmt = (p) => `${p[0]} ${p[1]}`;
  const reflect = (c, about) => [2 * about[0] - c[0], 2 * about[1] - c[1]];

  for (const s of segments) {
    const upper = s.letter.toUpperCase();
    const relative = s.letter !== upper;
    const v = s.params.map((p) => p.value);
    const origin = relative ? cur : [0, 0];
    const point = (x, y) => [x + origin[0], y + origin[1]];
    s.relative = relative;
    s.upper = upper;
    s.from = cur;
    s.controls = [];
    let cubic = null;
    let quad = null;

    switch (upper) {
      case "M":
        s.to = point(v[0], v[1]);
        s.endParams = [0, 1];
        subpathStart = s.to;
        s.draw = null;
        break;
      case "L":
      case "T":
        s.to = point(v[0], v[1]);
        s.endParams = [0, 1];
        if (upper === "T") {
          quad = lastQuad ? reflect(lastQuad, cur) : cur;
          s.quad = quad;
          s.draw = `M${fmt(cur)}Q${fmt(quad)} ${fmt(s.to)}`;
        } else {
          s.draw = `M${fmt(cur)}L${fmt(s.to)}`;
        }
        break;
      case "H":
        s.to = [relative ? cur[0] + v[0] : v[0], cur[1]];
        s.endParams = [0, null];
        s.draw = `M${fmt(cur)}L${fmt(s.to)}`;
        break;
      case "V":
        s.to = [cur[0], relative ? cur[1] + v[0] : v[0]];
        s.endParams = [null, 0];
        s.draw = `M${fmt(cur)}L${fmt(s.to)}`;
        break;
      case "C": {
        const c1 = point(v[0], v[1]);
        cubic = point(v[2], v[3]);
        s.to = point(v[4], v[5]);
        s.cubic = [c1, cubic];
        s.endParams = [4, 5];
        s.controls = [
          { at: c1, params: [0, 1], tie: cur },
          { at: cubic, params: [2, 3], tie: s.to },
        ];
        s.draw = `M${fmt(cur)}C${fmt(c1)} ${fmt(cubic)} ${fmt(s.to)}`;
        break;
      }
      case "S": {
        const c1 = lastCubic ? reflect(lastCubic, cur) : cur;
        cubic = point(v[0], v[1]);
        s.cubic = [c1, cubic];
        s.to = point(v[2], v[3]);
        s.endParams = [2, 3];
        s.controls = [{ at: cubic, params: [0, 1], tie: s.to }];
        s.draw = `M${fmt(cur)}C${fmt(c1)} ${fmt(cubic)} ${fmt(s.to)}`;
        break;
      }
      case "Q":
        quad = point(v[0], v[1]);
        s.quad = quad;
        s.to = point(v[2], v[3]);
        s.endParams = [2, 3];
        s.controls = [{ at: quad, params: [0, 1], tie: cur, tie2: s.to }];
        s.draw = `M${fmt(cur)}Q${fmt(quad)} ${fmt(s.to)}`;
        break;
      case "A":
        s.to = point(v[5], v[6]);
        s.endParams = [5, 6];
        s.arc = { rx: v[0], ry: v[1], rotation: v[2], large: v[3], sweep: v[4] };
        s.draw = `M${fmt(cur)}A${v[0]} ${v[1]} ${v[2]} ${v[3]} ${v[4]} ${fmt(s.to)}`;
        break;
      case "Z":
        s.to = subpathStart;
        s.endParams = null;
        s.draw = `M${fmt(cur)}L${fmt(s.to)}`;
        break;
    }
    lastCubic = cubic;
    lastQuad = quad;
    cur = s.to;
  }
}

// ---------- Changing a command's type ----------

/** The drawing commands a segment can be turned into. */
export const SEGMENT_TYPES = ["L", "H", "V", "C", "S", "Q", "T", "A"];

/**
 * Rewrite segment k of a path as another command type (and/or relative ↔ absolute), keeping its
 * start and end and as much of its shape as the new type allows. Returns the edits to apply to
 * the text, and where the segment now starts. `text` is the whole markup, `d` the path data.
 *
 *   to C: a quadratic converts exactly; an arc becomes one exact cubic per 90°; a line gets
 *         handles at its thirds. To Q: a cubic's closest single control point, else the middle.
 *   to A: keeps an arc's radii and flags; anything else becomes a half circle, bulging the way
 *         the old curve did. To H / V: the end point loses its other coordinate.
 */
export function convertSegment(segments, k, type, relative, text, d) {
  const s = segments[k];
  const sep = d.includes(",") ? "," : " ";
  const { from, to } = s;
  const third = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const cubic = s.cubic ?? (s.quad ? elevate(from, s.quad, to) : s.arc ? null : [third(from, to, 1 / 3), third(from, to, 2 / 3)]);

  let pieces; // [letter, absolute points / values…, end point] for each command written
  let end = to;
  switch (type) {
    case "M": // only switched between absolute and relative
    case "L":
    case "T":
      pieces = [[type, to]];
      break;
    case "H":
      end = [to[0], from[1]];
      pieces = [["H", end]];
      break;
    case "V":
      end = [from[0], to[1]];
      pieces = [["V", end]];
      break;
    case "C":
      pieces = cubic ? [["C", ...cubic, to]] : arcToCubics(from, s.arc, to).map((c) => ["C", ...c]);
      break;
    case "S":
      pieces = [["S", (cubic ?? arcToCubics(from, s.arc, to)[0])[1], to]];
      break;
    case "Q": {
      const c = s.quad ?? (cubic ? cubicToQuad(from, cubic, to) : third(from, to, 0.5));
      pieces = [["Q", c, to]];
      break;
    }
    case "A": {
      if (s.arc) {
        const { rx, ry, rotation, large, sweep } = s.arc;
        pieces = [["A", [rx, ry, rotation, large, sweep], to]];
      } else {
        const bulge = cubic ? cubic[0] : null;
        const cross = bulge ? (to[0] - from[0]) * (bulge[1] - from[1]) - (to[1] - from[1]) * (bulge[0] - from[0]) : -1;
        const r = Math.hypot(to[0] - from[0], to[1] - from[1]) / 2;
        pieces = [["A", [r, r, 0, 0, cross < 0 ? 1 : 0], to]];
      }
      break;
    }
    default:
      return null;
  }

  const edits = [{ start: s.start, end: s.end, value: writePieces(pieces, from, relative, sep) }];
  const follow = keepNext(segments, k, text, sep, { start: end, handleChanged: type !== s.upper });
  return { edits: follow ? [...edits, follow] : edits, start: s.start };
}

/**
 * Split segment k at its middle into two commands of the same kind, without changing the shape:
 * a new node to drag. A curve is split exactly (de Casteljau), an arc into two arcs, a close
 * command into a line to its middle and the close.
 */
export function splitSegment(segments, k, text, d) {
  const s = segments[k];
  if (s.upper === "M") return null;
  const sep = d.includes(",") ? "," : " ";
  const { from, to } = s;
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let pieces;
  switch (s.upper) {
    case "L":
    case "H":
    case "V":
      pieces = [[s.upper, mid(from, to)], [s.upper, to]];
      break;
    case "Z":
      pieces = [["L", mid(from, to)], ["Z"]];
      break;
    case "C":
    case "S": {
      const [c1, c2] = s.cubic;
      const [a, b, c] = [mid(from, c1), mid(c1, c2), mid(c2, to)];
      const [ab, bc] = [mid(a, b), mid(b, c)];
      const m = mid(ab, bc);
      pieces = [["C", a, ab, m], ["C", bc, c, to]];
      break;
    }
    case "Q":
    case "T": {
      const [a, b] = [mid(from, s.quad), mid(s.quad, to)];
      pieces = [["Q", a, mid(a, b)], ["Q", b, to]];
      break;
    }
    case "A": {
      const arc = arcCenter(from, s.arc, to);
      if (!arc) {
        pieces = [["L", mid(from, to)], ["L", to]];
        break;
      }
      const m = arc.at(arc.theta + arc.dtheta / 2);
      const { rx, ry, rotation, sweep } = s.arc;
      pieces = [["A", [rx, ry, rotation, 0, sweep], m], ["A", [rx, ry, rotation, 0, sweep], to]];
      break;
    }
    default:
      return null;
  }
  const relative = s.relative && s.upper !== "Z";
  const edits = [{ start: s.start, end: s.end, value: writePieces(pieces, from, relative, sep) }];
  const follow = keepNext(segments, k, text, sep, { start: to, handleChanged: true });
  return { edits: follow ? [...edits, follow] : edits, start: s.start };
}

/**
 * Delete segment k, which is deleting its end node: the next command then runs from where k
 * started. The rest of the path stays where it is. Deleting the first move makes the next
 * command's end point the start.
 */
export function deleteSegment(segments, k, text, d) {
  const s = segments[k];
  const sep = d.includes(",") ? "," : " ";
  const next = segments[k + 1];
  if (k === 0 && next && next.upper !== "M") {
    // The path must start with a move: start where the next command ended.
    const start = writePieces([["M", next.to]], [0, 0], false, sep);
    const edits = [{ start: s.start, end: next.end, value: start }];
    const follow = keepNext(segments, k + 1, text, sep, { start: next.to, handleChanged: true });
    return { edits: follow ? [...edits, follow] : edits, start: s.start };
  }
  const edits = [{ start: s.start, end: s.end, value: "" }];
  const follow = keepNext(segments, k, text, sep, {
    start: s.from,
    handleChanged: true,
    letterChanged: segments[k - 1]?.letter !== s.letter,
  });
  if (follow) {
    // Replace the deleted command and the next one in one go.
    return { edits: [{ start: s.start, end: next.end, value: follow.value }], start: s.start };
  }
  return { edits, start: s.start };
}

/**
 * The command after segment k, rewritten with the same absolute geometry, when a change to k
 * would otherwise change it: when it relied on k's letter ("M1 2 3 4"), when it's relative and
 * now starts somewhere else, or when it's a smooth S / T and the handle it mirrors changed.
 * Returns an edit, or null if it's fine as it is.
 */
function keepNext(segments, k, text, sep, { start, handleChanged = false, letterChanged = true }) {
  const s = segments[k];
  const next = segments[k + 1];
  if (!next) return null;
  const implicit = !/[a-zA-Z]/.test(text[next.start]) && letterChanged;
  const moved = start[0] !== s.to[0] || start[1] !== s.to[1];
  const smooth = (next.upper === "S" || next.upper === "T") && handleChanged;
  // An H / V carries over its start's other coordinate: if that changed, it must become a line
  // to keep its node where it is.
  const offAxis = (next.upper === "H" && start[1] !== s.to[1]) || (next.upper === "V" && start[0] !== s.to[0]);
  if (!implicit && !smooth && !offAxis && !(moved && next.relative && next.upper !== "Z")) return null;
  const piece = offAxis ? ["L", next.to] : absolutePiece(next);
  return { start: next.start, end: next.end, value: writePieces([piece], start, next.relative, sep) };
}

/** A segment as [letter, absolute points / arc values…, end], with S / T made explicit (C / Q). */
function absolutePiece(s) {
  switch (s.upper) {
    case "C":
    case "S":
      return ["C", ...s.cubic, s.to];
    case "Q":
    case "T":
      return ["Q", s.quad, s.to];
    case "A": {
      const { rx, ry, rotation, large, sweep } = s.arc;
      return ["A", [rx, ry, rotation, large, sweep], s.to];
    }
    case "Z":
      return ["Z"];
    default:
      return [s.upper, s.to]; // M L H V
  }
}

/** Write commands; relative coordinates count from where each one starts. */
function writePieces(pieces, from, relative, sep) {
  let cur = from;
  return pieces
    .map(([letter, ...items]) => {
      if (letter === "Z") return relative ? "z" : "Z";
      const origin = relative ? cur : [0, 0];
      const values = [];
      items.forEach((item, i) => {
        const last = i === items.length - 1;
        if (letter === "A" && !last) values.push(...item); // radii, rotation, flags
        else if (letter === "H") values.push(item[0] - origin[0]);
        else if (letter === "V") values.push(item[1] - origin[1]);
        else values.push(item[0] - origin[0], item[1] - origin[1]);
      });
      cur = items.at(-1);
      return (relative ? letter.toLowerCase() : letter) + values.map(formatNumber).join(sep);
    })
    .join(sep === "," ? "" : " ");
}

/** A quadratic as the cubic that draws exactly the same curve. */
function elevate(from, q, to) {
  return [
    [from[0] + (2 / 3) * (q[0] - from[0]), from[1] + (2 / 3) * (q[1] - from[1])],
    [to[0] + (2 / 3) * (q[0] - to[0]), to[1] + (2 / 3) * (q[1] - to[1])],
  ];
}

/** The single quadratic control point closest to a cubic. */
function cubicToQuad(from, [c1, c2], to) {
  return [(3 * (c1[0] + c2[0]) - from[0] - to[0]) / 4, (3 * (c1[1] + c2[1]) - from[1] - to[1]) / 4];
}

/**
 * An arc's center form (SVG spec, implementation notes F.6.5): radii (enlarged if too small),
 * start angle theta and sweep dtheta, and at(angle) for the point at an angle. Null if the arc
 * is drawn as a straight line (a zero radius, or start = end).
 */
export function arcCenter(from, { rx, ry, rotation, large, sweep }, to) {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (!rx || !ry || (from[0] === to[0] && from[1] === to[1])) return null;
  const phi = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (from[0] - to[0]) / 2;
  const dy = (from[1] - to[1]) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (coef * rx * y1) / ry;
  const cyp = (-coef * ry * x1) / rx;
  const cx = cos * cxp - sin * cyp + (from[0] + to[0]) / 2;
  const cy = sin * cxp + cos * cyp + (from[1] + to[1]) / 2;
  const angle = (u, v) => Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
  const theta = angle([1, 0], [(x1 - cxp) / rx, (y1 - cyp) / ry]);
  let dtheta = angle([(x1 - cxp) / rx, (y1 - cyp) / ry], [(-x1 - cxp) / rx, (-y1 - cyp) / ry]);
  if (!sweep && dtheta > 0) dtheta -= 2 * Math.PI;
  if (sweep && dtheta < 0) dtheta += 2 * Math.PI;
  const at = (a) => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  return { rx, ry, cos, sin, theta, dtheta, at };
}

/**
 * An elliptical arc as cubic curves, one per (at most) 90°: [[c1, c2, end], …].
 * Endpoint-to-center conversion from the SVG spec (implementation notes F.6.5).
 */
function arcToCubics(from, params, to) {
  const arc = arcCenter(from, params, to);
  if (!arc) return [[from, to, to]]; // drawn as a straight line
  const { rx, ry, cos, sin, theta, dtheta, at } = arc;
  const n = Math.max(1, Math.ceil(Math.abs(dtheta) / (Math.PI / 2) - 1e-9));
  const step = dtheta / n;
  const t = (4 / 3) * Math.tan(step / 4);
  const tangent = (a) => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const a1 = theta + i * step;
    const a2 = a1 + step;
    const [p1, p2, e1, e2] = [at(a1), at(a2), tangent(a1), tangent(a2)];
    const end = i === n - 1 ? to : p2;
    pieces.push([
      [p1[0] + t * e1[0], p1[1] + t * e1[1]],
      [p2[0] - t * e2[0], p2[1] - t * e2[1]],
      end,
    ]);
  }
  return pieces;
}

// ---------- Moving a node ----------

/** The coordinate pairs a command is written with: [x index, y index, role]. */
function coordinatePairs(s) {
  return (
    {
      M: [[0, 1, "end"]],
      L: [[0, 1, "end"]],
      T: [[0, 1, "end"]],
      H: [[0, null, "end"]],
      V: [[null, 0, "end"]],
      C: [[0, 1, "c1"], [2, 3, "c2"], [4, 5, "end"]],
      S: [[0, 1, "c2"], [2, 3, "end"]],
      Q: [[0, 1, "c"], [2, 3, "end"]],
      A: [[5, 6, "end"]],
    }[s.upper] ?? []
  );
}

/**
 * Move segment k's end point to p: its curve handle comes along, and the next command is adjusted
 * so the rest of the path stays where it is (a relative one is offset back; an absolute one's
 * first handle comes along). An H / V after it moves along across, as the line it draws. Shifts add up in `shifts` (param start → { param, by }), so moves
 * can be combined; shiftEdits turns them into edits.
 */
export function moveNode(segments, k, p, shifts = new Map()) {
  const s = segments[k];
  const delta = [p[0] - s.to[0], p[1] - s.to[1]];
  const shift = (seg, [ix, iy], by) => {
    for (const [i, d] of [[ix, by[0]], [iy, by[1]]]) {
      if (i == null) continue;
      const param = seg.params[i];
      const entry = shifts.get(param.start) ?? { param, by: 0 };
      entry.by += d;
      shifts.set(param.start, entry);
    }
  };
  for (const pair of coordinatePairs(s)) {
    if (pair[2] === "end" || pair[2] === "c2") shift(s, pair, delta);
  }
  // An H or V after it keeps its other coordinate from this point, so its end moves along that
  // way: carry that on to the command after it, until one can take it up.
  let carry = delta;
  for (let j = k + 1; j < segments.length && (carry[0] || carry[1]); j++) {
    const next = segments[j];
    if (next.upper === "Z") break;
    for (const pair of coordinatePairs(next)) {
      if (next.relative && pair[2] !== "c1") shift(next, pair, [-carry[0], -carry[1]]);
      if (!next.relative && pair[2] === "c1") shift(next, pair, carry);
    }
    if (next.upper === "H") carry = [0, carry[1]];
    else if (next.upper === "V") carry = [carry[0], 0];
    else break;
  }
  return shifts;
}

export function shiftEdits(shifts) {
  return [...shifts.values()].map(({ param, by }) => ({ start: param.start, end: param.end, value: formatNumber(param.value + by) }));
}

// ---------- Polyline / polygon points ----------

/** Parse `points` (at offset `base`) into [{ x: param, y: param }]. */
export function parsePoints(value, base = 0) {
  const numbers = [];
  for (const m of value.matchAll(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g)) {
    numbers.push({ start: base + m.index, end: base + m.index + m[0].length, value: parseFloat(m[0]) });
  }
  const points = [];
  for (let k = 0; k + 1 < numbers.length; k += 2) points.push({ x: numbers[k], y: numbers[k + 1] });
  return points;
}

// ---------- Writing values back ----------

/** Round for writing: at most 3 decimals, no "-0". */
export function formatNumber(n) {
  return String(Math.round(n * 1000) / 1000 + 0);
}

/**
 * Replace ranges of `text` with new values: edits = [{ start, end, value }]. Keeps numbers in
 * path data and point lists apart ("M10-5" → "M10 5", not "M105"). Returns the new text and
 * where the old `caret` ends up.
 */
export function applyEdits(text, edits, caret) {
  let newCaret = caret;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    let value = edit.value;
    const before = text[edit.start - 1] ?? "";
    const after = text[edit.end] ?? "";
    const glued = /[\d.]/.test(before) && edit.start > 0;
    // Separate as the markup does nearby: "3,2" where it uses commas, else "3 2".
    const sep = text.slice(Math.max(0, edit.start - 30), edit.start).includes(",") ? "," : " ";
    let prefix = 0;
    if (glued && !value.startsWith("-") && isNumeric(value)) {
      value = `${sep}${value}`;
      prefix = 1;
    }
    if (isNumeric(edit.value) && (/\d/.test(after) || (after === "." && !edit.value.includes(".")))) value += sep;
    text = text.slice(0, edit.start) + value + text.slice(edit.end);
    const delta = value.length - (edit.end - edit.start);
    if (caret >= edit.end) newCaret += delta;
    else if (caret > edit.start) newCaret = edit.start + prefix; // the caret was in the replaced value
  }
  return { text, caret: newCaret };
}

const isNumeric = (value) => PLAIN_NUMBER.test(value);

/** The number the caret is in or touching, as { start, end, value, decimals }. */
export function numberAt(text, caret) {
  for (const m of text.matchAll(/-?(?:\d+\.?\d*|\.\d+)/g)) {
    const start = m.index;
    const end = start + m[0].length;
    if (caret >= start && caret <= end) {
      return { start, end, value: parseFloat(m[0]), decimals: (m[0].split(".")[1] ?? "").length };
    }
    if (start > caret) break;
  }
  return null;
}
