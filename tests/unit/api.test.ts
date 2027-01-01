import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const env = (): ApiEnv & { db: ReturnType<typeof testDb> } => {
  const db = testDb();
  return { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", db };
};
const call = (e: ApiEnv, method: string, path: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e);
const good = { kind: "world", title: "My street", license: "CC-BY-4.0" };

describe("schema", () => {
  it("has the ADR-0004 fields and the post and media bookkeeping", () => {
    const { db } = env();
    const cols = (t: string) => (db.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("posts")).toEqual(expect.arrayContaining(["license", "download_allowed", "price_cents", "currency", "status", "media_id", "version"]));
    expect(cols("media")).toEqual(expect.arrayContaining(["original_key", "optimized_key", "poster_key", "format", "format_version", "bytes_original", "error_code"]));
  });
  it("the database itself refuses a bad license, status or negative price", () => {
    const { db } = env();
    db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('u', 'u', 'u')");
    const ins = (license: string, status = "draft", price = "NULL") => () => db.raw.exec(`INSERT INTO posts (id, owner_id, kind, title, license, status, price_cents) VALUES (lower(hex(randomblob(4))), 'u', 'asset', 't', '${license}', '${status}', ${price})`);
    expect(ins("CC0-1.0")).not.toThrow();
    expect(ins("MIT")).toThrow();
    expect(ins("CC0-1.0", "deleted")).toThrow();
    expect(ins("CC0-1.0", "draft", "-5")).toThrow();
  });
});

describe("posts API", () => {
  it("creates a draft and reads it back (create and read a Post)", async () => {
    const e = env();
    const res = await call(e, "POST", "/posts", { ...good, description: "Downtown", tags: ["#Night", "night", "Street"], download_allowed: true }, "ana");
    expect(res.status).toBe(201);
    const post = await res.json();
    expect(post).toMatchObject({ kind: "world", title: "My street", description: "Downtown", tags: ["night", "street"], license: "CC-BY-4.0", download_allowed: true, price_cents: null, currency: null, status: "draft", version: 1, owner_id: "ana", media_id: null });
    const read = await call(e, "GET", `/posts/${post.id}`, undefined, "ana");
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ ...post, can_edit: true, remix: expect.any(Object) }); // a world also carries its remix block (TRI-63)
  });

  it("rejects tags that are not a list of strings, and defaults to none", async () => {
    const e = env();
    expect((await call(e, "POST", "/posts", { ...good, tags: "night" }, "ana")).status).toBe(400);
    expect((await call(e, "POST", "/posts", { ...good, tags: [1] }, "ana")).status).toBe(400);
    expect(await (await call(e, "POST", "/posts", good, "ana")).json()).toMatchObject({ tags: [] });
  });

  it("defaults download to off", async () => {
    const e = env();
    expect(await (await call(e, "POST", "/posts", good, "ana")).json()).toMatchObject({ download_allowed: false });
  });

  it("keeps a draft private to its owner and lists only published posts", async () => {
    const e = env();
    const post = await (await call(e, "POST", "/posts", good, "ana")).json();
    expect((await call(e, "GET", `/posts/${post.id}`, undefined, "bob")).status).toBe(404);
    expect((await call(e, "GET", `/posts/${post.id}`)).status).toBe(404);
    expect((await (await call(e, "GET", "/posts")).json()).posts).toEqual([]);
    e.db.raw.exec(`UPDATE posts SET status = 'published' WHERE id = '${post.id}'`);
    expect((await call(e, "GET", `/posts/${post.id}`)).status).toBe(200);
    expect((await (await call(e, "GET", "/posts")).json()).posts.map((p: { id: string }) => p.id)).toEqual([post.id]);
  });
});

describe("errors are JSON with stable codes", () => {
  const cases: [string, () => Promise<Response>, number, string][] = [
    ["no sign-in", () => call(env(), "POST", "/posts", good), 401, "unauthenticated"],
    ["bad JSON", () => handleApi(new Request("https://t.example/api/v1/posts", { method: "POST", body: "{nope", headers: { "x-dev-user": "a" } }), env()), 400, "invalid_body"],
    ["not an object", () => call(env(), "POST", "/posts", "text", "a"), 400, "invalid_body"],
    ["bad kind", () => call(env(), "POST", "/posts", { ...good, kind: "video" }, "a"), 400, "invalid_body"],
    ["empty title", () => call(env(), "POST", "/posts", { ...good, title: "  " }, "a"), 400, "invalid_body"],
    ["long title", () => call(env(), "POST", "/posts", { ...good, title: "x".repeat(121) }, "a"), 400, "invalid_body"],
    ["download not boolean", () => call(env(), "POST", "/posts", { ...good, download_allowed: "yes" }, "a"), 400, "invalid_body"],
    ["bad license", () => call(env(), "POST", "/posts", { ...good, license: "MIT" }, "a"), 400, "invalid_license"],
    ["price before the store milestone", () => call(env(), "POST", "/posts", { ...good, price_cents: 500, currency: "USD" }, "a"), 400, "price_not_supported"],
    ["unknown post", () => call(env(), "GET", "/posts/nope", undefined, "a"), 404, "not_found"],
    ["unknown endpoint", () => call(env(), "GET", "/nothing"), 404, "not_found"],
    ["wrong method", () => call(env(), "DELETE", "/posts"), 405, "method_not_allowed"],
  ];
  for (const [name, run, status, code] of cases) {
    it(`${name}: ${status} ${code}`, async () => {
      const res = await run();
      expect(res.status).toBe(status);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({ error: { code, message: expect.any(String) } });
    });
  }

  it("ignores the dev header unless DEV_AUTH is on (production)", async () => {
    const e = { ...env(), DEV_AUTH: undefined };
    const res = await call(e, "POST", "/posts", good, "ana");
    expect(res.status).toBe(401);
  });
});

