// Test harness: runs the app from a throwaway copy of the project (so tests that save, rename or
// duplicate icons never touch src/icons), in headless Chrome driven over the DevTools protocol.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const running = new Set();
process.on("exit", () => running.forEach((p) => p.kill("SIGKILL")));

/** Chrome or Chromium: CHROME_PATH, else the usual install locations. Null if none. */
export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return candidates.find((path) => path && existsSync(path)) ?? null;
}

/**
 * The reason a suite can't run (or false). Under REQUIRE_ALL_TESTS (CI) a missing tool fails the
 * run instead of quietly skipping its tests.
 */
export function skipReason(reason) {
  if (reason && process.env.REQUIRE_ALL_TESTS) throw new Error(`Can't run these tests: ${reason}`);
  return reason;
}

/** Whether a command exists, e.g. php or mysql. */
export function hasCommand(name) {
  return spawnSync("sh", ["-c", `command -v ${name}`]).status === 0;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

function start(command, args, options) {
  const proc = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  running.add(proc);
  proc.on("exit", () => running.delete(proc));
  return { proc, log: () => log, stop: () => proc.kill() };
}

async function waitFor(url, what, tries = 100) {
  let last = "no answer";
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      last = `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error(`${what} did not start (${url}; last: ${last})`);
}

/** Start a server and wait for it; if it doesn't come up, stop it (so the test run can end) and say why. */
async function serve(server, url, what, tries = 100) {
  try {
    await waitFor(url, what, tries);
  } catch (err) {
    server.stop();
    throw new Error(`${err.message}\n--- its output ---\n${server.log().slice(-2000)}`);
  }
}

/** A copy of the app's sources in a temp folder, sharing node_modules. */
export async function projectCopy() {
  const dir = await mkdtemp(join(tmpdir(), "iconset-test-"));
  for (const entry of ["index.html", "src", "vite.config.js", "vite-plugins", "package.json"]) {
    await cp(join(ROOT, entry), join(dir, entry), { recursive: true });
  }
  await symlink(join(ROOT, "node_modules"), join(dir, "node_modules"), "dir");
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

/** `vite` dev server in `dir`. env: e.g. { VITE_API_URL } for the database mode. */
export async function startVite(dir, env = {}) {
  const port = await freePort();
  const server = start(process.execPath, [join(ROOT, "node_modules/vite/bin/vite.js"), "--port", port, "--strictPort", "--host", "127.0.0.1"], {
    cwd: dir,
    env: { ...process.env, ...env },
  });
  const url = `http://127.0.0.1:${port}/`;
  await serve(server, url, "Vite");
  return { ...server, url };
}

/** The PHP API (api/) on a free port, with settings from env (overriding api/.env). */
export async function startApi(env) {
  const port = await freePort();
  const server = start("php", ["-S", `127.0.0.1:${port}`, "-t", join(ROOT, "api"), join(ROOT, "api/index.php")], {
    env: { ...process.env, ...env },
  });
  const url = `http://127.0.0.1:${port}`;
  await serve(server, `${url}/`, "PHP API");
  return { ...server, url };
}

export async function startChrome() {
  const chrome = findChrome();
  if (!chrome) throw new Error("Chrome not found: set CHROME_PATH");
  const port = await freePort();
  const profile = await mkdtemp(join(tmpdir(), "iconset-chrome-"));
  const browser = start(chrome, [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    // CI runners (Ubuntu 24.04) don't allow Chrome's sandbox for unprivileged users.
    ...(process.env.CI ? ["--no-sandbox"] : []),
    "about:blank",
  ]);
  // Up to 30 s: on a busy CI runner Chrome can take well over 10.
  await serve(browser, `http://127.0.0.1:${port}/json/version`, "Chrome", 300);
  return {
    port,
    newPage: (options) => openPage(port, options),
    stop: async () => {
      browser.stop();
      await sleep(200);
      await rm(profile, { recursive: true, force: true });
    },
  };
}

/**
 * A new tab, with helpers. Page errors are collected in `errors`. Native dialogs (confirm,
 * alert) are answered from `answers` (true = OK), defaulting to OK; their messages land in `dialogs`.
 */
async function openPage(port, { width = 1300, height = 900, mobile = false, scale = 1, touch = false } = {}) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  const page = {
    errors: [],
    dialogs: [],
    answers: [],
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const i = ++id;
        pending.set(i, (d) => (d.error ? reject(new Error(`${method}: ${d.error.message}`)) : resolve(d.result)));
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Evaluate an expression (awaited) in the page and return its JSON value; page errors throw. */
    async js(expression) {
      const r = await page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`In page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    },
    async goto(url) {
      await page.send("Page.navigate", { url });
      await page.waitFor("document.readyState === 'complete' && document.querySelectorAll('.icon-card').length > 0");
      await sleep(200);
    },
    async waitFor(expression, ms = 5000) {
      const until = Date.now() + ms;
      for (;;) {
        try {
          if (await page.js(`!!(${expression})`)) return;
        } catch {
          // page still loading
        }
        if (Date.now() > until) throw new Error(`Timed out waiting for ${expression}`);
        await sleep(50);
      }
    },
    /** A real mouse click on the middle of an element (gives the page user activation). */
    async click(selector) {
      const r = await page.js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'center' }); return JSON.parse(JSON.stringify(e.getBoundingClientRect())); })()`);
      await page.mouse(r.x + r.width / 2, r.y + r.height / 2);
    },
    async mouse(x, y, { type = "click", modifiers = 0 } = {}) {
      if (type !== "click") return page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, modifiers });
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    },
    async key(key, { code = key, keyCode = 0, modifiers = 0, commands } = {}) {
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers, commands, text: key.length === 1 && !modifiers ? key : undefined });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers });
    },
    async screenshot(path) {
      const { data } = await page.send("Page.captureScreenshot", { format: "png" });
      await writeFile(path, Buffer.from(data, "base64"));
    },
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
    },
  };
  ws.onmessage = (message) => {
    const d = JSON.parse(message.data);
    if (d.id) return pending.get(d.id)?.(d);
    if (d.method === "Runtime.exceptionThrown") {
      page.errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
    }
    if (d.method === "Page.javascriptDialogOpening") {
      page.dialogs.push(d.params.message);
      const answer = page.answers.length ? page.answers.shift() : true;
      page.send("Page.handleJavaScriptDialog", { accept: answer !== false, promptText: typeof answer === "string" ? answer : "" });
    }
    for (const listener of listeners) listener(d);
  };
  await page.send("Runtime.enable");
  await page.send("Page.enable");
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile });
  if (touch) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  return page;
}

