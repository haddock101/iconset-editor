import { cleanSvg, parseSvgMarkup } from "./clean-svg.js";
import { fitToGrid } from "./fit-svg.js";
import { copyText, downloadBlob, flashLabel } from "./files.js";
import { createNodeProps } from "./node-props.js";

const PREVIEW_SIZES = [16, 24, 32, 48];
const ICON_ENDPOINT = "/__iconset/icons/";
const NAME = /^[a-z0-9][a-z0-9-]*$/; // same rule as the dev plugin: names are file names

/**
 * Overlay editor: SVG markup on one side, live preview on a 24×24 grid on the other.
 * Save and Duplicate write to src/icons through the dev-server plugin (vite-plugins/save-icons.js),
 * so they only exist under `npm run dev`.
 *
 * `exists(name)` tells whether an icon name is already taken.
 */
export function createEditor(dialog, { exists }) {
  const $ = (selector) => dialog.querySelector(selector);
  const nameEl = $(".editor-name");
  const code = $(".editor-code");
  const canvas = $(".editor-render");
  const props = createNodeProps({
    code: $(".editor-code"),
    render: canvas,
    overlay: $(".editor-handles"),
    panel: $(".node-props"),
  });
  const sizes = $(".editor-sizes");
  const error = $(".editor-error");
  const status = $(".editor-status");
  const saveButton = $('[data-action="save"]');
  const duplicateButton = $('[data-action="duplicate"]');

  const canSave = import.meta.env.DEV;
  saveButton.hidden = !canSave;
  duplicateButton.hidden = !canSave;
  $(".editor-grid").innerHTML = gridSvg();

  let name = "";
  let saved = ""; // markup as it is on disk

  const isDirty = () => code.value !== saved;
  const isValid = () => !error.textContent;

  function render() {
    const result = parseSvg(code.value);
    error.textContent = result.error ?? "";
    if (result.svg) {
      const svg = document.importNode(result.svg, true);
      canvas.replaceChildren(svg);
      sizes.replaceChildren(
        ...PREVIEW_SIZES.map((size) => {
          const figure = document.createElement("figure");
          const small = svg.cloneNode(true);
          small.setAttribute("width", size);
          small.setAttribute("height", size);
          figure.append(small, Object.assign(document.createElement("figcaption"), { textContent: size }));
          return figure;
        }),
      );
    }
    dialog.classList.toggle("has-error", !isValid());
    updateStatus();
    props.update();
  }

  function updateStatus(message) {
    status.textContent =
      message ?? (isDirty() ? "Unsaved changes" : canSave ? "" : "Saving is available under npm run dev");
    for (const button of dialog.querySelectorAll('[data-action="copy"], [data-action="download"]')) {
      button.disabled = !isValid();
    }
    saveButton.disabled = !isValid() || !isDirty();
    duplicateButton.disabled = !isValid();
    $('[data-action="cleanUp"]').disabled = !isValid();
    $('[data-action="revert"]').disabled = !isDirty();
  }

  async function save() {
    if (!canSave || saveButton.disabled) return;
    saveButton.disabled = true;
    try {
      await writeIcon("PUT", name, code.value);
      saved = code.value;
      updateStatus(`Saved to src/icons/${name}.svg`);
    } catch (err) {
      updateStatus(`Save failed: ${err.message}`);
    }
  }

  /** Save what's in the editor as a new icon, then keep editing the new one. */
  async function duplicate() {
    if (!canSave || duplicateButton.disabled) return;
    const note = isDirty() ? `\n\nYour unsaved edits go into the copy; “${name}” itself stays unchanged.` : "";
    const input = prompt(`Name for the copy of “${name}”:${note}`, uniqueName(copyName(name)));
    if (input === null) return;

    const newName = toIconName(input);
    if (!NAME.test(newName)) return updateStatus("Use letters, digits and hyphens for the name.");
    if (exists(newName)) return updateStatus(`An icon named “${newName}” already exists.`);
    try {
      await writeIcon("POST", newName, code.value);
    } catch (err) {
      return updateStatus(`Duplicate failed: ${err.message}`);
    }
    name = newName;
    saved = code.value;
    nameEl.textContent = name;
    updateStatus(`Created src/icons/${name}.svg`);
  }

  /** "bell" → "bell-copy", or "bell-copy-2" etc. if taken. */
  function uniqueName(base) {
    if (!exists(base)) return base;
    let n = 2;
    while (exists(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  }

  function close() {
    if (isDirty() && !confirm(`Discard unsaved changes to “${name}”?`)) return;
    dialog.close();
  }

  const actions = {
    close,
    save,
    duplicate,
    revert() {
      code.value = saved;
      render();
    },
    cleanUp() {
      const result = cleanSvg(code.value);
      if (result.error) return;
      if (result.svg === code.value.trim()) return updateStatus(["Already clean.", ...result.notes].join(" "));
      code.value = result.svg;
      render();
      updateStatus(["Cleaned up; review it, then Save.", ...result.notes].join(" "));
    },
    async copy(button) {
      await copyText(code.value);
      flashLabel(button, "Copied!");
    },
    download() {
      downloadBlob(new Blob([`${code.value.trim()}\n`], { type: "image/svg+xml" }), `${name}.svg`);
    },
  };

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) return close(); // click on the backdrop
    const button = event.target.closest("[data-action]");
    if (button) actions[button.dataset.action](button);
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault(); // Esc: go through the unsaved-changes check
    close();
  });
  dialog.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "s") {
      event.preventDefault();
      save();
    }
  });
  code.addEventListener("input", render);

  // A whole SVG pasted from elsewhere (another icon set, a drawing app) is scaled to fill 24×24.
  code.addEventListener("paste", (event) => {
    const pasted = event.clipboardData?.getData("text/plain") ?? "";
    if (!/<svg[\s>]/i.test(pasted)) return;
    const fitted = fitToGrid(pasted);
    if (!fitted) return;
    event.preventDefault();
    // insertText keeps the paste undoable with ⌘Z; setRangeText where that isn't supported.
    if (!document.execCommand("insertText", false, fitted.svg)) {
      code.setRangeText(fitted.svg, code.selectionStart, code.selectionEnd, "end");
      code.dispatchEvent(new Event("input"));
    }
    updateStatus(`Resized from viewBox “${fitted.from}” to 24×24. Clean up matches it to the set's style.`);
  });

  return {
    open(icon) {
      name = icon.name;
      saved = icon.svg;
      nameEl.textContent = name;
      code.value = saved;
      render();
      dialog.showModal();
      props.update(); // positions handles now that the dialog is laid out
      code.focus();
      code.setSelectionRange(0, 0);
      code.scrollTop = 0;
    },
  };
}

