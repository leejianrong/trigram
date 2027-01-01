import { MEDIA_CACHE_CONTROL } from "../worker/cache";
import { ASSET_DOC, REMIX } from "../worker/limits";
import { validateUpload } from "../worker/validate";
import { checkDelivered } from "../worker/validate/delivered";
import { AssetDocError, compileAssetDoc } from "./compileAsset";
import { optimizeGlb } from "./optimize";
import { Fail, readCapped, type PodResult, type ProcessDeps } from "./process";

/**
 * What the server hands the pod to compile an asset document (TRI-102): presigned URLs only, like `PodJob`. The document is fetched (GET) and re-validated here,
 * the glb and its poster are PUT. `credits` are the credit lines of the asset's ancestors, made by the server from the database (ADR-0012 #6).
 */
export interface AssetDocJob {
  op: "compile_asset_doc";
  docUrl: string;
  credits: string[];
  modelUrl: string;
  posterUrl: string;
}
export type AssetDocResult = PodResult | { ok: false; code: "asset_doc_invalid"; errors: { path: string; message: string }[] };

const isStr = (v: unknown): v is string => typeof v === "string";
export function isAssetDocJob(j: unknown): j is AssetDocJob {
  const o = j as Record<string, unknown> | null;
  if (typeof o !== "object" || o === null || o.op !== "compile_asset_doc" || !["docUrl", "modelUrl", "posterUrl"].every((k) => isStr(o[k]))) return false;
  return Array.isArray(o.credits) && o.credits.length <= REMIX.maxDepth && o.credits.every((c) => isStr(c) && c.length <= 400);
}

/** Fetches the document, compiles, checks the glb with the upload validator, optimizes, checks the delivery caps, renders the poster and uploads both. Never throws. */
export async function processAssetDocJob(deps: ProcessDeps, job: AssetDocJob): Promise<AssetDocResult> {
  try {
    for (const u of [job.docUrl, job.modelUrl, job.posterUrl]) if (!u.startsWith(`${deps.allowedOrigin}/`)) throw new Fail("url_not_allowed");
    const res = await deps.fetch(job.docUrl, { redirect: "error" });
    if (!res.ok || !res.body) throw new Fail("doc_missing");
    if (Number(res.headers.get("content-length") ?? 0) > ASSET_DOC.maxBytes) throw new Fail("file_too_large");
    const text = new TextDecoder().decode(await readCapped(res, ASSET_DOC.maxBytes));
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Fail("doc_unreadable");
    }
    const { glb } = await compileAssetDoc(json, { credits: job.credits });
    const checked = await validateUpload("asset.glb", glb.length, glb);
    if (!checked.ok) throw new Fail(checked.code);
    const optimized = await optimizeGlb(glb, { anchor: true });
    const delivered = checkDelivered("asset", { ...optimized, bytes: optimized.bytes.length });
    if (!delivered.ok) throw new Fail(delivered.code);
    const poster = await deps.poster(optimized);
    for (const [url, body, type] of [[job.modelUrl, optimized.bytes, "application/octet-stream"], [job.posterUrl, poster, "image/webp"]] as const) {
      const put = await deps.fetch(url, { method: "PUT", body: body as BodyInit, headers: { "content-type": type, "cache-control": MEDIA_CACHE_CONTROL }, redirect: "error" });
      if (!put.ok) throw new Fail("publish_failed");
    }
    return { ok: true, format: "glb", bytes: optimized.bytes.length, triangles: optimized.triangles, footprint: optimized.footprint, animated: optimized.animated, has_sound: optimized.has_sound };
  } catch (e) {
    if (e instanceof AssetDocError) return { ok: false, code: "asset_doc_invalid", errors: e.errors.map(({ path, message }) => ({ path, message })) };
    return { ok: false, code: e instanceof Fail ? e.code : "compile_failed" };
  }
}
