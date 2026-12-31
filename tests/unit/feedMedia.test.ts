import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const BASE = "https://media.example.com";
const setup = (base: string | null = BASE) => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: base ?? undefined };
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e.env);
const create = async (e: E, owner = "ana") => (await (await call(e, "POST", "/posts", { kind: "world", title: "Cave", license: "CC0-1.0" }, owner)).json()).id as string;
/** What the optimizer job leaves behind (optimizer/job.ts): optimized + poster keys, then the post published with media_id. */
const optimize = (e: E, postId: string, over: Record<string, unknown> = {}) => {
  const m = { id: `m-${postId}`, optimized_key: `media/${postId}/m-${postId}/model.spz`, poster_key: `media/${postId}/m-${postId}/poster.webp`, format: "spz", bytes_optimized: 1234, splats: 500, ...over };
  e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized, splats) VALUES (?, ?, 'uploads/secret/original.ply', 99, ?, ?, ?, ?, ?)").run(m.id, postId, m.optimized_key, m.poster_key, m.format, m.bytes_optimized, m.splats);
  e.db.raw.prepare("UPDATE posts SET status = 'published', media_id = ? WHERE id = ?").run(m.id, postId);
};

describe("post media block (TRI-90)", () => {
  it("is built from the optimized row and the public base, never the original", async () => {
    const e = setup();
    const id = await create(e);
    optimize(e, id);
    const post = await (await call(e, "GET", `/posts/${id}`)).json();
    expect(post.media).toEqual({ format: "spz", url: `${BASE}/media/${id}/m-${id}/model.spz`, bytes: 1234, poster_url: `${BASE}/media/${id}/m-${id}/poster.webp`, splats: 500 });
    expect(JSON.stringify(post)).not.toContain("original");
    expect(JSON.stringify(post)).not.toContain("uploads/");
  });
  it("is null until the optimizer has published a file and a poster", async () => {
    const e = setup();
    const id = await create(e);
    expect((await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()).media).toBeNull();
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('m1', ?, 'uploads/x/original.glb', 5)").run(id);
    e.db.raw.prepare("UPDATE posts SET media_id = 'm1' WHERE id = ?").run(id);
    expect((await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()).media).toBeNull();
  });
  it("is null when no public base is configured", async () => {
    const e = setup(null);
    const id = await create(e);
    optimize(e, id);
    expect((await (await call(e, "GET", `/posts/${id}`)).json()).media).toBeNull();
    expect((await (await call(e, "GET", "/feed")).json()).posts).toEqual([]);
  });
  it("a trailing slash on the base is ignored", async () => {
    const e = setup(`${BASE}/`);
    const id = await create(e);
    optimize(e, id);
    expect((await (await call(e, "GET", `/posts/${id}`)).json()).media.url).toBe(`${BASE}/media/${id}/m-${id}/model.spz`);
  });
});

describe("GET /feed with media", () => {
  it("lists only posts with delivered media: drafts, removed and unprocessed posts are out", async () => {
    const e = setup();
    const ready = await create(e);
    optimize(e, ready);
    const unprocessed = await create(e);
    e.db.raw.prepare("UPDATE posts SET status = 'published' WHERE id = ?").run(unprocessed); // published but no media
    const draft = await create(e);
    optimize(e, draft);
    e.db.raw.prepare("UPDATE posts SET status = 'draft' WHERE id = ?").run(draft);
    const removed = await create(e);
    optimize(e, removed);
    e.db.raw.prepare("UPDATE posts SET status = 'removed' WHERE id = ?").run(removed);
    const feed = await (await call(e, "GET", "/feed")).json();
    expect(feed.posts.map((p: { id: string }) => p.id)).toEqual([ready]);
    expect(feed.posts[0]).toMatchObject({ owner_id: "ana", owner_kind: "human", owner_handle: "ana", media: { format: "spz" }, likes: 0, comments: 0, reason: "ranked" });
  });
  it("carries the viewer's liked flag and the like count, no extra request needed", async () => {
    const e = setup();
    const id = await create(e);
    optimize(e, id);
    await call(e, "PUT", `/posts/${id}/like`, undefined, "bob");
    expect((await (await call(e, "GET", "/feed", undefined, "bob")).json()).posts[0]).toMatchObject({ likes: 1, liked: true });
    expect("liked" in (await (await call(e, "GET", "/feed")).json()).posts[0]).toBe(false);
  });
  it("the owner still sees a processing post on their profile, others do not", async () => {
    const e = setup();
    const id = await create(e); // draft, no media: processing
    const mine = (await (await call(e, "GET", "/users/ana/posts", undefined, "ana")).json()).posts;
    expect(mine.map((p: { id: string; media: unknown }) => [p.id, p.media])).toEqual([[id, null]]);
    expect((await (await call(e, "GET", "/users/ana/posts", undefined, "bob")).json()).posts).toEqual([]);
  });
});
