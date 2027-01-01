import type { Db } from "./db";
import { ApiError } from "./errors";
import type { Bucket } from "./media";
import type { Auth } from "./auth";
import { visiblePost } from "./social";
import { snapshotEvidence } from "./evidence";
import { modLog, sanctionUser, type Moderator } from "./sanctions";

export const REASONS = ["illegal", "sexual", "violence", "hate", "copyright", "spam", "other"] as const;
export const NOTE_MAX = 500;
type Reason = (typeof REASONS)[number];

export const TARGETS = ["post", "asset", "comment", "user"] as const;
export type TargetType = (typeof TARGETS)[number];
export interface Report { id: string; target_type: TargetType; target_id: string; reporter_id: string; reason: Reason; note: string; status: "open" | "actioned" | "dismissed"; created_at: string; resolved_at: string | null; resolved_by: string | null; resolution_note: string | null }

const note = (v: unknown): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" || v.length > NOTE_MAX) throw new ApiError("invalid_body", `note must be at most ${NOTE_MAX} characters`);
  return v.trim();
};

export function parseReport(body: unknown): { reason: Reason; note: string } {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (!REASONS.includes(b.reason as Reason)) throw new ApiError("invalid_body", `reason must be one of ${REASONS.join(", ")}`);
  return { reason: b.reason as Reason, note: note(b.note) };
}

const getReport = (db: Db, type: TargetType, id: string, reporter: string) => db.prepare("SELECT * FROM reports WHERE target_type = ? AND target_id = ? AND reporter_id = ?").bind(type, id, reporter).first<Report>();

/** What a reporter may report: the target must exist and be visible to an ordinary viewer (404 otherwise; a removed post is 410). Returns who owns it, so a report on your own content can be refused. */
async function reportable(db: Db, type: TargetType, id: string): Promise<{ id: string; owner: string }> {
  if (type === "post") { const p = await visiblePost(db, id, undefined); return { id: p.id, owner: p.owner_id }; } // 404 for a draft (even to its owner here), 410 for a removed post
  const row =
    type === "asset" ? await db.prepare("SELECT a.owner_id AS owner FROM assets a JOIN posts p ON p.id = a.post_id JOIN users u ON u.id = a.owner_id WHERE a.id = ? AND a.removed_at IS NULL AND a.in_library = 1 AND p.status = 'published' AND u.disabled_at IS NULL LIMIT 1").bind(id).first<{ owner: string }>()
    : type === "comment" ? await db.prepare("SELECT c.author_id AS owner FROM comments c JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = c.author_id WHERE c.id = ? AND c.hidden_at IS NULL AND p.status = 'published' AND u.disabled_at IS NULL").bind(id).first<{ owner: string }>()
    : await db.prepare("SELECT id AS owner FROM users WHERE id = ? AND disabled_at IS NULL").bind(id).first<{ owner: string }>();
  if (!row) throw new ApiError("not_found", `No such ${type}`);
  return { id, owner: row.owner };
}

/** The API view of a report: no reporter id, so it is safe to show. `post_id` stays for POST /posts/:id/report callers. */
export const reportView = (r: Report) => ({ id: r.id, target_type: r.target_type, target_id: r.target_id, ...(r.target_type === "post" ? { post_id: r.target_id } : {}), reason: r.reason, note: r.note, status: r.status, created_at: r.created_at });

/** Body of POST /reports: `{target_type, target_id}` plus reason and note. */
export function parseTarget(body: unknown): { type: TargetType; id: string } {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (!TARGETS.includes(b.target_type as TargetType)) throw new ApiError("invalid_body", `target_type must be one of ${TARGETS.join(", ")}`);
  if (typeof b.target_id !== "string" || !/^[\w-]{1,100}$/.test(b.target_id)) throw new ApiError("invalid_body", "target_id must be an id");
  return { type: b.target_type as TargetType, id: b.target_id };
}

/** `limited` runs only for a new report, so repeating a report never spends the hourly allowance. Reporting your own post, asset, comment or account is refused (422 own_content). */
export async function fileReport(db: Db, type: TargetType, targetId: string, me: Auth, body: unknown, limited: () => Promise<void>): Promise<{ report: Report; created: boolean }> {
  const input = parseReport(body);
  const target = await reportable(db, type, targetId);
  if (target.owner === me.id) throw new ApiError("own_content", "You cannot report your own content or account");
  const old = await getReport(db, type, target.id, me.id);
  if (old) return { report: old, created: false };
  await limited();
  await db.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason, note) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").bind(crypto.randomUUID(), type, target.id, me.id, input.reason, input.note).run();
  return { report: (await getReport(db, type, target.id, me.id))!, created: true };
}

const log = modLog;