describe("editing posts and profile lists (TRI-14)", () => {
  const make = async (e: ApiEnv, user = "ana", body: object = good) => (await (await call(e, "POST", "/posts", body, user)).json()) as { id: string; version: number };
  it("patches the owner's fields, bumps the version and updated_at, keeps kind", async () => {
    const e = env();
    const p = await make(e);
    const res = await call(e, "PATCH", `/posts/${p.id}`, { version: 1, title: " New ", tags: ["#A", "b"], license: "CC0-1.0", download_allowed: true, description: "d" }, "ana");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ title: "New", tags: ["a", "b"], license: "CC0-1.0", download_allowed: true, description: "d", version: 2, kind: "world", owner_id: "ana" });
    const again = await call(e, "PATCH", `/posts/${p.id}`, { version: 2, title: "Newer" }, "ana");
    expect(await again.json()).toMatchObject({ title: "Newer", license: "CC0-1.0", version: 3 });
  });
  it("is owner only", async () => {
    const e = env();
    const p = await make(e);
    expect((await call(e, "PATCH", `/posts/${p.id}`, { version: 1, title: "x" }, "bob")).status).toBe(403);
    expect((await call(e, "PATCH", `/posts/${p.id}`, { version: 1, title: "x" })).status).toBe(401);
    expect((await call(e, "PATCH", "/posts/nope", { version: 1 }, "ana")).status).toBe(404);
  });
  it("stamps updated_at from the injected clock, not from a database function (TRI-94: Postgres has no strftime)", async () => {
    const e = { ...env(), now: () => Date.parse("2031-02-03T04:05:06.789Z") };
    const p = await make(e);
    const res = await call(e, "PATCH", `/posts/${p.id}`, { version: 1, title: "Later" }, "ana");
    expect(((await res.json()) as { updated_at: string }).updated_at).toBe("2031-02-03T04:05:06.789Z");
  });
  it("rejects a stale write with the current post, and changes nothing", async () => {
    const e = env();
    const p = await make(e);
    await call(e, "PATCH", `/posts/${p.id}`, { version: 1, title: "first" }, "ana");
    const res = await call(e, "PATCH", `/posts/${p.id}`, { version: 1, title: "second" }, "ana");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "stale_version", current: { title: "first", version: 2 } } });
  });
  it("validates like a new post and refuses kind, owner, price and a missing version", async () => {
    const e = env();
    const p = await make(e);
    const patch = (b: object) => call(e, "PATCH", `/posts/${p.id}`, { version: 1, ...b }, "ana");
    const code = async (b: object) => ((await (await patch(b)).json()) as { error: { code: string } }).error.code;
    expect(await code({ license: "MIT" })).toBe("invalid_license");
    expect(await code({ title: "" })).toBe("invalid_body");
    expect(await code({ download_allowed: "yes" })).toBe("invalid_body");
    expect(await code({ kind: "asset" })).toBe("invalid_body");
    expect(await code({ owner_id: "bob" })).toBe("invalid_body");
    expect(await code({ price_cents: 5 })).toBe("price_not_supported");
    expect(((await (await call(e, "PATCH", `/posts/${p.id}`, { title: "x" }, "ana")).json()) as { error: { code: string } }).error.code).toBe("invalid_body");
    expect(((await (await call(e, "GET", `/posts/${p.id}`, undefined, "ana")).json()) as { version: number }).version).toBe(1);
  });
  it("lists only the owner's posts; drafts only to the owner", async () => {
    const e = env();
    const a = await make(e, "ana");
    await make(e, "ana");
    await make(e, "bob");
    e.db.raw.exec(`UPDATE posts SET status = 'published' WHERE id = '${a.id}'`);
    const ids = async (user?: string) => ((await (await call(e, "GET", "/users/ana/posts", undefined, user)).json()) as { posts: { id: string; owner_id: string }[] }).posts;
    const own = await ids("ana");
    expect(own).toHaveLength(2);
    expect(own.every((p) => p.owner_id === "ana")).toBe(true);
    expect((await ids("bob")).map((p) => p.id)).toEqual([a.id]);
    expect((await ids()).map((p) => p.id)).toEqual([a.id]);
  });
});
