/**
 * Client for the PHP API in api/ (icons with revisions, editor accounts).
 *
 * The built site talks to ./api next to it. `npm run dev` uses src/icons files instead,
 * unless VITE_API_URL points at an API (e.g. `npm run api`, see README).
 */
const configured = import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? "" : "./api");
const BASE = configured.replace(/\/$/, "");
const TOKEN_KEY = "iconset-editor.token";

export const apiEnabled = BASE !== "";

export class ApiError extends Error {
  constructor(message, status, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function request(method, path, body) {
  const headers = {};
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let res;
  try {
    res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError("The icon database could not be reached", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) session.set(null); // expired or signed out elsewhere
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data);
  return data;
}

/** Who is signed in: null, or {id, email, editor}. */
export const session = {
  user: null,
  listeners: new Set(),

  onChange(listener) {
    this.listeners.add(listener);
  },

  set(user, token) {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    if (!user) localStorage.removeItem(TOKEN_KEY);
    this.user = user;
    for (const listener of this.listeners) listener(user);
  },

  /** Picks up a sign-in from an earlier visit. */
  async restore() {
    if (!apiEnabled || !localStorage.getItem(TOKEN_KEY)) return;
    try {
      this.set(await request("GET", "/auth/me"));
    } catch {
      // 401 already signed out; anything else (offline) keeps the token for next time
    }
  },

  async signIn(email, password) {
    this.start(await request("POST", "/auth/login", { email, password }));
  },

  async register(email, password) {
    this.start(await request("POST", "/auth/register", { email, password }));
  },

  async resetPassword(token, password) {
    this.start(await request("POST", "/auth/reset-password", { token, new_password: password }));
  },

  /** Emails a link back to this page with #reset=<token>. */
  async forgotPassword(email) {
    await request("POST", "/auth/forgot-password", { email, reset_url: location.origin + location.pathname });
  },

  async signOut() {
    try {
      await request("POST", "/auth/logout");
    } finally {
      this.set(null);
    }
  },

  start({ token, user }) {
    this.set(user, token);
  },
};
