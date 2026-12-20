import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { transformWithOxc } from "vite";
import { componentIndex, componentName, iconsJson, parseMarkup, pngSourceSvg, reactComponent, reactTypes, spriteSvg, tagsJson, vueComponent } from "../../src/export.js";

const ICON_DIR = new URL("../../src/icons/", import.meta.url);
const TAGS = JSON.parse(readFileSync(new URL("../../src/tags.json", import.meta.url), "utf8"));
const icons = readdirSync(ICON_DIR)
  .filter((f) => f.endsWith(".svg"))
  .sort()
  .map((f) => ({ name: f.slice(0, -4), svg: readFileSync(new URL(f, ICON_DIR), "utf8").trim(), tags: TAGS[f.slice(0, -4)] ?? [] }));

const OPEN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">`;
const withUse = {
  name: "dots",
  svg: `${OPEN}<defs><circle id="dot" cx="0" cy="0" r="1"/><clipPath id="c"><rect width="12" height="24"/></clipPath></defs><use href="#dot" x="6" y="12"/><path clip-path="url(#c)" d="M2,2H22"/></svg>`,
};

/** An element tree without text-only differences: [name, {attrs}, children]. */
const shape = (node) => (typeof node === "string" ? node : [node.name, Object.fromEntries(node.attrs), node.children.map(shape)]);

/** Run a generated React component with a stand-in React that records the elements. */
async function renderReact(source, props = {}) {
  const { code } = await transformWithOxc(source, "Icon.jsx", { jsx: { runtime: "classic", pragma: "h" } });
  const h = (name, attrs, ...children) => ({ name, attrs: { ...attrs }, children: children.flat() });
  const forwardRef = (render) => (p) => render(p, null);
  const module = code.replace(/^import .*$/m, "").replace("export default", "return");
  return new Function("h", "forwardRef", module)(h, forwardRef)(props);
}

/** React attribute names back to SVG ones, to compare a rendered component with the icon. */
const svgName = (n) => ({ className: "class", xlinkHref: "xlink:href" })[n] ?? n.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const fromReact = (node) =>
  typeof node === "string"
    ? node
    : [node.name, Object.fromEntries(Object.entries(node.attrs).filter(([n]) => n !== "ref").map(([n, v]) => [n === "viewBox" ? n : svgName(n), String(v)])), node.children.map(fromReact)];

describe("parseMarkup", () => {
  it("reads every icon in the set", () => {
    for (const { name, svg } of icons) assert.equal(parseMarkup(svg).name, "svg", name);
  });

  it("refuses broken markup", () => {
    assert.throws(() => parseMarkup("<svg><path></svg>"));
    assert.throws(() => parseMarkup("<svg><path/>"));
    assert.throws(() => parseMarkup("<path/>"));
  });
});

describe("sprite", () => {
  it("has a symbol per icon with the icon's drawing and settings, ids prefixed", () => {
    const sprite = spriteSvg([icons.find((i) => i.name === "bell"), withUse], { prefix: "i-" });
    const root = parseMarkup(sprite);
    assert.deepEqual(root.children.map((s) => s.attrs.find(([n]) => n === "id")[1]), ["i-bell", "i-dots"]);
    const bell = shape(root.children[0]);
    assert.equal(bell[0], "symbol");
    assert.deepEqual(bell[1], { id: "i-bell", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1", "stroke-linecap": "round", "stroke-linejoin": "round" });
    assert.deepEqual(bell[2], shape(parseMarkup(icons.find((i) => i.name === "bell").svg)).at(2), "the same drawing");
    assert.match(sprite, /<circle id="i-dots-dot"/);
    assert.match(sprite, /<use href="#i-dots-dot"/);
    assert.match(sprite, /clip-path="url\(#i-dots-c\)"/);
  });

  it("takes the whole set", () => {
    assert.equal(parseMarkup(spriteSvg(icons)).children.length, icons.length);
  });
});

describe("React components", () => {
  it("names components so they can't clash with JavaScript's own", () => {
    assert.equal(componentName("arrow-up"), "ArrowUpIcon");
    assert.equal(componentName("map"), "MapIcon");
    assert.equal(componentName("3d-box"), "I3dBoxIcon");
    assert.equal(new Set(icons.map((i) => componentName(i.name))).size, icons.length, "one name per icon");
  });

  it("draws exactly the icon, for every icon in the set", async () => {
    for (const icon of icons) {
      const original = shape(parseMarkup(icon.svg));
      const rendered = fromReact(await renderReact(reactComponent(icon)));
      assert.deepEqual(rendered, [original[0], { ...original[1], width: "24", height: "24" }, original[2]], icon.name);
    }
  });

  it("takes size, strokeWidth and other props", async () => {
    const svg = await renderReact(reactComponent(withUse), { size: 48, strokeWidth: 2, className: "x", "aria-label": "Dots" });
    assert.deepEqual([svg.attrs.width, svg.attrs.height, svg.attrs.strokeWidth, svg.attrs.className, svg.attrs["aria-label"]], [48, 48, 2, "x", "Dots"]);
    assert.equal(svg.children[2].attrs.clipPath, "url(#c)", "attributes in React's spelling");
  });

  it("comes with an index and TypeScript types", () => {
    const some = icons.slice(0, 2);
    assert.equal(componentIndex(some, "jsx"), `export { default as AccurateIcon } from "./AccurateIcon.jsx";\nexport { default as ActivityIcon } from "./ActivityIcon.jsx";\n`);
    assert.match(reactTypes(some), /export declare const AccurateIcon: Icon;\nexport declare const ActivityIcon: Icon;/);
  });
});

describe("Vue components", () => {
  it("binds size and strokeWidth and keeps the drawing as it is", () => {
    const vue = vueComponent(icons.find((i) => i.name === "bell"));
    assert.match(vue, /<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" :width="size" :height="size" :stroke-width="strokeWidth">/);
    assert.match(vue, /strokeWidth: \{ type: \[Number, String\], default: "1" \}/);
    const template = vue.slice(vue.indexOf("<template>") + 10, vue.lastIndexOf("</template>"));
    assert.deepEqual(shape(parseMarkup(template)).at(2), shape(parseMarkup(icons.find((i) => i.name === "bell").svg)).at(2));
  });
});

describe("JSON and PNG sources", () => {
  it("lists names, tags and markup; tags by name", () => {
    const [first] = JSON.parse(iconsJson(icons));
    assert.deepEqual(Object.keys(first), ["name", "tags", "svg"]);
    assert.deepEqual(JSON.parse(tagsJson(icons)), TAGS);
    assert.equal(tagsJson([{ name: "a", svg: "", tags: [] }]), null);
  });

  it("sets size, color and stroke width for drawing a PNG", () => {
    const root = shape(parseMarkup(pngSourceSvg(icons.find((i) => i.name === "bell").svg, { size: 48, color: "#ff0000", strokeWidth: 1.5 })));
    assert.deepEqual([root[1].width, root[1].height, root[1].color, root[1]["stroke-width"], root[1].stroke], ["48", "48", "#ff0000", "1.5", "currentColor"]);
  });
});
