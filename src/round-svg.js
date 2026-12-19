import { applyEdits, parsePathData, parsePoints, PLAIN_NUMBER, scanElements } from "./svg-source.js";

/** Attributes that are a single coordinate or length. */
const COORDINATES = new Set(["x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "fx", "fy"]);
/** Sizes: never rounded down to 0, which would make a shape or arc disappear. */
const SIZES = new Set(["r", "rx", "ry", "width", "height"]);

/**
 * Round every coordinate in the markup to `decimals` places: path data, polyline/polygon
 * points and the position/size attributes of shapes. Numbers are rewritten where they stand,
 * so formatting is kept. viewBox, stroke widths and transforms are left alone.
 *
 * In path data it's the absolute positions that are rounded: a relative command is rewritten as
 * the difference between rounded points, so rounding errors don't add up along the path and
 * every point ends up within half a step of where it was.
 *
 * Returns { text, caret, changed } (changed = how many numbers got a new value).
 */
export function roundSvg(text, decimals, caret = 0) {
  const factor = 10 ** decimals;
  const round = (n) => Math.round(n * factor) / factor + 0; // + 0 turns -0 into 0
  const edits = [];
  const set = (param, value, size = false) => {
    let rounded = round(value); // also clears float noise like 0.30000000000000004
    if (size && rounded === 0 && value > 0) rounded = 1 / factor;
    if (rounded !== param.value) edits.push({ start: param.start, end: param.end, value: String(rounded) });
  };

  for (const element of scanElements(text)) {
    for (const attr of element.attrs) {
      if (attr.name === "d" && element.name === "path") roundPath(parsePathData(attr.value, attr.start), round, set);
      else if (attr.name === "points") {
        for (const { x, y } of parsePoints(attr.value, attr.start)) {
          set(x, x.value);
          set(y, y.value);
        }
      } else if (COORDINATES.has(attr.name) && PLAIN_NUMBER.test(attr.value)) {
        const offset = attr.value.length - attr.value.trimStart().length;
        const raw = attr.value.trim();
        const value = parseFloat(raw);
        set({ start: attr.start + offset, end: attr.start + offset + raw.length, value }, value, SIZES.has(attr.name));
      }
    }
  }

  return { ...applyEdits(text, edits, caret), changed: edits.length };
}

function roundPath(segments, round, set) {
  let cur = [0, 0]; // where the pen is, exactly
  let curR = [0, 0]; // ... and after rounding
  let start = cur;
  let startR = curR;

  for (const s of segments) {
    const rel = s.letter !== s.letter.toUpperCase();
    const p = s.params;
    // A point written at params ix, iy: round its absolute position, write it back (relative
    // to the rounded pen if the command is relative). Returns [exact, rounded].
    const point = (ix, iy) => {
      const exact = [p[ix].value + (rel ? cur[0] : 0), p[iy].value + (rel ? cur[1] : 0)];
      const rounded = [round(exact[0]), round(exact[1])];
      set(p[ix], rounded[0] - (rel ? curR[0] : 0));
      set(p[iy], rounded[1] - (rel ? curR[1] : 0));
      return [exact, rounded];
    };
    const axis = (k) => {
      const exact = p[0].value + (rel ? cur[k] : 0);
      const rounded = round(exact);
      set(p[0], rounded - (rel ? curR[k] : 0));
      cur = k ? [cur[0], exact] : [exact, cur[1]];
      curR = k ? [curR[0], rounded] : [rounded, curR[1]];
    };

    switch (s.letter.toUpperCase()) {
      case "Z":
        cur = start;
        curR = startR;
        break;
      case "M":
        [cur, curR] = point(0, 1);
        start = cur;
        startR = curR;
        break;
      case "L":
      case "T":
        [cur, curR] = point(0, 1);
        break;
      case "H":
        axis(0);
        break;
      case "V":
        axis(1);
        break;
      case "C":
        point(0, 1);
        point(2, 3);
        [cur, curR] = point(4, 5);
        break;
      case "S":
      case "Q":
        point(0, 1);
        [cur, curR] = point(2, 3);
        break;
      case "A":
        set(p[0], p[0].value, true); // radii and rotation as they are; the flags are 0/1 already
        set(p[1], p[1].value, true);
        set(p[2], p[2].value);
        [cur, curR] = point(5, 6);
        break;
    }
  }
}
