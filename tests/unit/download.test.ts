import { describe, expect, it } from "vitest";
import { canDownload, contentDisposition } from "../../worker/api/access";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { RATE } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const me = (id: string) => ({ id, kind: "human" });
const post = (over: Partial<{ owner_id: string; download_allowed: boolean; status: "draft" | "published" | "removed" }> = {}) => ({ owner_id: "ana", download_allowed: false, status: "published" as const, ...over });

describe("canDownload truth table", () => {
  const rows: [string, ReturnType<typeof me> | null, ReturnType<typeof post>, string][] = [
    ["owner, flag off", me("ana"), post(), "ok"],
    ["owner, flag on", me("ana"), post({ download_allowed: true }), "ok"],
    ["owner, own draft", me("ana"), post({ status: "draft" }), "ok"],
    ["other, flag on", me("bob"), post({ download_allowed: true }), "ok"],
    ["other, flag off", me("bob"), post(), "forbidden"],
    ["other, draft with flag on", me("bob"), post({ status: "draft", download_allowed: true }), "not_found"],
    ["anonymous, flag on", null, post({ download_allowed: true }), "unauthenticated"],
    ["anonymous, flag off", null, post(), "unauthenticated"],
    ["anonymous, draft", null, post({ status: "draft" }), "not_found"],
    ["owner, removed", me("ana"), post({ status: "removed", download_allowed: true }), "gone"],
    ["other, removed", me("bob"), post({ status: "removed", download_allowed: true }), "gone"],
    ["anonymous, removed", null, post({ status: "removed" }), "gone"],
  ];
  it.each(rows)("%s -> %s", (_n, viewer, p, want) => {
    const r = canDownload(viewer, p);
    expect(r.ok ? "ok" : r.reason).toBe(want);
  });
});

describe("contentDisposition", () => {
  it("strips CR, LF, quotes and slashes", () => {
    const h = contentDisposition('a"b\r\nSet-Cookie: x=1/../y', "glb");
    expect(h).not.toMatch(/[\r\n]/);
    expect(h.split(";")[1]).toBe(' filename="a b Set-Cookie x_1 .. y.glb"');
    expect(h.match(/"/g)).toHaveLength(2);
  });
  it("keeps unicode in filename* and an ASCII fallback", () => {
    const h = contentDisposition("Café 猫", "ply");
    expect(h).toContain("filename*=UTF-8''Caf%C3%A9%20%E7%8C%AB.ply");
    expect(/^[\x20-\x7e]*$/.test(h)).toBe(true);
    expect(h).toContain('filename="Cafe_ _.ply"');
  });
  it("falls back for an empty or dot-only title", () => {
    expect(contentDisposition("", "glb")).toContain('filename="download.glb"');
    expect(contentDisposition(" ../.. ", "glb")).not.toContain("/");
    expect(contentDisposition("\r\n", "spz")).toContain('filename="download.spz"');
  });
});

const setup = () => {
  const db = testDb();
  const uploads = memoryBucket();
  const store = memoryBucket();
  const env: ApiEnv = { DB: db, UPLOADS: uploads, MEDIA_STORE: store, DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "k" };
  return { db, env, uploads, store };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, user?: string, body?: unknown) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e.env);
const BYTES = "ORIGINAL-BYTES-0123456789";
/** A post by ana with an uploaded original in the private bucket and delivered files in the public one. */
const make = async (e: E, over: { title?: string; download?: boolean; status?: string } = {}) => {
  const p = (await (await call(e, "POST", "/posts", "ana", { kind: "asset", title: over.title ?? "Pyramid", license: "CC-BY-4.0", download_allowed: over.download ?? true })).json()) as { id: string };
  const key = `uploads/${p.id}/m1/original.glb`;
  e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, ?, 'p.glb', ?, '2026-01-01', ?, ?, 'glb', 1)").run(`m-${p.id}`, p.id, key, BYTES.length, `media/${p.id}/m1/model.glb`, `media/${p.id}/m1/poster.webp`);
  await e.uploads.put(key, BYTES);
  await e.store.put(`media/${p.id}/m1/model.glb`, "optimized");
  e.db.raw.exec(`UPDATE posts SET media_id = 'm-${p.id}', status = '${over.status ?? "published"}' WHERE id = '${p.id}'`);
  return p.id;
};
const err = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;

