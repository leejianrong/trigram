import type { Db } from "./db";

/**
 * Fixed-window counter in the database, so the Worker and every pod share it. One atomic upsert per call.
 * Tradeoff: a burst can straddle a window edge (up to twice the limit); good enough to stop abuse, and it costs one write per API write.
 * Returns false once `key` has used up `limit` hits in the current window.
 */
export async function hit(db: Db, key: string, limit: number, windowSeconds: number, nowMs: number = Date.now()): Promise<boolean> {
  const start = Math.floor(nowMs / 1000 / windowSeconds) * windowSeconds;
  const row = await db
    .prepare("INSERT INTO rate_limits (key, window_start, hits) VALUES (?, ?, 1) ON CONFLICT (key, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits")
    .bind(key, start)
    .first<{ hits: number }>();
  if (row!.hits === 1) await db.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(start - 3600).run();
  return Number(row!.hits) <= limit;
}
