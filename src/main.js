import "./style.css";
import { ICONS } from "./icons.js";
import { createEditor } from "./editor.js";
import { copyText, downloadBlob, flashLabel } from "./files.js";
import { parseSafeSvg } from "./clean-svg.js";
import { createStore } from "./store.js";
import { session } from "./api.js";
import { bindAccount } from "./account.js";
import { checkSvg, summarize } from "./check-svg.js";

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

/** Checker results by markup, so re-rendering the grid only checks icons that changed. */
const checks = new Map();
function checkOf(svg) {
  if (!checks.has(svg)) checks.set(svg, summarize(checkSvg(svg)));
  return checks.get(svg);
}

/** A card's badge: a count of errors in red, or a dot for warnings only. */
function checkBadge(card, { error, warning }) {
  const level = error ? "error" : warning ? "warning" : "";
  card.dataset.level = level;
  if (!level) return;
  const parts = [error && `${error} error${error === 1 ? "" : "s"}`, warning && `${warning} warning${warning === 1 ? "" : "s"}`];
  const badge = document.createElement("span");
  badge.className = "icon-check";
  badge.dataset.level = level;
  badge.textContent = error ? String(error) : "";
  badge.title = `Checker: ${parts.filter(Boolean).join(", ")}. Open the editor to see them.`;
  card.append(badge);
}

/**
 * Cards are built as elements: icons can come from the shared database, so each SVG goes
 * through parseSafeSvg rather than into innerHTML. Names are safe (letters, digits, hyphens).
 */
function renderIcons(list) {
  icons = new Map(list.map((icon) => [icon.name, icon]));
  const cards = list.flatMap(({ name, svg, tags = [] }) => {
    const { svg: icon } = parseSafeSvg(svg);
    if (!icon) return [];
    const card = document.createElement("div");
    card.className = "icon-card";
    card.dataset.name = name;
    card.dataset.search = [name.replaceAll("-", " "), ...tags].join("\n"); // what search looks in
    if (tags.length) card.title = `Tags: ${tags.join(", ")}`;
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
    checkBadge(card, checkOf(svg));
    return [card];
  });
  grid.replaceChildren(...cards);
  applySearch();
}

const search = document.getElementById("icon-search");
const filter = document.getElementById("icon-filter");

/**
 * Show only the cards where every word typed is in the name or a tag ("arrow up" finds
 * arrow-up-right, "bin" finds trash). Hyphens count as spaces, so "arrow-up" works too.
 */
function applySearch() {
  const words = search.value.toLowerCase().split(/[\s-]+/).filter(Boolean);
  const levels = { all: null, work: ["error", "warning"], errors: ["error"] }[filter.value];
  const count = (wanted) => [...grid.children].filter((card) => wanted.includes(card.dataset.level)).length;
  filter.options[1].textContent = `Needs work (${count(["error", "warning"])})`;
  filter.options[2].textContent = `Errors (${count(["error"])})`;
  let shown = 0;
  for (const card of grid.children) {
    const text = card.dataset.search.replaceAll("-", " ");
    const match = words.every((word) => text.includes(word)) && (!levels || levels.includes(card.dataset.level));
    card.hidden = !match;
    if (match) shown++;
  }
  const total = grid.children.length;
  const filtered = words.length || levels;
  document.querySelector(".search-count").textContent = filtered ? `${shown} of ${total}` : `${total} icons`;
  const empty = document.querySelector(".search-empty");
  empty.hidden = !filtered || shown > 0;
  empty.textContent = words.length
    ? `No ${levels ? "such " : ""}icon names or tags contain “${search.value.trim()}”.`
    : `No icons with ${filter.value === "errors" ? "errors" : "errors or warnings"}.`;
}

function bindSearch() {
  search.addEventListener("input", applySearch);
  filter.addEventListener("change", applySearch);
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
      // The tags too, by icon name, as in src/tags.json.
      const tags = Object.fromEntries([...icons.values()].filter((i) => i.tags?.length).map((i) => [i.name, i.tags]));
      if (Object.keys(tags).length) files["tags.json"] = strToU8(`${JSON.stringify(tags, null, 2)}\n`);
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
