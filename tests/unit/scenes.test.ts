import { describe, expect, it, vi } from "vitest";
import { optimizeAfterUpload } from "../../server/optimizeQueue";
import { runJob } from "../../optimizer/job";
import { processSceneJob, type SceneJob, type SceneResult } from "../../optimizer/sceneProcess";
import { SCENE } from "../../worker/limits";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { testDb } from "../helpers/d1";
import { fakeStore, presign, STORE } from "../helpers/objectStore";
import { glb, read } from "../helpers/sceneGlb";

const T0 = Date.parse("2027-03-01T08:00:00Z");
type Compile = (job: SceneJob) => Promise<SceneResult>;

function setup(o: { compile?: Compile; pod?: boolean } = {}) {
  const db = testDb();
  const store = fakeStore();
  db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('root', 'root', 'Root')");
  db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'Botty', 'agent', 'root')");
  const jobs: SceneJob[] = [];
  const compile: Compile = o.compile ?? (async (job) => (jobs.push(job), processSceneJob({ fetch: store.fetch, poster: async () => new Uint8Array([1]), allowedOrigin: STORE }, job)));
  const queue = optimizeAfterUpload({ db, presign, optimize: async () => { throw new Error("not used"); }, compile: async (j) => (jobs.push(j), compile(j)), log: () => {} });
  const uploads = store.uploads;
  const env: ApiEnv = { DB: db, UPLOADS: uploads, DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "k", now: () => T0, ...(o.pod === false ? {} : { afterUpload: queue.enqueue }) };
  return { db, env, store, queue, jobs, uploads };
}
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), headers: { "cf-connecting-ip": "1.1.1.1", ...(user ? { "x-dev-user": user } : {}), ...headers } }), e.env);
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const body = async <T = Record<string, any>>(r: Response): Promise<T> => (await r.json()) as T; // eslint-disable-line @typescript-eslint/no-explicit-any

