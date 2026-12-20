/**
 * Every file in src/icons is an icon; its file name is its name.
 * The raw file contents are exactly what gets copied, downloaded and edited.
 * Their tags (search words) are in src/tags.json, by icon name.
 *
 * Kept in its own module so main.js can hot-swap it in dev when an icon file or the tags change
 * (e.g. after saving from the editor) without reloading the page.
 */
import TAGS from "./tags.json";

const files = import.meta.glob("./icons/*.svg", { query: "?raw", import: "default", eager: true });

// Sorted by name, so "bell" comes before "bell-copy" (file paths would sort "bell-copy.svg" first).
export const ICONS = Object.entries(files)
  .map(([path, svg]) => {
    const name = path.slice(path.lastIndexOf("/") + 1, -".svg".length);
    return { name, svg: svg.trim(), tags: TAGS[name] ?? [] };
  })
  .sort((a, b) => (a.name < b.name ? -1 : 1));
