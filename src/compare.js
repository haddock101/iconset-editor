// Compare in the preview: another icon, the saved version or an older revision, drawn faintly
// behind the icon being edited, to line icons up with each other or see what an edit changed.

import { parseSafeSvg } from "./clean-svg.js";
import { plainInput } from "./ask.js";

/**
 * layer: the element behind the preview that holds the compared drawing; root: the compare
 * controls. getSaved() is the markup as last saved. Sources: { kind: "saved" }, { kind: "icon",
 * name }, { kind: "revision", id, svg }, or null for off.
 */
export function createCompare({ layer, root, store, getSaved }) {
  const toggle = root.querySelector(".compare-toggle");
  const menu = root.querySelector(".compare-menu");
  const input = root.querySelector(".compare-name");
  const names = root.querySelector("datalist");
  plainInput(input);
  let source = null;
  let shown = null; // markup in the layer now

  const svgOf = (s) => (s?.kind === "saved" ? getSaved() : s?.kind === "icon" ? store.get(s.name)?.svg : s?.svg) ?? null;
  const labelOf = (s) => (s.kind === "saved" ? "saved" : s.kind === "icon" ? s.name : `#${s.id}`);

  /** Draw the source (again, if it changed: the saved version does on Save). */
  function refresh() {
    const svg = svgOf(source);
    toggle.textContent = source && svg ? `vs ${labelOf(source)}` : "Compare";
    toggle.classList.toggle("is-on", !!(source && svg));
    root.classList.toggle("is-comparing", !!(source && svg));
    if (svg === shown) return;
    shown = svg;
    const parsed = svg && parseSafeSvg(svg).svg;
    layer.replaceChildren(...(parsed ? [document.importNode(parsed, true)] : []));
  }

  function set(next) {
    source = next;
    refresh();
  }

  function open(show) {
    menu.hidden = !show;
    toggle.setAttribute("aria-expanded", String(show));
    if (!show) return;
    names.replaceChildren(...store.list().map(({ name }) => Object.assign(document.createElement("option"), { value: name })));
    input.value = source?.kind === "icon" ? source.name : "";
    input.focus();
  }

  toggle.addEventListener("click", () => open(menu.hidden));
  root.querySelector(".compare-saved").addEventListener("click", () => {
    set({ kind: "saved" });
    open(false);
  });
  root.querySelector(".compare-off").addEventListener("click", () => {
    set(null);
    open(false);
  });
  // An icon name: as soon as it matches one (picked from the list or typed out).
  input.addEventListener("input", () => {
    const name = input.value.trim();
    if (store.has(name)) set({ kind: "icon", name });
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      if (store.has(input.value.trim())) open(false);
    }
    if (event.key === "Escape") {
      event.preventDefault(); // close the menu, not the editor
      event.stopPropagation();
      open(false);
      toggle.focus();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !root.contains(event.target)) open(false);
  });

  return {
    set,
    refresh,
    /** Off and closed: another icon was opened. */
    reset() {
      open(false);
      set(null);
    },
  };
}
