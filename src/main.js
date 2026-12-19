import "./style.css";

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

/**
 * Every file in src/icons is an icon; its file name is its name.
 * The raw file contents are exactly what gets copied to the clipboard.
 */
const ICONS = Object.entries(
  import.meta.glob("./icons/*.svg", { query: "?raw", import: "default", eager: true }),
).map(([path, svg]) => ({
  name: path.slice(path.lastIndexOf("/") + 1, -".svg".length),
  svg: svg.trim(),
}));

const root = document.documentElement;
const COPY_HINT = "Click to copy SVG";

function renderIcons(container) {
  container.innerHTML = ICONS.map(
    ({ name, svg }) => `
      <button type="button" class="icon-card" data-name="${name}">
        <span class="icon-name">${name}</span>
        ${svg.replace("<svg ", '<svg class="icon" aria-hidden="true" ')}
        <span class="copy-hint" aria-live="polite">${COPY_HINT}</span>
      </button>`,
  ).join("");

  const byName = new Map(ICONS.map((icon) => [icon.name, icon.svg]));

  container.addEventListener("click", async (event) => {
    const card = event.target.closest(".icon-card");
    if (!card) return;
    const hint = card.querySelector(".copy-hint");
    try {
      await copyText(byName.get(card.dataset.name));
      hint.textContent = "Copied!";
    } catch {
      hint.textContent = "Copy failed";
    }
    card.classList.add("is-flashing");
    setTimeout(() => {
      hint.textContent = COPY_HINT;
      card.classList.remove("is-flashing");
    }, 1200);
  });
}

/**
 * Clipboard API needs a secure context (https/localhost) and a focused page; fall back to the
 * legacy method otherwise, e.g. when testing on a phone over plain http on the LAN.
 */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    legacyCopy(text);
  }
}

function legacyCopy(text) {
  const textarea = Object.assign(document.createElement("textarea"), { value: text });
  textarea.style.cssText = "position:fixed;opacity:0";
  document.body.append(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.remove();
  if (!ok) throw new Error("copy failed");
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
        ICONS.map(({ name, svg }) => [`${name}.svg`, strToU8(`${svg}\n`)]),
      );
      const zip = zipSync({ "iconset-editor": files }, { level: 9 });
      const url = URL.createObjectURL(new Blob([zip], { type: "application/zip" }));
      Object.assign(document.createElement("a"), { href: url, download: "iconset-editor.zip" }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      button.disabled = false;
    }
  });
}

function bindDarkMode(checkbox) {
  checkbox.addEventListener("change", () => root.classList.toggle("dark", checkbox.checked));
}

renderIcons(document.getElementById("iconset"));
renderSwatches(document.querySelector(".swatches"));
bindSlider("stroke-width", "--icon-stroke");
bindSlider("icon-size", "--icon-size");
bindDarkMode(document.getElementById("dark-mode"));
bindDownloadAll(document.getElementById("download-all"));