let n = 0;
/** A delivered library asset (asset row, media row and the real glb bytes in the fake public bucket). */
async function libraryAsset(e: E, parts: Parameters<typeof glb>[0], o: { licence?: string; title?: string; owner?: string } = {}): Promise<string> {
  const pid = `p${++n}`;
  const mid = `m${n}`;
  const key = `media/${pid}/${mid}/model.glb`;
  const bytes = await glb(parts);
  await e.store.publicMedia.put(key, bytes);
  e.db.raw.exec(`INSERT OR IGNORE INTO users (id, handle, display_name) VALUES ('${o.owner ?? "lib"}', '${o.owner ?? "lib"}', 'Lib Author')`);
  e.db.raw.exec(`INSERT INTO posts (id, owner_id, kind, title, license, status) VALUES ('${pid}', '${o.owner ?? "lib"}', 'asset', '${o.title ?? `Prop ${n}`}', '${o.licence ?? "CC-BY-4.0"}', 'published')`);
  e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES ('${mid}', '${pid}', 'uploads/x', 1, '${key}', 'media/${pid}/${mid}/poster.webp', 'glb', ${bytes.length})`);
  e.db.raw.exec(`INSERT INTO assets (id, version, post_id, owner_id, title, licence, credit_author, kind, footprint_w, footprint_d, footprint_h, tri_count, glb_media_id) VALUES ('a-${pid}', 1, '${pid}', '${o.owner ?? "lib"}', '${o.title ?? `Prop ${n}`}', '${o.licence ?? "CC-BY-4.0"}', 'Lib Author', 'human', 1, 1, 1, 2, '${mid}')`);
  return `a-${pid}`;
}
async function world(e: E, owner = "ana", extra: Record<string, unknown> = {}): Promise<string> {
  const r = await call(e, "POST", "/posts", { kind: "world", title: "My world", license: "CC-BY-4.0", ...extra }, owner);
  expect(r.status).toBe(201);
  return (await body<{ id: string }>(r)).id;
}
const sceneOf = (assets: string[], extra: Record<string, unknown> = {}) => ({ v: 1, title: "s", instances: assets.map((a, i) => ({ id: `i${i}`, asset: a, version: 1, pos: [i, 0, 0] })), ...extra });
const put = (e: E, id: string, doc: unknown, user = "ana") => call(e, "PUT", `/posts/${id}/scene`, doc, user);
const publish = (e: E, id: string, b: unknown = {}, user = "ana") => call(e, "POST", `/posts/${id}/publish-scene`, b, user);
const post = async (e: E, id: string, user?: string) => body(await call(e, "GET", `/posts/${id}`, undefined, user));

describe("migration 0012", () => {
  it("adds scenes and scene_compiles", () => {
    const { db } = setup();
    const cols = (t: string) => (db.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("scenes")).toEqual(["id", "post_id", "version", "owner_id", "doc", "created_at"]);
    expect(cols("scene_compiles")).toEqual(["scene_id", "media_id", "status", "error", "report", "licence_defaulted", "updated_at"]);
  });
});

describe("PUT/GET /posts/:id/scene", () => {
  it("is owner only: 401, 403, 404, 410, and not for an asset post", async () => {
    const e = setup();
    const id = await world(e);
    const doc = sceneOf([]);
    expect((await call(e, "PUT", `/posts/${id}/scene`, doc)).status).toBe(401);
    expect((await put(e, id, doc, "bob")).status).toBe(403);
    expect((await put(e, "nope", doc)).status).toBe(404);
    const a = await body<{ id: string }>(await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "ana"));
    expect(await code(await put(e, a.id, doc))).toBe("invalid_body");
    expect((await put(e, id, doc)).status).toBe(201);
    e.db.raw.exec(`UPDATE posts SET status = 'removed' WHERE id = '${id}'`);
    expect((await put(e, id, doc)).status).toBe(410);
  });

  it("refuses a body over the cap from Content-Length without reading it, and while reading when the header lies or is missing", async () => {
    const e = setup();
    const id = await world(e);
    const pulled = vi.fn();
    const stream = (chunks: number) => new ReadableStream({ pull(c) { pulled(); if (pulled.mock.calls.length > chunks) return c.close(); c.enqueue(new Uint8Array(64 * 1024).fill(32)); } }, { highWaterMark: 0 });
    const send = (headers: Record<string, string>, s: ReadableStream) => handleApi(new Request(`https://t.example/api/v1/posts/${id}/scene`, { method: "PUT", body: s, headers: { "x-dev-user": "ana", ...headers }, duplex: "half" } as RequestInit), e.env);
    const declared = await send({ "content-length": String(SCENE.maxDocBytes + 1) }, stream(1));
    expect(declared.status).toBe(413);
    expect(pulled).not.toHaveBeenCalled();
    const lying = await send({ "content-length": "10" }, stream(1000));
    expect(lying.status).toBe(413);
    expect(pulled.mock.calls.length).toBeLessThan(10); // stopped after the cap, did not drain 64 MB
  });

  it("validates with the shared validator: field path and typed errors", async () => {
    const e = setup();
    const id = await world(e);
    const r = await put(e, id, { v: 1, instances: [{ id: "a", asset: "abc", version: "latest", pos: [0, 0, 0] }] });
    expect(r.status).toBe(422);
    expect((await body(r)).error).toMatchObject({ code: "scene_invalid", path: "instances[0].version" });
    const many = await put(e, id, { v: 1, instances: Array.from({ length: SCENE.maxInstances + 1 }, (_, i) => ({ id: `x${i}`, asset: "abc", version: 1, pos: [0, 0, 0] })) });
    expect((await body(many)).error).toMatchObject({ code: "scene_over_budget", budget: "objects", limit: SCENE.maxInstances });
    expect(e.db.raw.prepare("SELECT COUNT(*) AS n FROM scenes").get()).toEqual({ n: 0 });
  });

  it("versions are immutable: every PUT adds a row, old ones are untouched and readable", async () => {
    const e = setup();
    const id = await world(e);
    const a = await libraryAsset(e, [{}]);
    expect(await body(await put(e, id, sceneOf([a])))).toMatchObject({ version: 1 });
    const first = e.db.raw.prepare("SELECT doc FROM scenes WHERE version = 1").get();
    expect(await body(await put(e, id, { ...sceneOf([a, a]), title: "two" }))).toMatchObject({ version: 2 });
    expect(e.db.raw.prepare("SELECT doc FROM scenes WHERE version = 1").get()).toEqual(first);
    expect((await body(await call(e, "GET", `/posts/${id}/scene`, undefined, "ana"))).scene.instances).toHaveLength(2);
    expect((await body(await call(e, "GET", `/posts/${id}/scene?version=1`, undefined, "ana"))).scene.instances).toHaveLength(1);
    expect(await code(await call(e, "PUT", `/posts/${id}/scene`, "not json", "ana"))).toBe("scene_invalid");
  });

  it("GET: a draft is the owner's; everyone else gets the latest compiled version once published", async () => {
    const e = setup();
    const id = await world(e);
    const a = await libraryAsset(e, [{}]);
    await put(e, id, sceneOf([a]));
    expect((await call(e, "GET", `/posts/${id}/scene`, undefined, "bob")).status).toBe(404);
    expect((await call(e, "GET", `/posts/${id}/scene`)).status).toBe(404);
    expect((await publish(e, id)).status).toBe(202);
    await e.queue.idle();
    await put(e, id, { ...sceneOf([a, a]), title: "draft edit" });
    const seen = await body(await call(e, "GET", `/posts/${id}/scene`, undefined, "bob"));
    expect(seen).toMatchObject({ version: 1, scene: { title: "s" } });
    expect((await call(e, "GET", `/posts/${id}/scene?version=1`, undefined, "bob")).status).toBe(403);
    expect((await call(e, "GET", `/posts/${id}/scene`, undefined, "ana")).status).toBe(200);
  });
});

