// The export formats, as text: an SVG sprite, React and Vue components, JSON. Plain string work
// (no DOM), so the same code runs in the page and in the tests. PNGs are drawn in the page
// (export-dialog.js).

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Parse an icon's markup into a small tree: { name, attrs: [[name, value]], children } elements
 * and strings (text). Comments, the XML declaration and doctypes are dropped. Icon markup is
 * simple, well-formed XML; anything else throws.
 */
export function parseMarkup(text) {
  const root = { name: "#root", attrs: [], children: [] };
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/gi;
  let end = 0;
  for (const m of text.matchAll(token)) {
    if (m.index !== end) throw new Error(`Can't read the markup at “${text.slice(end, end + 20)}”`);
    end = m.index + m[0].length;
    const [, closing, name, attrText, selfClosing, chars] = m;
    const parent = stack.at(-1);
    if (chars !== undefined) {
      if (chars.trim()) parent.children.push(chars.trim());
    } else if (closing) {
      if (parent.name !== name) throw new Error(`</${name}> doesn't close <${parent.name}>`);
      stack.pop();
    } else if (name) {
      const attrs = [...attrText.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1], a[2] ?? a[3]]);
      const el = { name, attrs, children: [] };
      parent.children.push(el);
      if (!selfClosing) stack.push(el);
    }
  }
  if (end !== text.length || stack.length !== 1) throw new Error("The markup isn't complete");
  const svg = root.children.find((c) => typeof c === "object" && c.name === "svg");
  if (!svg) throw new Error("No <svg> element");
  return svg;
}

