import type { Db } from "./db";
import type { Auth } from "./auth";
import { ApiError } from "./errors";
import { hit } from "./ratelimit";
import { can } from "../groupRoles";
import { ACCOUNT, GROUPS, RATE } from "../limits";
import { activeGroup, roleOf } from "./groups";

/**
 * Group moderation (TRI-110, 78c, docs/groups.md). Everything here is group-scope and reversible: hiding a post from the group, pausing a member's posting, and the log of both.
 * A platform takedown (posts.status = 'removed', docs/moderation.md) is a different thing and always wins: nothing here can restore a removed post.
 */

const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;
/** `posting_banned_until` of a ban that lasts until a moderator lifts it. */
export const BAN_FOREVER = "9999-12-31T00:00:00Z";
export const MOD_NOTE_MAX = 500;
const ID = /^[\w-]{1,100}$/;

/** Appends to the group's audit log. Called right after the change it records, by the same request. */
export async function logGroup(db: Db, groupId: string, actor: string, action: string, targetType: string, targetId: string, note: string, nowMs: number): Promise<void> {
  await db.prepare("INSERT INTO group_log (id, group_id, actor_id, action, target_type, target_id, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), groupId, actor, action, targetType, targetId, note.slice(0, MOD_NOTE_MAX), iso(nowMs)).run();
}

/** When the member's posting ban ends, or null when they may post. A ban whose time has passed is no ban: it lifts by itself, nothing has to run. */
export async function postingBan(db: Db, groupId: string, userId: string, nowMs: number): Promise<string | null> {
  const r = await db.prepare("SELECT posting_banned_until AS banned_until FROM memberships WHERE group_id = ? AND user_id = ?").bind(groupId, userId).first<{ banned_until: string | null }>();
  return r?.banned_until && r.banned_until > iso(nowMs) ? r.banned_until : null;
}

const reasonOf = (v: unknown, required: boolean): string => {
  if (v === undefined || v === null) { if (required) throw new ApiError("invalid_body", "reason is required"); return ""; }
  if (typeof v !== "string" || v.length > MOD_NOTE_MAX || (required && v.trim().length === 0)) throw new ApiError("invalid_body", `reason must be ${required ? "1 to " : "at most "}${MOD_NOTE_MAX} characters`);
  return v.trim();
};
const obj = (b: unknown) => (typeof b === "object" && b !== null && !Array.isArray(b) ? b : {}) as Record<string, unknown>;

async function modOf(db: Db, me: Auth, groupId: string, what: string) {
  await activeGroup(db, groupId);
  const role = await roleOf(db, groupId, me.id);
  if (!can(role, "remove_from_group")) throw new ApiError("forbidden", `Only an owner or moderator can ${what}`);
  return role;
}
async function limited(db: Db, me: Auth, nowMs: number) {
  if (!(await hit(db, `gm:${me.id}`, RATE.groupChangesPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can make at most ${RATE.groupChangesPerHour} group changes an hour`);
}
/** The group's own published post, or the right error: 404 for anything else (another group's post included), 409 for one the platform removed. */
async function groupPost(db: Db, groupId: string, postId: string) {
  if (!ID.test(postId)) throw new ApiError("not_found", "No such post in this group");
  const p = await db.prepare("SELECT id, status, group_hidden_at FROM posts WHERE id = ? AND owner_id = ?").bind(postId, groupId).first<{ id: string; status: string; group_hidden_at: string | null }>();
  if (!p || p.status === "draft") throw new ApiError("not_found", "No such post in this group");
  if (p.status === "removed") throw new ApiError("conflict", "The platform removed this post; a group cannot change that");
  return p;
}

/** POST /groups/:id/posts/:postId/hide {reason}: out of the group's feed, its profile grid and global ranking. The post, its link and its files stay. Hiding twice is fine. */
export async function hidePost(db: Db, me: Auth, groupId: string, postId: string, body: unknown, nowMs: number) {
  await modOf(db, me, groupId, "hide posts");
  const reason = reasonOf(obj(body).reason, true);
  const p = await groupPost(db, groupId, postId);
  if (p.group_hidden_at) return { post_id: postId, hidden: true, changed: false };
  await limited(db, me, nowMs);
  await db.prepare("UPDATE posts SET group_hidden_at = ?, group_hidden_by = ?, group_hidden_reason = ? WHERE id = ? AND group_hidden_at IS NULL").bind(iso(nowMs), me.id, reason, postId).run();
  await logGroup(db, groupId, me.id, "hide_post", "post", postId, reason, nowMs);
  return { post_id: postId, hidden: true, changed: true };
}

/** DELETE /groups/:id/posts/:postId/hide: back in the feed. A post the platform removed stays removed (409): only a platform moderator restores it. */
export async function unhidePost(db: Db, me: Auth, groupId: string, postId: string, nowMs: number) {
  await modOf(db, me, groupId, "unhide posts");
  const p = await groupPost(db, groupId, postId);
  if (!p.group_hidden_at) return { post_id: postId, hidden: false, changed: false };
  await limited(db, me, nowMs);
  await db.prepare("UPDATE posts SET group_hidden_at = NULL, group_hidden_by = NULL, group_hidden_reason = NULL WHERE id = ?").bind(postId).run();
  await logGroup(db, groupId, me.id, "unhide_post", "post", postId, "", nowMs);
  return { post_id: postId, hidden: false, changed: true };
}

/** The reasons of the group's hidden posts, for the editors' Hidden list: `{id: {at, by, reason}}`. */
export async function hiddenFacts(db: Db, ids: string[]): Promise<Record<string, { at: string; by: string | null; reason: string }>> {
  if (ids.length === 0) return {};
  const { results } = await db.prepare(`SELECT id, group_hidden_at, group_hidden_by, group_hidden_reason FROM posts WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ id: string; group_hidden_at: string; group_hidden_by: string | null; group_hidden_reason: string | null }>();
  return Object.fromEntries(results.map((r) => [r.id, { at: r.group_hidden_at, by: r.group_hidden_by, reason: r.group_hidden_reason ?? "" }]));
}

/**
 * PUT /groups/:id/members/:user/posting-ban {until | duration_days, reason}: the member stays a member and can read, but cannot publish, edit or upload as the group. `until` is an ISO time
 * in the future, `duration_days` is 1 to 365, and neither means until lifted (BAN_FOREVER). A moderator can pause members only; pausing a moderator is the owner's (`promote`); the owner cannot be paused.
 */
export async function setPostingBan(db: Db, me: Auth, groupId: string, userId: string, body: unknown, nowMs: number) {
  await activeGroup(db, groupId);
  const mine = await roleOf(db, groupId, me.id);
  const target = await roleOf(db, groupId, userId);
  if (!can(mine, "kick")) throw new ApiError("forbidden", "Only an owner or moderator can pause posting");
  if (!target) throw new ApiError("not_found", "Not a member of this group");
  if (userId === me.id) throw new ApiError("invalid_body", "You cannot pause your own posting");
  if (!can(mine, "kick", { target }) || (target === "moderator" && !can(mine, "promote"))) throw new ApiError("forbidden", target === "owner" ? "The owner cannot be paused" : "Only the owner can pause a moderator");
  const b = obj(body);
  const reason = reasonOf(b.reason, false);
  let until = BAN_FOREVER;
  if (b.until !== undefined && b.duration_days !== undefined) throw new ApiError("invalid_body", "Send until or duration_days, not both");
  if (b.until !== undefined) {
    const t = typeof b.until === "string" ? Date.parse(b.until) : NaN;
    if (!Number.isFinite(t) || t <= nowMs || t > nowMs + 366 * DAY) throw new ApiError("invalid_body", "until must be a time in the future, at most a year away (leave it out to pause until lifted)");
    until = iso(t);
  } else if (b.duration_days !== undefined) {
    const d = b.duration_days;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > 365) throw new ApiError("invalid_body", "duration_days must be a whole number from 1 to 365");
    until = iso(nowMs + d * DAY);
  }
  await limited(db, me, nowMs);
  await db.prepare("UPDATE memberships SET posting_banned_until = ?, posting_banned_by = ?, ban_reason = ? WHERE group_id = ? AND user_id = ?").bind(until, me.id, reason, groupId, userId).run();
  await logGroup(db, groupId, me.id, "ban_posting", "user", userId, `${until === BAN_FOREVER ? "until lifted" : `until ${until}`}${reason ? `: ${reason}` : ""}`, nowMs);
  return { group_id: groupId, user_id: userId, posting_banned_until: until, indefinite: until === BAN_FOREVER };
}

/** DELETE /groups/:id/members/:user/posting-ban: lifts it now. Lifting what is not there is fine. */
export async function liftPostingBan(db: Db, me: Auth, groupId: string, userId: string, nowMs: number) {
  await activeGroup(db, groupId);
  const mine = await roleOf(db, groupId, me.id);
  const target = await roleOf(db, groupId, userId);
  if (!can(mine, "kick")) throw new ApiError("forbidden", "Only an owner or moderator can lift a pause");
  if (!target) throw new ApiError("not_found", "Not a member of this group");
  if (target === "moderator" && !can(mine, "promote")) throw new ApiError("forbidden", "Only the owner can lift a moderator's pause");
  const was = await db.prepare("SELECT posting_banned_until AS banned_until FROM memberships WHERE group_id = ? AND user_id = ?").bind(groupId, userId).first<{ banned_until: string | null }>();
  if (!was?.banned_until) return { group_id: groupId, user_id: userId, posting_banned_until: null, changed: false };
  await limited(db, me, nowMs);
  await db.prepare("UPDATE memberships SET posting_banned_until = NULL, posting_banned_by = NULL, ban_reason = NULL WHERE group_id = ? AND user_id = ?").bind(groupId, userId).run();
  await logGroup(db, groupId, me.id, "unban_posting", "user", userId, "", nowMs);
  return { group_id: groupId, user_id: userId, posting_banned_until: null, changed: true };
}

/** GET /groups/:id/log?limit=&before=: owners and moderators, newest first, paged by `next_before`. */
export async function groupLog(db: Db, me: Auth, groupId: string, limitParam: number, before: string | null) {
  await modOf(db, me, groupId, "read the group log");
  const limit = Math.max(1, Math.min(limitParam || GROUPS.pageSize, GROUPS.pageSize));
  const cur = before === null ? null : /^(.+)~([\w-]+)$/.exec(before);
  if (before !== null && !cur) throw new ApiError("invalid_cursor", "before must be the next_before value of the previous page");
  const { results } = await db
    .prepare(`SELECT l.id, l.actor_id, u.handle AS actor_handle, l.action, l.target_type, l.target_id, l.note, l.at FROM group_log l LEFT JOIN users u ON u.id = l.actor_id WHERE l.group_id = ?${cur ? " AND (l.at < ? OR (l.at = ? AND l.id < ?))" : ""} ORDER BY l.at DESC, l.id DESC LIMIT ?`)
    .bind(groupId, ...(cur ? [cur[1], cur[1], cur[2]] : []), limit + 1)
    .all<{ id: string; actor_id: string; actor_handle: string | null; action: string; target_type: string; target_id: string; note: string; at: string }>();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  return { log: page, next_before: results.length > limit && last ? `${last.at}~${last.id}` : null };
}

/**
 * GET /groups/:id/reports: owners and moderators. Open platform reports on the group's published posts, counted per post and reason, so a moderator can hide one before the platform acts.
 * Read-only and anonymous: no reporter, no note. Resolving a report (takedown, dismiss) stays with platform moderators.
 */
export async function groupReports(db: Db, me: Auth, groupId: string) {
  await modOf(db, me, groupId, "see reports");
  const { results } = await db
    .prepare("SELECT r.target_id, p.title, p.group_hidden_at, r.reason, COUNT(*) AS n FROM reports r JOIN posts p ON p.id = r.target_id WHERE r.target_type = 'post' AND r.status = 'open' AND p.owner_id = ? AND p.status = 'published' GROUP BY r.target_id, p.title, p.group_hidden_at, r.reason ORDER BY r.target_id, r.reason")
    .bind(groupId)
    .all<{ target_id: string; title: string; group_hidden_at: string | null; reason: string; n: number }>();
  const by = new Map<string, { target_type: "post"; target_id: string; title: string; hidden: boolean; count: number; reasons: Record<string, number> }>();
  for (const r of results) {
    const e = by.get(r.target_id) ?? { target_type: "post" as const, target_id: r.target_id, title: r.title, hidden: r.group_hidden_at !== null, count: 0, reasons: {} };
    e.count += Number(r.n);
    e.reasons[r.reason] = Number(r.n);
    by.set(r.target_id, e);
  }
  return { reports: [...by.values()].sort((a, b) => b.count - a.count || a.target_id.localeCompare(b.target_id)) };
}

/** What `GET /groups/:id` adds for an owner or moderator: today's uploads against the group cap, the per-member share, and the member and invite caps. */
export async function groupLimits(db: Db, groupId: string, nowMs: number) {
  const n = async (sql: string, ...v: unknown[]) => Number((await db.prepare(sql).bind(...v).first<{ n: number }>())!.n);
  const since = iso(nowMs - DAY);
  return {
    posts_today: await n("SELECT COUNT(*) AS n FROM media m JOIN posts p ON p.id = m.post_id WHERE p.owner_id = ? AND m.created_at >= ?", groupId, since),
    posts_cap: ACCOUNT.groupUploadsPerDay,
    member_posts_cap: ACCOUNT.uploadsPerDay,
    members: await n("SELECT COUNT(*) AS n FROM memberships WHERE group_id = ?", groupId),
    members_cap: GROUPS.maxMembers,
    invites_active: await n("SELECT COUNT(*) AS n FROM group_invites WHERE group_id = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses", groupId, iso(nowMs)),
    invites_cap: GROUPS.maxActiveInvites,
  };
}
