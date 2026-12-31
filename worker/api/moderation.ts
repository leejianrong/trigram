import type { Db } from "./db";
import { ApiError } from "./errors";
import type { Bucket } from "./media";
import type { Auth } from "./auth";
import { visiblePost } from "./social";

export const REASONS = ["illegal", "sexual", "violence", "hate", "copyright", "spam", "other"] as const;
export const NOTE_MAX = 500;
type Reason = (typeof REASONS)[number];

export interface Report { id: string; post_id: string; reporter_id: string; reason: Reason; note: string; status: "open" | "actioned" | "dismissed"; created_at: string; resolved_at: string | null; resolved_by: string | null; resolution_note: string | null }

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

const getReport = (db: Db, postId: string, reporter: string) => db.prepare("SELECT * FROM reports WHERE post_id = ? AND reporter_id = ?").bind(postId, reporter).first<Report>();

/** `limited` runs only for a new report, so repeating a report never spends the hourly allowance. */
export async function fileReport(db: Db, postId: string, me: Auth, body: unknown, limited: () => Promise<void>): Promise<{ report: Report; created: boolean }> {
  const input = parseReport(body);
  const post = await visiblePost(db, postId, undefined); // 404 for a draft (even to its owner here), 410 for a removed post
  const old = await getReport(db, post.id, me.id);
  if (old) return { report: old, created: false };
  await limited();
  await db.prepare("INSERT INTO reports (id, post_id, reporter_id, reason, note) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").bind(crypto.randomUUID(), post.id, me.id, input.reason, input.note).run();
  return { report: (await getReport(db, post.id, me.id))!, created: true };
}

const log = (db: Db, actor: string, action: string, type: string, id: string, text: string, at: string) =>
  db.prepare("INSERT INTO moderation_log (id, actor, action, target_type, target_id, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), actor, action, type, id, text, at).run();

/** Newest first. `report_count` is every report on the post, whatever its status. */
export async function listReports(db: Db, statusParam: string | null, limitParam: number) {
  const status = statusParam ?? "open";
  if (!["open", "actioned", "dismissed"].includes(status)) throw new ApiError("invalid_body", "status must be open, actioned or dismissed");
  const limit = Math.max(1, Math.min(limitParam || 50, 100));
  const { results } = await db
    .prepare(
      `SELECT r.id, r.post_id, r.reporter_id, r.reason, r.note, r.status, r.created_at, r.resolved_at, r.resolved_by, r.resolution_note,
        p.title AS post_title, p.kind AS post_kind, p.status AS post_status, p.owner_id, u.handle AS owner_handle, u.kind AS owner_kind,
        (SELECT COUNT(*) FROM reports x WHERE x.post_id = r.post_id) AS report_count
       FROM reports r JOIN posts p ON p.id = r.post_id JOIN users u ON u.id = p.owner_id
       WHERE r.status = ? ORDER BY r.created_at DESC, r.id LIMIT ?`,
    )
    .bind(status, limit)
    .all<Record<string, unknown>>();
  return { reports: results.map((r) => ({ ...r, report_count: Number(r.report_count) })) };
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

export async function resolveReport(db: Db, store: Bucket | undefined, actor: string, reportId: string, body: unknown, nowMs: number) {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (b.action !== "takedown" && b.action !== "dismiss") throw new ApiError("invalid_body", "action must be takedown or dismiss");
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
  await db.prepare("UPDATE posts SET status = 'removed', version = version + 1, updated_at = ? WHERE id = ?").bind(at, r.post_id).run();
  await db.prepare("UPDATE reports SET status = 'actioned', resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE post_id = ? AND status = 'open'").bind(at, actor, text, r.post_id).run();
  await db.prepare("UPDATE assets SET removed_at = ? WHERE post_id = ? AND removed_at IS NULL").bind(at, r.post_id).run(); // ADR-0014 #9: the library entry goes with the post
  const revoked = await revokeDelivery(db, store, r.post_id);
  await log(db, actor, "takedown", "post", r.post_id, `${text}${text ? " " : ""}[report ${r.id}; objects deleted ${revoked.deleted}, failed ${revoked.failed}]`, at);
  return { report_id: r.id, status: "actioned" as const, post_id: r.post_id, post_status: "removed" as const, revoked };
}

/** Reverses a mistaken takedown. The deleted delivered files do not come back: the post is live again but shows no media until the original is optimized again. */
export async function restorePost(db: Db, actor: string, postId: string, body: unknown, nowMs: number) {
  const p = await db.prepare("SELECT status FROM posts WHERE id = ?").bind(postId).first<{ status: string }>();
  if (!p) throw new ApiError("not_found", "No such post");
  if (p.status !== "removed") throw new ApiError("conflict", "This post is not removed");
  const at = new Date(nowMs).toISOString();
  await db.prepare("UPDATE posts SET status = 'published', version = version + 1, updated_at = ? WHERE id = ?").bind(at, postId).run();
  await db.prepare("UPDATE assets SET removed_at = NULL WHERE post_id = ?").bind(postId).run();
  await log(db, actor, "restore", "post", postId, note((body as { note?: unknown } | null)?.note), at);
  return { post_id: postId, post_status: "published" as const };
}