const attr = (el, name) => el.attrs.find(([n]) => n === name)?.[1];
const escapeAttr = (value) => value.replace(/&(?!(?:#\d+|#x[\da-f]+|\w+);)/gi, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const escapeText = (value) => value.replace(/&(?!(?:#\d+|#x[\da-f]+|\w+);)/gi, "&amp;").replace(/</g, "&lt;");

/** Markup again (XML, or Vue template), with attributes changed by `rename` (null drops one). */
function toMarkup(node, indent, rename = (name, value) => [name, value]) {
  if (typeof node === "string") return `${indent}${escapeText(node)}`;
  const attrs = node.attrs
    .map(([n, v]) => rename(n, v))
    .filter(Boolean)
    .map(([n, v]) => ` ${n}="${escapeAttr(v)}"`)
    .join("");
  if (!node.children.length) return `${indent}<${node.name}${attrs}/>`;
  const children = node.children.map((child) => toMarkup(child, `${indent}  `, rename)).join("\n");
  return `${indent}<${node.name}${attrs}>\n${children}\n${indent}</${node.name}>`;
}

/**
 * Ids inside an icon, renamed with a prefix so icons put together in one file don't clash
 * (the target of a <use href="#dot"> in one icon must not be another icon's "dot").
 */
function prefixIds(svg, prefix) {
  const ids = new Set();
  const collect = (el) => {
    const id = attr(el, "id");
    if (id) ids.add(id);
    el.children.forEach((child) => typeof child === "object" && collect(child));
  };
  collect(svg);
  if (!ids.size) return svg;
  const renameRefs = (value) =>
    value.replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g, (m, q, id) => (ids.has(id) ? `url(#${prefix}${id})` : m));
  const visit = (el) => ({
    ...el,
    attrs: el.attrs.map(([n, v]) => {
      if (n === "id" && ids.has(v)) return [n, prefix + v];
      if ((n === "href" || n === "xlink:href") && v.startsWith("#") && ids.has(v.slice(1))) return [n, `#${prefix}${v.slice(1)}`];
      return [n, renameRefs(v)];
    }),
    children: el.children.map((child) => (typeof child === "object" ? visit(child) : child)),
  });
  return visit(svg);
}

/** Root attributes that only matter on a document of its own (or that a sprite sets per use). */
const STANDALONE = new Set(["xmlns", "xmlns:xlink", "version", "width", "height", "x", "y", "class", "id", "style"]);

/**
 * One SVG with a <symbol> per icon, id = prefix + name, to draw with
 * <svg><use href="sprite.svg#icon-bell"/></svg>. Each symbol keeps the icon's own fill and
 * stroke settings, so it draws as the icon does, in the surrounding text color.
 */
export function spriteSvg(icons, { prefix = "icon-" } = {}) {
  const symbols = icons.map(({ name, svg }) => {
    const root = prefixIds(parseMarkup(svg), `${prefix}${name}-`);
    const symbol = { ...root, name: "symbol", attrs: [["id", prefix + name], ...root.attrs.filter(([n]) => !STANDALONE.has(n))] };
    return toMarkup(symbol, "  ");
  });
  return `<svg xmlns="${SVG_NS}">\n${symbols.join("\n")}\n</svg>\n`;
}

/** "arrow-up" → "ArrowUpIcon"; the suffix keeps names like Map and Filter off JavaScript's own. */
export function componentName(name) {
  const pascal = name
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
  return `${/^\d/.test(pascal) ? "I" : ""}${pascal}Icon`;
}

/** SVG attribute names as React wants them: strokeWidth, xlinkHref, className; data-/aria- stay. */
function reactAttr(name) {
  if (name === "class") return "className";
  if (name.startsWith("data-") || name.startsWith("aria-")) return name;
  return name.replace(/[:-]([a-z])/g, (m, c) => c.toUpperCase());
}

function jsxValue(name, value) {
  if (name !== "style") return `"${value.replace(/"/g, "&quot;")}"`;
  const entries = value
    .split(";")
    .map((d) => d.split(":").map((s) => s.trim()))
    .filter(([k, v]) => k && v)
    .map(([k, v]) => `${JSON.stringify(k.replace(/-([a-z])/g, (m, c) => c.toUpperCase()))}: ${JSON.stringify(v)}`);
  return `{{ ${entries.join(", ")} }}`;
}

function toJsx(node, indent) {
  if (typeof node === "string") return `${indent}${node.replace(/[{}<>]/g, (c) => `{${JSON.stringify(c)}}`)}`;
  const attrs = node.attrs.map(([n, v]) => ` ${reactAttr(n)}=${jsxValue(n, v)}`).join("");
  if (!node.children.length) return `${indent}<${node.name}${attrs} />`;
  return `${indent}<${node.name}${attrs}>\n${node.children.map((c) => toJsx(c, `${indent}  `)).join("\n")}\n${indent}</${node.name}>`;
}

/** The root's attributes, without what a component sets from its props. */
function rootAttrs(svg) {
  return svg.attrs.filter(([n]) => !["width", "height", "class", "id", "style", "xmlns:xlink", "version"].includes(n));
}

/**
 * A React component for one icon: size (width and height, default 24) and strokeWidth (default
 * the icon's own) as props; any other prop goes onto the <svg> (className, color, aria-label…),
 * and so does a ref.
 */
export function reactComponent({ name, svg }) {
  const root = parseMarkup(svg);
  const component = componentName(name);
  const stroke = attr(root, "stroke-width");
  const attrs = rootAttrs(root)
    .filter(([n]) => n !== "stroke-width")
    .map(([n, v]) => `${reactAttr(n)}=${jsxValue(n, v)}`);
  const props = ["width={size}", "height={size}", ...(stroke === undefined ? [] : ["strokeWidth={strokeWidth}"]), ...attrs, "{...props}"];
  const children = root.children.map((c) => toJsx(c, "      ")).join("\n");
  const params = stroke === undefined ? "{ size = 24, ...props }" : `{ size = 24, strokeWidth = ${JSON.stringify(stroke)}, ...props }`;
  return `import { forwardRef } from "react";

const ${component} = forwardRef(function ${component}(${params}, ref) {
  return (
    <svg ref={ref} ${props.join(" ")}>
${children}
    </svg>
  );
});

export default ${component};
`;
}

/** A Vue single-file component for one icon, with the same props as the React one. */
export function vueComponent({ name, svg }) {
  const root = parseMarkup(svg);
  const stroke = attr(root, "stroke-width");
  const attrs = rootAttrs(root)
    .filter(([n]) => n !== "stroke-width")
    .map(([n, v]) => ` ${n}="${escapeAttr(v)}"`)
    .join("");
  const bound = ` :width="size" :height="size"${stroke === undefined ? "" : ` :stroke-width="strokeWidth"`}`;
  const children = root.children.map((c) => toMarkup(c, "    ")).join("\n");
  const strokeProp = stroke === undefined ? "" : `,\n  strokeWidth: { type: [Number, String], default: ${JSON.stringify(stroke)} }`;
  return `<script setup>
// ${name}
defineProps({
  size: { type: [Number, String], default: 24 }${strokeProp},
});
</script>

<template>
  <svg${attrs}${bound}>
${children}
  </svg>
</template>
`;
}

/** index.js for the components: one named export each, as in `import { BellIcon } from "./icons"`. */
export function componentIndex(icons, extension) {
  return `${icons.map(({ name }) => `export { default as ${componentName(name)} } from "./${componentName(name)}.${extension}";`).join("\n")}\n`;
}

/** Types for the React components, so TypeScript projects can use them as they are. */
export function reactTypes(icons) {
  return `import type { ForwardRefExoticComponent, RefAttributes, SVGProps } from "react";

export type IconProps = SVGProps<SVGSVGElement> & { size?: number | string; strokeWidth?: number | string };
export type Icon = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>;

${icons.map(({ name }) => `export declare const ${componentName(name)}: Icon;`).join("\n")}
`;
}

/** Every icon with its tags and markup, for scripts and other tools. */
export function iconsJson(icons) {
  return `${JSON.stringify(icons.map(({ name, tags = [], svg }) => ({ name, tags, svg })), null, 2)}\n`;
}

/** The tags by icon name, as src/tags.json has them (icons without tags left out). */
export function tagsJson(icons) {
  const tags = Object.fromEntries(icons.filter((i) => i.tags?.length).map((i) => [i.name, i.tags]));
  return Object.keys(tags).length ? `${JSON.stringify(tags, null, 2)}\n` : null;
}

/**
 * An icon as a standalone SVG for drawing as a PNG: its size, color (for currentColor) and
 * stroke width set on the root.
 */
export function pngSourceSvg(svg, { size, color, strokeWidth }) {
  const root = parseMarkup(svg);
  const set = new Map([
    ["width", String(size)],
    ["height", String(size)],
    ["color", color],
  ]);
  if (strokeWidth !== undefined && attr(root, "stroke-width") !== undefined) set.set("stroke-width", String(strokeWidth));
  const attrs = [...root.attrs.filter(([n]) => !set.has(n)), ...set];
  if (!attrs.some(([n]) => n === "xmlns")) attrs.unshift(["xmlns", SVG_NS]);
  return toMarkup({ ...root, attrs }, "");
}
