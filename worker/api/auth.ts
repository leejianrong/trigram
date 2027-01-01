import type { Db } from "./db";
import { ApiError } from "./errors";

/** `__Host-` pins the cookie to this exact origin: Secure, Path=/, no Domain, so a sibling subdomain cannot set or shadow it. */
export const COOKIE = "__Host-trigram_session";
/** Cookie-authenticated writes must carry this header. A cross-site form or fetch cannot add a custom header without a CORS preflight, and we send no CORS headers. */
export const CSRF_HEADER = "x-trigram-csrf";
export const SESSION_DAYS = 30;
export const TOKEN_DEFAULT_DAYS = 90;
export const TOKEN_MAX_DAYS = 365;

export type Kind = "human" | "agent";
/** Who is calling. `via` says how they proved it: a session cookie, or the dev-only `x-dev-user` stub. */
export interface Auth { id: string; kind: Kind; via: "session" | "dev" }

export interface AuthEnv { DB: Db; DEV_AUTH?: string }

const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** 256 random bits as URL-safe text. */
export const randomSecret = (prefix = ""): string => prefix + b64url(crypto.getRandomValues(new Uint8Array(32)));
export async function sha256Hex(s: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** Compares in time that does not depend on where the strings differ. Inputs are equal-length hex digests here. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=") || null;
  }
  return null;
}
export const sessionCookie = (value: string, maxAgeSeconds: number): string => `${COOKIE}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;

/** The caller, or null. A disabled account is nobody. The dev stub works only with DEV_AUTH=1. */
export async function authenticate(req: Request, env: AuthEnv, nowMs: number): Promise<Auth | null> {
  const dev = env.DEV_AUTH === "1" ? req.headers.get("x-dev-user") : null;
  if (dev) {
    const u = await env.DB.prepare("SELECT kind, disabled_at FROM users WHERE id = ?").bind(dev).first<{ kind: Kind | "group"; disabled_at: string | null }>();
    return u?.disabled_at || u?.kind === "group" ? null : { id: dev, kind: u?.kind ?? "human", via: "dev" }; // a group never acts as itself (ADR-0016)
  }
  const sid = readCookie(req, COOKIE);
  if (!sid || sid.length > 100) return null;
  const hash = await sha256Hex(sid);
  const s = await env.DB.prepare("SELECT s.id_hash, s.user_id, u.kind FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL AND u.kind != 'group'").bind(hash, iso(nowMs)).first<{ id_hash: string; user_id: string; kind: Kind }>();
  return s && safeEqual(s.id_hash, hash) ? { id: s.user_id, kind: s.kind, via: "session" } : null;
}

/** Cookie-authenticated writes need the CSRF header. Header and dev-stub callers are not cookie-driven, so they are exempt. */
export function checkCsrf(req: Request, auth: Auth | null): void {
  if (auth?.via === "session" && req.method !== "GET" && req.method !== "HEAD" && !req.headers.get(CSRF_HEADER)) throw new ApiError("forbidden", `Missing ${CSRF_HEADER} header`);
}

/** Issues a login token for `userId`. The plaintext is returned once and never stored: only its hash is. */
export async function issueToken(db: Db, userId: string, createdBy: string, label: string, days: number, nowMs: number): Promise<{ id: string; token: string; expires_at: string }> {
  if ((await db.prepare("SELECT kind FROM users WHERE id = ?").bind(userId).first<{ kind: string }>())?.kind === "group") throw new ApiError("forbidden", "A group cannot sign in"); // ADR-0016
  const id = crypto.randomUUID();
  const token = randomSecret("tri_");
  const expires_at = iso(nowMs + days * DAY);
  await db.prepare("INSERT INTO login_tokens (id, user_id, token_hash, label, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, userId, await sha256Hex(token), label, createdBy, iso(nowMs), expires_at).run();
  return { id, token, expires_at };
}

/** Revokes a token and ends every session it started. False if there is no such live token for this user. */
export async function revokeToken(db: Db, userId: string, tokenId: string, nowMs: number): Promise<boolean> {
  const r = await db.prepare("UPDATE login_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL").bind(iso(nowMs), tokenId, userId).run();
  if (r.meta.changes === 0) return false;
  await db.prepare("DELETE FROM sessions WHERE token_id = ?").bind(tokenId).run();
  return true;
}

/** Exchanges a login token for a new session. Every failure looks the same, so a caller learns nothing about which tokens exist. */
export async function redeemToken(db: Db, token: unknown, nowMs: number, oldSessionId: string | null, vet?: (userId: string, kind: Kind) => Promise<void>): Promise<{ sid: string; maxAge: number; user_id: string }> {
  const fail = () => new ApiError("unauthenticated", "That login link is not valid");
  if (typeof token !== "string" || token.length < 20 || token.length > 200) throw fail();
  const hash = await sha256Hex(token);
  const t = await db.prepare("SELECT t.id, t.user_id, t.token_hash, t.expires_at, u.kind FROM login_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ? AND u.disabled_at IS NULL AND u.kind != 'group'").bind(hash, iso(nowMs)).first<{ id: string; user_id: string; token_hash: string; expires_at: string; kind: Kind }>();
  if (!t || !safeEqual(t.token_hash, hash)) throw fail();
  await vet?.(t.user_id, t.kind); // the token is genuine here, so a sanctioned account may be told why it cannot sign in
  const expires = Math.min(nowMs + SESSION_DAYS * DAY, Date.parse(t.expires_at));
  const sid = randomSecret();
  // Rotation: a new id every login, the presented old session is dropped, and expired ones are swept.
  if (oldSessionId) await db.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(await sha256Hex(oldSessionId)).run();
  await db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?").bind(t.user_id, iso(nowMs)).run();
  await db.prepare("INSERT INTO sessions (id_hash, user_id, token_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").bind(await sha256Hex(sid), t.user_id, t.id, iso(nowMs), iso(expires)).run();
  await db.prepare("UPDATE login_tokens SET last_used_at = ? WHERE id = ?").bind(iso(nowMs), t.id).run();
  return { sid, maxAge: Math.floor((expires - nowMs) / 1000), user_id: t.user_id };
}

export async function endSession(db: Db, sid: string | null): Promise<void> {
  if (sid) await db.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(await sha256Hex(sid)).run();
}
export async function endAllSessions(db: Db, userId: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
}

export interface Me { id: string; handle: string; display_name: string; kind: Kind; operator_id: string | null; model: string | null; persona: string | null }
export async function getMe(db: Db, auth: Auth): Promise<Me> {
  const u = await db.prepare("SELECT id, handle, display_name, kind, operator_id, model, persona FROM users WHERE id = ?").bind(auth.id).first<Me>();
  return u ?? { id: auth.id, handle: auth.id, display_name: auth.id, kind: auth.kind, operator_id: null, model: null, persona: null }; // dev stub user not created yet
}
