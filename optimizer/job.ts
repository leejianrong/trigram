import type { Bucket } from "../worker/api/media";
import type { Db } from "../worker/api/db";
import { checkDelivered } from "../worker/validate/delivered";
import { validateUpload, type Verdict } from "../worker/validate";
import { optimizeGlb, toSpz, type Optimized } from "./optimize";

export type PublicBucket = Pick<Bucket, "put" | "head">;
export interface JobDeps {
  db: Db;
  /** Private bucket the originals were uploaded to. */
  uploads: Pick<Bucket, "get">;
  /** Public delivery bucket. Written only after every step succeeded. */
  publicMedia: PublicBucket;
  /** Renders a poster (webp) for the optimized file. */
  poster: (optimized: Optimized) => Promise<Uint8Array>;
}

export interface JobResult { ok: boolean; code?: string; bytes?: number }

interface Row { id: string; post_id: string; original_key: string; filename: string; bytes_original: number; uploaded_at: string | null }

class Fail extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/**
 * Optimizes one uploaded original and publishes it. Failure at any step stores an error code on the media row and leaves the post a
 * draft with nothing in the public bucket. A failed job can be run again.
 */
export async function runJob(deps: JobDeps, mediaId: string): Promise<JobResult> {
  const row = await deps.db.prepare("SELECT * FROM media WHERE id = ?").bind(mediaId).first<Row>();
  if (!row?.uploaded_at) return { ok: false, code: "not_uploaded" };
  try {
    const object = await deps.uploads.get(row.original_key);
    if (!object) throw new Fail("original_missing");
    const original = new Uint8Array(await object.arrayBuffer());

    const verdict: Verdict = await validateUpload(row.filename, original.length, original);
    if (!verdict.ok) throw new Fail(verdict.code);

    const optimized = verdict.info.format === "glb" ? await optimizeGlb(original) : await toSpz(original, row.filename, verdict.info.splats ?? 0);
    const post = await deps.db.prepare("SELECT kind FROM posts WHERE id = ?").bind(row.post_id).first<{ kind: "world" | "asset" }>();
    const delivered = checkDelivered(post?.kind ?? "asset", { ...optimized, bytes: optimized.bytes.length });
    if (!delivered.ok) throw new Fail(delivered.code);
    const poster = await deps.poster(optimized);

    const dir = `media/${row.post_id}/${row.id}`;
    const modelKey = `${dir}/model.${optimized.format}`;
    const posterKey = `${dir}/poster.webp`;
    await deps.publicMedia.put(modelKey, optimized.bytes);
    await deps.publicMedia.put(posterKey, poster);
    if ((await deps.publicMedia.head(modelKey))?.size !== optimized.bytes.length) throw new Fail("publish_failed");

    await deps.db
      .prepare("UPDATE media SET optimized_key = ?, poster_key = ?, format = ?, bytes_optimized = ?, triangles = ?, splats = ?, error_code = NULL WHERE id = ?")
      .bind(modelKey, posterKey, optimized.format, optimized.bytes.length, optimized.triangles ?? null, optimized.splats ?? null, row.id)
      .run();
    await deps.db.prepare("UPDATE posts SET status = 'published', media_id = ?, version = version + 1 WHERE id = ?").bind(row.id, row.post_id).run();
    return { ok: true, bytes: optimized.bytes.length };
  } catch (e) {
    const code = e instanceof Fail ? e.code : "optimize_failed";
    await deps.db.prepare("UPDATE media SET error_code = ? WHERE id = ?").bind(code, mediaId).run();
    return { ok: false, code };
  }
}
