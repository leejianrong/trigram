import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { processAssetDocJob, type AssetDocJob, type AssetDocResult } from "../../optimizer/assetProcess";
import { createPodServer } from "../../optimizer/pod";
import { optimizeAfterUpload } from "../../server/optimizeQueue";
import { ASSET_DOC, RATE } from "../../worker/limits";
import { syncLibrary } from "../../worker/api/library";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { testDb } from "../helpers/d1";
import { fakeStore, presign, STORE, url } from "../helpers/objectStore";
import { read } from "../helpers/sceneGlb";

const T0 = Date.parse("2027-03-01T08:00:00Z");
const part = (o: Record<string, unknown> = {}) => ({ id: "p1", prim: "box", size: [1, 1, 1], pos: [0, 0.5, 0], rot: [0, 0, 0], colour: "#aa8844", ...o });
const DOC = { v: 1, name: "Mill", parts: [part(), part({ id: "blade", group: "sails", pos: [0, 2, 0] })], groups: [{ id: "sails", pivot: [0, 2, 0], behavior: "spin z 30" }] };

type Compile = (job: AssetDocJob) => Promise<AssetDocResult>;
function setup(o: { compileAsset?: Compile; pod?: boolean; noop?: boolean } = {}) {
  const db = testDb();
  const store = fakeStore();
  const jobs: AssetDocJob[] = [];
  const real: Compile = (job) => processAssetDocJob({ fetch: store.fetch, poster: async () => new Uint8Array([1]), allowedOrigin: STORE }, job);
  const queue = optimizeAfterUpload({ db, presign, optimize: async () => { throw new Error("not used"); }, compileAsset: async (j) => (jobs.push(j), (o.compileAsset ?? real)(j)), log: () => {} });
  const enqueued: string[] = [];
  const afterUpload = o.noop ? (id: string) => void enqueued.push(id) : queue.enqueue;
  const env: ApiEnv = { DB: db, UPLOADS: store.uploads, DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "k", now: () => T0, ...(o.pod === false ? {} : { afterUpload }) };
  return { db, env, store, queue, jobs, enqueued };
}
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), headers: { "cf-connecting-ip": "1.1.1.1", ...(user ? { "x-dev-user": user } : {}), ...headers } }), e.env);
const body = async <T = Record<string, any>>(r: Response): Promise<T> => (await r.json()) as T; // eslint-disable-line @typescript-eslint/no-explicit-any
const err = async (r: Response) => (await body<{ error: { code: string; errors?: { path: string }[]; retry_after?: number } }>(r)).error;
const q = (e: E, sql: string, ...v: (string | number)[]) => e.db.raw.prepare(sql).all(...v) as Record<string, unknown>[];

/** A draft asset post for `user`; returns its asset id. */
async function draft(e: E, user: string, o: Record<string, unknown> = {}): Promise<{ post: string; asset: string }> {
  const r = await call(e, "POST", "/posts", { kind: "asset", title: "Mill", license: "CC-BY-4.0", ...o }, user);
  expect(r.status).toBe(201);
  const { id } = await body<{ id: string }>(r);
  return { post: id, asset: `a-${id}` };
}
const put = (e: E, asset: string, doc: unknown, user = "ana") => call(e, "PUT", `/assets/${asset}/doc`, doc, user);
/** Draft, save the document, let the compile finish. */
async function made(e: E, user = "ana", o: Record<string, unknown> = {}, doc: unknown = DOC) {
  const a = await draft(e, user, o);
  const r = await put(e, a.asset, doc, user);
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(202);
  await e.queue.idle();
  return { ...a, res: await body(r) };
}
const published = async (e: E, key: string) => read(new Uint8Array(await (await e.store.publicMedia.get(key))!.arrayBuffer()));

