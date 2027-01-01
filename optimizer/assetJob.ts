import { ancestors } from "../worker/api/remix";
import { syncLibrary } from "../worker/api/library";
import { publishDelivered, type JobDeps, type JobResult, type MediaRow } from "./job";
import type { AssetDocJob } from "./assetProcess";

const fail = async (deps: JobDeps, mediaId: string, code: string, error: unknown): Promise<JobResult> => {
  await deps.db.prepare("UPDATE media SET error_code = ? WHERE id = ?").bind(code, mediaId).run();
  await deps.db.prepare("UPDATE asset_docs SET status = 'failed', error = ?, updated_at = ? WHERE media_id = ?").bind(JSON.stringify(error), new Date().toISOString(), mediaId).run();
  return { ok: false, code };
};

/**
 * Compiles the asset document a media row points at (TRI-102). The pod gets presigned URLs only; this side writes the database. On success the post takes the glb like
 * any delivered asset (`publishDelivered`, then `syncLibrary` makes the library version), and the document is kept on that version (`assets.source_doc`) so it stays editable.
 * `credits` are the credit lines of the asset's ancestors, generated from the database.
 */
export async function runAssetDocJob(deps: JobDeps, row: MediaRow): Promise<JobResult> {
  const d = await deps.db.prepare("SELECT id, doc FROM asset_docs WHERE media_id = ?").bind(row.id).first<{ id: string; doc: string }>();
  if (!d) return { ok: false, code: "not_uploaded" };
  if (!deps.compileAsset) return fail(deps, row.id, "optimize_failed", { code: "optimize_failed", message: "This deployment has no optimizer pod to compile assets" });
  const dir = `media/${row.post_id}/${row.id}`;
  const modelKey = `${dir}/model.glb`;
  const posterKey = `${dir}/poster.webp`;
  const credits = (await ancestors(deps.db, row.post_id)).flatMap((e) => ("credit_line" in e ? [e.credit_line] : []));
  const job: AssetDocJob = { op: "compile_asset_doc", docUrl: await deps.presign.original(row.original_key), credits, modelUrl: await deps.presign.publish(modelKey), posterUrl: await deps.presign.publish(posterKey) };
  const result = await deps.compileAsset(job).catch(() => ({ ok: false as const, code: "optimize_failed" }));
  if (!result.ok) return fail(deps, row.id, result.code, { code: result.code, message: `The compile failed (${result.code})`, ...("errors" in result ? { errors: result.errors } : {}) });
  await deps.db
    .prepare("UPDATE media SET optimized_key = ?, poster_key = ?, format = 'glb', bytes_optimized = ?, triangles = ?, footprint_w = ?, footprint_d = ?, footprint_h = ?, animated = ?, has_sound = ?, error_code = NULL WHERE id = ?")
    .bind(modelKey, posterKey, result.bytes, result.triangles ?? null, result.footprint?.w ?? null, result.footprint?.d ?? null, result.footprint?.h ?? null, result.animated ? 1 : 0, result.has_sound ? 1 : 0, row.id)
    .run();
  await deps.db.prepare("UPDATE asset_docs SET status = 'ok', error = NULL, updated_at = ? WHERE media_id = ?").bind(new Date().toISOString(), row.id).run();
  const held = await publishDelivered(deps.db, row.post_id, row.id, deps.now?.());
  await syncLibrary(deps.db, row.post_id);
  await deps.db.prepare("UPDATE assets SET source_kind = 'doc', source_doc = ? WHERE post_id = ? AND glb_media_id = ?").bind(d.doc, row.post_id, row.id).run();
  return { ok: true, bytes: result.bytes, ...(held ? { held } : {}) };
}
