import { downloadBlob } from "./files.js";
import { componentIndex, componentName, iconsJson, pngSourceSvg, reactComponent, reactTypes, spriteSvg, tagsJson, vueComponent } from "./export.js";

const PNG_SIZES = [16, 20, 24, 32, 48, 64, 128, 256, 512];
const SETTINGS_KEY = "iconset-editor.export";
const BASE = "iconset-editor";

/**
 * The Export dialog: a format, its options, and all icons or the ones search shows. Choices are
 * remembered for next time. getIcons() gives { all, shown } lists of {name, svg, tags}.
 */
export function bindExport({ button, dialog, getIcons, getStyle }) {
  const form = dialog.querySelector("form");
  const message = dialog.querySelector(".export-message");
  const submit = form.querySelector('[type="submit"]');
  const sizes = dialog.querySelector(".export-sizes");
  sizes.insertAdjacentHTML(
    "beforeend",
    PNG_SIZES.map((size) => `<label><input type="checkbox" name="size" value="${size}" /> ${size}</label>`).join(""),
  );

  restore();
  const update = () => {
    const format = form.elements.format.value;
    for (const options of dialog.querySelectorAll(".export-options")) options.hidden = !options.dataset.for.split(" ").includes(format);
    dialog.querySelector(".export-prefix").textContent = form.elements.prefix.value;
    dialog.querySelector(".export-framework").textContent = format;
    message.textContent = "";
  };
  form.addEventListener("input", update);
  form.addEventListener("change", update);

  button.addEventListener("click", () => {
    const { all, shown } = getIcons();
    dialog.querySelector(".export-all").textContent = `All icons (${all.length})`;
    dialog.querySelector(".export-shown").textContent = `The icons search shows (${shown.length})`;
    const filtered = shown.length < all.length;
    const shownOption = form.querySelector('[name="scope"][value="shown"]');
    shownOption.disabled = !filtered;
    form.elements.scope.value = filtered ? "shown" : "all";
    // PNGs start out in the page's color and stroke width, unless picked here before.
    const style = getStyle();
    if (!localStorage.getItem(SETTINGS_KEY)) {
      form.elements.color.value = style.color;
      form.elements.strokeWidth.value = style.strokeWidth;
    }
    update();
    dialog.showModal();
  });

  dialog.querySelector('[data-action="cancel"]').addEventListener("click", () => dialog.close());

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const { all, shown } = getIcons();
    const icons = form.elements.scope.value === "shown" ? shown : all;
    const settings = read();
    if (settings.format === "png" && !settings.sizes.length) return (message.textContent = "Pick at least one size.");
    if (settings.format === "png" && !(settings.strokeWidth > 0)) return (message.textContent = "The stroke width must be a number above 0.");
    if (!icons.length) return (message.textContent = "No icons to export.");
    submit.disabled = true;
    message.textContent = "";
    try {
      const { blob, filename } = await build(settings, icons);
      downloadBlob(blob, filename);
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      dialog.close();
    } catch (err) {
      message.textContent = `Export failed: ${err.message}`;
    } finally {
      submit.disabled = false;
    }
  });

  function read() {
    return {
      format: form.elements.format.value,
      prefix: form.elements.prefix.value.trim(),
      sizes: [...form.querySelectorAll('[name="size"]:checked')].map((box) => Number(box.value)),
      color: form.elements.color.value,
      strokeWidth: Number(form.elements.strokeWidth.value),
    };
  }

  function restore() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {};
    } catch {
      // ignore a broken setting
    }
    if (saved.format) form.elements.format.value = saved.format;
    if (typeof saved.prefix === "string") form.elements.prefix.value = saved.prefix;
    const picked = new Set(saved.sizes ?? [24, 48]);
    for (const box of form.querySelectorAll('[name="size"]')) box.checked = picked.has(Number(box.value));
    if (saved.color) form.elements.color.value = saved.color;
    if (saved.strokeWidth) form.elements.strokeWidth.value = saved.strokeWidth;
  }
}

/** The file to download for these settings and icons. */
async function build({ format, prefix, sizes, color, strokeWidth }, icons) {
  const text = (content, type, filename) => ({ blob: new Blob([content], { type }), filename });
  if (format === "sprite") return text(spriteSvg(icons, { prefix }), "image/svg+xml", `${BASE}-sprite.svg`);
  if (format === "json") return text(iconsJson(icons), "application/json", `${BASE}.json`);

  const files = {};
  const folder = format === "svg" ? BASE : `${BASE}-${format}`;
  if (format === "svg") for (const { name, svg } of icons) files[`${name}.svg`] = `${svg}\n`;
  if (format === "react") {
    for (const icon of icons) files[`${componentName(icon.name)}.jsx`] = reactComponent(icon);
    files["index.js"] = componentIndex(icons, "jsx");
    files["index.d.ts"] = reactTypes(icons);
  }
  if (format === "vue") {
    for (const icon of icons) files[`${componentName(icon.name)}.vue`] = vueComponent(icon);
    files["index.js"] = componentIndex(icons, "vue");
  }
  if (format === "png") {
    for (const size of sizes) {
      for (const { name, svg } of icons) files[`${size}/${name}.png`] = await drawPng(pngSourceSvg(svg, { size, color, strokeWidth }), size);
    }
  }
  const tags = tagsJson(icons);
  if (tags) files["tags.json"] = tags;

  const { zipSync, strToU8 } = await import("fflate");
  const entries = Object.fromEntries(Object.entries(files).map(([path, data]) => [`${folder}/${path}`, typeof data === "string" ? strToU8(data) : data]));
  // PNGs are compressed already: storing them saves time and costs nothing.
  const zip = zipSync(entries, { level: format === "png" ? 0 : 9 });
  return { blob: new Blob([zip], { type: "application/zip" }), filename: `${folder}.zip` };
}

/** Draw standalone SVG markup as a PNG of size × size pixels. */
async function drawPng(svgText, size) {
  const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
  try {
    const image = new Image(size, size);
    image.src = url;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: size, height: size });
    canvas.getContext("2d").drawImage(image, 0, 0, size, size);
    const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("couldn't draw a PNG"))), "image/png"));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}
