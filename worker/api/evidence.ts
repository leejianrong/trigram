import type { Db } from "./db";
import { sha256Hex } from "./auth";
import { EVIDENCE_RETAIN_DAYS } from "../limits";

/** JSON with every object's keys sorted, so the same facts always hash the same. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

const DAY = 86_400_000;

/** Metadata only: titles, owners, licences, media keys and sizes. Never the bytes of any file. */
async function describe(db: Db, type: string, id: string): Promise<unknown> {
  if (type === "post") {
    const p = await db.prepare("SELECT p.id, p.title, p.kind, p.status, p.license, p.description, p.tags, p.created_at, p.published_at, p.owner_id, u.handle AS owner_handle FROM posts p JOIN users u ON u.id = p.owner_id WHERE p.id = ?").bind(id).first();
    const { results: media } = await db.prepare("SELECT id, original_key, optimized_key, poster_key, format, bytes_original, bytes_optimized FROM media WHERE post_id = ? ORDER BY id").bind(id).all();
    return { post: p, media };
  }
  if (type === "asset") {
    const { results } = await db.prepare("SELECT id, version, post_id, owner_id, title, description, licence, credit_author, glb_media_id, created_at, removed_at FROM assets WHERE id = ? ORDER BY version").bind(id).all();
    return { versions: results };
  }
  if (type === "comment") return { comment: await db.prepare("SELECT id, post_id, author_id, body, created_at FROM comments WHERE id = ?").bind(id).first() };
  const user = await db.prepare("SELECT id, handle, display_name, kind, operator_id, model, persona, created_at FROM users WHERE id = ?").bind(id).first();
  const { results: posts } = await db.prepare("SELECT id, title, kind, status FROM posts WHERE owner_id = ? ORDER BY created_at, id LIMIT 50").bind(id).all();
  return { user, posts };
}

/**
 * Writes the evidence row for a report's target. Call BEFORE anything is deleted (revokeDelivery). One row per (report, target): a second call is a no-op,
 * so `hide_pending` followed by a takedown keeps the first snapshot, taken while the files still existed.
 */
export async function snapshotEvidence(db: Db, reportId: string, type: string, id: string, nowMs: number): Promise<void> {
  const old = await db.prepare("SELECT id FROM evidence WHERE report_id = ? AND target_type = ? AND target_id = ?").bind(reportId, type, id).first();
  if (old) return;
  const snapshot = canonicalJson({ target_type: type, target_id: id, taken_at: new Date(nowMs).toISOString(), ...((await describe(db, type, id)) as object) });
  await db.prepare("INSERT INTO evidence (id, report_id, target_type, target_id, sha256, snapshot, created_at, retain_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), reportId, type, id, await sha256Hex(snapshot), snapshot, new Date(nowMs).toISOString(), new Date(nowMs + EVIDENCE_RETAIN_DAYS * DAY).toISOString()).run();
}

/** Deletes snapshots past their retain_until. Returns how many went. Run from the scheduler tick. */
export async function purgeExpiredEvidence(db: Db, nowMs: number): Promise<number> {
  return (await db.prepare("DELETE FROM evidence WHERE retain_until <= ?").bind(new Date(nowMs).toISOString()).run()).meta.changes;
}

export async function getEvidence(db: Db, reportId: string) {
  const { results } = await db.prepare("SELECT id, report_id, target_type, target_id, sha256, snapshot, created_at, retain_until FROM evidence WHERE report_id = ? ORDER BY created_at, id").bind(reportId).all<{ snapshot: string }>();
  return { evidence: results.map((r) => ({ ...r, snapshot: JSON.parse(r.snapshot) as unknown })) };
}