describe("a sanctioned owner's asset-doc compile (TRI-99)", () => {
  for (const kind of ["suspend", "ban"]) {
    it(`${kind}: the compile completes, the media is kept, the post stays a draft (held)`, async () => {
      const e = setup({ compileAsset: async (j) => { e.db.raw.prepare("INSERT INTO sanctions (id, user_id, kind, reason, starts_at, ends_at, issued_by) VALUES ('s1', 'ana', ?, 'r', '2020-01-01T00:00:00.000Z', ?, 'root')").run(kind, kind === "ban" ? null : "2099-01-01T00:00:00.000Z"); return processAssetDocJob({ fetch: e.store.fetch, poster: async () => new Uint8Array([1]), allowedOrigin: STORE }, j); } });
      const a = await draft(e, "ana");
      expect((await put(e, a.asset, DOC)).status).toBe(202);
      await e.queue.idle();
      expect(q(e, "SELECT status, held_for_sanction AS held FROM posts WHERE id = ?", a.post)).toEqual([{ status: "draft", held: 1 }]);
      expect(q(e, "SELECT optimized_key FROM media WHERE post_id = ?", a.post)[0]!.optimized_key).toBeTruthy();
    });
  }
});

describe("migration 0015", () => {
  it("adds the source columns and the asset_docs table", () => {
    const { db } = setup();
    const cols = (t: string) => (db.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("assets")).toEqual(expect.arrayContaining(["source_kind", "source_doc"]));
    expect(cols("asset_docs")).toEqual(["id", "post_id", "version", "owner_id", "doc", "media_id", "status", "error", "created_at", "updated_at"]);
  });
  it("source_kind defaults to upload and accepts only upload or doc; the doc column is capped at 16 KB", () => {
    const e = setup();
    e.db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('u', 'u', 'u'); INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('p', 'u', 'asset', 't', 'CC0-1.0'); INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('m', 'p', 'k', 1)");
    const ins = (version: number, cols = "", vals = "") => () => e.db.raw.exec(`INSERT INTO assets (id, version, post_id, owner_id, title, licence, credit_author, kind, footprint_w, footprint_d, footprint_h, glb_media_id${cols}) VALUES ('a-p', ${version}, 'p', 'u', 't', 'CC0-1.0', 'x', 'human', 1, 1, 1, 'm'${vals})`);
    expect(ins(1)).not.toThrow();
    expect(e.db.raw.prepare("SELECT source_kind, source_doc FROM assets").get()).toEqual({ source_kind: "upload", source_doc: null });
    expect(ins(2, ", source_kind", ", 'other'")).toThrow();
    expect(ins(3, ", source_doc", `, '${"x".repeat(16385)}'`)).toThrow();
    expect(ins(4, ", source_kind, source_doc", ", 'doc', '{}'")).not.toThrow();
  });
});