/** Editor helpers for a page with the app open. */
export function editorOf(page) {
  return {
    open: async (name) => {
      await page.js(`document.querySelector('[data-name="${name}"] [data-action=edit]').click()`);
      await page.waitFor("document.getElementById('editor').open");
      await sleep(100);
    },
    code: () => page.js(`document.querySelector('.editor-code').value`),
    setCode: (value) => page.js(`(() => { const t = document.querySelector('.editor-code'); t.value = ${JSON.stringify(value)}; t.dispatchEvent(new Event('input')); })()`),
    /** Put the caret just after the first occurrence of `needle` + offset, as a click would. */
    caretAt: (needle, offset = 1) =>
      page.js(`(() => { const t = document.querySelector('.editor-code'); t.focus(); const i = t.value.indexOf(${JSON.stringify(needle)}); if (i < 0) throw new Error('not in code: ' + ${JSON.stringify(needle)}); t.setSelectionRange(i + ${offset}, i + ${offset}); t.dispatchEvent(new Event('click')); })()`),
    action: (name) => page.js(`document.querySelector('#editor [data-action="${name}"]').click()`),
    status: () => page.js(`document.querySelector('.editor-status').textContent`),
    name: () => page.js(`document.querySelector('.editor-name').textContent`),
    isOpen: () => page.js(`document.getElementById('editor').open`),
    visibleActions: () => page.js(`[...document.querySelectorAll('.editor-footer [data-action]')].filter(b => !b.hidden).map(b => b.dataset.action)`),
    /** Answer the in-page name question (askText). how: "ok" | "enter" | "cancel". */
    answer: async (text, how = "ok") => {
      await page.waitFor("document.querySelector('.ask-dialog')?.open");
      await page.js(`(() => { const d = document.querySelector('.ask-dialog'); const i = d.querySelector('input'); i.value = ${JSON.stringify(text)};
        ${how === "enter" ? "i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))" : `d.querySelector('[value=${how === "cancel" ? "cancel" : "ok"}]').click()`}; })()`);
      await sleep(50);
    },
    close: () => page.js(`document.querySelector('.editor-close').click()`),
  };
}
