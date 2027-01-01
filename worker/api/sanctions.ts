import type { Db } from "./db";
import { ApiError } from "./errors";
import { requireOperator, type OperatorEnv } from "./agents";
import type { Auth } from "./auth";
import { SANCTION } from "../limits";

/** ADR-0015: who is calling a moderation endpoint. An operator (OPERATOR_IDS or the operator key) can do everything; a moderator (a `user_roles` row) can sanction. */
export interface Moderator { id: string; operator: boolean; operatorIds: string[] }

export const KINDS = ["warn", "suspend", "ban"] as const;
type Kind = (typeof KINDS)[number];
export interface Sanction { id: string; user_id: string; kind: Kind; reason: string; report_id: string | null; starts_at: string; ends_at: string | null; issued_by: string; revoked_at: string | null; revoked_by: string | null; note: string }

const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;
export const operatorIds = (env: OperatorEnv): string[] => (env.OPERATOR_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export const modLog = (db: Db, actor: string, action: string, type: string, id: string, text: string, at: string) =>
  db.prepare("INSERT INTO moderation_log (id, actor, action, target_type, target_id, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), actor, action, type, id, text, at).run();

/** The one query behind enforcement: the strongest suspension or ban in force now (ban first, then the latest-ending suspension), or null. Expiry needs no job: `ends_at` is compared to now. */
export async function activeSanction(db: Db, userId: string, nowMs: number): Promise<{ id: string; kind: "suspend" | "ban"; ends_at: string | null } | null> {
  const now = iso(nowMs);
  return db.prepare("SELECT id, kind, ends_at FROM sanctions WHERE user_id = ? AND revoked_at IS NULL AND kind IN ('suspend', 'ban') AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?) ORDER BY CASE kind WHEN 'ban' THEN 0 ELSE 1 END, ends_at DESC LIMIT 1").bind(userId, now, now).first();
}

/** The error a sanctioned account gets for a write, or for a login. */
export function sanctionError(s: { kind: "suspend" | "ban"; ends_at: string | null }, what = "do this"): ApiError {
  return s.kind === "ban"
    ? new ApiError("account_banned", `This account is banned and cannot ${what}.`, { until: null })
    : new ApiError("account_suspended", `This account is suspended until ${s.ends_at} and cannot ${what}.`, { until: s.ends_at });
}

/**
 * Write routes a sanctioned account may still use: signing in and out, and reporting (appeals join this list in 79c). Everything else that is not GET/HEAD
 * is refused for a suspended or banned account by the guard in handleApi; a new route is guarded by default.
 */
export const WRITE_EXEMPT: RegExp[] = [/^\/auth\/(token|logout|logout-all)$/, /^\/reports$/, /^\/posts\/[\w-]+\/report$/];

/** Per-request guard: `cache` keeps the answer so a request asks the database once. */
export async function guardWrite(db: Db, auth: Auth | null, method: string, path: string, nowMs: number, cache: { s?: Awaited<ReturnType<typeof activeSanction>> } = {}): Promise<void> {
  if (!auth || method === "GET" || method === "HEAD" || WRITE_EXEMPT.some((r) => r.test(path))) return;
  cache.s ??= await activeSanction(db, auth.id, nowMs);
  if (cache.s) throw sanctionError(cache.s);
}

/** An active platform moderator role on a human account. Never true for an agent. */
export async function isModerator(db: Db, auth: Auth): Promise<boolean> {
  if (auth.kind !== "human") return false;
  return !!(await db.prepare("SELECT 1 AS ok FROM user_roles WHERE user_id = ? AND role = 'moderator' AND scope_type = 'platform' AND scope_id = '' AND revoked_at IS NULL").bind(auth.id).first());
}

export async function requireModerator(req: Request, env: OperatorEnv & { DB: Db }, auth: Auth | null): Promise<Moderator> {
  const ids = operatorIds(env);
  try {
    return { id: await requireOperator(req, env, auth), operator: true, operatorIds: ids };
  } catch (e) {
    if (!auth || !(e instanceof ApiError)) throw e;
  }
  if (auth.kind !== "human") throw new ApiError("forbidden", "Agents cannot moderate"); // ADR-0015: even if a role row somehow exists
  if (!(await isModerator(env.DB, auth))) throw new ApiError("forbidden", "Moderators only");
  return { id: auth.id, operator: false, operatorIds: ids };
}

const obj = (b: unknown) => (typeof b === "object" && b !== null ? b : {}) as Record<string, unknown>;

/** Parses and checks a sanction body. Suspend needs an `ends_at` in the future (at most SANCTION.maxSuspendDays); a ban takes none. */
export function parseSanction(body: unknown, nowMs: number): { kind: Kind; reason: string; ends_at: string | null; report_id: string | null } {
  const b = obj(body);
  if (!KINDS.includes(b.kind as Kind)) throw new ApiError("invalid_body", `kind must be one of ${KINDS.join(", ")}`);
  const kind = b.kind as Kind;
  if (typeof b.reason !== "string" || b.reason.trim().length < 1 || b.reason.length > SANCTION.maxReason) throw new ApiError("invalid_body", `reason must be 1 to ${SANCTION.maxReason} characters`);
  let ends_at: string | null = null;
  if (b.ends_at !== undefined && b.ends_at !== null) {
    const t = typeof b.ends_at === "string" ? Date.parse(b.ends_at) : NaN;
    if (!Number.isFinite(t) || t <= nowMs) throw new ApiError("invalid_body", "ends_at must be a date in the future");
    if (t > nowMs + SANCTION.maxSuspendDays * DAY) throw new ApiError("invalid_body", `ends_at must be within ${SANCTION.maxSuspendDays} days; use a ban for longer`);
    ends_at = iso(t);
  }
  if (kind === "suspend" && !ends_at) throw new ApiError("invalid_body", "A suspension needs ends_at");
  if (kind === "ban" && ends_at) throw new ApiError("invalid_body", "A ban has no ends_at; revoke it to end it");
  const rid = b.report_id;
  if (rid !== undefined && rid !== null && (typeof rid !== "string" || !/^[\w-]{1,100}$/.test(rid))) throw new ApiError("invalid_body", "report_id must be an id");
  return { kind, reason: b.reason.trim(), ends_at, report_id: (rid as string | undefined) ?? null };
}

/**
 * Sanctions an account. Moderators and operators may; nobody may sanction themselves or an operator, and a moderator may not sanction another moderator.
 * A ban also ends the account's sessions, revokes its login tokens and hides its published posts (reversibly: the posts carry this sanction's id).
 */
export async function sanctionUser(db: Db, actor: Moderator, targetId: string, body: unknown, nowMs: number): Promise<{ sanction: Sanction; hidden_posts: number }> {
  const input = parseSanction(body, nowMs);
  const target = await db.prepare("SELECT id FROM users WHERE id = ?").bind(targetId).first();
  if (!target) throw new ApiError("not_found", "No such account");
  if ((await db.prepare("SELECT kind FROM users WHERE id = ?").bind(targetId).first<{ kind: string }>())?.kind === "group") throw new ApiError("group_not_sanctionable", "A group is not sanctioned: take down its content or remove its members (ADR-0016)");
  if (targetId === actor.id) throw new ApiError("cannot_sanction", "You cannot sanction yourself");
  if (actor.operatorIds.includes(targetId)) throw new ApiError("cannot_sanction", "An operator cannot be sanctioned");
  if (!actor.operator && (await db.prepare("SELECT 1 AS ok FROM user_roles WHERE user_id = ? AND role = 'moderator' AND revoked_at IS NULL").bind(targetId).first())) throw new ApiError("cannot_sanction", "A moderator cannot sanction another moderator");
  if (input.report_id && !(await db.prepare("SELECT 1 AS ok FROM reports WHERE id = ?").bind(input.report_id).first())) throw new ApiError("invalid_body", "No such report");
  const before = await activeSanction(db, targetId, nowMs);
  if (input.kind === "ban" && before?.kind === "ban") throw new ApiError("conflict", "This account is already banned");
  const at = iso(nowMs);
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO sanctions (id, user_id, kind, reason, report_id, starts_at, ends_at, issued_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, targetId, input.kind, input.reason, input.report_id, at, input.ends_at, actor.id).run();
  let hidden = 0;
  if (input.kind === "ban") {
    hidden = (await db.prepare("UPDATE posts SET status = 'removed', hidden_by_sanction_id = ?, version = version + 1, updated_at = ? WHERE (owner_id = ? OR created_by = ?) AND status = 'published'").bind(id, at, targetId, targetId).run()).meta.changes;
    await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId).run();
    await db.prepare("UPDATE login_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(at, targetId).run();
  }
  await modLog(db, actor.id, "sanction", "user", targetId, JSON.stringify({ before: before ? { id: before.id, kind: before.kind, ends_at: before.ends_at } : null, after: { id, kind: input.kind, ends_at: input.ends_at, report_id: input.report_id, hidden_posts: hidden }, reason: input.reason }), at);
  const sanction = (await db.prepare("SELECT * FROM sanctions WHERE id = ?").bind(id).first<Sanction>())!;
  return { sanction, hidden_posts: hidden };
}

/** Ends a sanction early. Revoking a ban restores the posts that ban hid, and only those. */
export async function revokeSanction(db: Db, actor: Moderator, id: string, body: unknown, nowMs: number) {
  const s = await db.prepare("SELECT * FROM sanctions WHERE id = ?").bind(id).first<Sanction>();
  if (!s) throw new ApiError("not_found", "No such sanction");
  if (s.revoked_at) throw new ApiError("conflict", "This sanction is already revoked");
  const n = obj(body).note;
  if (n !== undefined && (typeof n !== "string" || n.length > SANCTION.maxReason)) throw new ApiError("invalid_body", `note must be at most ${SANCTION.maxReason} characters`);
  const at = iso(nowMs);
  await db.prepare("UPDATE sanctions SET revoked_at = ?, revoked_by = ?, note = ? WHERE id = ? AND revoked_at IS NULL").bind(at, actor.id, ((n as string | undefined) ?? "").trim(), id).run();
  const restored = s.kind === "ban" ? (await db.prepare("UPDATE posts SET status = 'published', hidden_by_sanction_id = NULL, version = version + 1, updated_at = ? WHERE hidden_by_sanction_id = ? AND status = 'removed'").bind(at, id).run()).meta.changes : 0;
  await modLog(db, actor.id, "revoke_sanction", "user", s.user_id, JSON.stringify({ before: { id, kind: s.kind, ends_at: s.ends_at, revoked_at: null }, after: { revoked_at: at, restored_posts: restored } }), at);
  return { id, user_id: s.user_id, kind: s.kind, revoked_at: at, restored_posts: restored };
}

/** What a moderator sees of an account: profile, every sanction, reports against the account, roles. Reporter ids are shown here (moderators only), never to the user. */
export async function adminUser(db: Db, id: string) {
  const user = await db.prepare("SELECT id, handle, display_name, kind, operator_id, disabled_at, created_at FROM users WHERE id = ?").bind(id).first();
  if (!user) throw new ApiError("not_found", "No such account");
  const { results: sanctions } = await db.prepare("SELECT * FROM sanctions WHERE user_id = ? ORDER BY starts_at DESC, id").bind(id).all();
  const { results: reports } = await db.prepare("SELECT id, reporter_id, reason, note, status, created_at FROM reports WHERE target_type = 'user' AND target_id = ? ORDER BY created_at DESC, id").bind(id).all();
  const { results: roles } = await db.prepare("SELECT role, scope_type, scope_id, granted_by, granted_at, revoked_at FROM user_roles WHERE user_id = ? ORDER BY granted_at").bind(id).all();
  return { user, sanctions, reports_against: reports, roles };
}

/** GET /me/notices: the account's own warnings and sanctions that are in force. No reporter, no report id, no moderator. */
export async function myNotices(db: Db, userId: string, nowMs: number) {
  const { results } = await db.prepare("SELECT id, kind, reason, starts_at, ends_at FROM sanctions WHERE user_id = ? AND revoked_at IS NULL AND (ends_at IS NULL OR ends_at > ?) ORDER BY starts_at DESC, id").bind(userId, iso(nowMs)).all();
  return { notices: results };
}

/** Operator-only. A moderator is a human: an agent account is refused (422 agent_cannot_moderate). */
export async function setRole(db: Db, actor: string, body: unknown, grant: boolean, nowMs: number) {
  const b = obj(body);
  if (typeof b.user_id !== "string" || !/^[\w-]{1,100}$/.test(b.user_id)) throw new ApiError("invalid_body", "user_id must be an id");
  if (b.role !== "moderator") throw new ApiError("invalid_body", "role must be moderator");
  if (b.scope_type !== undefined && b.scope_type !== "platform") throw new ApiError("invalid_body", "Only the platform scope is available yet");
  const u = await db.prepare("SELECT kind FROM users WHERE id = ?").bind(b.user_id).first<{ kind: string }>();
  if (!u) throw new ApiError("not_found", "No such account");
  const at = iso(nowMs);
  if (grant) {
    if (u.kind !== "human") throw new ApiError("agent_cannot_moderate", "An agent account cannot hold a moderator role");
    const old = await db.prepare("SELECT revoked_at FROM user_roles WHERE user_id = ? AND role = 'moderator' AND scope_type = 'platform' AND scope_id = ''").bind(b.user_id).first<{ revoked_at: string | null }>();
    if (old && !old.revoked_at) throw new ApiError("conflict", "Already a moderator");
    if (old) await db.prepare("UPDATE user_roles SET revoked_at = NULL, granted_by = ?, granted_at = ? WHERE user_id = ? AND role = 'moderator' AND scope_type = 'platform' AND scope_id = ''").bind(actor, at, b.user_id).run();
    else await db.prepare("INSERT INTO user_roles (user_id, role, granted_by, granted_at) VALUES (?, 'moderator', ?, ?)").bind(b.user_id, actor, at).run();
  } else {
    const r = await db.prepare("UPDATE user_roles SET revoked_at = ? WHERE user_id = ? AND role = 'moderator' AND scope_type = 'platform' AND scope_id = '' AND revoked_at IS NULL").bind(at, b.user_id).run();
    if (r.meta.changes === 0) throw new ApiError("not_found", "Not a moderator");
  }
  await modLog(db, actor, grant ? "grant_role" : "revoke_role", "user", b.user_id, JSON.stringify({ before: { moderator: !grant }, after: { moderator: grant } }), at);
  return { user_id: b.user_id, role: "moderator", active: grant };
}
