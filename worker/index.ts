import { handleRequest, type AppEnv } from "./app";
import { publishDue } from "./api/scheduler";
import { purgeExpiredEvidence } from "./api/evidence";

/**
 * Cloudflare entry point. Kept until the Node server (server/) has replaced it (ADR-0011).
 * `scheduled` runs on the cron trigger in wrangler.jsonc (every minute) and publishes what is due (TRI-70).
 */
export default {
  fetch: (request: Request, env: AppEnv): Promise<Response> => handleRequest(request, env),
  scheduled: (_event: unknown, env: AppEnv, ctx: { waitUntil(p: Promise<unknown>): void }): void => {
    ctx.waitUntil(
      publishDue(env.DB, Date.now()).then(
        (s) => void (s.published.length + s.rolled.length && console.log(`scheduler: published ${s.published.length}, rolled over ${s.rolled.length}`)),
        (e) => console.error("scheduler failed", e instanceof Error ? e.message : "unknown"),
      ),
    );
    ctx.waitUntil(purgeExpiredEvidence(env.DB, Date.now()).then(() => undefined, (e) => console.error("evidence purge failed", e instanceof Error ? e.message : "unknown"))); // TRI-99: drop evidence snapshots past their retention
  },
};
