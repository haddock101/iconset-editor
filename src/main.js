import "./style.css";
import { ICONS } from "./icons.js";
import { createEditor } from "./editor.js";
import { copyText, downloadBlob, flashLabel } from "./files.js";
import { parseSafeSvg } from "./clean-svg.js";
import { createStore } from "./store.js";
import { session } from "./api.js";
import { bindAccount } from "./account.js";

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
const store = createStore(ICONS);
const editor = createEditor(document.getElementById("editor"), { store });

/** Icons on screen by name. */
let icons = new Map();

/**
 * Cards are built as elements: icons can come from the shared database, so each SVG goes
 * through parseSafeSvg rather than into innerHTML. Names are safe (letters, digits, hyphens).
 */
function renderIcons(list) {
  icons = new Map(list.map((icon) => [icon.name, icon]));
  const cards = list.flatMap(({ name, svg }) => {
    const { svg: icon } = parseSafeSvg(svg);
    if (!icon) return [];
    const card = document.createElement("div");
    card.className = "icon-card";
    card.dataset.name = name;
    card.innerHTML = `
      <span class="icon-name">${name}</span>
      <div class="card-actions">
        <button type="button" data-action="copy" aria-label="Copy ${name} SVG">Copy SVG</button>
        <button type="button" data-action="edit" aria-label="Edit ${name}">Edit</button>
      </div>`;
    const element = document.importNode(icon, true);
    element.classList.add("icon");
    element.setAttribute("aria-hidden", "true");
    card.querySelector(".card-actions").before(element);
    return [card];
  });
  grid.replaceChildren(...cards);
  applySearch();
}

const search = document.getElementById("icon-search");

/**
 * Show only the cards whose name contains every word typed ("arrow up" finds arrow-up-right).
 * Hyphens count as spaces, so "arrow-up" works too.
 */
function applySearch() {
  const words = search.value.toLowerCase().split(/[\s-]+/).filter(Boolean);
  let shown = 0;
  for (const card of grid.children) {
    const match = words.every((word) => card.dataset.name.includes(word));
    card.hidden = !match;
    if (match) shown++;
  }
  const total = grid.children.length;
  document.querySelector(".search-count").textContent = words.length ? `${shown} of ${total}` : `${total} icons`;
  const empty = document.querySelector(".search-empty");
  empty.hidden = !words.length || shown > 0;
  empty.textContent = `No icon names contain “${search.value.trim()}”.`;
}

function bindSearch() {
  search.addEventListener("input", applySearch);
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && search.value) {
      event.preventDefault();
      search.value = "";
      applySearch();
    }
  });
  // "/" jumps to the search box from anywhere on the page, except while typing or editing.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    search.focus();
    search.select();
  });
}

/** Grid, import banner and New icon button follow the store and who is signed in. */
function refresh() {
  renderIcons(store.list());
  const can = store.can();
  document.getElementById("new-icon").hidden = !can.edit;
  const missing = can.edit ? store.missing().length : 0;
  document.querySelector(".import-banner").hidden = missing === 0;
  document.querySelector(".import-text").textContent =
    `${missing} built-in icon${missing === 1 ? " is" : "s are"} not in the icon database yet. ` +
    "Import them to give them a history (and to make them editable by others).";
  editor.applyPermissions();
}

function bindImport(button) {
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await store.importMissing();
    } catch (err) {
      flashLabel(button, `Import failed: ${err.message}`, 4000);
    } finally {
      button.disabled = false;
    }
  });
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

store.onChange(refresh);
session.onChange(refresh);
refresh();
bindGrid();
bindSearch();
renderSwatches(document.querySelector(".swatches"));
bindSlider("stroke-width", "--icon-stroke");
bindSlider("icon-size", "--icon-size");
bindDarkMode(document.getElementById("dark-mode"));
bindDownloadAll(document.getElementById("download-all"));
bindImport(document.getElementById("import-missing"));
document.getElementById("new-icon").addEventListener("click", () => editor.create());

if (store.mode === "api") {
  bindAccount({ bar: document.querySelector(".account"), dialog: document.getElementById("account") });
  session.restore();
  store.load();
}

// Dev: when icon files change (saved from the editor, or edited on disk), re-render the grid
// in place instead of reloading the page, so the editor and control settings stay put.
if (import.meta.hot) {
  import.meta.hot.accept("./icons.js", (module) => module && store.setBundled(module.ICONS));
}