describe("POST /posts/:id/publish-scene", () => {
  it("answers 501 not_supported where there is no pod (the Worker)", async () => {
    const e = setup({ pod: false });
    const id = await world(e);
    await put(e, id, sceneOf([]));
    const r = await publish(e, id);
    expect(r.status).toBe(501);
    expect(await code(r)).toBe("not_supported");
    expect(e.db.raw.prepare("SELECT COUNT(*) AS n FROM media").get()).toEqual({ n: 0 });
  });

  it("is owner only and needs a scene", async () => {
    const e = setup();
    const id = await world(e);
    expect((await call(e, "POST", `/posts/${id}/publish-scene`, {})).status).toBe(401);
    expect((await publish(e, id, {}, "bob")).status).toBe(403);
    expect((await publish(e, "nope")).status).toBe(404);
    expect((await publish(e, id)).status).toBe(404); // no scene yet
  });

  it("422 asset_unavailable names every unknown, removed, withdrawn or undelivered asset", async () => {
    const e = setup();
    const id = await world(e);
    const ok = await libraryAsset(e, [{}]);
    const removed = await libraryAsset(e, [{}]);
    const withdrawn = await libraryAsset(e, [{}]);
    const undelivered = await libraryAsset(e, [{}]);
    e.db.raw.exec(`UPDATE assets SET removed_at = 'x' WHERE id = '${removed}'; UPDATE assets SET in_library = 0 WHERE id = '${withdrawn}'; UPDATE media SET optimized_key = NULL WHERE id = 'm${undelivered.slice(3)}'`);
    await put(e, id, sceneOf([ok, "a-unknown", removed, withdrawn, undelivered]));
    const r = await publish(e, id);
    expect(r.status).toBe(422);
    const err = (await body(r)).error;
    expect(err.code).toBe("asset_unavailable");
    expect(err.unavailable.map((u: { instance: string; reason: string }) => [u.instance, u.reason])).toEqual([["i1", "no such asset version"], ["i2", "removed"], ["i3", "not in the library"], ["i4", "not delivered yet"]]);
    expect(e.db.raw.prepare("SELECT COUNT(*) AS n FROM media WHERE filename = 'scene.json'").get()).toEqual({ n: 0 });
  });

  it("an asset with a non-library licence is never in the library, so a scene cannot use it", async () => {
    const e = setup();
    const id = await world(e);
    await put(e, id, sceneOf(["a-nc-asset"]));
    expect(await code(await publish(e, id))).toBe("asset_unavailable");
  });

  it("enqueues a job with presigned URLs only, compiles in the pod and publishes the world with its credits", async () => {
    const e = setup();
    const id = await world(e);
    const a = await libraryAsset(e, [{ colour: [1, 0, 0, 1] }, { colour: [0, 1, 0, 1], at: [0, 1, 0] }], { title: "Barrel", licence: "CC0-1.0" });
    const b = await libraryAsset(e, [{ colour: [1, 0, 0, 1] }], { title: "Crate", licence: "CC-BY-4.0" });
    await put(e, id, sceneOf([a, a, a, b, b], { sky: { top: "#101010", bottom: "#202020" } }));
    const r = await publish(e, id);
    expect(r.status).toBe(202);
    const started = await body(r);
    expect(started).toMatchObject({ scene_version: 1, compile: { status: "pending" }, post: { status: "draft", compile: { status: "pending" } } });
    await e.queue.idle();
    const job = e.jobs[0]!;
    expect(job.op).toBe("compile_scene");
    expect([job.sceneUrl, job.modelUrl, job.posterUrl, ...job.assets.map((x) => x.url)].every((u) => u.startsWith(`${STORE}/`))).toBe(true);
    expect(job.assets.map((x) => x.key)).toEqual([`${a}@1`, `${b}@1`]);
    expect(JSON.stringify(job)).not.toMatch(/secret|password|token/i);
    const p = await post(e, id, "ana");
    expect(p).toMatchObject({ status: "published", compile: { status: "ok", scene_version: 1 }, share_alike: false, media: { format: "glb" } });
    expect(p.credits.map((c: { title: string }) => c.title)).toEqual(["Barrel", "Crate"]);
    expect(p.credits[0]).toMatchObject({ asset_id: a, licence: "CC0-1.0", credit_line: "Barrel by Lib Author, CC0 1.0" });
    const stranger = await post(e, id, "bob");
    expect(stranger.compile).toBeUndefined();
    expect(stranger.credits).toHaveLength(2);
    // the compiled glb is in the public bucket and is one draw call per material
    const out = await read(new Uint8Array(await (await e.store.publicMedia.get(`media/${id}/${started.media_id}/model.glb`))!.arrayBuffer()));
    expect(out.getRoot().listMaterials()).toHaveLength(2);
    const report = JSON.parse((e.db.raw.prepare("SELECT report FROM scene_compiles").get() as { report: string }).report);
    expect(report).toMatchObject({ draw_calls_before: 8, draw_calls_after: 2, instances: 5 });
  });

  it("a CC-BY-SA asset flags share_alike and defaults the world's licence once", async () => {
    const e = setup();
    const id = await world(e);
    const sa = await libraryAsset(e, [{}], { licence: "CC-BY-SA-4.0" });
    await put(e, id, sceneOf([sa]));
    await publish(e, id);
    await e.queue.idle();
    expect(await post(e, id, "ana")).toMatchObject({ share_alike: true, licence_defaulted: true, license: "CC-BY-SA-4.0" });
    e.db.raw.exec(`UPDATE posts SET license = 'CC0-1.0' WHERE id = '${id}'`); // the creator changes it back; a later compile does not override
    await put(e, id, { ...sceneOf([sa]), title: "v2" });
    await publish(e, id);
    await e.queue.idle();
    expect((await post(e, id, "ana")).license).toBe("CC0-1.0");
  });

  it("a failed compile stores the typed error: the owner sees it, others do not, and the post is unchanged", async () => {
    const error = { code: "scene_over_budget", message: "over", budget: "triangles", value: 400000, limit: 300000, suggestion: "Remove instances" };
    const e = setup({ compile: async () => ({ ok: false, code: "scene_over_budget", error: error as never }) });
    const id = await world(e);
    const a = await libraryAsset(e, [{}]);
    await put(e, id, sceneOf([a]));
    await publish(e, id);
    await e.queue.idle();
    const mine = await post(e, id, "ana");
    expect(mine).toMatchObject({ status: "draft", media: null, compile: { status: "failed", scene_version: 1, error } });
    expect((await call(e, "GET", `/posts/${id}`, undefined, "bob")).status).toBe(404); // a draft is private
    e.db.raw.exec(`UPDATE posts SET status = 'published' WHERE id = '${id}'`);
    expect((await post(e, id, "bob")).compile).toBeUndefined();
    expect((await post(e, id)).compile).toBeUndefined();
    expect(e.db.raw.prepare("SELECT error_code FROM media WHERE filename = 'scene.json'").get()).toEqual({ error_code: "scene_over_budget" });
    // a failed compile can be tried again
    expect((await publish(e, id)).status).toBe(202);
  });

  it("a real over-budget scene fails in the pod code path without producing a file", async () => {
    const e = setup();
    const id = await world(e);
    const a = await libraryAsset(e, [{}]);
    e.db.raw.exec(`UPDATE assets SET tri_count = 100000 WHERE id = '${a}'`);
    await put(e, id, sceneOf([a, a, a, a]));
    await publish(e, id);
    await e.queue.idle();
    expect((await post(e, id, "ana")).compile).toMatchObject({ status: "failed", error: { code: "scene_over_budget", budget: "triangles", value: 400000, limit: 300000 } });
    expect(e.store.requests.filter((r) => r.method === "PUT")).toEqual([]);
  });

  it("a pod that is down is a failed compile, not a crash; double publish is 409", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const e = setup({ compile: async () => { await gate; throw new Error("ECONNREFUSED"); } });
    const id = await world(e);
    const a = await libraryAsset(e, [{}]);
    await put(e, id, sceneOf([a]));
    await publish(e, id);
    expect((await publish(e, id)).status).toBe(409);
    release();
    await e.queue.idle();
    expect((await post(e, id, "ana")).compile).toMatchObject({ status: "failed", error: { code: "optimize_failed" } });
  });

  it("respects scheduling: a scheduled world stays a draft after a good compile, and an agent's needs approval to publish", async () => {
    const e = setup();
    const at = "2027-03-02T09:00:00Z";
    const id = await world(e, "ana", { publish_at: at });
    const a = await libraryAsset(e, [{}]);
    await put(e, id, sceneOf([a]));
    await publish(e, id);
    await e.queue.idle();
    expect(await post(e, id, "ana")).toMatchObject({ status: "draft", publish_at: "2027-03-02T09:00:00.000Z", compile: { status: "ok" }, media: { format: "glb" } });
    // the same scheduler as everything else decides: an agent's post is not published without approval
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot2', 'bot2', 'Bot2', 'agent', 'root')");
    const bid = await world(e, "bot2", { publish_at: at });
    await put(e, bid, sceneOf([a]), "bot2");
    await publish(e, bid, {}, "bot2");
    await e.queue.idle();
    const { publishDue } = await import("../../worker/api/scheduler");
    expect((await publishDue(e.db, Date.parse("2027-03-03T00:00:00Z"))).published).toEqual([id]);
    expect((await post(e, bid, "bot2")).status).toBe("draft");
  });

  it("runJob on a scene media row runs the compile path, not the optimizer", async () => {
    const e = setup();
    const id = await world(e);
    const a = await libraryAsset(e, [{}]);
    await put(e, id, sceneOf([a]));
    const mid = (await body(await publish(e, id))).media_id;
    await e.queue.idle();
    const optimize = vi.fn();
    const again = await runJob({ db: e.db, presign: { ...presign }, optimize: optimize as never, compile: async () => ({ ok: false, code: "x" }) }, mid);
    expect(again.ok).toBe(false);
    expect(optimize).not.toHaveBeenCalled();
  });
});

