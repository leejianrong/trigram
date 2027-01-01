import type { Db } from "../worker/api/db";
import type { PodJob, PodResult } from "./process";
import { syncLibrary } from "../worker/api/library";
import { activeSanction } from "../worker/api/sanctions";
import { runAssetDocJob } from "./assetJob";
import type { AssetDocJob, AssetDocResult } from "./assetProcess";
import { runSceneJob } from "./sceneJob";
import type { SceneJob, SceneResult } from "./sceneProcess";

export interface JobDeps {
  db: Db;
  /** Runs the heavy part (fetch, validate, optimize, poster, upload) somewhere isolated: the optimizer pod (`server/optimizerClient.ts`). */
  optimize: (job: PodJob) => Promise<PodResult>;
  /** Presigned GET for an original key, and presigned PUT for a key in the public bucket. */
  presign: { original: (key: string) => Promise<string>; publish: (key: string) => Promise<string>; /** GET of a delivered file in the public bucket (an asset glb a scene is built from). */ asset?: (key: string) => Promise<string> };
  /** Compiles a scene in the pod (TRI-68). Unset (a deployment without the pod): scene jobs fail `optimize_failed`. */
  compile?: (job: SceneJob) => Promise<SceneResult>;
  /** Compiles an asset document in the pod (TRI-102). Unset: those jobs fail `optimize_failed`. */
  compileAsset?: (job: AssetDocJob) => Promise<AssetDocResult>;
  /** Clock in ms (tests). */
  now?: () => number;
}

/** `held`: the delivery succeeded but the post was not published because its owner is suspended or banned (TRI-99); it goes live by itself once the sanction ends. */
export interface JobResult { ok: boolean; code?: string; bytes?: number; held?: "owner_sanctioned" }

export interface MediaRow { id: string; post_id: string; original_key: string; filename: string; bytes_original: number; uploaded_at: string | null }

/**
 * Optimizes one uploaded original and publishes it. The pod does the work and writes the public files; this keeps the database writes,
 * so the pod needs no credentials. Failure stores an error code on the media row and leaves the post a draft. A failed job can be run again.
 */
export async function runJob(deps: JobDeps, mediaId: string): Promise<JobResult> {
  const row = await deps.db.prepare("SELECT * FROM media WHERE id = ?").bind(mediaId).first<MediaRow>();
  if (!row?.uploaded_at) return { ok: false, code: "not_uploaded" };
  if (row.original_key.startsWith("scenes/")) return runSceneJob(deps, row);
  if (row.original_key.startsWith("assetdocs/")) return runAssetDocJob(deps, row);
  const dir = `media/${row.post_id}/${row.id}`;
  const modelKey = `${dir}/model.${row.filename.toLowerCase().endsWith(".glb") ? "glb" : "spz"}`;
  const posterKey = `${dir}/poster.webp`;
  const post = await deps.db.prepare("SELECT kind FROM posts WHERE id = ?").bind(row.post_id).first<{ kind: "world" | "asset" }>();
  let result: PodResult;
  try {
    result = await deps.optimize({
      filename: row.filename,
      kind: post?.kind ?? "asset",
      originalUrl: await deps.presign.original(row.original_key),
      modelUrl: await deps.presign.publish(modelKey),
      posterUrl: await deps.presign.publish(posterKey),
    });
  } catch {
    result = { ok: false, code: "optimize_failed" };
  }
  if (!result.ok) {
    await deps.db.prepare("UPDATE media SET error_code = ? WHERE id = ?").bind(result.code, mediaId).run();
    return { ok: false, code: result.code };
  }
  await deps.db
    .prepare("UPDATE media SET optimized_key = ?, poster_key = ?, format = ?, bytes_optimized = ?, triangles = ?, splats = ?, footprint_w = ?, footprint_d = ?, footprint_h = ?, animated = ?, has_sound = ?, error_code = NULL WHERE id = ?")
    .bind(modelKey, posterKey, result.format, result.bytes, result.triangles ?? null, result.splats ?? null, result.footprint?.w ?? null, result.footprint?.d ?? null, result.footprint?.h ?? null, result.animated === undefined ? null : result.animated ? 1 : 0, result.has_sound === undefined ? null : result.has_sound ? 1 : 0, row.id)
    .run();
  const held = await publishDelivered(deps.db, row.post_id, row.id, deps.now?.());
  await syncLibrary(deps.db, row.post_id); // an eligible asset post gets a new library version for this glb (scheduled posts: listed once published)
  return { ok: true, bytes: result.bytes, ...(held ? { held } : {}) };
}

/**
 * The post takes the delivered media; unscheduled posts publish, a changed file needs a fresh approval (TRI-70). An owner who is suspended or banned (TRI-99)
 * keeps the media but the post stays a draft, flagged `held_for_sanction`; the scheduler tick publishes it once no sanction is in force. Returns the hold reason, if any.
 */
export async function publishDelivered(db: Db, postId: string, mediaId: string, nowMs = Date.now()): Promise<"owner_sanctioned" | undefined> {
  const owner = await db.prepare("SELECT owner_id, created_by FROM posts WHERE id = ?").bind(postId).first<{ owner_id: string; created_by: string | null }>();
  const hold = owner && ((await activeSanction(db, owner.owner_id, nowMs)) || (owner.created_by && (await activeSanction(db, owner.created_by, nowMs)))) ? 1 : 0; // the member who published under a group counts too (ADR-0016)
  await db.prepare("UPDATE posts SET status = CASE WHEN publish_at IS NULL AND ? = 0 THEN 'published' ELSE status END, held_for_sanction = CASE WHEN publish_at IS NULL AND ? = 1 AND status = 'draft' THEN 1 ELSE held_for_sanction END, approved_at = CASE WHEN media_id = ? THEN approved_at ELSE NULL END, approved_by = CASE WHEN media_id = ? THEN approved_by ELSE NULL END, media_id = ?, version = version + 1 WHERE id = ? AND status != 'removed'").bind(hold, hold, mediaId, mediaId, mediaId, postId).run();
  return hold ? "owner_sanctioned" : undefined;
}
