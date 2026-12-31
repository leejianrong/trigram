import type { Db } from "./db";
import { ACCOUNT } from "../limits";
import { ApiError } from "./errors";

const mb = (n: number) => `${Math.round(n / 1_000_000)} MB`;

/** Per-account limits, computed from the media rows, never from anything the client says. Throws before any bytes are accepted. */
export async function checkQuota(db: Db, owner: string, newBytes: number, nowMs: number): Promise<void> {
  const since = new Date(nowMs - 24 * 3600_000).toISOString();
  const r = await db
    .prepare("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN m.created_at >= ? THEN 1 ELSE 0 END), 0) AS today, COALESCE(SUM(CASE WHEN m.error_code IS NULL THEN m.bytes_original ELSE 0 END), 0) AS stored FROM media m JOIN posts p ON p.id = m.post_id WHERE p.owner_id = ?")
    .bind(since, owner)
    .first<{ today: number; stored: number }>();
  if (Number(r!.today) >= ACCOUNT.uploadsPerDay) throw new ApiError("quota_daily", `You can start ${ACCOUNT.uploadsPerDay} uploads a day; try again later`);
  if (Number(r!.stored) + newBytes > ACCOUNT.storageBytes) throw new ApiError("quota_storage", `This would pass your ${mb(ACCOUNT.storageBytes)} of storage (${mb(Number(r!.stored))} used)`);
}
