// Geometry shared by the checker and move & scale: where a drawing reaches, and the elements of
// the markup with their attributes and whether a transform applies to them.

import { arcCenter } from "./svg-source.js";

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

