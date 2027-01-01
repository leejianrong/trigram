import type { Db } from "../worker/api/db";
import { purgeExpiredEvidence } from "../worker/api/evidence";
import { publishDue, type PublishSummary } from "../worker/api/scheduler";

export interface SchedulerOptions {
  db: Db;
  intervalMs?: number;
  now?: () => number;
  log?: (...a: unknown[]) => void;
  tick?: (db: Db, nowMs: number) => Promise<PublishSummary>;
}

/**
 * Publishes due scheduled posts every minute (TRI-70). The timer is unref'd (it never keeps the process alive) and a tick that is still running
 * is not started twice. Errors are logged by message only. Returns `stop`, and `runOnce` for tests.
 * Run it in one replica (`SCHEDULER=off` on the others); publishDue is guarded, so two running is harmless.
 */
export function startScheduler(o: SchedulerOptions): { stop(): void; runOnce(): Promise<PublishSummary | null> } {
  const log = o.log ?? console.log;
  const tick = o.tick ?? publishDue;
  let busy = false;
  const runOnce = async (): Promise<PublishSummary | null> => {
    if (busy) return null;
    busy = true;
    try {
      const s = await tick(o.db, (o.now ?? Date.now)());
      await purgeExpiredEvidence(o.db, (o.now ?? Date.now)()).catch((e) => log("evidence purge failed:", e instanceof Error ? e.message : "unknown error")); // TRI-99
      if (s.published.length || s.rolled.length) log(`scheduler: published ${s.published.length}, rolled over ${s.rolled.length}`);
      return s;
    } catch (e) {
      log("scheduler failed:", e instanceof Error ? e.message : "unknown error");
      return null;
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void runOnce(), o.intervalMs ?? 60_000);
  timer.unref();
  return { stop: () => clearInterval(timer), runOnce };
}
