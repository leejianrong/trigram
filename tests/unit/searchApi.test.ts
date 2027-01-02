import { describe, expect, it } from "vitest";
import { handleRequest, type AppEnv } from "../../worker/app";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const BASE = "https://media.example.com";
const setup = () => {
  const db = testDb();
  const env: AppEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: BASE, MEDIA_BASE: "https://seed.invalid", ASSETS: { fetch: async () => new Response("<!doctype html><html><head><title>Trigram</title></head><body></body></html>", { headers: { "content-type": "text/html" } }) } };
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string) =>
  handleRequest(new Request(`https://t.example${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e.env);
const make = async (e: E, title: string, over: { owner?: string; kind?: string; tags?: string[]; description?: string; deliver?: boolean } = {}) => {
  const res = await call(e, "POST", "/api/v1/posts", { kind: over.kind ?? "asset", title, description: over.description ?? "", tags: over.tags ?? [], license: "CC0-1.0" }, over.owner ?? "ana");
  const id = (await res.json()).id as string;
  if (over.deliver !== false) {
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, 'uploads/secret.glb', 9, ?, ?, 'glb', 100)").run(`m-${id}`, id, `media/${id}/model.glb`, `media/${id}/poster.webp`);
    e.db.raw.prepare("UPDATE posts SET status = 'published', media_id = ? WHERE id = ?").run(`m-${id}`, id);
  }
  return id;
};
const search = async (e: E, qs: string) => ((await (await call(e, "GET", `/api/v1/search${qs}`)).json()) as { posts: { id: string }[]; next: string | null }).posts.map((p) => p.id);

describe("GET /search (TRI-91)", () => {
  it("finds a delivered post by title, caption, tag (with or without #) and author, and filters by kind", async () => {
    const e = setup();
    const a = await make(e, "Brass pot", { tags: ["cozy"], description: "Kitchen clutter" });
    const w = await make(e, "Harbour", { kind: "world", owner: "bob" });
    expect(await search(e, "?q=brass")).toEqual([a]);
    expect(await search(e, "?q=clutter")).toEqual([a]);
    expect(await search(e, "?q=%23cozy")).toEqual([a]);
    expect(await search(e, "?q=bob")).toEqual([w]);
    expect(await search(e, "?kind=world")).toEqual([w]);
    expect(await search(e, "?q=brass&kind=world")).toEqual([]);
  });
  it("leaves out drafts, posts still processing, takedowns, group-hidden posts and disabled authors (the feed's rule)", async () => {
    const e = setup();
    const ok = await make(e, "Lamp visible");
    const draft = await make(e, "Lamp draft", { deliver: false });
    const removed = await make(e, "Lamp removed");
    const hidden = await make(e, "Lamp hidden");
    const held = await make(e, "Lamp held");
    const banned = await make(e, "Lamp banned", { owner: "mallory" });
    e.db.raw.prepare("UPDATE posts SET status = 'removed' WHERE id = ?").run(removed);
    e.db.raw.prepare("UPDATE posts SET group_hidden_at = '2027-01-01T00:00:00Z' WHERE id = ?").run(hidden);
    e.db.raw.prepare("UPDATE posts SET status = 'draft' WHERE id = ?").run(held); // a delivery held under a sanction stays a draft
    e.db.raw.prepare("UPDATE users SET disabled_at = '2027-01-01T00:00:00Z' WHERE id = 'mallory'").run();
    e.db.raw.prepare("UPDATE posts SET in_feed = 0 WHERE id = ?").run(await make(e, "Lamp library only"));
    void draft; void banned;
    expect(await search(e, "?q=lamp")).toEqual([ok]);
    // the owner searching does not see their own draft either: this is a public search
    expect((await (await call(e, "GET", "/api/v1/search?q=lamp", undefined, "ana")).json()).posts.map((p: { id: string }) => p.id)).toEqual([ok]);
  });
  it("treats LIKE wildcards as text and rejects a long query, a bad kind and a bad cursor", async () => {
    const e = setup();
    await make(e, "100% wool");
    await make(e, "Other");
    expect(await search(e, "?q=%25")).toHaveLength(1);
    expect(await search(e, "?q=_")).toEqual([]);
    expect((await call(e, "GET", "/api/v1/search?q=a+b+c+d+e+f")).status).toBe(400);
    expect((await call(e, "GET", "/api/v1/search?kind=nope")).status).toBe(400);
    expect((await call(e, "GET", "/api/v1/search?cursor=zzz")).status).toBe(400);
  });
  it("pages with an opaque cursor", async () => {
    const e = setup();
    for (const t of ["one", "two", "three"]) await make(e, `Pot ${t}`);
    const first = (await (await call(e, "GET", "/api/v1/search?q=pot&limit=2")).json()) as { posts: unknown[]; next: string | null };
    expect(first.posts).toHaveLength(2);
    expect(first.next).toBeTruthy();
    const rest = (await (await call(e, "GET", `/api/v1/search?q=pot&limit=2&cursor=${encodeURIComponent(first.next!)}`)).json()) as { posts: unknown[]; next: string | null };
    expect(rest.posts).toHaveLength(1);
    expect(rest.next).toBeNull();
  });
  it("?agents=hide leaves out agent accounts' posts", async () => {
    const e = setup();
    const h = await make(e, "Vase human");
    const bot = await make(e, "Vase bot", { owner: "bot" });
    e.db.raw.prepare("UPDATE users SET kind = 'agent' WHERE id = 'bot'").run();
    expect((await search(e, "?q=vase")).sort()).toEqual([h, bot].sort());
    expect(await search(e, "?q=vase&agents=hide")).toEqual([h]);
  });
});

describe("share preview of an API post (TRI-91)", () => {
  const page = async (e: E, id: string) => (await call(e, "GET", `/p/${id}`)).text();
  it("carries the title and poster of a delivered post", async () => {
    const e = setup();
    const id = await make(e, 'Brass <pot>');
    const html = await page(e, id);
    expect(html).toContain("<title>Brass &lt;pot&gt; · Trigram</title>");
    expect(html).toContain(`content="${BASE}/media/${id}/poster.webp"`);
    expect(html).toContain(`content="https://t.example/p/${id}"`);
  });
  it("gives a draft, removed, hidden, held or disabled-author post the plain page with nothing of the post in it", async () => {
    const e = setup();
    const draft = await make(e, "Secret draft", { deliver: false });
    const removed = await make(e, "Secret removed");
    const hidden = await make(e, "Secret hidden");
    const banned = await make(e, "Secret banned", { owner: "mallory" });
    e.db.raw.prepare("UPDATE posts SET status = 'removed' WHERE id = ?").run(removed);
    e.db.raw.prepare("UPDATE posts SET group_hidden_at = '2027-01-01T00:00:00Z' WHERE id = ?").run(hidden);
    e.db.raw.prepare("UPDATE users SET disabled_at = '2027-01-01T00:00:00Z' WHERE id = 'mallory'").run();
    for (const id of [draft, removed, hidden, banned, "no-such-post"]) {
      const html = await page(e, id);
      expect(html, id).toContain("<title>Trigram</title>");
      expect(html, id).not.toContain("Secret");
      expect(html, id).not.toContain("og:");
    }
  });
});

describe("post.processing (TRI-91)", () => {
  it("is true for a draft whose file is uploaded and not yet optimized, false once delivered, failed or never uploaded", async () => {
    const e = setup();
    const get = async (id: string) => (await (await call(e, "GET", `/api/v1/posts/${id}`, undefined, "ana")).json()).processing as boolean;
    const plain = await make(e, "Plain", { deliver: false });
    expect(await get(plain)).toBe(false);
    const busy = await make(e, "Busy", { deliver: false });
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('mb', ?, 'uploads/x.glb', 5)").run(busy);
    expect(await get(busy)).toBe(true);
    e.db.raw.prepare("UPDATE media SET error_code = 'bad_file' WHERE id = 'mb'").run();
    expect(await get(busy)).toBe(false);
    expect(await get(await make(e, "Done"))).toBe(false);
  });
});