interface Summary { title: string; excerpt?: string; status: string; owner_id: string; owner_handle: string; owner_kind: string; post_id?: string }
/** A few words about a report's target for the queue. `null` when it no longer exists. */
async function summarise(db: Db, type: TargetType, id: string): Promise<Summary | null> {
  const OWN = "u.id AS owner_id, u.handle AS owner_handle, u.kind AS owner_kind";
  if (type === "post") return db.prepare(`SELECT p.title, p.kind AS post_kind, p.status, ${OWN} FROM posts p JOIN users u ON u.id = p.owner_id WHERE p.id = ?`).bind(id).first<Summary>();
  if (type === "asset") return db.prepare(`SELECT a.title, CASE WHEN a.removed_at IS NULL THEN 'live' ELSE 'hidden' END AS status, a.post_id, ${OWN} FROM assets a JOIN users u ON u.id = a.owner_id WHERE a.id = ? ORDER BY a.version DESC LIMIT 1`).bind(id).first<Summary>();
  if (type === "comment") {
    const c = await db.prepare(`SELECT c.body, c.post_id, CASE WHEN c.hidden_at IS NULL THEN 'live' ELSE 'hidden' END AS status, ${OWN} FROM comments c JOIN users u ON u.id = c.author_id WHERE c.id = ?`).bind(id).first<Summary & { body: string }>();
    if (!c) return null;
    const { body, ...rest } = c;
    return { ...rest, title: "Comment", excerpt: body.slice(0, 160) };
  }
  const u = await db.prepare("SELECT display_name AS title, CASE WHEN disabled_at IS NULL THEN 'active' ELSE 'disabled' END AS status, id AS owner_id, handle AS owner_handle, kind AS owner_kind FROM users WHERE id = ?").bind(id).first<Summary>();
  return u;
}

/** Newest first. `target` says what was reported (`null` once it is gone); `report_count` is every report on that target, whatever its status. */
export async function listReports(db: Db, statusParam: string | null, limitParam: number, typeParam: string | null = null) {
  const status = statusParam ?? "open";
  if (!["open", "actioned", "dismissed"].includes(status)) throw new ApiError("invalid_body", "status must be open, actioned or dismissed");
  if (typeParam && !TARGETS.includes(typeParam as TargetType)) throw new ApiError("invalid_body", `target_type must be one of ${TARGETS.join(", ")}`);
  const limit = Math.max(1, Math.min(limitParam || 50, 100));
  const { results } = await db
    .prepare(
      `SELECT r.id, r.target_type, r.target_id, r.reporter_id, r.reason, r.note, r.status, r.created_at, r.resolved_at, r.resolved_by, r.resolution_note,
        (SELECT COUNT(*) FROM reports x WHERE x.target_type = r.target_type AND x.target_id = r.target_id) AS report_count
       FROM reports r WHERE r.status = ?${typeParam ? " AND r.target_type = ?" : ""} ORDER BY r.created_at DESC, r.id LIMIT ?`,
    )
    .bind(...(typeParam ? [status, typeParam, limit] : [status, limit]))
    .all<Report & { report_count: number }>();
  return { reports: await Promise.all(results.map(async (r) => ({ ...r, report_count: Number(r.report_count), target: await summarise(db, r.target_type, r.target_id) }))) };
}

/**
 * Revokes public delivery: deletes the post's optimized file and poster from the public media bucket, then forgets the keys.
 * Only keys under `media/<post id>/` are touched, whatever the row says, so a bad row cannot reach the seed or another post.
 * A key whose delete fails stays on the row so a later resolve retries it. Returns how many objects went and how many are left.
 */
export async function revokeDelivery(db: Db, store: Bucket | undefined, postId: string): Promise<{ deleted: number; failed: number }> {
  const { results } = await db.prepare("SELECT id, optimized_key, poster_key FROM media WHERE post_id = ?").bind(postId).all<{ id: string; optimized_key: string | null; poster_key: string | null }>();
  let deleted = 0, failed = 0;
  for (const m of results) {
    let ok = true;
    for (const key of [m.optimized_key, m.poster_key]) {
      if (!key) continue;
      if (!store || !key.startsWith(`media/${postId}/`) || key.includes("..")) { ok = false; failed++; continue; }
      try { await store.delete(key); deleted++; } catch { ok = false; failed++; }
    }
    if (ok) await db.prepare("UPDATE media SET optimized_key = NULL, poster_key = NULL WHERE id = ?").bind(m.id).run();
  }
  return { deleted, failed };
}