describe("PUT /assets/:id/doc", () => {
  it("401 when signed out; 501 (nothing stored) on a deployment without the optimizer pod", async () => {
    const e = setup();
    const a = await draft(e, "ana");
    expect((await put(e, a.asset, DOC, "")).status).toBe(401);
    const w = setup({ pod: false });
    const b = await draft(w, "ana");
    const r = await put(w, b.asset, DOC);
    expect(r.status).toBe(501);
    expect((await err(r)).code).toBe("not_supported");
    expect(q(w, "SELECT * FROM asset_docs")).toEqual([]);
    expect(q(w, "SELECT * FROM media")).toEqual([]);
  });

  it("saves the document, compiles it in the pod and lists the asset with the source kept on the version", async () => {
    const e = setup();
    const a = await draft(e, "ana");
    const r = await put(e, a.asset, { ...DOC, junk: 1, derivedFrom: { asset: "a-forged", version: 1 } });
    expect(r.status).toBe(202);
    expect(await body(r)).toMatchObject({ asset_id: a.asset, post_id: a.post, version: 1, derived: false, compile: { status: "pending" } });
    expect(q(e, "SELECT status FROM asset_docs")).toEqual([{ status: "pending" }]);
    await e.queue.idle();
    expect(e.jobs).toHaveLength(1);
    expect(e.jobs[0]).toMatchObject({ op: "compile_asset_doc", credits: [] });
    expect(q(e, "SELECT status, error FROM asset_docs")).toEqual([{ status: "ok", error: null }]);
    // the stored source is the normalised document; the forged derivedFrom and the junk are gone
    const row = q(e, "SELECT id, version, licence, source_kind, source_doc, tri_count FROM assets")[0]!;
    expect(row).toMatchObject({ id: a.asset, version: 1, licence: "CC-BY-4.0", source_kind: "doc" });
    expect(JSON.parse(row.source_doc as string)).toEqual({ v: 1, name: "Mill", parts: DOC.parts, groups: DOC.groups });
    expect(Number(row.tri_count)).toBe(24);
    expect((await body(await call(e, "GET", `/library/${a.asset}`))).title).toBe("Mill");
    expect(await body(await call(e, "GET", `/posts/${a.post}`, undefined, "ana"))).toMatchObject({ status: "published" });
    // the delivered glb is what the pod compiled: two meshes, the moving group kept with its pivot
    const glb = await published(e, q(e, "SELECT optimized_key FROM media")[0]!.optimized_key as string);
    const node = glb.getRoot().listNodes().find((n) => (n.getExtras() as { behavior?: string }).behavior);
    expect(node?.getExtras()).toMatchObject({ behavior: "spin z 30", pivot: [0, 2, 0] });
    expect(glb.getRoot().listMeshes()).toHaveLength(2);
  });

  it("a second save is a new version on the same asset", async () => {
    const e = setup();
    const a = await made(e);
    const r = await put(e, a.asset, { ...DOC, name: "Mill 2" });
    expect(await body(r)).toMatchObject({ version: 2 });
    await e.queue.idle();
    expect(q(e, "SELECT version, source_kind FROM assets ORDER BY version")).toEqual([{ version: 1, source_kind: "doc" }, { version: 2, source_kind: "doc" }]);
    expect(q(e, "SELECT version, status FROM asset_docs ORDER BY version")).toEqual([{ version: 1, status: "ok" }, { version: 2, status: "ok" }]);
    expect(await body(await call(e, "GET", `/assets/${a.asset}/doc`, undefined, "ana"))).toMatchObject({ version: 2, asset_version: 2, status: "ok", doc: { name: "Mill 2" } });
  });

  it("a failed compile keeps the document and shows the owner the typed error; the asset is not listed", async () => {
    const e = setup({ compileAsset: async () => ({ ok: false, code: "asset_doc_invalid", errors: [{ path: "parts[0].size[0]", message: "bad" }] }) });
    const a = await made(e);
    expect(q(e, "SELECT status FROM asset_docs")).toEqual([{ status: "failed" }]);
    expect(q(e, "SELECT error_code FROM media")).toEqual([{ error_code: "asset_doc_invalid" }]);
    expect(q(e, "SELECT * FROM assets")).toEqual([]);
    expect(await body(await call(e, "GET", `/assets/${a.asset}/doc`, undefined, "ana"))).toMatchObject({ status: "failed", asset_version: null, error: { code: "asset_doc_invalid", errors: [{ path: "parts[0].size[0]" }] } });
  });

  it("a pod that is down ends as optimize_failed, not a hung request", async () => {
    const e = setup({ compileAsset: async () => { throw new Error("down"); } });
    await made(e);
    expect(q(e, "SELECT error_code FROM media")).toEqual([{ error_code: "optimize_failed" }]);
  });

  it("422 with every field path for an invalid document; nothing is stored or queued", async () => {
    const e = setup({ noop: true });
    const a = await draft(e, "ana");
    const r = await put(e, a.asset, { v: 1, name: "", parts: [part({ colour: "red", size: [0, 1, 1] }), part({ prim: "torus" })] });
    expect(r.status).toBe(422);
    const x = await err(r);
    expect(x.code).toBe("asset_doc_invalid");
    expect(x.errors!.map((p) => p.path)).toEqual(["name", "parts[0].size[0]", "parts[0].colour", "parts[1].id", "parts[1].prim"]);
    expect((await put(e, a.asset, "{nope")).status).toBe(422);
    expect(q(e, "SELECT * FROM asset_docs")).toEqual([]);
    expect(e.enqueued).toEqual([]);
  });

  it("413 over 16 KB: from Content-Length, and from the bytes when the request has no length", async () => {
    const e = setup({ noop: true });
    const a = await draft(e, "ana");
    const big = JSON.stringify({ ...DOC, pad: "x".repeat(ASSET_DOC.maxBytes) });
    expect((await put(e, a.asset, big)).status).toBe(413);
    const stream = new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    const r = await handleApi(new Request(`https://t.example/api/v1/assets/${a.asset}/doc`, { method: "PUT", body: stream, headers: { "x-dev-user": "ana" }, duplex: "half" } as RequestInit), e.env);
    expect(r.status).toBe(413);
    expect(q(e, "SELECT * FROM asset_docs")).toEqual([]);
  });

  it("404 for a missing asset or a malformed id; 400 for a world; 410 for a removed asset; a draft is invisible to others", async () => {
    const e = setup({ noop: true });
    expect((await put(e, "a-nope", DOC)).status).toBe(404);
    expect((await put(e, "nope", DOC)).status).toBe(404);
    const w = await body<{ id: string }>(await call(e, "POST", "/posts", { kind: "world", title: "W", license: "CC0-1.0" }, "ana"));
    expect((await put(e, `a-${w.id}`, DOC)).status).toBe(400);
    const a = await draft(e, "ana");
    expect((await put(e, a.asset, DOC, "bob")).status).toBe(404);
    e.db.raw.exec(`UPDATE posts SET status = 'removed' WHERE id = '${a.post}'`);
    expect((await put(e, a.asset, DOC)).status).toBe(410);
  });

  it(`429 after ${RATE.assetDocsPerHour} saves an hour, with retry_after; per account`, async () => {
    const e = setup({ noop: true });
    const a = await draft(e, "ana");
    for (let i = 0; i < RATE.assetDocsPerHour; i++) expect((await put(e, a.asset, DOC)).status).toBe(202);
    const r = await put(e, a.asset, DOC);
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBeTruthy();
    expect((await err(r)).code).toBe("rate_limited");
    expect((await put(e, (await draft(e, "bob")).asset, DOC, "bob")).status).toBe(202);
  });
});

