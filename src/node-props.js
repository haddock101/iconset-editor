// Node properties: the element (or path command, or polyline point) under the text cursor, as
// editable fields, highlighted in the preview with handles that can be dragged. Every change is
// written into the markup at the exact place the value sits, so the text stays the source of truth.

import { plainInput } from "./ask.js";
import {
  PLAIN_NUMBER,
  SEGMENT_LABELS,
  SEGMENT_NAMES,
  SEGMENT_TYPES,
  applyEdits,
  convertSegment,
  deleteSegment,
  splitSegment,
  formatNumber,
  numberAt,
  parsePathData,
  parsePoints,
  scanElements,
} from "./svg-source.js";

const SNAP = 0.5; // drag grid, in icon units
const SNAP_FINE = 0.01; // with ⌥ held
const HIDDEN_ATTRIBUTES = new Set(["d", "points"]); // edited per command / per point instead

/**
 * code: the markup <textarea>; render: the element holding the rendered preview <svg>;
 * overlay: an <svg> on top of the preview for handles; panel: the properties section.
 */
export function createNodeProps({ code, render, overlay, panel, undo }) {
  const title = panel.querySelector(".node-props-title");
  const fieldsEl = panel.querySelector(".node-props-fields");
  const hint = panel.querySelector(".node-props-hint");
  const typesEl = panel.querySelector(".node-props-types");
  let current = null; // the selection, with its fields and handles
  let drags = 0;
  let fieldsKey = "";

  /**
   * Write edits into the markup and re-render; the caret follows the text it was in.
   * `group`: edits that belong together make one undo step (see undo.js).
   */
  function commit(edits, caret = code.selectionStart, group = null, hold = false) {
    const result = applyEdits(code.value, edits, caret);
    if (result.text === code.value) return;
    undo.beforeChange();
    code.value = result.text;
    code.setSelectionRange(result.caret, result.caret);
    undo.record(group, { hold });
    code.dispatchEvent(new Event("input")); // the editor re-renders, then calls update()
  }

  function update() {
    // A selection (e.g. from the checker) counts as the cursor just inside its start.
    current = select(code.value, code.selectionStart + (code.selectionEnd > code.selectionStart ? 1 : 0));
    const svg = render.querySelector("svg");
    svg?.querySelector(".node-highlight")?.remove();
    if (current && svg) {
      const rendered = [svg, ...svg.querySelectorAll("*")];
      const target = rendered[current.index];
      current.target = target?.localName === localName(current.el.name) ? target : null;
    }
    current?.target && highlight(current);
    drawHandles();
    renderPanel();
  }

  // ---------- Panel ----------

  function renderPanel() {
    panel.classList.toggle("is-empty", !current);
    if (!current) {
      title.textContent = "Properties";
      hint.textContent = "Put the text cursor in an element, or in a command of a path’s d, to edit it here. Or click a shape in the preview.";
      fieldsEl.replaceChildren();
      typesEl.replaceChildren();
      fieldsKey = "";
      return;
    }
    title.textContent = current.title;
    hint.textContent = current.hint ?? "";
    renderTypes();
    const key = `${current.index}|${current.part}|${current.fields.map((f) => f.label).join()}`;
    if (key !== fieldsKey) {
      fieldsKey = key;
      fieldsEl.replaceChildren(...current.fields.map(fieldElement));
    }
    // Same fields: refresh the values, except in the one being typed in.
    current.fields.forEach((field, i) => {
      const input = fieldsEl.querySelector(`[data-field="${i}"]`);
      if (!input || input === document.activeElement) return;
      if (field.kind === "flag") input.checked = field.value === "1";
      else input.value = field.value;
      input.classList.remove("is-invalid");
    });
  }

  /** For a path command: buttons to change its type, and a relative/absolute switch. */
  function renderTypes() {
    const s = current.segment;
    if (!s) return typesEl.replaceChildren();
    const ops = [
      ...(s.upper === "M" ? [] : [opButton("split", "Split", "Insert a node in the middle of this command (the shape stays the same)")]),
      opButton("delete", "Delete", "Delete this command (its end node); the next one runs from the previous point"),
    ];
    if (s.upper === "M") {
      // A move can't become a drawing command, but can switch between absolute and relative.
      typesEl.replaceChildren(relativeSwitch(s), ...ops);
      return;
    }
    typesEl.replaceChildren(
      ...SEGMENT_TYPES.map((type) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "type-button";
        button.dataset.type = type;
        button.textContent = type;
        button.title = SEGMENT_NAMES[type];
        button.setAttribute("aria-pressed", String(type === s.upper));
        return button;
      }),
      ...(s.upper === "Z" ? [] : [relativeSwitch(s)]),
      ...ops,
    );
  }

  function opButton(op, label, title) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: `op-button op-button--${op}`, textContent: label, title });
    button.dataset.op = op;
    return button;
  }

  function relativeSwitch(s) {
    const label = document.createElement("label");
    label.className = "type-relative";
    label.title = "Write this command's coordinates relative to where it starts (lowercase letter)";
    const input = Object.assign(document.createElement("input"), { type: "checkbox", checked: s.relative });
    input.dataset.relative = "";
    label.append(input, " Relative");
    return label;
  }

  function convert(type, relative) {
    const result = current?.convert?.(type, relative);
    if (result) commit(result.edits, result.start);
  }

  typesEl.addEventListener("click", (event) => {
    const op = event.target.closest("[data-op]")?.dataset.op;
    if (op) {
      const result = current?.[op]?.();
      if (result) commit(result.edits, result.start);
      return;
    }
    const type = event.target.closest("[data-type]")?.dataset.type;
    const s = current?.segment;
    if (!type || !s || type === s.upper) return;
    convert(type, s.upper === "Z" ? false : s.relative);
  });
  typesEl.addEventListener("change", (event) => {
    const s = current?.segment;
    if (s && event.target.matches("[data-relative]")) convert(s.upper, event.target.checked);
  });

  function fieldElement(field, i) {
    const label = document.createElement("label");
    label.className = `prop prop--${field.kind}`;
    const input = document.createElement("input");
    input.dataset.field = i;
    plainInput(input);
    if (field.kind === "flag") {
      input.type = "checkbox";
      label.append(input, Object.assign(document.createElement("span"), { textContent: field.label }));
    } else {
      input.type = "text";
      if (field.kind === "number") input.inputMode = "decimal";
      label.append(Object.assign(document.createElement("span"), { textContent: field.label }), input);
    }
    return label;
  }

  function writeField(input, value) {
    const field = current?.fields[input.dataset.field];
    if (!field) return;
    const valid = field.kind === "number" ? PLAIN_NUMBER.test(value) : !/["<]/.test(value);
    input.classList.toggle("is-invalid", !valid);
    // Typing or stepping in one field is one undo step; each flag toggle is its own.
    const group = field.kind === "flag" ? null : `field:${current.index}:${input.dataset.field}`;
    if (valid) commit([{ start: field.start, end: field.end, value: value.trim() }], code.selectionStart, group);
  }

  fieldsEl.addEventListener("input", (event) => {
    if (event.target.type !== "checkbox") writeField(event.target, event.target.value);
  });
  fieldsEl.addEventListener("change", (event) => {
    if (event.target.type === "checkbox") writeField(event.target, event.target.checked ? "1" : "0");
  });
  // ↑/↓ step a number field: 1, ⇧ 10, ⌥ 0.1.
  fieldsEl.addEventListener("keydown", (event) => {
    const input = event.target;
    const field = current?.fields[input.dataset.field];
    const dir = { ArrowUp: 1, ArrowDown: -1 }[event.key];
    if (!dir || field?.kind !== "number" || !PLAIN_NUMBER.test(input.value)) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
    input.value = formatNumber(parseFloat(input.value) + dir * step);
    writeField(input, input.value);
  });

  // ---------- Preview: highlight and handles ----------

  function highlight(sel) {
    const { target } = sel;
    if (!target.parentNode || target === render.querySelector("svg")) return;
    let mark;
    if (sel.segment) {
      if (!sel.segment.draw) return; // a move draws nothing; its point is still shown
      mark = document.createElementNS(target.namespaceURI, "path");
      mark.setAttribute("d", sel.segment.draw);
      if (target.hasAttribute("transform")) mark.setAttribute("transform", target.getAttribute("transform"));
    } else {
      mark = target.cloneNode(target.localName === "g");
      mark.removeAttribute("id");
    }
    mark.classList.add("node-highlight");
    target.parentNode.append(mark);
  }

  function drawHandles() {
    overlay.replaceChildren();
    const target = current?.target;
    if (!target?.getScreenCTM()) return;
    const ctm = target.getScreenCTM();
    const box = overlay.getBoundingClientRect();
    const toScreen = ([x, y]) => {
      const q = new DOMPoint(x, y).matrixTransform(ctm);
      return [q.x - box.left, q.y - box.top];
    };
    const ns = overlay.namespaceURI;
    const add = (tag, attrs) => {
      const el = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      overlay.append(el);
      return el;
    };
    for (const [a, b] of current.ties ?? []) {
      const [p, q] = [toScreen(a), toScreen(b)];
      add("line", { class: "handle-tie", x1: p[0], y1: p[1], x2: q[0], y2: q[1] });
    }
    for (const at of current.marks ?? []) {
      const [x, y] = toScreen(at);
      add("circle", { class: "handle-mark", cx: x, cy: y, r: 3.5 });
    }
    current.handles.forEach((h, i) => {
      const [x, y] = toScreen(h.at);
      add("circle", { class: `handle handle--${h.kind}`, cx: x, cy: y, r: h.kind === "control" ? 4.5 : 6, "data-handle": i });
    });
  }

  overlay.addEventListener("pointerdown", (event) => {
    const index = event.target.dataset?.handle;
    if (index == null) return;
    event.preventDefault(); // keep the text cursor (and so the selection) where it is
    overlay.classList.add("is-dragging");
    const group = `drag:${++drags}`; // the whole drag is one undo step
    const move = (ev) => {
      const handle = current?.handles[index];
      const ctm = current?.target?.getScreenCTM();
      if (!handle || !ctm) return;
      const q = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(ctm.inverse());
      const step = ev.altKey ? SNAP_FINE : SNAP;
      const snap = (v) => Math.round(v / step) * step;
      commit(handle.write([snap(q.x), snap(q.y)], snap), code.selectionStart, group, true);
    };
    const up = () => {
      overlay.classList.remove("is-dragging");
      window.removeEventListener("pointermove", move);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  });

  // Click a shape in the preview: put the text cursor in its markup (in a path, at the nearest command).
  render.addEventListener("click", (event) => {
    const svg = render.querySelector("svg");
    const shape = event.target;
    if (!svg || !svg.contains(shape) || shape === svg) return;
    const index = [svg, ...svg.querySelectorAll("*")].indexOf(shape);
    const el = scanElements(code.value)[index];
    if (!el) return;
    let caret = el.start + 1 + el.name.length;
    const d = el.attrs.find((a) => a.name === "d");
    if (d && shape.getScreenCTM()) {
      const q = new DOMPoint(event.clientX, event.clientY).matrixTransform(shape.getScreenCTM().inverse());
      const nearest = parsePathData(d.value, d.start)
        .filter((s) => s.draw)
        .map((s) => ({ s, dist: distanceToSegment([q.x, q.y], s.from, s.to) }))
        .sort((a, b) => a.dist - b.dist)[0];
      if (nearest) caret = nearest.s.start + 1;
    }
    code.focus();
    code.setSelectionRange(caret, caret);
    update();
  });

  // ---------- Text cursor ----------

  for (const type of ["click", "keyup", "focus", "select"]) code.addEventListener(type, update);
  document.addEventListener("selectionchange", () => {
    if (document.activeElement === code) update();
  });
  // ⌥↑ / ⌥↓ nudge the number at the cursor by its last digit (⇧ ×10).
  code.addEventListener("keydown", (event) => {
    const dir = { ArrowUp: 1, ArrowDown: -1 }[event.key];
    if (!dir || !event.altKey || event.metaKey || event.ctrlKey) return;
    const num = numberAt(code.value, code.selectionStart);
    if (!num) return;
    event.preventDefault();
    const step = 10 ** -num.decimals * (event.shiftKey ? 10 : 1);
    const value = (num.value + dir * step).toFixed(num.decimals);
    commit([{ start: num.start, end: num.end, value: value === "-0" ? "0" : value }], num.end, `nudge:${num.start}`);
  });

  return { update };
}

// ---------- What's selected ----------

/** The element, path command or point under the caret, with its fields and handles. */
function select(text, caret) {
  const elements = scanElements(text);
  const index = elements.findIndex((e) => caret > e.start && caret < e.end);
  if (index < 0) return null;
  const el = elements[index];
  const attr = (name) => el.attrs.find((a) => a.name === name);
  const inside = (a) => a && caret >= a.start && caret <= a.end;
  const sel = { index, el, part: "element", handles: [], ties: [], marks: [] };

  const d = attr("d");
  const points = attr("points");
  if (d) {
    const segments = parsePathData(d.value, d.start);
    if (inside(d) && segments.length) {
      const k = Math.max(0, segments.findLastIndex((s) => s.start <= caret));
      return {
        ...sel,
        ...segmentSelection(el, segments, k),
        convert: (type, relative) => convertSegment(segments, k, type, relative, text, d.value),
        split: () => splitSegment(segments, k, text, d.value),
        delete: () => deleteSegment(segments, k, text, d.value),
      };
    }
    // Cursor elsewhere in the path: every command's end point can be dragged.
    segments.forEach((s, k) => s.endParams && sel.handles.push(nodeHandle(segments, k)));
  }
  if (points) {
    const list = parsePoints(points.value, points.start);
    const k = inside(points) ? list.findLastIndex((p) => p.x.start <= caret) : -1;
    list.forEach((p, i) => sel.handles.push(pointHandle(p, i === k ? "point" : "node")));
    if (k >= 0) {
      return {
        ...sel,
        part: `point ${k}`,
        title: `${el.name} · point ${k + 1} of ${list.length}`,
        fields: [numberField("X", list[k].x), numberField("Y", list[k].y)],
      };
    }
  }
  sel.handles.push(...shapeHandles(el));
  sel.title = el.name === "svg" ? "svg (root)" : el.name;
  sel.fields = el.attrs
    .filter((a) => !HIDDEN_ATTRIBUTES.has(a.name) && !a.name.startsWith("xmlns"))
    .map((a) => ({ label: a.name, kind: PLAIN_NUMBER.test(a.value) ? "number" : "text", value: a.value, start: a.start, end: a.end }));
  if (d) sel.hint = "Put the cursor in d to edit one command; drag a point to move it.";
  if (points) sel.hint = "Put the cursor in points to edit one point.";
  return sel;
}

function segmentSelection(el, segments, k) {
  const s = segments[k];
  const labels = SEGMENT_LABELS[s.upper];
  const kind = s.relative ? ", relative" : "";
  const sel = {
    part: `segment ${k}`,
    segment: s,
    title: `${el.name} · ${SEGMENT_NAMES[s.upper]} (${s.letter}${kind}) · ${k + 1} of ${segments.length}`,
    fields: s.params.map((p, i) =>
      s.upper === "A" && (i === 3 || i === 4) ? { ...numberField(labels[i], p), kind: "flag" } : numberField(labels[i], p),
    ),
    handles: [],
    ties: [],
    marks: k > 0 ? [s.from] : [], // where this command starts (the previous one's end)
  };
  if (s.upper === "Z") sel.hint = "Closes the shape with a line back to where it started.";
  for (const c of s.controls) {
    sel.handles.push(controlHandle(s, c));
    sel.ties.push([c.at, c.tie]);
    if (c.tie2) sel.ties.push([c.at, c.tie2]);
  }
  if (s.endParams) sel.handles.push(nodeHandle(segments, k, "point"));
  return sel;
}

const numberField = (label, param) => ({ label, kind: "number", value: formatNumber(param.value), start: param.start, end: param.end });
const edit = (param, value) => ({ start: param.start, end: param.end, value: formatNumber(value) });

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
 * A path command's end point. Dragging it moves its curve handles along (like a node in a drawing
 * app), and a relative command after it is offset so the rest of the path stays where it is.
 */
