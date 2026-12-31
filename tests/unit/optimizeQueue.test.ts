import { describe, expect, it } from "vitest";
import { optimizeAfterUpload } from "../../server/optimizeQueue";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { makeGlb, meshJson } from "../helpers/glb";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";
import { fakeStore, presign } from "../helpers/objectStore";
import type { PodJob } from "../../optimizer/process";

function setup() {
  const db = testDb();
  const store = fakeStore();
  db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('u1', 'ana', 'Ana')");
  db.raw.exec("INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('p1', 'u1', 'asset', 'T', 'CC0-1.0')");
  const add = async (id: string) => {
    const key = `uploads/p1/${id}/original.glb`;
    await store.uploads.put(key, new Uint8Array([1]));
    db.raw.prepare("INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at) VALUES (?, 'p1', ?, 'a.glb', 1, '2026-12-30T00:00:00Z')").run(id, key);
  };
  const row = (id: string) => db.raw.prepare("SELECT error_code, optimized_key, bytes_optimized FROM media WHERE id = ?").get(id) as Record<string, unknown>;
  const status = () => (db.raw.prepare("SELECT status FROM posts WHERE id = 'p1'").get() as { status: string }).status;
  return { db, store, add, row, status };
}
const flush = (q: { idle: () => Promise<void> }) => q.idle();

describe("optimizeAfterUpload", () => {
  it("writes the pod's success to the database, and the pod only ever saw presigned URLs", async () => {
    const { db, add, row, status } = setup();
    await add("m1");
    const jobs: PodJob[] = [];
    const q = optimizeAfterUpload({
      db, presign,
      optimize: async (job) => (jobs.push(job), { ok: true, format: "glb", bytes: 10, triangles: 4 }),
    });
    q.enqueue("m1");
    await flush(q);
    expect(jobs[0]).toMatchObject({ filename: "a.glb", kind: "asset", originalUrl: expect.stringContaining("/uploads/p1/m1/original.glb"), modelUrl: expect.stringContaining("media/p1/m1/model.glb"), posterUrl: expect.stringContaining("media/p1/m1/poster.webp") });
    expect(row("m1")).toMatchObject({ error_code: null, optimized_key: "media/p1/m1/model.glb", bytes_optimized: 10 });
    expect(status()).toBe("published");
  });

  it("a pod that is down becomes optimize_failed, not a crash", async () => {
    const { db, add, row, status } = setup();
    await add("m1");
    const q = optimizeAfterUpload({ db, presign, optimize: async () => { throw new Error("ECONNREFUSED"); } });
    q.enqueue("m1");
    await flush(q);
    expect(row("m1").error_code).toBe("optimize_failed");
    expect(status()).toBe("draft");
  });

  it("a database failure is logged, never an unhandled rejection", async () => {
    const { db, add } = setup();
    await add("m1");
    const logs: unknown[] = [];
    const broken = { ...db, prepare: () => { throw new Error("db gone"); } } as unknown as typeof db;
    const q = optimizeAfterUpload({ db: broken, presign, optimize: async () => ({ ok: true, format: "glb", bytes: 1 }), log: (...a) => logs.push(a) });
    q.enqueue("m1");
    await flush(q);
    expect(logs.length).toBeGreaterThan(0);
  });

  it("runs at most `concurrency` jobs at once and marks overflow beyond the cap optimize_failed", async () => {
    const { db, add, row } = setup();
    for (const id of ["m1", "m2", "m3", "m4"]) await add(id);
    let running = 0, peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const q = optimizeAfterUpload({
      db, presign, concurrency: 1, cap: 2,
      optimize: async () => { running++; peak = Math.max(peak, running); await gate; running--; return { ok: true, format: "glb", bytes: 1 }; },
    });
    for (const id of ["m1", "m2", "m3", "m4"]) q.enqueue(id);
    await new Promise((r) => setTimeout(r, 20));
    expect(row("m3").error_code).toBe("optimize_failed");
    expect(row("m4").error_code).toBe("optimize_failed");
    release();
    await flush(q);
    expect(peak).toBe(1);
    expect(row("m1").error_code).toBeNull();
    expect(row("m2").optimized_key).toBe("media/p1/m2/model.glb");
  });
});

describe("upload hook", () => {
  it("handleApi calls afterUpload once the original is stored, without waiting for it", async () => {
    const db = testDb();
    const seen: string[] = [];
    const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", afterUpload: (id) => void seen.push(id) };
    const call = (method: string, path: string, body?: BodyInit | Uint8Array, headers: Record<string, string> = {}) =>
      handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body as BodyInit, headers: { "x-dev-user": "ana", ...headers } }), env);
    const post = await (await call("POST", "/posts", JSON.stringify({ kind: "asset", title: "T", license: "CC0-1.0" }))).json();
    const glb = makeGlb(meshJson(1));
    const m = await (await call("POST", `/posts/${post.id}/media`, JSON.stringify({ filename: "a.glb", bytes: glb.length }))).json();
    const res = await call("PUT", `/media/${m.media_id}/content`, glb, { "content-length": String(glb.length) });
    expect(res.status).toBe(200);
    expect(seen).toEqual([m.media_id]);
  });
});
