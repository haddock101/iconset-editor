import { apiEnabled, ApiError, request, session } from "./api.js";

const FILE_ENDPOINT = "/__iconset/icons/";
const TAGS_ENDPOINT = "/__iconset/tags/";
export const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * The icons, and where edits go.
 *
 * - "api": the database behind api/ is the source of truth. Icons that only exist in the
 *   bundled set (src/icons, not imported yet) are still shown; saving one imports it first,
 *   so its history starts with the built-in version. Editing needs an editor account.
 * - "files": `npm run dev` without VITE_API_URL. Saves write src/icons through the dev-server
 *   plugin; no accounts, delete or history (rename renames the file).
 *
 * Icons are {name, svg, revision, tags}; revision is null for icons the database doesn't have.
 * Tags come from the database when it has them for the icon, otherwise from src/tags.json.
 */
export function createStore(bundled) {
  const mode = apiEnabled ? "api" : "files";
  const listeners = new Set();
  let builtIn = bundled;
  let stored = new Map(); // from the database
  let deleted = new Set(); // names deleted in the database; hides their bundled version
  let loaded = mode === "files";
  let offline = false;

  const changed = () => listeners.forEach((listener) => listener());

  const store = {
    mode,

    onChange(listener) {
      listeners.add(listener);
    },

    /** Every icon to show, sorted by name. */
    list() {
      const all = new Map(builtIn.filter((icon) => !deleted.has(icon.name)).map((icon) => [icon.name, { ...icon, revision: null }]));
      for (const icon of stored.values()) {
        const bundledTags = builtIn.find((b) => b.name === icon.name)?.tags;
        all.set(icon.name, { ...icon, tags: icon.tags ?? bundledTags ?? [] });
      }
      return [...all.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
    },

    get(name) {
      return store.list().find((icon) => icon.name === name);
    },

    has(name) {
      return Boolean(store.get(name));
    },

    wasDeleted(name) {
      return deleted.has(name);
    },

    /** Bundled icons the database has never had. */
    missing() {
      if (mode !== "api" || !loaded) return [];
      return builtIn.filter((icon) => !stored.has(icon.name) && !deleted.has(icon.name));
    },

    /** What the current visitor can do, and if nothing, why. */
    can() {
      if (mode === "files") return { edit: true, delete: false, history: false };
      const edit = loaded && Boolean(session.user?.editor);
      const reason = offline
        ? "The icon database can't be reached, so changes can't be saved"
        : !session.user
          ? "Sign in to save changes"
          : !session.user.editor
            ? "This account may not edit icons"
            : "";
      return { edit, delete: edit, history: edit, reason };
    },

    async load() {
      if (mode !== "api") return;
      try {
        const data = await request("GET", "/icons");
        stored = new Map(data.icons.filter((icon) => NAME.test(icon.name)).map((icon) => [icon.name, icon]));
        deleted = new Set(data.deleted);
        loaded = true;
        offline = false;
      } catch (err) {
        offline = true;
        console.warn("Showing the built-in icons:", err.message);
      }
      changed();
    },

    /** Dev, files mode: src/icons changed on disk (HMR). */
    setBundled(list) {
      builtIn = list;
      changed();
    },

    /**
     * Save new markup for an existing icon. `base` is the revision the edit started from;
     * if someone saved since, this throws an ApiError with status 409 and data.current.
     */
    async save(name, svg, base = store.get(name)?.revision) {
      if (mode === "files") {
        await writeFile("PUT", name, { svg });
        return remember({ ...store.get(name), svg });
      }
      if (base == null) base = await importOne(name);
      return remember(await request("PUT", `/icons/${name}`, { svg, base_revision: base }));
    },

    async create(name, svg, tags = []) {
      if (mode === "files") {
        await writeFile("POST", name, { svg });
        remember({ name, svg, revision: null, tags: [] });
        return tags.length ? store.setTags(name, tags) : store.get(name);
      }
      return remember(await request("POST", "/icons", { name, svg, tags }));
    },

    /** Replace an icon's tags (not a new revision: the drawing's history doesn't change). */
    async setTags(name, tags) {
      if (mode === "files") {
        await writeFile("PUT", name, { tags }, TAGS_ENDPOINT);
        return remember({ ...store.get(name), tags });
      }
      if (store.get(name)?.revision == null) await importOne(name);
      return remember(await request("PUT", `/icons/${name}/tags`, { tags }));
    },

    /** Rename, taking the whole history along; the old name is left as deleted. */
    async rename(name, to) {
      if (mode === "files") {
        await writeFile("PATCH", name, { to });
        const icon = { ...store.get(name), name: to };
        builtIn = builtIn.filter((b) => b.name !== name); // HMR brings the renamed file soon after
        return remember(icon);
      }
      const { revision, tags } = store.get(name);
      if (revision == null) await importOne(name);
      const icon = await request("POST", `/icons/${name}/rename`, { to });
      stored.delete(name);
      deleted.add(name);
      remember(icon);
      // Tags from src/tags.json are filed under the old name: give the new one them for real.
      return icon.tags === null && tags.length ? store.setTags(to, tags) : store.get(to);
    },

    async remove(name) {
      let base = store.get(name)?.revision;
      if (base == null) base = await importOne(name);
      await request("DELETE", `/icons/${name}`, { base_revision: base });
      stored.delete(name);
      deleted.add(name);
      changed();
    },

    /** Newest first: [{id, svg, deleted, note, created_at, author}]. */
    async revisions(name) {
      return (await request("GET", `/icons/${name}/revisions`)).revisions;
    },

    /** Copy the bundled icons the database doesn't have into it. */
    async importMissing() {
      const icons = store.missing().map(({ name, svg }) => ({ name, svg }));
      const result = await request("POST", "/icons/import", { icons });
      await store.load();
      return result;
    },
  };

  function remember(icon) {
    if (mode === "api") {
      stored.set(icon.name, icon);
      deleted.delete(icon.name);
    } else if (!builtIn.some((b) => b.name === icon.name)) {
      builtIn = [...builtIn, icon]; // HMR replaces this with the file soon after
    } else {
      builtIn = builtIn.map((b) => (b.name === icon.name ? icon : b));
    }
    changed();
    return icon;
  }

  /** Put one bundled icon into the database as it ships, so its history starts there. */
  async function importOne(name) {
    const icon = builtIn.find((b) => b.name === name);
    const result = await request("POST", "/icons/import", { icons: [{ name, svg: icon.svg }] });
    const revision = result.revisions[name];
    if (revision) return revision;
    await store.load(); // someone else added or deleted it meanwhile
    throw new ApiError(`“${name}” was changed by someone else; it has been reloaded`, 409);
  }

  return store;
}

async function writeFile(method, name, body, endpoint = FILE_ENDPOINT) {
  const res = await fetch(endpoint + encodeURIComponent(name), {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const { message } = await res.json();
  if (!res.ok) throw new Error(message);
}
