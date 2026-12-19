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
        s.to = point(v[2], v[3]);
        s.endParams = [2, 3];
        s.controls = [{ at: cubic, params: [0, 1], tie: s.to }];
        s.draw = `M${fmt(cur)}C${fmt(c1)} ${fmt(cubic)} ${fmt(s.to)}`;
        break;
      }
      case "Q":
        quad = point(v[0], v[1]);
        s.to = point(v[2], v[3]);
        s.endParams = [2, 3];
        s.controls = [{ at: quad, params: [0, 1], tie: cur, tie2: s.to }];
        s.draw = `M${fmt(cur)}Q${fmt(quad)} ${fmt(s.to)}`;
        break;
      case "A":
        s.to = point(v[5], v[6]);
        s.endParams = [5, 6];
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
    let prefix = 0;
    if (glued && !value.startsWith("-") && isNumeric(value)) {
      value = ` ${value}`;
      prefix = 1;
    }
    if (isNumeric(edit.value) && (/\d/.test(after) || (after === "." && !edit.value.includes(".")))) value += " ";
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
