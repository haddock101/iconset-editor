/**
 * Every file in src/icons is an icon; its file name is its name.
 * The raw file contents are exactly what gets copied, downloaded and edited.
 *
 * Kept in its own module so main.js can hot-swap it in dev when an icon file changes
 * (e.g. after saving from the editor) without reloading the page.
 */
const files = import.meta.glob("./icons/*.svg", { query: "?raw", import: "default", eager: true });

// Sorted by name, so "bell" comes before "bell-copy" (file paths would sort "bell-copy.svg" first).
export const ICONS = Object.entries(files)
  .map(([path, svg]) => ({
    name: path.slice(path.lastIndexOf("/") + 1, -".svg".length),
    svg: svg.trim(),
  }))
  .sort((a, b) => (a.name < b.name ? -1 : 1));
