import { access, writeFile } from "node:fs/promises";
import path from "node:path";

const ROUTE = "/__iconset/icons";
const NAME = /^[a-z0-9][a-z0-9-]*$/;
const MAX_BYTES = 100_000;

/**
 * Dev-server only: lets the in-page editor write icon files.
 *
 *   PUT  /__iconset/icons/<name>   save an existing icon      body: {"svg": "<svg …>…</svg>"}
 *   POST /__iconset/icons/<name>   create a new icon (409 if the name is taken)
 *
 * Requires a same-origin JSON request, so other sites open in the browser can't write to it.
 */
export function saveIcons({ dir }) {
  return {
    name: "iconset:save-icons",
    apply: "serve",
    configureServer(server) {
      const iconsDir = path.resolve(server.config.root, dir);

      server.middlewares.use(ROUTE, async (req, res) => {
        const reply = (status, message) => {
          res.statusCode = status;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ message }));
        };

        const create = req.method === "POST";
        if (!create && req.method !== "PUT") return reply(405, "Use PUT or POST");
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

        let svg;
        try {
          ({ svg } = JSON.parse(body));
        } catch {
          return reply(400, "Invalid JSON");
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
