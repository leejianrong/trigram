import http from "node:http";
import type { PodJob, PodResult } from "./process";
import { isAssetDocJob, type AssetDocJob, type AssetDocResult } from "./assetProcess";
import { isSceneJob, type SceneJob, type SceneResult } from "./sceneProcess";

export interface PodOptions {
  run: (job: PodJob) => Promise<PodResult>;
  /** Compiles a scene (TRI-68). Without it a scene job is refused `bad_job`. */
  runScene?: (job: SceneJob) => Promise<SceneResult>;
  /** Compiles an asset document (TRI-102). Without it such a job is refused `bad_job`. */
  runAsset?: (job: AssetDocJob) => Promise<AssetDocResult>;
  /** Jobs running at once. A request beyond that gets 429 and the server tries again later. */
  maxJobs: number;
  timeoutMs: number;
  /** Called after a job overran. Its work cannot be cancelled in-process, so the pod restarts to get a clean process. */
  onTimeout: () => void;
}

/** An ordinary job is a few URLs; a scene job lists up to 50 assets with their credit data. */
const MAX_JOB = 16_384;
const MAX_SCENE_JOB = 128 * 1024;
const isJob = (j: unknown): j is PodJob =>
  typeof j === "object" && j !== null && (["filename", "kind", "originalUrl", "modelUrl", "posterUrl"] as const).every((k) => typeof (j as Record<string, unknown>)[k] === "string");

/** The pod's only API: `POST /jobs` runs one job and answers with its result; `GET /healthz`. The caller is the app, enforced by the NetworkPolicy. */
export function createPodServer(o: PodOptions): http.Server {
  let active = 0;
  const reply = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    void res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  return http.createServer(async (req, res) => {
    if (req.url === "/healthz") return void res.writeHead(200).end("ok");
    if (req.method !== "POST" || req.url !== "/jobs") return reply(res, 404, { ok: false, code: "not_found" });
    if (active >= o.maxJobs) return reply(res, 429, { ok: false, code: "busy" }, { "retry-after": "5" });
    active++;
    try {
      let raw = "";
      for await (const chunk of req) if ((raw += chunk).length > MAX_SCENE_JOB) return reply(res, 413, { ok: false, code: "too_large" });
      let job: unknown;
      try {
        job = JSON.parse(raw);
      } catch {
        job = null;
      }
      const scene = o.runScene && isSceneJob(job) ? job : null;
      const asset = o.runAsset && isAssetDocJob(job) ? job : null;
      if (!scene && !asset && raw.length > MAX_JOB) return reply(res, 413, { ok: false, code: "too_large" });
      if (!scene && !asset && !isJob(job)) return reply(res, 400, { ok: false, code: "bad_job" });
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<{ ok: false; code: string }>((resolve) => (timer = setTimeout(() => resolve({ ok: false, code: "timeout" }), o.timeoutMs)));
      const result = await Promise.race([scene ? o.runScene!(scene) : asset ? o.runAsset!(asset) : o.run(job as PodJob), timeout]);
      clearTimeout(timer);
      reply(res, 200, result);
      if (!result.ok && result.code === "timeout") res.once("finish", o.onTimeout);
    } finally {
      active--;
    }
  });
}