function nodeHandle(segments, k, kind = "node") {
  const s = segments[k];
  return {
    at: s.to,
    kind,
    write(p) {
      const delta = [p[0] - s.to[0], p[1] - s.to[1]];
      const edits = [];
      const shift = (seg, [ix, iy], by) => {
        if (ix != null) edits.push(edit(seg.params[ix], seg.params[ix].value + by[0]));
        if (iy != null) edits.push(edit(seg.params[iy], seg.params[iy].value + by[1]));
      };
      for (const pair of coordinatePairs(s)) {
        if (pair[2] === "end" || pair[2] === "c2") shift(s, pair, delta);
      }
      const next = segments[k + 1];
      if (next && next.upper !== "Z") {
        for (const pair of coordinatePairs(next)) {
          if (next.relative && pair[2] !== "c1") shift(next, pair, [-delta[0], -delta[1]]);
          if (!next.relative && pair[2] === "c1") shift(next, pair, delta);
        }
      }
      return edits;
    },
  };
}

function controlHandle(s, control) {
  const origin = s.relative ? s.from : [0, 0];
  const [ix, iy] = control.params;
  return {
    at: control.at,
    kind: "control",
    write: (p) => [edit(s.params[ix], p[0] - origin[0]), edit(s.params[iy], p[1] - origin[1])],
  };
}

