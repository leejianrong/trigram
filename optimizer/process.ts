import { MEDIA_CACHE_CONTROL } from "../worker/cache";
import { LIMITS, validateUpload } from "../worker/validate";
import { checkDelivered } from "../worker/validate/delivered";
import { optimizeGlb, toSpz, type Measured, type Optimized } from "./optimize";

/** What the server hands the pod (ADR-0011, TRI-50): names and presigned URLs. No bucket credentials, no database access. */
export interface PodJob {
  filename: string;
  /** The post's kind: worlds and assets have different delivery caps. */
  kind: "world" | "asset";
  /** Presigned GET for the original. */
  originalUrl: string;
  /** Presigned PUTs for the outputs. The model's extension must match the upload (glb stays glb, splats become spz). */
  modelUrl: string;
  posterUrl: string;
}

export type PodResult = ({ ok: true; format: "glb" | "spz"; bytes: number; triangles?: number; splats?: number } & Partial<Measured>) | { ok: false; code: string };

export interface ProcessDeps {
  /** The only way out of the process. Tests record what it is asked to reach. */
  fetch: typeof fetch;
  /** Renders a poster (webp) for the optimized file. */
  poster: (optimized: Optimized) => Promise<Uint8Array>;
  /** Origin of the object store (Garage's Service). Every URL in a job must start with it. */
  allowedOrigin: string;
}

export class Fail extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (const reader = res.body!.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new Fail("file_too_large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Fetches the original, validates, optimizes, renders the poster and uploads both. Never throws: a failure is `{ ok: false, code }`. */
export async function processJob(deps: ProcessDeps, job: PodJob): Promise<PodResult> {
  try {
    for (const u of [job.originalUrl, job.modelUrl, job.posterUrl]) if (!u.startsWith(`${deps.allowedOrigin}/`)) throw new Fail("url_not_allowed");
    const res = await deps.fetch(job.originalUrl, { redirect: "error" });
    if (res.status === 404) throw new Fail("original_missing");
    if (!res.ok || !res.body) throw new Fail("original_unreadable");
    if (Number(res.headers.get("content-length") ?? 0) > LIMITS.maxOriginalBytes) throw new Fail("file_too_large");
    const original = await readCapped(res, LIMITS.maxOriginalBytes);

    const verdict = await validateUpload(job.filename, original.length, original);
    if (!verdict.ok) throw new Fail(verdict.code);
    const optimized = verdict.info.format === "glb" ? await optimizeGlb(original, { anchor: job.kind === "asset" }) : await toSpz(original, job.filename, verdict.info.splats ?? 0);
    const delivered = checkDelivered(job.kind, { ...optimized, bytes: optimized.bytes.length });
    if (!delivered.ok) throw new Fail(delivered.code);
    const poster = await deps.poster(optimized);

    for (const [url, body, type] of [[job.modelUrl, optimized.bytes, "application/octet-stream"], [job.posterUrl, poster, "image/webp"]] as const) {
      const put = await deps.fetch(url, { method: "PUT", body: body as BodyInit, headers: { "content-type": type, "cache-control": MEDIA_CACHE_CONTROL }, redirect: "error" });
      if (!put.ok) throw new Fail("publish_failed");
    }
    return { ok: true, format: optimized.format, bytes: optimized.bytes.length, triangles: optimized.triangles, splats: optimized.splats, footprint: optimized.footprint, animated: optimized.animated, has_sound: optimized.has_sound };
  } catch (e) {
    return { ok: false, code: e instanceof Fail ? e.code : "optimize_failed" };
  }
}