async function writeIcon(method, name, svg) {
  const res = await fetch(ICON_ENDPOINT + encodeURIComponent(name), {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ svg }),
  });
  const { message } = await res.json();
  if (!res.ok) throw new Error(message);
}

/** "bell" and "bell-copy-3" both become "bell-copy", so copies of copies don't pile up suffixes. */
function copyName(name) {
  return `${name.replace(/-copy(-\d+)?$/, "")}-copy`;
}

/** Turn free text into a file-safe icon name: "Copy of Bell" → "copy-of-bell". */
function toIconName(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/\.svg$/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Parse markup into a detached <svg>, stripped of anything executable. */
function parseSvg(text) {
  const parsed = parseSvgMarkup(text);
  if (parsed.error) return parsed;
  const { svg } = parsed;
  for (const el of svg.querySelectorAll("script, foreignObject")) el.remove();
  for (const el of [svg, ...svg.querySelectorAll("*")]) {
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || /^\s*javascript:/i.test(value)) el.removeAttribute(name);
    }
  }
  return { svg };
}

/** 24×24 unit grid plus Feather's 2px keyline, drawn behind the preview. */
function gridSvg() {
  const lines = Array.from({ length: 23 }, (_, i) => `M${i + 1} 0V24M0 ${i + 1}H24`).join("");
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path class="grid-lines" d="${lines}" vector-effect="non-scaling-stroke"/>
      <path class="grid-center" d="M12 0V24M0 12H24" vector-effect="non-scaling-stroke"/>
      <rect class="grid-keyline" x="2" y="2" width="20" height="20" rx="0.5" vector-effect="non-scaling-stroke"/>
    </svg>`;
}