describe("GET /assets/:id/doc", () => {
  it("the owner reads the latest document with its status, even before the compile is done; a draft is 404 to others", async () => {
    const e = setup({ noop: true });
    const a = await draft(e, "ana");
    expect((await call(e, "GET", `/assets/${a.asset}/doc`, undefined, "ana")).status).toBe(404); // none saved yet
    await put(e, a.asset, DOC);
    expect(await body(await call(e, "GET", `/assets/${a.asset}/doc`, undefined, "ana"))).toMatchObject({ version: 1, asset_version: null, status: "pending", doc: { name: "Mill" } });
    expect((await call(e, "GET", `/assets/${a.asset}/doc`, undefined, "bob")).status).toBe(404);
    expect((await call(e, "GET", `/assets/${a.asset}/doc`)).status).toBe(404);
  });

  it("everyone can read a published, remixable asset's source; the owner's switch and the licence close it to others", async () => {
    const e = setup();
    const a = await made(e);
    for (const who of ["bob", undefined]) expect(await body(await call(e, "GET", `/assets/${a.asset}/doc`, undefined, who))).toMatchObject({ version: 1, status: "ok", doc: { name: "Mill", parts: DOC.parts } });
    const p = await body<{ version: number }>(await call(e, "GET", `/posts/${a.post}`, undefined, "ana"));
    expect(await body(await call(e, "PATCH", `/posts/${a.post}`, { version: p.version, remix_allowed: false }, "ana"))).toMatchObject({ remix_enabled: false });
    expect((await call(e, "GET", `/assets/${a.asset}/doc`, undefined, "bob")).status).toBe(403);
    expect((await call(e, "GET", `/assets/${a.asset}/doc`, undefined, "ana")).status).toBe(200); // the owner always can
    const nc = await made(e, "ana", { license: "CC-BY-NC-4.0" });
    expect((await call(e, "GET", `/assets/${nc.asset}/doc`, undefined, "bob")).status).toBe(403);
    expect((await call(e, "GET", `/assets/${nc.asset}/doc`, undefined, "ana")).status).toBe(200);
  });

  it("an asset that was uploaded as a file has no document, and cannot be derived", async () => {
    const e = setup();
    const a = await draft(e, "ana");
    e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, footprint_w, footprint_d, footprint_h, triangles) VALUES ('um', '${a.post}', 'k', 1, 'ok', 'pk', 'glb', 1, 1, 1, 10); UPDATE posts SET status = 'published', media_id = 'um' WHERE id = '${a.post}'`);
    await syncLibrary(e.db, a.post);
    expect(q(e, "SELECT source_kind FROM assets")).toEqual([{ source_kind: "upload" }]);
    expect((await call(e, "GET", `/assets/${a.asset}/doc`, undefined, "bob")).status).toBe(404);
    expect((await err(await put(e, a.asset, DOC, "bob"))).code).toBe("not_remixable");
  });
});

describe("an edit by someone else derives a new asset (ADR-0012 #6)", () => {
  it("makes a new asset owned by the editor with derivedFrom, the inherited licence and the parent's credit line; the original is untouched", async () => {
    const e = setup();
    const a = await made(e, "ana");
    const r = await put(e, a.asset, { ...DOC, name: "Bob's mill" }, "bob");
    expect(r.status).toBe(202);
    const out = await body(r);
    expect(out).toMatchObject({ derived: true, version: 1, derived_from: { asset: a.asset, version: 1 } });
    expect(out.post_id).not.toBe(a.post);
    expect(out.asset_id).toBe(`a-${out.post_id}`);
    await e.queue.idle();
    expect(q(e, "SELECT owner_id, license, forked_from_post, forked_from_version, lineage_depth, root_post, sa_locked, title FROM posts WHERE id = ?", out.post_id)).toEqual([{ owner_id: "bob", license: "CC-BY-4.0", forked_from_post: a.post, forked_from_version: 1, lineage_depth: 1, root_post: a.post, sa_locked: 0, title: "Remix of Mill" }]);
    expect(q(e, "SELECT version FROM assets WHERE id = ?", a.asset)).toEqual([{ version: 1 }]); // no new version of the original
    expect(q(e, "SELECT COUNT(*) AS n FROM asset_docs WHERE post_id = ?", a.post)).toEqual([{ n: 1 }]);
    const mine = q(e, "SELECT owner_id, licence, source_kind, source_doc FROM assets WHERE id = ?", out.asset_id)[0]!;
    expect(mine).toMatchObject({ owner_id: "bob", licence: "CC-BY-4.0", source_kind: "doc" });
    expect(JSON.parse(mine.source_doc as string)).toMatchObject({ name: "Bob's mill", derivedFrom: { asset: a.asset, version: 1 } });
    // the parent's credit chain is in the job and in the compiled glb
    const credit = "Mill by ana, CC BY 4.0";
    expect(e.jobs.at(-1)!.credits).toEqual([credit]);
    const glb = await published(e, q(e, "SELECT optimized_key FROM media WHERE post_id = ?", out.post_id)[0]!.optimized_key as string);
    const root = glb.getRoot().listNodes().find((n) => (n.getExtras() as { credits?: string[] }).credits);
    expect(root?.getExtras()).toMatchObject({ credits: [credit] });
    // a further save by bob is a new version of HIS asset and keeps the lineage; cy derives from bob's, with both ancestors credited
    await put(e, out.asset_id, DOC, "bob");
    await e.queue.idle();
    expect(q(e, "SELECT version, source_doc FROM assets WHERE id = ? ORDER BY version", out.asset_id).map((x) => JSON.parse(x.source_doc as string).derivedFrom)).toEqual([{ asset: a.asset, version: 1 }, { asset: a.asset, version: 1 }]);
    const c = await body(await put(e, out.asset_id, DOC, "cy"));
    await e.queue.idle();
    expect(e.jobs.at(-1)!.credits).toEqual([credit, "Remix of Mill by bob, CC BY 4.0"]);
    expect(q(e, "SELECT lineage_depth, root_post FROM posts WHERE id = ?", c.post_id)).toEqual([{ lineage_depth: 2, root_post: a.post }]);
  });

  it("CC-BY-SA stays CC-BY-SA, locked: the derived asset cannot move to a looser licence", async () => {
    const e = setup();
    const a = await made(e, "ana", { license: "CC-BY-SA-4.0" });
    const out = await body(await put(e, a.asset, DOC, "bob"));
    expect(q(e, "SELECT license, sa_locked FROM posts WHERE id = ?", out.post_id)).toEqual([{ license: "CC-BY-SA-4.0", sa_locked: 1 }]);
    await e.queue.idle();
    const r = await call(e, "PATCH", `/posts/${out.post_id}`, { version: 1, license: "CC0-1.0" }, "bob");
    expect(r.status).toBe(403);
    expect((await err(r)).code).toBe("licence_locked");
  });

  it("refused when the licence or the owner's switch forbids it, when the source is a draft, too deep; and it counts against the rate limit", async () => {
    const e = setup({ noop: true });
    const a = await draft(e, "ana");
    expect((await put(e, a.asset, DOC, "bob")).status).toBe(404); // a draft does not exist for others
    // published assets with a compiled document, written directly (the compile has its own tests)
    const publish = (post: string, remix = 1) => {
      e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format) VALUES ('m-${post}', '${post}', 'k', 1, 'ok', 'pk', 'glb'); UPDATE posts SET status = 'published', media_id = 'm-${post}', remix_allowed = ${remix} WHERE id = '${post}'`);
      e.db.raw.exec(`INSERT INTO assets (id, version, post_id, owner_id, title, licence, credit_author, kind, footprint_w, footprint_d, footprint_h, glb_media_id, source_kind, source_doc) VALUES ('a-${post}', 1, '${post}', 'ana', 't', 'CC-BY-4.0', 'ana', 'human', 1, 1, 1, 'm-${post}', 'doc', '${JSON.stringify(DOC)}')`);
    };
    const nc = await draft(e, "ana", { license: "CC-BY-NC-4.0" });
    publish(nc.post); // the post licence is what counts
    expect((await err(await put(e, nc.asset, DOC, "bob"))).code).toBe("remix_not_allowed");
    const off = await draft(e, "ana");
    publish(off.post, 0);
    expect((await err(await put(e, off.asset, DOC, "bob"))).code).toBe("remix_not_allowed");
    expect(q(e, "SELECT COUNT(*) AS n FROM posts WHERE owner_id = 'bob'")).toEqual([{ n: 0 }]); // no half-made remix
    const ok = await draft(e, "ana");
    publish(ok.post);
    e.db.raw.exec(`UPDATE posts SET lineage_depth = 20 WHERE id = '${ok.post}'`);
    expect((await err(await put(e, ok.asset, DOC, "bob"))).code).toBe("remix_too_deep");
    e.db.raw.exec(`UPDATE posts SET lineage_depth = 0 WHERE id = '${ok.post}'`);
    for (let i = 0; i < RATE.assetDocsPerHour; i++) expect((await put(e, ok.asset, DOC, "bob")).status).toBe(202);
    expect((await put(e, ok.asset, DOC, "bob")).status).toBe(429);
    expect(q(e, "SELECT COUNT(*) AS n FROM posts WHERE owner_id = 'bob'")).toEqual([{ n: RATE.assetDocsPerHour }]);
  });

  it("an invalid document from the editor is refused before anything is derived", async () => {
    const e = setup();
    const a = await made(e);
    expect((await put(e, a.asset, { v: 1 }, "bob")).status).toBe(422);
    expect(q(e, "SELECT COUNT(*) AS n FROM posts WHERE owner_id = 'bob'")).toEqual([{ n: 0 }]);
  });
});

