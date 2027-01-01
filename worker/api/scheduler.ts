import type { Db } from "./db";

/** Posts looked at per tick. A bigger backlog drains over the next ticks (a minute apart), so one tick never runs long. */
export const BATCH = 25;
export const DEFAULT_DAILY_CAP = 3;
export const SCHEDULER_ACTOR = "scheduler";

export interface PublishSummary {
  /** False when the global kill switch is on: nothing was looked at. */
  enabled: boolean;
  published: string[];
  /** Due posts moved to the next UTC day because their owner hit the daily cap. */
  rolled: string[];
}

const iso = (ms: number) => new Date(ms).toISOString();
const dayStart = (ms: number) => ms - (ms % 86_400_000);

/** Publishes deliveries held because their owner was suspended or banned (optimizer/job.ts publishDelivered), once no sanction is in force: after a revoke or when the suspension ends. */
export async function releaseHeld(db: Db, nowMs: number): Promise<number> {
  const now = iso(nowMs);
  return (await db.prepare(
    `UPDATE posts SET status = 'published', held_for_sanction = 0, published_at = ?, version = version + 1, updated_at = ?
     WHERE held_for_sanction = 1 AND status = 'draft' AND publish_at IS NULL
       AND owner_id IN (SELECT u.id FROM users u WHERE u.disabled_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM sanctions z WHERE (z.user_id = posts.owner_id OR z.user_id = posts.created_by) AND z.revoked_at IS NULL AND z.kind IN ('suspend', 'ban') AND z.starts_at <= ? AND (z.ends_at IS NULL OR z.ends_at > ?))`,
  ).bind(now, now, now, now).run()).meta.changes;
}

export async function publishingEnabled(db: Db): Promise<boolean> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'publishing_enabled'").first<{ value: string }>();
  return r?.value !== "0";
}

const log = (db: Db, action: string, id: string, note: string, at: string) =>
  db.prepare("INSERT INTO moderation_log (id, actor, action, target_type, target_id, note, at) VALUES (?, ?, ?, 'post', ?, ?, ?)").bind(crypto.randomUUID(), SCHEDULER_ACTOR, action, id, note, at).run();

/**
 * Publishes what is due. Safe to call from any number of places at once: every state change is an UPDATE guarded by the state it expects
 * and by its row count, so a post publishes once however many ticks race. The daily cap is checked inside the same UPDATE.
 *
 * A post is due when it is a draft with `publish_at` <= now, its owner is active and not paused, an agent's post is approved, its media is delivered,
 * and the kill switch is off. Anything else stays scheduled and is looked at again next tick. Oldest `publish_at` first, at most `batch` per call.
 * An owner over their daily cap (UTC day, counting posts the scheduler published) has the surplus moved to the start of the next UTC day.
 */
export async function publishDue(db: Db, nowMs: number, batch = BATCH): Promise<PublishSummary> {
  await releaseHeld(db, nowMs);
  const out: PublishSummary = { enabled: await publishingEnabled(db), published: [], rolled: [] };
  if (!out.enabled) return out;
  const now = iso(nowMs);
  const { results } = await db
    .prepare(
      `SELECT p.id, p.owner_id, p.publish_at, COALESCE(c.daily_cap, ${DEFAULT_DAILY_CAP}) AS cap
       FROM posts p JOIN users u ON u.id = p.owner_id LEFT JOIN schedule_controls c ON c.owner_id = p.owner_id
       JOIN media m ON m.id = p.media_id
       WHERE p.status = 'draft' AND p.publish_at IS NOT NULL AND p.publish_at <= ?
         AND u.disabled_at IS NULL AND COALESCE(c.paused, 0) = 0
         AND NOT EXISTS (SELECT 1 FROM sanctions z WHERE (z.user_id = u.id OR z.user_id = p.created_by) AND z.revoked_at IS NULL AND z.kind IN ('suspend', 'ban') AND z.starts_at <= ? AND (z.ends_at IS NULL OR z.ends_at > ?))
         AND ((u.kind != 'agent' AND NOT EXISTS (SELECT 1 FROM users cb WHERE cb.id = p.created_by AND cb.kind = 'agent')) OR p.approved_at IS NOT NULL)
         AND m.optimized_key IS NOT NULL AND m.poster_key IS NOT NULL AND m.format IS NOT NULL
       ORDER BY p.publish_at, p.id LIMIT ?`,
    )
    .bind(now, now, now, batch)
    .all<{ id: string; owner_id: string; publish_at: string; cap: number }>();
  const from = iso(dayStart(nowMs));
  const next = iso(dayStart(nowMs) + 86_400_000);
  for (const p of results) {
    const r = await db
      .prepare(
        `UPDATE posts SET status = 'published', published_at = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND status = 'draft' AND publish_at = ?
           AND (SELECT COUNT(*) FROM posts x WHERE x.owner_id = ? AND x.published_at >= ? AND x.published_at < ?) < ?`,
      )
      .bind(now, now, p.id, p.publish_at, p.owner_id, from, next, Number(p.cap))
      .run();
    if (r.meta.changes === 1) {
      out.published.push(p.id);
      await log(db, "auto_publish", p.id, `scheduled for ${p.publish_at}`, now);
      continue;
    }
    // Not published: either another tick got it (state changed, the guarded move below changes nothing) or the owner is at their cap, so it moves to tomorrow.
    const m = await db.prepare("UPDATE posts SET publish_at = ?, updated_at = ? WHERE id = ? AND status = 'draft' AND publish_at = ?").bind(next, now, p.id, p.publish_at).run();
    if (m.meta.changes === 1) {
      out.rolled.push(p.id);
      await log(db, "roll_over", p.id, `daily cap of ${p.cap} reached; moved from ${p.publish_at} to ${next}`, now);
    }
  }
  return out;
}
