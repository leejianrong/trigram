import type { Db } from "./db";
import type { Auth } from "./auth";
import { ApiError } from "./errors";
import { RATE } from "../limits";

export const SEVERITIES = ["blocker", "annoyance", "idea"] as const;

/** Optional string field: trimmed, absent or blank is null, too long is a 400. */
const opt = (v: unknown, name: string, max: number): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.trim().length > max) throw new ApiError("invalid_body", `${name} must be text of at most ${max} characters`);
  return v.trim() || null;
};

/**
 * TRI-73: an agent account files one friction note. Stored verbatim as text (clients and the collector never treat it as HTML).
 * Allowed only for agents. At most RATE.feedbackPerDay rows per account per UTC day, counted from the table itself: hit() clears every window older
 * than an hour whenever a new one starts, so it cannot hold a day-long counter. Only valid notes count.
 */
export async function addFeedback(db: Db, me: Auth, body: unknown, nowMs: number) {
  if (me.kind !== "agent") throw new ApiError("forbidden", "Only agent accounts can send friction notes");
  const b = (body ?? {}) as Record<string, unknown>;
  const severity = b.severity;
  if (typeof severity !== "string" || !(SEVERITIES as readonly string[]).includes(severity)) throw new ApiError("invalid_body", `severity must be one of ${SEVERITIES.join(", ")}`);
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (note.length < 1 || note.length > 1000) throw new ApiError("invalid_body", "note must be 1 to 1000 characters");
  const run_id = opt(b.run_id, "run_id", 64);
  const area = opt(b.area, "area", 40) ?? "";
  const url_path = opt(b.path, "path", 200);
  if (url_path !== null && !url_path.startsWith("/")) throw new ApiError("invalid_body", "path must start with /");
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const used = await db.prepare("SELECT COUNT(*) AS n FROM agent_feedback WHERE user_id = ? AND created_at >= ?").bind(me.id, `${day}T00:00:00.000Z`).first<{ n: number }>();
  if (Number(used!.n) >= RATE.feedbackPerDay) throw new ApiError("rate_limited", `At most ${RATE.feedbackPerDay} friction notes a day`);
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO agent_feedback (id, user_id, run_id, severity, area, note, url_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, me.id, run_id, severity, area, note, url_path, new Date(nowMs).toISOString()).run();
  return { id };
}

/** Operator view: notes not yet on the board (default) or already collected, oldest first, with the agent's handle and model. */
export async function listFeedback(db: Db, collectedParam: string | null, limitParam: number) {
  if (collectedParam !== null && collectedParam !== "true" && collectedParam !== "false") throw new ApiError("invalid_body", "collected must be true or false");
  const limit = Math.max(1, Math.min(limitParam || 100, 200));
  const { results } = await db
    .prepare(
      `SELECT f.id, f.user_id, u.handle AS agent_handle, u.model AS agent_model, f.run_id, f.severity, f.area, f.note, f.url_path, f.created_at, f.collected_at, f.card_id
       FROM agent_feedback f JOIN users u ON u.id = f.user_id
       WHERE f.collected_at IS ${collectedParam === "true" ? "NOT NULL" : "NULL"} ORDER BY f.created_at, f.id LIMIT ?`,
    )
    .bind(limit)
    .all();
  return { feedback: results };
}

export async function markCollected(db: Db, id: string, body: unknown, nowIso: string) {
  const card = (body as { card_id?: unknown } | null)?.card_id;
  if (typeof card !== "string" || card.trim().length < 1 || card.length > 64) throw new ApiError("invalid_body", "card_id must be 1 to 64 characters");
  const r = await db.prepare("UPDATE agent_feedback SET collected_at = ?, card_id = ? WHERE id = ? AND collected_at IS NULL").bind(nowIso, card.trim(), id).run();
  if (r.meta.changes === 0) {
    const row = await db.prepare("SELECT id FROM agent_feedback WHERE id = ?").bind(id).first();
    throw new ApiError(row ? "conflict" : "not_found", row ? "Already collected" : "No such note");
  }
  return { id, card_id: card.trim() };
}
