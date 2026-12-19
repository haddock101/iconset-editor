import "./style.css";
import { ICONS } from "./icons.js";
import { createEditor } from "./editor.js";
import { copyText, downloadBlob, flashLabel } from "./files.js";

/** Swatches for the stroke color picker. */
const PALETTE = [
  "#000000",
  "#ffffff",
  "#9be564",
  "#d6d1cd",
  "#f028a6",
  "#f4e04d",
  "#f85a3e",
  "#d0e05c",
  "#071945",
  "#389ac3",
];

const root = document.documentElement;
const grid = document.getElementById("iconset");
const editor = createEditor(document.getElementById("editor"), { exists: (name) => icons.has(name) });

/** Current icons by name; replaced when icon files change in dev (see HMR below). */
let icons = new Map();

function renderIcons(list) {
  icons = new Map(list.map((icon) => [icon.name, icon]));
  grid.innerHTML = list
    .map(
      ({ name, svg }) => `
      <div class="icon-card" data-name="${name}">
        <span class="icon-name">${name}</span>
        ${svg.replace("<svg ", '<svg class="icon" aria-hidden="true" ')}
        <div class="card-actions">
          <button type="button" data-action="copy" aria-label="Copy ${name} SVG">Copy SVG</button>
          <button type="button" data-action="edit" aria-label="Edit ${name}">Edit</button>
        </div>
      </div>`,
    )
    .join("");
}

/** Clicking a card copies it, as before; the hover bar offers Copy and Edit explicitly. */
function bindGrid() {
  grid.addEventListener("click", async (event) => {
    const card = event.target.closest(".icon-card");
    if (!card) return;
    const icon = icons.get(card.dataset.name);
    if (event.target.closest('[data-action="edit"]')) return editor.open(icon);

    const copyButton = card.querySelector('[data-action="copy"]');
    try {
      await copyText(icon.svg);
      flashLabel(copyButton, "Copied!");
    } catch {
      flashLabel(copyButton, "Copy failed");
    }
  });
}

/** Bind a range input to a CSS custom property (in px) and its <output>. */
function bindSlider(id, cssVar) {
  const input = document.getElementById(id);
  const output = document.getElementById(`${id}-value`);
  const update = () => {
    root.style.setProperty(cssVar, `${input.value}px`);
    output.textContent = `${input.value} px`;
  };
  input.addEventListener("input", update);
  update();
}

function renderSwatches(container) {
  container.innerHTML = PALETTE.map(
    (color) =>
      `<button type="button" class="swatch" style="--swatch: ${color}" data-color="${color}" aria-label="${color}"></button>`,
  ).join("");

  container.addEventListener("click", (event) => {
    const swatch = event.target.closest(".swatch");
    if (!swatch) return;
    root.style.setProperty("--icon-color", swatch.dataset.color);
    container.querySelector("[aria-pressed]")?.removeAttribute("aria-pressed");
    swatch.setAttribute("aria-pressed", "true");
  });
}

/** Zip every icon file, as-is, into one download. The zip library is only loaded on first use. */
function bindDownloadAll(button) {
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const { zipSync, strToU8 } = await import("fflate");
      const files = Object.fromEntries(
        [...icons.values()].map(({ name, svg }) => [`${name}.svg`, strToU8(`${svg}\n`)]),
      );
      const zip = zipSync({ "iconset-editor": files }, { level: 9 });
      downloadBlob(new Blob([zip], { type: "application/zip" }), "iconset-editor.zip");
    } finally {
      button.disabled = false;
    }
  });
}

function bindDarkMode(checkbox) {
  checkbox.addEventListener("change", () => root.classList.toggle("dark", checkbox.checked));
}

renderIcons(ICONS);
bindGrid();
renderSwatches(document.querySelector(".swatches"));
bindSlider("stroke-width", "--icon-stroke");
bindSlider("icon-size", "--icon-size");
bindDarkMode(document.getElementById("dark-mode"));
bindDownloadAll(document.getElementById("download-all"));

// Dev: when icon files change (saved from the editor, or edited on disk), re-render the grid
// in place instead of reloading the page, so the editor and control settings stay put.
if (import.meta.hot) {
  import.meta.hot.accept("./icons.js", (module) => module && renderIcons(module.ICONS));
}
