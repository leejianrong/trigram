import type { Db } from "./db";
import { ApiError } from "./errors";
import { canEditPost, editDenied } from "./groups";
import { goneError } from "./social";
import { DEFAULT_DAILY_CAP, publishingEnabled } from "./scheduler";

export const MAX_DAYS_AHEAD = 365;
const MAX_RANGE_DAYS = 92;
const MAX_ITEMS = 500;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;
const iso = (ms: number) => new Date(ms).toISOString();

/** A future moment, at most a year ahead, with an explicit offset (no guessing a time zone). Returned as canonical UTC. */
export function parsePublishAt(v: unknown, nowMs: number): string {
  if (typeof v !== "string" || !ISO.test(v) || Number.isNaN(Date.parse(v))) throw new ApiError("invalid_body", "publish_at must be an ISO 8601 time with a Z or an offset, e.g. 2027-03-01T09:00:00Z");
  const t = Date.parse(v);
  if (t <= nowMs) throw new ApiError("invalid_body", "publish_at must be in the future");
  if (t > nowMs + MAX_DAYS_AHEAD * 86_400_000) throw new ApiError("invalid_body", `publish_at must be within ${MAX_DAYS_AHEAD} days`);
  return iso(t);
}

const log = (db: Db, actor: string, action: string, type: string, id: string, note: string, at: string) =>
  db.prepare("INSERT INTO moderation_log (id, actor, action, target_type, target_id, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), actor, action, type, id, note, at).run();

interface Row { id: string; owner_id: string; status: string; publish_at: string | null; approved_at: string | null }
async function row(db: Db, id: string): Promise<Row> {
  const p = await db.prepare("SELECT id, owner_id, status, publish_at, approved_at FROM posts WHERE id = ?").bind(id).first<Row>();
  if (!p) throw new ApiError("not_found", "No such post");
  if (p.status === "removed") throw goneError();
  return p;
}
const scheduled = (p: Row) => p.status === "draft" && p.publish_at !== null;

/** Owner: schedule (or move) a draft. The owner changing the time clears any approval, so an agent cannot get a slot approved and then move it. Media is checked when it is due, not now: the optimizer may still be working. */
export async function setSchedule(db: Db, who: string, postId: string, body: unknown, nowMs: number) {
  const p = await row(db, postId);
  if (!(await canEditPost(db, who, p, nowMs))) throw await editDenied(db, who, p, "This is not your post", nowMs);
  const at = parsePublishAt((body as { publish_at?: unknown } | null)?.publish_at, nowMs);
  await writeSchedule(db, p, at, nowMs, true);
  return { post_id: p.id, publish_at: at, approved: false };
}

async function writeSchedule(db: Db, p: Row, at: string, nowMs: number, clearApproval: boolean) {
  if (p.status !== "draft") throw new ApiError("conflict", "Only a draft can be scheduled; this post is already published");
  const r = await db.prepare(`UPDATE posts SET publish_at = ?${clearApproval ? ", approved_at = NULL, approved_by = NULL" : ""}, updated_at = ? WHERE id = ? AND status = 'draft'`).bind(at, iso(nowMs), p.id).run();
  if (r.meta.changes === 0) throw new ApiError("conflict", "This post changed; reload it");
}

/** Owner: back to a plain draft. Nothing to undo once it is published (409). */
export async function clearSchedule(db: Db, who: string, postId: string, nowMs: number) {
  const p = await row(db, postId);
  if (!(await canEditPost(db, who, p, nowMs))) throw await editDenied(db, who, p, "This is not your post", nowMs);
  if (p.status !== "draft") throw new ApiError("conflict", "This post is already published");
  await db.prepare("UPDATE posts SET publish_at = NULL, approved_at = NULL, approved_by = NULL, updated_at = ? WHERE id = ? AND status = 'draft'").bind(iso(nowMs), p.id).run();
  return { post_id: p.id, publish_at: null };
}

const READY = "EXISTS (SELECT 1 FROM media m WHERE m.id = p.media_id AND m.optimized_key IS NOT NULL AND m.poster_key IS NOT NULL AND m.format IS NOT NULL)";
const ITEM = `p.id, p.title, p.kind, p.status, p.publish_at, p.published_at, p.owner_id, u.handle AS owner_handle, u.kind AS owner_kind, cb.kind AS creator_kind,
  CASE WHEN p.approved_at IS NULL THEN 0 ELSE 1 END AS approved, CASE WHEN ${READY} THEN 1 ELSE 0 END AS ready`;
interface ItemRow { id: string; title: string; kind: string; status: string; publish_at: string; published_at: string | null; owner_id: string; owner_handle: string; owner_kind: "human" | "agent" | "group"; creator_kind: "human" | "agent" | "group" | null; approved: number; ready: number }
const item = (r: ItemRow) => ({ ...r, approved: Number(r.approved) === 1, ready: Number(r.ready) === 1, needs_approval: r.owner_kind === "agent" || r.creator_kind === "agent" }); // an agent member publishing as a group needs approval too (ADR-0013 #3)

export async function controlsOf(db: Db, owner: string) {
  const c = await db.prepare("SELECT paused, daily_cap FROM schedule_controls WHERE owner_id = ?").bind(owner).first<{ paused: number; daily_cap: number }>();
  return { paused: Number(c?.paused ?? 0) === 1, daily_cap: Number(c?.daily_cap ?? DEFAULT_DAILY_CAP) };
}

/** The signed-in owner's own calendar: scheduled posts by time, then drafts that are not scheduled. */
export async function mySchedule(db: Db, owner: string) {
  const { results } = await db
    .prepare(`SELECT ${ITEM} FROM posts p JOIN users u ON u.id = p.owner_id LEFT JOIN users cb ON cb.id = p.created_by WHERE p.owner_id = ? AND p.status = 'draft' ORDER BY p.publish_at IS NULL, p.publish_at, p.created_at, p.id LIMIT ?`)
    .bind(owner, MAX_ITEMS)
    .all<ItemRow>();
  const items = results.map(item);
  return { publishing_enabled: await publishingEnabled(db), ...(await controlsOf(db, owner)), scheduled: items.filter((i) => i.publish_at), drafts: items.filter((i) => !i.publish_at) };
}

const dateParam = (v: string | null, fallback: number, name: string): number => {
  if (v === null || v === "") return fallback;
  const t = /^\d{4}-\d\d-\d\d(T[\d:.]+Z)?$/.test(v) ? Date.parse(v) : NaN;
  if (Number.isNaN(t)) throw new ApiError("invalid_body", `${name} must be a date like 2027-03-01 (UTC)`);
  return t;
};

/** Operator calendar: scheduled and scheduler-published posts with `publish_at` in [from, to) (UTC; default today + 30 days, at most 92), oldest first, plus every agent's and scheduling owner's controls. */
export async function adminSchedule(db: Db, q: URLSearchParams, nowMs: number) {
  const from = dateParam(q.get("from"), nowMs - (nowMs % 86_400_000), "from");
  const to = dateParam(q.get("to"), from + 30 * 86_400_000, "to");
  if (to <= from || to - from > MAX_RANGE_DAYS * 86_400_000) throw new ApiError("invalid_body", `to must be after from, at most ${MAX_RANGE_DAYS} days apart`);
  const owner = q.get("owner");
  const { results } = await db
    .prepare(`SELECT ${ITEM} FROM posts p JOIN users u ON u.id = p.owner_id LEFT JOIN users cb ON cb.id = p.created_by WHERE p.publish_at >= ? AND p.publish_at < ? AND p.status IN ('draft', 'published')${owner ? " AND p.owner_id = ?" : ""} ORDER BY p.publish_at, p.id LIMIT ?`)
    .bind(...[iso(from), iso(to), ...(owner ? [owner] : []), MAX_ITEMS])
    .all<ItemRow>();
  const owners = await db
    .prepare(
      `SELECT u.id, u.handle, u.kind, COALESCE(c.paused, 0) AS paused, COALESCE(c.daily_cap, ${DEFAULT_DAILY_CAP}) AS daily_cap
       FROM users u LEFT JOIN schedule_controls c ON c.owner_id = u.id
       WHERE u.disabled_at IS NULL AND (u.kind = 'agent' OR u.id IN (SELECT owner_id FROM posts WHERE status = 'draft' AND publish_at IS NOT NULL)) ORDER BY u.handle`,
    )
    .all<{ id: string; handle: string; kind: string; paused: number; daily_cap: number }>();
  return {
    publishing_enabled: await publishingEnabled(db),
    from: iso(from),
    to: iso(to),
    items: results.map(item),
    owners: owners.results.map((o) => ({ ...o, paused: Number(o.paused) === 1, daily_cap: Number(o.daily_cap) })),
  };
}

async function scheduledPost(db: Db, id: string): Promise<Row> {
  const p = await row(db, id);
  if (!scheduled(p)) throw new ApiError("conflict", "This post is not scheduled");
  return p;
}

/** Operator approval of one scheduled post. Needs delivered media, so what is approved is what the operator could see. Idempotent. */
export async function approvePost(db: Db, actor: string, id: string, nowMs: number) {
  const p = await scheduledPost(db, id);
  const ready = await db.prepare(`SELECT 1 AS ok FROM posts p WHERE p.id = ? AND ${READY}`).bind(id).first();
  if (!ready) throw new ApiError("conflict", "The media is not processed yet; approve it once it is ready");
  const at = iso(nowMs);
  const r = await db.prepare("UPDATE posts SET approved_at = ?, approved_by = ? WHERE id = ? AND status = 'draft' AND publish_at IS NOT NULL AND approved_at IS NULL").bind(at, actor, id).run();
  if (r.meta.changes === 1) await log(db, actor, "approve_post", "post", id, `publish_at ${p.publish_at}`, at);
  return { post_id: id, approved: true, publish_at: p.publish_at };
}

/** Operator moves a scheduled post. Approval stays: the operator saw the content, and only the time changed. */
export async function reschedulePost(db: Db, actor: string, id: string, body: unknown, nowMs: number) {
  const p = await scheduledPost(db, id);
  const at = parsePublishAt((body as { publish_at?: unknown } | null)?.publish_at, nowMs);
  await writeSchedule(db, p, at, nowMs, false);
  await log(db, actor, "reschedule_post", "post", id, `from ${p.publish_at} to ${at}`, iso(nowMs));
  return { post_id: id, publish_at: at, approved: p.approved_at !== null };
}

async function activeUser(db: Db, id: string) {
  if (!(await db.prepare("SELECT id FROM users WHERE id = ? AND disabled_at IS NULL").bind(id).first())) throw new ApiError("not_found", "No such account");
}

/** Pause or resume one account's scheduled posts. They stay scheduled; nothing publishes while paused. Overdue posts publish on the first tick after resume, still within the daily cap. */
export async function setPaused(db: Db, actor: string, ownerId: string, paused: boolean, nowMs: number) {
  await activeUser(db, ownerId);
  const at = iso(nowMs);
  await db.prepare("INSERT INTO schedule_controls (owner_id, paused, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (owner_id) DO UPDATE SET paused = excluded.paused, updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(ownerId, paused ? 1 : 0, at, actor).run();
  await log(db, actor, paused ? "pause_publishing" : "resume_publishing", "user", ownerId, "", at);
  return { owner_id: ownerId, ...(await controlsOf(db, ownerId)) };
}

export async function setDailyCap(db: Db, actor: string, ownerId: string, body: unknown, nowMs: number) {
  await activeUser(db, ownerId);
  const cap = (body as { daily_cap?: unknown } | null)?.daily_cap;
  if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > 50) throw new ApiError("invalid_body", "daily_cap must be a whole number from 1 to 50");
  const at = iso(nowMs);
  await db.prepare("INSERT INTO schedule_controls (owner_id, daily_cap, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (owner_id) DO UPDATE SET daily_cap = excluded.daily_cap, updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(ownerId, cap, at, actor).run();
  await log(db, actor, "set_daily_cap", "user", ownerId, String(cap), at);
  return { owner_id: ownerId, ...(await controlsOf(db, ownerId)) };
}

/** The global kill switch: off stops every publish in every deployment tick until turned back on. */
export async function setPublishing(db: Db, actor: string, on: boolean, nowMs: number) {
  const at = iso(nowMs);
  await db.prepare("INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('publishing_enabled', ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(on ? "1" : "0", at, actor).run();
  await log(db, actor, on ? "publishing_resume" : "publishing_kill", "settings", "publishing_enabled", "", at);
  return { publishing_enabled: on };
}
