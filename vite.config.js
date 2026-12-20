import { defineConfig } from "vite";
import { saveIcons } from "./vite-plugins/save-icons.js";
import { copyApi } from "./vite-plugins/copy-api.js";

export default defineConfig({
  // Relative asset paths so the built site works from any sub-path (e.g. GitHub Pages).
  base: "./",
  plugins: [saveIcons({ dir: "src/icons", tags: "src/tags.json" }), copyApi()],
});