describe("GET /posts/:id/download", () => {
  it("serves the original with attachment, nosniff, no-store and licence link", async () => {
    const e = setup();
    const id = await make(e, { title: 'Py"ra\r\nmid' });
    const r = await call(e, "GET", `/posts/${id}/download`, "bob");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(BYTES);
    expect(r.headers.get("content-disposition")).toBe(`attachment; filename="Py ra mid.glb"; filename*=UTF-8''Py%20ra%20mid.glb`);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("content-length")).toBe(String(BYTES.length));
    expect(r.headers.get("link")).toContain(`</api/v1/posts/${id}/license>; rel="license"`);
    expect(r.headers.get("link")).toContain("creativecommons.org/licenses/by/4.0/");
  });
  it("owner can download with the flag off", async () => {
    const e = setup();
    const id = await make(e, { download: false });
    expect(await (await call(e, "GET", `/posts/${id}/download`, "ana")).text()).toBe(BYTES);
  });
  it("401 anonymous, 403 other with the flag off", async () => {
    const e = setup();
    const on = await make(e);
    const off = await make(e, { download: false });
    expect((await call(e, "GET", `/posts/${on}/download`)).status).toBe(401);
    const r = await call(e, "GET", `/posts/${off}/download`, "bob");
    expect(r.status).toBe(403);
    expect((await err(r)).code).toBe("forbidden");
    expect((await call(e, "GET", `/posts/${off}/download`)).status).toBe(401);
  });
  it("a draft of someone else and an unknown id answer the same 404, for signed-in and anonymous callers", async () => {
    const e = setup();
    const draft = await make(e, { status: "draft" });
    const a = await call(e, "GET", `/posts/${draft}/download`, "bob");
    const b = await call(e, "GET", `/posts/nope/download`, "bob");
    const c = await call(e, "GET", `/posts/${draft}/download`);
    expect([a.status, b.status, c.status]).toEqual([404, 404, 404]);
    const body = await b.json();
    expect(await a.json()).toEqual(body);
    expect(await c.json()).toEqual(body);
    expect((await call(e, "GET", `/posts/${draft}/download`, "ana")).status).toBe(200); // the owner can
  });
  it("a removed post is 410 for everyone, owner included, and never sends bytes", async () => {
    const e = setup();
    const id = await make(e);
    e.db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('bob', 'bob', 'bob') ON CONFLICT DO NOTHING");
    const rep = await call(e, "POST", `/posts/${id}/report`, "bob", { reason: "spam" });
    const rid = ((await rep.json()) as { id: string }).id;
    const res = await handleApi(new Request(`https://t.example/api/v1/admin/reports/${rid}/resolve`, { method: "POST", body: JSON.stringify({ action: "takedown" }), headers: { "x-dev-user": "root" } }), e.env);
    expect(res.status).toBe(200);
    for (const u of ["ana", "bob", undefined]) {
      const r = await call(e, "GET", `/posts/${id}/download`, u);
      expect(r.status).toBe(410);
      expect((await err(r)).code).toBe("gone");
    }
    expect((await call(e, "HEAD", `/posts/${id}/download`, "ana")).status).toBe(410);
  });
  it("HEAD returns the headers and no body, and does not spend the allowance", async () => {
    const e = setup();
    const id = await make(e);
    const r = await call(e, "HEAD", `/posts/${id}/download`, "bob");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-length")).toBe(String(BYTES.length));
    expect(await r.text()).toBe("");
    expect(e.db.raw.prepare("SELECT COUNT(*) n FROM rate_limits WHERE key LIKE 'd:%'").get()).toEqual({ n: 0 });
    expect((await call(e, "HEAD", `/posts/${id}/download`)).status).toBe(401);
  });
  it("streams: the body is piped from the bucket, never read into memory", async () => {
    const e = setup();
    const id = await make(e);
    const inner = e.uploads.get.bind(e.uploads);
    let buffered = false;
    e.uploads.get = async (k, o) => { const r = await inner(k, o); return r && { ...r, arrayBuffer: async () => { buffered = true; return r.arrayBuffer(); } }; };
    const r = await call(e, "GET", `/posts/${id}/download`, "bob");
    expect(await r.text()).toBe(BYTES);
    expect(buffered).toBe(false);
  });
  it("429 after the per-minute allowance", async () => {
    const e = setup();
    const id = await make(e);
    e.env.now = () => 1_000_000;
    for (let i = 0; i < RATE.downloadsPerMinute; i++) expect((await (await call(e, "GET", `/posts/${id}/download`, "bob")).arrayBuffer()).byteLength).toBe(BYTES.length);
    const r = await call(e, "GET", `/posts/${id}/download`, "bob");
    expect(r.status).toBe(429);
    expect((await err(r)).code).toBe("rate_limited");
    expect((await call(e, "GET", `/posts/${id}/download`, "cat")).status).toBe(200); // per account
  });
  it("404 when the post has no uploaded original, and refuses a key outside the post's private prefix", async () => {
    const e = setup();
    const id = await make(e);
    e.db.raw.exec(`UPDATE media SET uploaded_at = NULL WHERE post_id = '${id}'`);
    expect((await call(e, "GET", `/posts/${id}/download`, "ana")).status).toBe(404);
    e.db.raw.exec(`UPDATE media SET uploaded_at = '2026-01-01', original_key = 'media/${id}/m1/model.glb'`);
    expect((await call(e, "GET", `/posts/${id}/download`, "ana")).status).toBe(404);
  });
  it("the private original is not reachable through the public media keys", async () => {
    const e = setup();
    const id = await make(e);
    const post = (await (await call(e, "GET", `/posts/${id}`, "bob")).json()) as { media: { url: string; poster_url: string } };
    expect(JSON.stringify(post)).not.toContain("uploads/");
    expect(e.store.keys().some((k) => k.startsWith("uploads/"))).toBe(false);
    expect(e.uploads.keys().every((k) => k.startsWith("uploads/"))).toBe(true);
  });
  it("only GET and HEAD", async () => {
    const e = setup();
    const id = await make(e);
    expect((await call(e, "POST", `/posts/${id}/download`, "ana")).status).toBe(405);
  });
});

describe("GET /posts/:id/license", () => {
  it("returns the notice for a published post, 404 for a draft of someone else", async () => {
    const e = setup();
    const id = await make(e, { title: "Pyramid" });
    const n = (await (await call(e, "GET", `/posts/${id}/license`)).json()) as Record<string, unknown>;
    expect(n).toMatchObject({ post_id: id, title: "Pyramid", author_handle: "ana", license: "CC-BY-4.0", license_url: "https://creativecommons.org/licenses/by/4.0/", attribution: "Pyramid by ana, CC-BY-4.0" });
    const d = await make(e, { status: "draft" });
    expect((await call(e, "GET", `/posts/${d}/license`, "bob")).status).toBe(404);
  });
});
