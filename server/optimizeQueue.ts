import { runJob, type JobDeps } from "../optimizer/job";

export interface QueueOptions extends JobDeps {
  /** Jobs sent to the pod at once. The pod has its own limit and answers 429 beyond it, so this stays small. */
  concurrency?: number;
  /** Jobs waiting or running before new ones are refused (marked optimize_failed; the owner can upload again). */
  cap?: number;
  log?: (...a: unknown[]) => void;
}

/**
 * Runs `runJob` in the background after an upload, a few at a time. `enqueue` never throws and never rejects: a pod that is down, busy
 * for too long or a database error ends as an `optimize_failed` code on the media row (or a log line if even that write fails).
 */
export function optimizeAfterUpload(o: QueueOptions) {
  const concurrency = o.concurrency ?? 2;
  const cap = o.cap ?? 50;
  const log = o.log ?? console.error;
  const waiting: string[] = [];
  let running = 0;
  const idleWaiters: (() => void)[] = [];
  const fail = async (id: string) => void (await o.db.prepare("UPDATE media SET error_code = 'optimize_failed' WHERE id = ?").bind(id).run());

  const pump = (): void => {
    while (running < concurrency && waiting.length) {
      const id = waiting.shift()!;
      running++;
      void runJob(o, id)
        .catch((e) => (log("optimizer job failed", id, e), fail(id).catch((e2) => log("could not record failure", id, e2))))
        .finally(() => {
          running--;
          pump();
          if (!running && !waiting.length) idleWaiters.splice(0).forEach((r) => r());
        });
    }
  };

  return {
    enqueue(id: string): void {
      if (running + waiting.length >= cap) {
        log("optimizer queue full, refusing", id);
        void fail(id).catch((e) => log("could not record failure", id, e));
        return;
      }
      waiting.push(id);
      pump();
    },
    /** Resolves when nothing is running or waiting (tests, graceful shutdown). */
    idle: (): Promise<void> => (!running && !waiting.length ? Promise.resolve() : new Promise((r) => idleWaiters.push(r))),
  };
}
