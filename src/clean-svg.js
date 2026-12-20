import { bakeTransforms } from "./bake-transforms.js";

const SVG_NS = "http://www.w3.org/2000/svg";
export const SET_VIEWBOX = "0 0 24 24";

/** The set's root attributes, in the order every icon file uses them. */
export const ROOT_ATTRIBUTES = [
  ["xmlns", SVG_NS],
  ["viewBox", SET_VIEWBOX],
  ["fill", "none"],
  ["stroke", "currentColor"],
  ["stroke-width", "1"],
  ["stroke-linecap", "round"],
  ["stroke-linejoin", "round"],
];

/** Elements that never contribute to an icon's drawing. */
export const DROP_ELEMENTS = new Set(["metadata", "title", "desc", "style", "script", "foreignObject"]);

/**
 * Attributes that would override the set's look (and the app's color/stroke controls),
 * or that are editor noise.
 */
export const DROP_ATTRIBUTES = new Set([
  "style",
  "class",
  "id",
  "color",
  "opacity",
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "vector-effect",
]);

/** Parse markup; returns `{ svg }` (the root <svg> element) or `{ error }`. */
export function parseSvgMarkup(text) {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const parserError = doc.querySelector("parsererror");
  if (parserError) {
    const message = parserError.textContent;
    return { error: message.match(/error on line \d+ at column \d+: [^\n]*/i)?.[0] ?? message.split("\n")[0] };
  }
  const svg = doc.documentElement;
  if (svg.localName !== "svg" || svg.namespaceURI !== SVG_NS) return { error: "The root element must be <svg>." };
  return { svg };
}

/**
 * Parse markup into a detached <svg> with anything executable removed: scripts, foreign HTML,
 * event handlers and javascript: links. Used for everything that ends up in the page, because
 * icons can come from the shared database as well as from the editor.
 */
export function parseSafeSvg(text) {
  const parsed = parseSvgMarkup(text);
  if (parsed.error) return parsed;
  const { svg } = parsed;
  for (const el of svg.querySelectorAll("script, foreignObject, iframe, object, embed")) el.remove();
  for (const el of [svg, ...svg.querySelectorAll("*")]) {
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || /^\s*(javascript|data:text\/html)/i.test(value)) el.removeAttribute(name);
    }
  }
  return { svg };
}

/**
 * Normalize an SVG, e.g. one exported from Illustrator/Affinity/Inkscape, to the set's conventions:
 * the standard root attributes (stroke="currentColor", stroke-width 1, round caps/joins), no inline
 * styles or hard-coded paint on the shapes, no editor metadata, consistent formatting.
 * Transforms are applied to the coordinates where that can be done (see bake-transforms.js);
 * other geometry is kept as it is.
 *
 * Returns `{ svg, notes }` with the cleaned markup, or `{ error }` if it doesn't parse.
 */
export function cleanSvg(text) {
  const parsed = parseSvgMarkup(text);
  if (parsed.error) return parsed;
  const root = parsed.svg;
  const notes = [];

  const viewBox = root.getAttribute("viewBox")?.trim().replace(/[\s,]+/g, " ") || sizeViewBox(root) || SET_VIEWBOX;
  if (viewBox !== SET_VIEWBOX) notes.push(`viewBox is "${viewBox}"; the set uses "${SET_VIEWBOX}".`);

  const referenced = referencedIds(root);
  for (const child of [...root.children]) cleanElement(child, referenced);

  const baked = bakeTransforms(root, referenced);
  if (baked.applied) {
    notes.push(`Applied ${baked.applied === 1 ? "a transform" : `${baked.applied} transforms`} to the coordinates.`);
    if (baked.scaled) notes.push("A transform scaled its shapes: their strokes now draw at the set's width.");
    unwrapGroups(root);
  }
  if (baked.kept) notes.push(`Kept ${baked.kept === 1 ? "a transform" : `${baked.kept} transforms`} that couldn't be applied to the coordinates.`);

  const rootAttributes = ROOT_ATTRIBUTES.map(([name, value]) => [name, name === "viewBox" ? viewBox : value]);
  const body = [...root.children].map((child) => serialize(child, "  ")).join("\n");
  const svg = `<svg${formatAttributes(rootAttributes)}>\n${body ? `${body}\n` : ""}</svg>`;
  return { svg, notes };
}

function cleanElement(el, referenced) {
  if (el.namespaceURI !== SVG_NS || DROP_ELEMENTS.has(el.localName)) return el.remove();

  for (const { name, value } of [...el.attributes]) {
    if (name === "xlink:href") el.setAttribute("href", value); // SVG 2 needs no xlink namespace
    const foreign = name.includes(":"); // xlink:*, inkscape:*, serif:*, sodipodi:* …
    const neededId = name === "id" && referenced.has(value); // e.g. the target of <use href="#dot">
    if (!neededId && (foreign || name.startsWith("data-") || DROP_ATTRIBUTES.has(name))) el.removeAttribute(name);
  }
  for (const child of [...el.children]) cleanElement(child, referenced);

  // A group that no longer does anything (no transform etc. left) is just nesting: unwrap it.
  if (el.localName === "g" && !el.attributes.length) el.replaceWith(...el.children);
}

/** Groups that do nothing (their transform applied to what's inside) are just nesting: unwrap them. */
function unwrapGroups(el) {
  for (const child of [...el.children]) unwrapGroups(child);
  if (el.localName === "g" && !el.attributes.length) el.replaceWith(...el.children);
}

/** Ids that something points at, via href="#id" or url(#id); those must survive the clean-up. */
function referencedIds(root) {
  const ids = new Set();
  for (const el of root.querySelectorAll("*")) {
    for (const { name, value } of el.attributes) {
      if (name.endsWith("href") && value.startsWith("#")) ids.add(value.slice(1));
      for (const [, id] of value.matchAll(/url\(\s*['"]?#([^'")\s]+)/g)) ids.add(id);
    }
  }
  return ids;
}

/** Derive a viewBox from width/height when there is none, e.g. width="24px" height="24px". */
function sizeViewBox(root) {
  const width = parseFloat(root.getAttribute("width"));
  const height = parseFloat(root.getAttribute("height"));
  return width > 0 && height > 0 ? `0 0 ${width} ${height}` : null;
}

/** One element per line, indented by two spaces per level; text-only content stays inline. */
export function serialize(el, indent) {
  const tag = el.localName;
  const attributes = formatAttributes([...el.attributes].map(({ name, value }) => [name, value]));
  const children = [...el.children];
  const text = el.textContent.trim();
  if (!children.length && text) return `${indent}<${tag}${attributes}>${escapeText(text)}</${tag}>`;
  if (!children.length) return `${indent}<${tag}${attributes}/>`;
  const inner = children.map((child) => serialize(child, `${indent}  `)).join("\n");
  return `${indent}<${tag}${attributes}>\n${inner}\n${indent}</${tag}>`;
}

const escapeText = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export function formatAttributes(pairs) {
  return pairs
    .map(([name, value]) => ` ${name}="${value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`)
    .join("");
}