export async function resolveReport(db: Db, store: Bucket | undefined, mod: Moderator, reportId: string, body: unknown, nowMs: number) {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (!["takedown", "dismiss", "sanction", "hide_pending"].includes(b.action as string)) throw new ApiError("invalid_body", "action must be takedown, dismiss, sanction or hide_pending");
  const actor = mod.id;
  const text = note(b.note);
  const r = await db.prepare("SELECT * FROM reports WHERE id = ?").bind(reportId).first<Report>();
  if (!r) throw new ApiError("not_found", "No such report");
  if (r.status !== "open") throw new ApiError("conflict", `This report is already ${r.status}`);
  const at = new Date(nowMs).toISOString();
  if (b.action === "dismiss") {
    await db.prepare("UPDATE reports SET status = 'dismissed', resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE id = ? AND status = 'open'").bind(at, actor, text, r.id).run();
    await log(db, actor, "dismiss", "report", r.id, text, at);
    return { report_id: r.id, status: "dismissed" as const };
  }
  const actioned = (type: TargetType, id: string) => db.prepare("UPDATE reports SET status = 'actioned', resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE target_type = ? AND target_id = ? AND status = 'open'").bind(at, actor, text, type, id).run();
  const tail = `[report ${r.id}]`;
  // `takedown` is the remedy for the target's kind: remove a post, hide an asset or a comment. `sanction` is the remedy for an account (TRI-99).
  // A report with reason `illegal` is snapshotted (metadata only) before anything is deleted or hidden (ADR-0015).
  if (r.reason === "illegal" && b.action !== "dismiss") await snapshotEvidence(db, r.id, r.target_type, r.target_id, nowMs);
  if (b.action === "hide_pending") {
    if (r.reason !== "illegal" || r.target_type !== "post") throw new ApiError("invalid_body", "hide_pending is for an `illegal` report on a post");
    await db.prepare("UPDATE posts SET status = 'removed', hidden_by_sanction_id = NULL, version = version + 1, updated_at = ? WHERE id = ? AND status <> 'removed'").bind(at, r.target_id).run(); // files stay until a decision; restorePost undoes it
    await log(db, actor, "hide_pending", "post", r.target_id, `${text}${text ? " " : ""}[report ${r.id}]`, at);
    return { report_id: r.id, status: "open" as const, target_type: "post" as const, target_id: r.target_id, post_id: r.target_id, post_status: "removed" as const, hidden_pending: true };
  }
  if (b.action === "sanction") {
    if (r.target_type !== "user") throw new ApiError("invalid_body", "sanction is for a report on an account; use takedown for content");
    const done = await sanctionUser(db, mod, r.target_id, { ...b, reason: b.reason ?? text, report_id: r.id }, nowMs);
    await actioned("user", r.target_id);
    return { report_id: r.id, status: "actioned" as const, target_type: "user" as const, target_id: r.target_id, sanction: done.sanction, hidden_posts: done.hidden_posts };
  }
  if (r.target_type === "user") throw new ApiError("invalid_body", "Use action sanction for an account report");
  if (r.target_type === "asset") {
    await db.prepare("UPDATE assets SET removed_at = ? WHERE id = ? AND removed_at IS NULL").bind(at, r.target_id).run(); // ADR-0012 #4: compiled worlds keep their delivered files; new scenes cannot place it
    await actioned("asset", r.target_id);
    await log(db, actor, "takedown", "asset", r.target_id, `${text}${text ? " " : ""}${tail}`, at);
    return { report_id: r.id, status: "actioned" as const, target_type: "asset" as const, target_id: r.target_id };
  }
  if (r.target_type === "comment") {
    await db.prepare("UPDATE comments SET hidden_at = ? WHERE id = ? AND hidden_at IS NULL").bind(at, r.target_id).run();
    await actioned("comment", r.target_id);
    await log(db, actor, "takedown", "comment", r.target_id, `${text}${text ? " " : ""}${tail}`, at);
    return { report_id: r.id, status: "actioned" as const, target_type: "comment" as const, target_id: r.target_id };
  }
  const postId = r.target_id;
  await db.prepare("UPDATE posts SET status = 'removed', hidden_by_sanction_id = NULL, version = version + 1, updated_at = ? WHERE id = ?").bind(at, postId).run();
  await actioned("post", postId);
  await actioned("asset", `a-${postId}`); // reports on the library entry of this post are settled by the same act
  await db.prepare("UPDATE assets SET removed_at = ? WHERE post_id = ? AND removed_at IS NULL").bind(at, postId).run(); // ADR-0014 #9: the library entry goes with the post
  const revoked = await revokeDelivery(db, store, postId);
  await log(db, actor, "takedown", "post", postId, `${text}${text ? " " : ""}[report ${r.id}; objects deleted ${revoked.deleted}, failed ${revoked.failed}]`, at);
  return { report_id: r.id, status: "actioned" as const, target_type: "post" as const, target_id: postId, post_id: postId, post_status: "removed" as const, revoked };
}

/** Reverses a mistaken takedown. The deleted delivered files do not come back: the post is live again but shows no media until the original is optimized again. */
export async function restorePost(db: Db, actor: string, postId: string, body: unknown, nowMs: number) {
  const p = await db.prepare("SELECT status FROM posts WHERE id = ?").bind(postId).first<{ status: string }>();
  if (!p) throw new ApiError("not_found", "No such post");
  if (p.status !== "removed") throw new ApiError("conflict", "This post is not removed");
  const at = new Date(nowMs).toISOString();
  await db.prepare("UPDATE posts SET status = 'published', hidden_by_sanction_id = NULL, version = version + 1, updated_at = ? WHERE id = ?").bind(at, postId).run();
  await db.prepare("UPDATE assets SET removed_at = NULL WHERE post_id = ?").bind(postId).run();
  await log(db, actor, "restore", "post", postId, note((body as { note?: unknown } | null)?.note), at);
  return { post_id: postId, post_status: "published" as const };
}
