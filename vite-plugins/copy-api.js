import { cp } from "node:fs/promises";
import { basename, resolve } from "node:path";

/**
 * Build: copy the PHP API (api/) into dist/api, so one rsync deploys site and API together.
 * Local settings (.env) and examples stay behind; the server keeps its own api/.env
 * (protected from rsync --delete by .rsync-exclude).
 */
export function copyApi({ from = "api", to = "api" } = {}) {
  let outDir;
  return {
    name: "iconset-copy-api",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      await cp(from, resolve(outDir, to), {
        recursive: true,
        filter: (path) => !/^\.env/.test(basename(path)) && basename(path) !== ".DS_Store",
      });
    },
  };
}
