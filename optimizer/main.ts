import { createPodServer } from "./pod";
import { processJob } from "./process";
import { processSceneJob } from "./sceneProcess";
import { processAssetDocJob } from "./assetProcess";
import { renderPoster } from "./poster";

/** Entry point of the optimizer pod (TRI-50). Holds no database or bucket credentials: jobs arrive with presigned URLs. */
const allowedOrigin = process.env.ALLOWED_ORIGIN?.replace(/\/$/, "");
if (!allowedOrigin) throw new Error("Missing setting: ALLOWED_ORIGIN (the object store's address, the only host a job may reach)");
const port = Number(process.env.PORT ?? 8081);
createPodServer({
  run: (job) => processJob({ fetch, poster: renderPoster, allowedOrigin }, job),
  runScene: (job) => processSceneJob({ fetch, poster: renderPoster, allowedOrigin }, job),
  runAsset: (job) => processAssetDocJob({ fetch, poster: renderPoster, allowedOrigin }, job),
  maxJobs: Number(process.env.MAX_JOBS ?? 1),
  timeoutMs: Number(process.env.JOB_TIMEOUT_MS ?? 120_000),
  onTimeout: () => process.exit(1),
}).listen(port, () => console.log(`optimizer listening on :${port}`));
