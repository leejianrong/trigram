import type { Db } from "./db";
import { ACCOUNT } from "../limits";
import { ApiError } from "./errors";

const mb = (n: number) => `${Math.round(n / 1_000_000)} MB`;

/**
 * Per-account limits, computed from the media rows, never from anything the client says. Throws before any bytes are accepted.
 * For a group-owned post (`by` is the caller, not the owner) the GROUP is counted as one account (ACCOUNT.groupUploadsPerDay), and the caller's own uploads to that group are counted against the same daily cap
 * a person has: one member cannot use more than a person could (ADR-0016).
 */
export async function checkQuota(db: Db, owner: string, newBytes: number, nowMs: number, by: string = owner): Promise<void> {
  const since = new Date(nowMs - 24 * 3600_000).toISOString();
  const r = await db
    .prepare("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN m.created_at >= ? THEN 1 ELSE 0 END), 0) AS today, COALESCE(SUM(CASE WHEN m.error_code IS NULL THEN m.bytes_original ELSE 0 END), 0) AS stored FROM media m JOIN posts p ON p.id = m.post_id WHERE p.owner_id = ?")
    .bind(since, owner)
    .first<{ today: number; stored: number }>();
  if (by !== owner) {
    const m = await db.prepare("SELECT COUNT(*) AS n FROM media m JOIN posts p ON p.id = m.post_id WHERE p.owner_id = ? AND p.created_by = ? AND m.created_at >= ?").bind(owner, by, since).first<{ n: number }>();
    if (Number(m!.n) >= ACCOUNT.uploadsPerDay) throw new ApiError("quota_daily", `You can start ${ACCOUNT.uploadsPerDay} uploads a day to a group; try again later`);
  }
  const cap = by === owner ? ACCOUNT.uploadsPerDay : ACCOUNT.groupUploadsPerDay;
  if (Number(r!.today) >= cap) throw new ApiError("quota_daily", by === owner ? `You can start ${cap} uploads a day; try again later` : `This group can start ${cap} uploads a day; try again later`);
  if (Number(r!.stored) + newBytes > ACCOUNT.storageBytes) throw new ApiError("quota_storage", `This would pass your ${mb(ACCOUNT.storageBytes)} of storage (${mb(Number(r!.stored))} used)`);
}