describe("the pod: processAssetDocJob", () => {
  const pod = (fetch: typeof globalThis.fetch) => (job: AssetDocJob) => processAssetDocJob({ fetch, poster: async () => new Uint8Array([1]), allowedOrigin: STORE }, job);
  const job = (o: Partial<AssetDocJob> = {}): AssetDocJob => ({ op: "compile_asset_doc", docUrl: url("uploads", "d.json"), credits: [], modelUrl: url("media", "m.glb"), posterUrl: url("media", "p.webp"), ...o });

  it("reaches only the presigned URLs and refuses any other host", async () => {
    const s = fakeStore();
    await s.uploads.put("d.json", JSON.stringify(DOC));
    expect(await pod(s.fetch)(job())).toMatchObject({ ok: true, format: "glb", triangles: 24 });
    expect(s.requests.map((r) => `${r.method} ${r.url}`)).toEqual([`GET ${url("uploads", "d.json")}`, `PUT ${url("media", "m.glb")}`, `PUT ${url("media", "p.webp")}`]);
    const s2 = fakeStore();
    expect(await pod(s2.fetch)(job({ docUrl: "http://169.254.169.254/latest" }))).toEqual({ ok: false, code: "url_not_allowed" });
    expect(s2.requests).toEqual([]);
  });

  it("does not trust the server's copy: a hostile document is rejected with paths, a missing or unreadable one by code", async () => {
    const s = fakeStore();
    await s.uploads.put("d.json", JSON.stringify({ ...DOC, parts: [part({ size: [1e308, 1, 1], segments: 4e9 })] }));
    expect(await pod(s.fetch)(job())).toMatchObject({ ok: false, code: "asset_doc_invalid", errors: [{ path: "parts[0].size[0]" }, { path: "parts[0].segments" }] });
    expect(s.requests.filter((r) => r.method === "PUT")).toEqual([]);
    expect(await pod(fakeStore().fetch)(job())).toEqual({ ok: false, code: "doc_missing" });
    await s.uploads.put("d.json", "{{");
    expect(await pod(s.fetch)(job())).toEqual({ ok: false, code: "doc_unreadable" });
    await s.uploads.put("d.json", "x".repeat(ASSET_DOC.maxBytes + 1));
    expect(await pod(s.fetch)(job())).toEqual({ ok: false, code: "file_too_large" });
  });

  it("the pod server routes the job and still refuses malformed ones", async () => {
    const server = createPodServer({ run: async () => ({ ok: false, code: "x" }), runAsset: async (j) => ({ ok: false, code: `got-${j.credits.length}` }), maxJobs: 1, timeoutMs: 5000, onTimeout: () => {} });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const post = (b: unknown) => new Promise<{ status: number; body: string }>((resolve) => {
      const req = http.request({ port, host: "127.0.0.1", method: "POST", path: "/jobs" }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode!, body: d })); });
      req.end(JSON.stringify(b));
    });
    expect(await post(job({ credits: ["a", "b"] }))).toEqual({ status: 200, body: JSON.stringify({ ok: false, code: "got-2" }) });
    expect((await post({ ...job(), credits: "nope" })).status).toBe(400);
    expect((await post({ ...job(), credits: Array(40).fill("x") })).status).toBe(400);
    server.close();
  });
});