describe("processSceneJob (pod side)", () => {
  const meta = { id: "a-x", version: 1, title: "t", author: "a", licence: "CC0-1.0", credit_line: "t by a" };
  const base = { op: "compile_scene" as const, sceneUrl: `${STORE}/uploads/s.json`, modelUrl: `${STORE}/media/m.glb`, posterUrl: `${STORE}/media/p.webp` };
  const deps = (f: typeof fetch) => ({ fetch: f, poster: async () => new Uint8Array([1]), allowedOrigin: STORE });

  it("refuses a URL outside the object store before any request", async () => {
    const f = vi.fn();
    expect(await processSceneJob(deps(f as never), { ...base, assets: [{ key: "a-x@1", url: "http://169.254.169.254/x", bytes: 10, meta }] })).toEqual({ ok: false, code: "url_not_allowed" });
    expect(f).not.toHaveBeenCalled();
  });

  it("an asset declared far over the cap is refused without fetching it", async () => {
    const st = fakeStore();
    await st.uploads.put("s.json", new TextEncoder().encode(JSON.stringify(sceneOf(["a-x"]))));
    const r = await processSceneJob(deps(st.fetch), { ...base, assets: [{ key: "a-x@1", url: `${STORE}/media/a.glb`, bytes: 4_000_000_000, meta }] });
    expect(r).toMatchObject({ ok: false, code: "scene_over_budget", error: { budget: "asset_bytes" } });
    expect(st.requests.map((x) => x.url)).toEqual([`${STORE}/uploads/s.json`]);
  });

  it("a scene document that lies about its size is cut off at the cap", async () => {
    const big = (async () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(64 * 1024)) }))) as unknown as typeof fetch;
    expect(await processSceneJob(deps(big), { ...base, assets: [] })).toEqual({ ok: false, code: "file_too_large" });
  });
});

