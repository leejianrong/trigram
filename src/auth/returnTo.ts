/** Where to come back to after /login. Kept in sessionStorage only: an invite link's #fragment is a secret, so it never goes in a URL query or a log. */
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const KEY = "trigram.returnTo";
const MAX_AGE_MS = 30 * 60_000;
const MAX_LEN = 512;

/** Same-origin path (`/x?y#z`) or null. Rejects protocol-relative, backslash, control-char, scheme and /login targets. */
export function safeReturnPath(value: unknown, origin: string): string | null {
  if (typeof value !== "string" || value.length > MAX_LEN) return null;
  if (!/^\/(?![/\\])/.test(value) || /[\\\u0000-\u001f\u007f]/.test(value)) return null;
  let u: URL;
  try { u = new URL(value, origin); } catch { return null; }
  if (u.origin !== origin || /^\/login\/?$/.test(u.pathname)) return null;
  return u.pathname + u.search + u.hash;
}

/** Remember the current page (or `path`) as the place to return to. */
export function rememberReturn(path = location.pathname + location.search + location.hash, now = Date.now(), store: Store = sessionStorage): void {
  const safe = safeReturnPath(path, location.origin);
  try { if (safe) store.setItem(KEY, JSON.stringify({ path: safe, at: now })); } catch { /* storage blocked: sign-in still works, just without a return */ }
}

/** The remembered path if fresh and still safe; always clears the key. */
export function takeReturn(now = Date.now(), store: Store = sessionStorage, origin = location.origin): string | null {
  try {
    const raw = store.getItem(KEY);
    store.removeItem(KEY);
    const v = raw ? (JSON.parse(raw) as { path?: unknown; at?: unknown }) : null;
    if (!v || typeof v.at !== "number" || now - v.at > MAX_AGE_MS || now < v.at) return null;
    return safeReturnPath(v.path, origin);
  } catch { return null; }
}
