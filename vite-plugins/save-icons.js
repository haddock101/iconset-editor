import { access, link, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatTagsFile, normalizeTags, tagsProblem } from "../src/tags.js";

const ROUTE = "/__iconset/icons";
const TAGS_ROUTE = "/__iconset/tags";
const NAME = /^[a-z0-9][a-z0-9-]*$/;
const MAX_BYTES = 100_000;

/**
 * Dev-server only: lets the in-page editor write icon files.
 *
 *   PUT  /__iconset/icons/<name>   save an existing icon      body: {"svg": "<svg …>…</svg>"}
 *   POST /__iconset/icons/<name>   create a new icon (409 if the name is taken)
 *   PATCH /__iconset/icons/<name>  rename (its tags too)      body: {"to": "<new name>"}
 *   PUT  /__iconset/tags/<name>    replace its tags in tags.json   body: {"tags": ["…"]}
 *
 * Requires a same-origin JSON request, so other sites open in the browser can't write to it.
 */
export function saveIcons({ dir, tags: tagsFile }) {
  return {
    name: "iconset:save-icons",
    apply: "serve",
    // A deleted or re-created icon file (a rename) would make Vite reload the whole page, closing the
    // editor. The icon list (icons.js) already updates through its own hot update, so skip it.
    hotUpdate({ type, file }) {
      if ((type === "delete" || type === "create") && path.dirname(file) === path.resolve(this.environment.config.root, dir)) return [];
    },
    configureServer(server) {
      const iconsDir = path.resolve(server.config.root, dir);
      const tagsPath = path.resolve(server.config.root, tagsFile);
      let tagsQueue = Promise.resolve(); // one change to tags.json at a time

      /** Change tags.json: edit gets the {name: tags} map and changes it in place. */
      const editTags = (edit) =>
        (tagsQueue = tagsQueue.then(async () => {
          const all = JSON.parse(await readFile(tagsPath, "utf8").catch(() => "{}"));
          edit(all);
          await writeFile(tagsPath, formatTagsFile(all));
        }));

      server.middlewares.use(TAGS_ROUTE, async (req, res) => {
        const reply = (status, message) => {
          res.statusCode = status;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ message }));
        };
        if (req.method !== "PUT") return reply(405, "Use PUT");
        if (!req.headers["content-type"]?.startsWith("application/json")) return reply(415, "Expected JSON");
        const origin = req.headers.origin;
        if (!origin || new URL(origin).host !== req.headers.host) return reply(403, "Cross-origin request refused");
        const name = decodeURIComponent(req.url.slice(1));
        if (!NAME.test(name)) return reply(400, "Invalid icon name");
        if (!(await access(path.join(iconsDir, `${name}.svg`)).then(() => true, () => false))) return reply(404, `No icon named "${name}"`);
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > MAX_BYTES) return reply(413, "Too large");
        }
        let tags;
        try {
          ({ tags } = JSON.parse(body));
        } catch {
          return reply(400, "Invalid JSON");
        }
        if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) return reply(400, "tags must be a list of strings");
        tags = normalizeTags(tags);
        const problem = tagsProblem(tags);
        if (problem) return reply(400, problem);
        await editTags((all) => {
          all[name] = tags;
        });
        reply(200, "Saved");
      });

      server.middlewares.use(ROUTE, async (req, res) => {
        const reply = (status, message) => {
          res.statusCode = status;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ message }));
        };

        const create = req.method === "POST";
        const rename = req.method === "PATCH";
        if (!create && !rename && req.method !== "PUT") return reply(405, "Use PUT, POST or PATCH");
        if (!req.headers["content-type"]?.startsWith("application/json")) return reply(415, "Expected JSON");
        const origin = req.headers.origin;
        if (!origin || new URL(origin).host !== req.headers.host) return reply(403, "Cross-origin request refused");

        const name = decodeURIComponent(req.url.slice(1));
        if (!NAME.test(name)) return reply(400, "Invalid icon name");
        const file = path.join(iconsDir, `${name}.svg`);
        const exists = await access(file).then(() => true, () => false);
        if (create && exists) return reply(409, `An icon named "${name}" already exists`);
        if (!create && !exists) return reply(404, `No icon named "${name}"`);

        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > MAX_BYTES) return reply(413, "Too large");
        }

        let svg, to;
        try {
          ({ svg, to } = JSON.parse(body));
        } catch {
          return reply(400, "Invalid JSON");
        }

        if (rename) {
          if (typeof to !== "string" || !NAME.test(to)) return reply(400, "Invalid new name");
          try {
            // link + unlink instead of rename: link fails if the new name exists, so nothing is overwritten
            await link(file, path.join(iconsDir, `${to}.svg`));
            await unlink(file);
            await editTags((all) => {
              all[to] = all[name] ?? []; // no leftovers from an earlier icon of that name
              delete all[name];
            });
          } catch (err) {
            return reply(err.code === "EEXIST" ? 409 : 500, err.code === "EEXIST" ? `An icon named "${to}" already exists` : err.message);
          }
          return reply(200, "Renamed");
        }
        if (typeof svg !== "string" || !/^\s*<svg[\s>]/.test(svg) || !/<\/svg>\s*$/.test(svg)) {
          return reply(400, "Not an SVG document");
        }

        try {
          // "wx" fails if the file appeared since the check above, so a create never overwrites.
          await writeFile(file, `${svg.trim()}\n`, { flag: create ? "wx" : "w" });
        } catch (err) {
          return reply(err.code === "EEXIST" ? 409 : 500, err.message);
        }
        reply(create ? 201 : 200, create ? "Created" : "Saved");
      });
    },
  };
}