function pointHandle(point, kind) {
  return { at: [point.x.value, point.y.value], kind, write: (p) => [edit(point.x, p[0]), edit(point.y, p[1])] };
}

/** Handles for basic shapes; an attribute that's missing is added when dragged. */
function shapeHandles(el) {
  const attr = (name) => el.attrs.find((a) => a.name === name);
  const num = (name) => {
    const a = attr(name);
    if (!a) return 0;
    return PLAIN_NUMBER.test(a.value) ? parseFloat(a.value) : NaN;
  };
  const set = (name, value) => {
    const a = attr(name);
    if (a) return { start: a.start, end: a.end, value: formatNumber(value) };
    const at = el.start + 1 + el.name.length; // right after the tag name
    return { start: at, end: at, value: ` ${name}="${formatNumber(value)}"` };
  };
  const handle = (names, kind = "node", write = (p) => names.map((n, i) => set(n, p[i]))) => {
    const at = names.map(num);
    return at.some(Number.isNaN) ? [] : [{ at, kind, write }];
  };

  switch (el.name) {
    case "line":
      return [...handle(["x1", "y1"]), ...handle(["x2", "y2"])];
    case "circle": {
      const [cx, cy, r] = ["cx", "cy", "r"].map(num);
      if ([cx, cy, r].some(Number.isNaN)) return [];
      return [
        ...handle(["cx", "cy"]),
        { at: [cx + r, cy], kind: "control", write: (p, snap) => [set("r", snap(Math.hypot(p[0] - cx, p[1] - cy)))] },
      ];
    }
    case "ellipse": {
      const [cx, cy, rx, ry] = ["cx", "cy", "rx", "ry"].map(num);
      if ([cx, cy, rx, ry].some(Number.isNaN)) return [];
      return [
        ...handle(["cx", "cy"]),
        { at: [cx + rx, cy], kind: "control", write: (p) => [set("rx", Math.abs(p[0] - cx))] },
        { at: [cx, cy + ry], kind: "control", write: (p) => [set("ry", Math.abs(p[1] - cy))] },
      ];
    }
    case "rect": {
      const [x, y, w, h] = ["x", "y", "width", "height"].map(num);
      if ([x, y, w, h].some(Number.isNaN)) return [];
      return [
        ...handle(["x", "y"]),
        { at: [x + w, y + h], kind: "control", write: (p) => [set("width", Math.max(0, p[0] - x)), set("height", Math.max(0, p[1] - y))] },
      ];
    }
    case "use":
    case "image":
    case "text":
      return handle(["x", "y"]);
    default:
      return [];
  }
}

function distanceToSegment(p, a, b) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

const localName = (name) => name.slice(name.indexOf(":") + 1);
