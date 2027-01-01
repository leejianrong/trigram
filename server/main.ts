import pg from "pg";
import { handleRequest } from "../worker/app";
import { readConfig } from "./config";
import { createHttpServer } from "./http";
import { optimizeAfterUpload } from "./optimizeQueue";
import { presigner, remoteCompile, remoteCompileAsset, remoteOptimize } from "./optimizerClient";
import { migrate } from "./migrate";
import { pgDb } from "./pg";
import { startScheduler } from "./scheduler";
import { s3Bucket } from "./s3";
import { safeFetch } from "./safeFetch";
import { staticAssets } from "./static";

/** Entry point of the container (ADR-0011): the same handler the Worker runs, on Postgres and an S3 store. */
async function main(): Promise<void> {
  const cfg = readConfig(process.env);
  pg.types.setTypeParser(20, Number); // bigint (counts) as numbers
  const pool = new pg.Pool({ connectionString: cfg.databaseUrl, max: 10 });
  const client = await pool.connect();
  try {
    const applied = await migrate(client, cfg.migrationsDir);
    if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);
  } finally {
    client.release();
  }
  const db = pgDb(pool);
  let afterUpload: ((id: string) => void) | undefined;
  if (cfg.optimizerUrl && cfg.mediaBucket) {
    const queue = optimizeAfterUpload({ db, optimize: remoteOptimize({ url: cfg.optimizerUrl }), compile: remoteCompile({ url: cfg.optimizerUrl }), compileAsset: remoteCompileAsset({ url: cfg.optimizerUrl }), presign: presigner(cfg.s3, cfg.mediaBucket) });
    afterUpload = queue.enqueue;
  } else console.log("OPTIMIZER_URL is not set: uploads are stored but not processed");
  const env = { DB: db, afterUpload, UPLOADS: s3Bucket(cfg.s3), ASSETS: staticAssets(cfg.distDir), fetch: safeFetch, DEV_AUTH: cfg.devAuth ? "1" : undefined, TURNSTILE_SECRET: cfg.turnstileSecret ?? undefined, TURNSTILE_SITE_KEY: cfg.turnstileSiteKey ?? undefined, MEDIA_BASE: cfg.mediaBase ?? undefined, MEDIA_PUBLIC_BASE: cfg.mediaPublicBase ?? undefined, MEDIA_STORE: cfg.mediaBucket ? s3Bucket({ ...cfg.s3, bucket: cfg.mediaBucket }) : undefined, OPERATOR_IDS: cfg.operatorIds ?? undefined, OPERATOR_KEY: cfg.operatorKey ?? undefined };
  const server = createHttpServer({ handler: (req) => handleRequest(req, env), ready: async () => void (await pool.query("SELECT 1")), publicOrigin: cfg.publicOrigin });
  server.listen(cfg.port, () => console.log(`trigram listening on :${cfg.port}`));
  const scheduler = cfg.scheduler ? startScheduler({ db }) : null;
  if (!scheduler) console.log("SCHEDULER=off: this replica does not publish scheduled posts");
  const stop = () => {
    scheduler?.stop();
    server.close(() => void pool.end().then(() => process.exit(0)));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