describe("a sanctioned owner's scene compile (TRI-99)", () => {
  for (const kind of ["suspend", "ban"]) {
    it(`${kind}: the compile completes, the media is kept, the world stays a draft (held)`, async () => {
      const real: Compile = async (job) => processSceneJob({ fetch: e.store.fetch, poster: async () => new Uint8Array([1]), allowedOrigin: STORE }, job);
      const e: E = setup({ compile: async (j) => { e.db.raw.prepare("INSERT INTO sanctions (id, user_id, kind, reason, starts_at, ends_at, issued_by) VALUES ('s1', 'ana', ?, 'r', '2020-01-01T00:00:00.000Z', ?, 'root')").run(kind, kind === "ban" ? null : "2099-01-01T00:00:00.000Z"); return real(j); } });
      const id = await world(e);
      const a = await libraryAsset(e, [{ colour: [1, 0, 0, 1] }]);
      await put(e, id, sceneOf([a]));
      expect((await publish(e, id)).status).toBe(202);
      await e.queue.idle();
      expect(e.db.raw.prepare("SELECT status, held_for_sanction AS held FROM posts WHERE id = ?").get(id)).toEqual({ status: "draft", held: 1 });
      expect(e.db.raw.prepare("SELECT optimized_key FROM media WHERE post_id = ?").get(id)).toMatchObject({ optimized_key: expect.stringContaining("model.glb") });
    });
  }
});
