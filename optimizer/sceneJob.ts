import { resolveAssets, sceneAssetMeta } from "../worker/api/scenes";
import { SceneError, parseSceneJson } from "../worker/validate/scene";
import { publishDelivered, type JobDeps, type JobResult, type MediaRow } from "./job";
import type { SceneJob, SceneResult } from "./sceneProcess";

const fail = async (deps: JobDeps, mediaId: string, code: string, error: unknown): Promise<JobResult> => {
  await deps.db.prepare("UPDATE media SET error_code = ? WHERE id = ?").bind(code, mediaId).run();
  await deps.db.prepare("UPDATE scene_compiles SET status = 'failed', error = ?, updated_at = ? WHERE media_id = ?").bind(JSON.stringify(error), new Date().toISOString(), mediaId).run();
  return { ok: false, code };
};

/**
 * Compiles the scene a media row points at (TRI-68): re-resolves the pinned assets, asks the pod with presigned URLs only (it has no database or bucket keys),
 * and writes the result here. A typed failure (`scene_over_budget` and the rest) is stored on `scene_compiles.error` and shown to the owner; the post is left as it was.
 * On success the post takes the media through the same state machine as an upload (`publishDelivered`: scheduling and approval are untouched).
 */
export async function runSceneJob(deps: JobDeps, row: MediaRow): Promise<JobResult> {
  const sc = await deps.db.prepare("SELECT s.id, s.doc FROM scene_compiles c JOIN scenes s ON s.id = c.scene_id WHERE c.media_id = ?").bind(row.id).first<{ id: string; doc: string }>();
  if (!sc) return { ok: false, code: "not_uploaded" };
  if (!deps.compile || !deps.presign.asset) return fail(deps, row.id, "optimize_failed", { code: "optimize_failed", message: "This deployment has no optimizer pod to compile scenes" });
  const dir = `media/${row.post_id}/${row.id}`;
  const modelKey = `${dir}/model.glb`;
  const posterKey = `${dir}/poster.webp`;
  let result: SceneResult;
  try {
    const scene = parseSceneJson(sc.doc);
    const { found, missing } = await resolveAssets(deps.db, scene);
    if (missing.length) {
      const m = missing[0]!;
      return fail(deps, row.id, "asset_missing", new SceneError("asset_missing", `Instance "${m.instance}" uses ${m.asset}@${m.version}: ${m.reason}`, { instance: m.instance, asset: `${m.asset}@${m.version}` }).toJSON());
    }
    const job: SceneJob = {
      op: "compile_scene",
      sceneUrl: await deps.presign.original(row.original_key),
      assets: await Promise.all(found.map(async (a) => ({ key: a.key, url: await deps.presign.asset!(a.optimized_key), bytes: a.bytes, meta: sceneAssetMeta(a) }))),
      modelUrl: await deps.presign.publish(modelKey),
      posterUrl: await deps.presign.publish(posterKey),
    };
    result = await deps.compile(job);
  } catch (e) {
    if (e instanceof SceneError) return fail(deps, row.id, e.code, e.toJSON());
    result = { ok: false, code: "optimize_failed" };
  }
  if (!result.ok) return fail(deps, row.id, result.code, result.error ?? { code: result.code, message: `The compile failed (${result.code})` });
  await deps.db.prepare("UPDATE media SET optimized_key = ?, poster_key = ?, format = 'glb', bytes_optimized = ?, triangles = ?, animated = ?, has_sound = ?, error_code = NULL WHERE id = ?")
    .bind(modelKey, posterKey, result.bytes, result.triangles, result.report.kept_nodes > 0 ? 1 : 0, null, row.id).run();
  // ADR-0014 #1: a world made of CC-BY-SA assets defaults to CC-BY-SA, once, on its first compile. Legal enforcement beyond the default is an open question (docs/scenes.md).
  const post = await deps.db.prepare("SELECT license FROM posts WHERE id = ?").bind(row.post_id).first<{ license: string }>();
  const first = !(await deps.db.prepare("SELECT 1 AS x FROM scene_compiles c JOIN media m ON m.id = c.media_id WHERE m.post_id = ? AND c.status = 'ok'").bind(row.post_id).first());
  const defaulted = result.report.share_alike && first && (post?.license === "CC0-1.0" || post?.license === "CC-BY-4.0");
  if (defaulted) await deps.db.prepare("UPDATE posts SET license = 'CC-BY-SA-4.0' WHERE id = ?").bind(row.post_id).run();
  await deps.db.prepare("UPDATE scene_compiles SET status = 'ok', error = NULL, report = ?, licence_defaulted = ?, updated_at = ? WHERE media_id = ?").bind(JSON.stringify(result.report), defaulted ? 1 : 0, new Date().toISOString(), row.id).run();
  const held = await publishDelivered(deps.db, row.post_id, row.id, deps.now?.());
  return { ok: true, bytes: result.bytes, ...(held ? { held } : {}) };
}
