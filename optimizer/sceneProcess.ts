import { MEDIA_CACHE_CONTROL } from "../worker/cache";
import { SCENE } from "../worker/limits";
import { checkDelivered } from "../worker/validate/delivered";
import { parseSceneJson, SceneError } from "../worker/validate/scene";
import { compileScene, type AssetInput, type AssetMeta, type CompileReport } from "./compile";
import { optimizeGlb } from "./optimize";
import { Fail, readCapped, type ProcessDeps } from "./process";

/**
 * What the server hands the pod to compile a scene (TRI-68): presigned URLs only, like `PodJob`. The scene document and every asset glb are fetched with
 * a GET; the compiled glb and its poster are PUT. `assets` carries the metadata the report needs (the credit line is made by the server from the database) and the
 * size the server knows, which the pod checks against its caps before fetching a byte.
 */
export interface SceneJob {
  op: "compile_scene";
  sceneUrl: string;
  assets: { key: string; url: string; bytes: number; meta: AssetMeta }[];
  modelUrl: string;
  posterUrl: string;
}
export type SceneResult = { ok: true; format: "glb"; bytes: number; triangles: number; report: CompileReport } | { ok: false; code: string; error?: ReturnType<SceneError["toJSON"]> };

const isStr = (v: unknown): v is string => typeof v === "string";
export function isSceneJob(j: unknown): j is SceneJob {
  const o = j as Record<string, unknown> | null;
  if (typeof o !== "object" || o === null || o.op !== "compile_scene" || !["sceneUrl", "modelUrl", "posterUrl"].every((k) => isStr(o[k]))) return false;
  const list = o.assets;
  return Array.isArray(list) && list.length <= SCENE.maxAssets && list.every((a) => typeof a === "object" && a !== null && isStr(a.key) && isStr(a.url) && Number.isFinite(a.bytes) && typeof a.meta === "object" && a.meta !== null && isStr(a.meta.id) && Number.isInteger(a.meta.version));
}

/** Fetches the scene and its assets (one at a time, size-capped), compiles, optimizes, renders the poster and uploads both. Never throws. */
export async function processSceneJob(deps: ProcessDeps, job: SceneJob): Promise<SceneResult> {
  try {
    for (const u of [job.sceneUrl, job.modelUrl, job.posterUrl, ...job.assets.map((a) => a.url)]) if (!u.startsWith(`${deps.allowedOrigin}/`)) throw new Fail("url_not_allowed");
    const get = async (url: string, max: number, code: string): Promise<Uint8Array> => {
      const res = await deps.fetch(url, { redirect: "error" });
      if (res.status === 404) throw new Fail(code);
      if (!res.ok || !res.body) throw new Fail(code);
      if (Number(res.headers.get("content-length") ?? 0) > max) throw new Fail("file_too_large");
      return readCapped(res, max);
    };
    const scene = parseSceneJson(await get(job.sceneUrl, SCENE.maxDocBytes, "scene_missing"));
    const assets = new Map<string, AssetInput>();
    for (const a of job.assets) assets.set(a.key, { meta: a.meta, declaredBytes: a.bytes, glb: () => get(a.url, SCENE.maxAssetBytes, "asset_unreadable") });
    const { glb, report } = await compileScene(scene, assets, { finalize: async (raw) => (await optimizeGlb(raw)).bytes });
    const delivered = checkDelivered("world", { format: "glb", bytes: glb.length, triangles: report.triangles });
    if (!delivered.ok) throw new Fail(delivered.code);
    const poster = await deps.poster({ bytes: glb, format: "glb", triangles: report.triangles });
    for (const [url, body, type] of [[job.modelUrl, glb, "application/octet-stream"], [job.posterUrl, poster, "image/webp"]] as const) {
      const put = await deps.fetch(url, { method: "PUT", body: body as BodyInit, headers: { "content-type": type, "cache-control": MEDIA_CACHE_CONTROL }, redirect: "error" });
      if (!put.ok) throw new Fail("publish_failed");
    }
    return { ok: true, format: "glb", bytes: glb.length, triangles: report.triangles, report };
  } catch (e) {
    if (e instanceof SceneError) return { ok: false, code: e.code, error: e.toJSON() };
    return { ok: false, code: e instanceof Fail ? e.code : "compile_failed" };
  }
}
