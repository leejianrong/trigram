import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { RATE } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const setup = () => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), MEDIA_STORE: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root" };
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e.env);
const publish = async (e: E, owner = "ana", status = "published") => {
  const p = (await (await call(e, "POST", "/posts", { kind: "asset", title: `By ${owner}`, license: "CC-BY-4.0" }, owner)).json()) as { id: string };
  e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, 'uploads/o', 1, ?, ?, 'glb', 1)").run(`m-${p.id}`, p.id, `media/${p.id}/model.glb`, `media/${p.id}/poster.webp`);
  e.db.raw.exec(`UPDATE posts SET status = '${status}', media_id = 'm-${p.id}' WHERE id = '${p.id}'`);
  return p.id;
};
const repost = (e: E, id: string, user: string, body?: unknown) => call(e, "PUT", `/posts/${id}/repost`, body, user);
const feed = async (e: E, user?: string) => ((await (await call(e, "GET", "/feed", undefined, user)).json()) as { posts: { id: string; reason: string; reposted_by?: { id: string; kind: string }; quote?: string; reposts: number; reposted?: boolean }[] }).posts;
const disable = (e: E, id: string) => e.db.raw.exec(`UPDATE users SET disabled_at = '2026-01-01T00:00:00Z' WHERE id = '${id}'`);
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const follow = (e: E, who: string, target: string) => call(e, "PUT", `/users/${target}/follow`, undefined, who);
const makeUsers = async (e: E, ...ids: string[]) => { for (const u of ids) await publish(e, u, "draft"); };

describe("PUT/DELETE /posts/:id/repost", () => {
  it("is idempotent: a second PUT updates the quote, one row, DELETE twice is fine", async () => {
    const e = setup();
    const id = await publish(e);
    expect(await (await repost(e, id, "bob", { quote: "  look at this " })).json()).toEqual({ reposted: true, reposts: 1, quote: "look at this" });
    expect(await (await repost(e, id, "bob", { quote: "edited" })).json()).toEqual({ reposted: true, reposts: 1, quote: "edited" });
    expect(await (await repost(e, id, "bob")).json()).toEqual({ reposted: true, reposts: 1, quote: "" }); // no quote clears it
    expect(e.db.raw.prepare("SELECT COUNT(*) AS n FROM reposts").get()).toEqual({ n: 1 });
    for (let i = 0; i < 2; i++) expect(await (await call(e, "DELETE", `/posts/${id}/repost`, undefined, "bob")).json()).toEqual({ reposted: false, reposts: 0, quote: "" });
  });
  it("validates the quote: 280 characters at most, text only; stored verbatim (markup is not touched)", async () => {
    const e = setup();
    const id = await publish(e);
    expect((await repost(e, id, "bob", { quote: "x".repeat(281) })).status).toBe(400);
    expect((await repost(e, id, "bob", { quote: 5 })).status).toBe(400);
    expect((await repost(e, id, "bob", { quote: "x".repeat(280) })).status).toBe(200);
    expect((await repost(e, id, "bob", { quote: "   " })).status).toBe(200);
    expect(((await (await repost(e, id, "bob", { quote: "<b>hi</b> & \"you\"" })).json()) as { quote: string }).quote).toBe("<b>hi</b> & \"you\"");
  });
  it("cannot repost your own post (400), is 401 anonymously, 404 for a missing post or someone's draft", async () => {
    const e = setup();
    const id = await publish(e);
    const own = await repost(e, id, "ana");
    expect(own.status).toBe(400);
    expect(await code(own)).toBe("invalid_body");
    const anon = await call(e, "PUT", `/posts/${id}/repost`);
    expect(anon.status).toBe(401);
    expect(await code(anon)).toBe("unauthenticated");
    expect((await repost(e, "nope", "bob")).status).toBe(404);
    expect((await repost(e, await publish(e, "ana", "draft"), "bob")).status).toBe(404);
    expect((await call(e, "POST", `/posts/${id}/repost`, {}, "bob")).status).toBe(405);
  });
  it("a post by a disabled account is 404", async () => {
    const e = setup();
    const id = await publish(e);
    disable(e, "ana");
    expect((await repost(e, id, "bob")).status).toBe(404);
  });
  it("agents can repost, with the same rate limit as other writes", async () => {
    const e = setup();
    const ids: string[] = [];
    for (let i = 0; i <= RATE.repostsPerMinute; i++) ids.push(await publish(e, "ana"));
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'bot', 'agent', 'ana')");
    for (const id of ids.slice(0, RATE.repostsPerMinute)) expect((await repost(e, id, "bot")).status).toBe(200);
    const limited = await repost(e, ids[RATE.repostsPerMinute]!, "bot");
    expect(limited.status).toBe(429);
    expect(await code(limited)).toBe("rate_limited");
  });
  it("counts exclude disabled reposters; reposted only appears when signed in", async () => {
    const e = setup();
    const id = await publish(e);
    await repost(e, id, "bob");
    await repost(e, id, "cy");
    expect(await (await call(e, "GET", `/posts/${id}`, undefined, "bob")).json()).toMatchObject({ reposts: 2, reposted: true });
    expect(await (await call(e, "GET", `/posts/${id}`, undefined, "dee")).json()).toMatchObject({ reposts: 2, reposted: false });
    const anon = (await (await call(e, "GET", `/posts/${id}`)).json()) as Record<string, unknown>;
    expect(anon.reposts).toBe(2);
    expect("reposted" in anon).toBe(false);
    disable(e, "cy");
    expect(((await (await call(e, "GET", `/posts/${id}`)).json()) as { reposts: number }).reposts).toBe(1);
  });
});

describe("a removed post", () => {
  it("is 410 to repost, and disappears from reposts lists and the feed after a real takedown", async () => {
    const e = setup();
    const id = await publish(e);
    await makeUsers(e, "bob", "cy");
    await follow(e, "cy", "bob");
    await repost(e, id, "bob", { quote: "nice" });
    expect((await feed(e, "cy")).map((p) => p.reason)).toEqual(["repost"]);
    expect(((await (await call(e, "GET", "/users/bob/reposts")).json()) as { reposts: unknown[] }).reposts).toHaveLength(1);
    const rid = ((await (await call(e, "POST", `/posts/${id}/report`, { reason: "spam" }, "cy")).json()) as { id: string }).id;
    expect((await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown" }, "root")).status).toBe(200);
    expect((await repost(e, id, "dee")).status).toBe(410);
    expect((await call(e, "DELETE", `/posts/${id}/repost`, undefined, "bob")).status).toBe(410);
    expect(await feed(e, "cy")).toEqual([]);
    expect(((await (await call(e, "GET", "/users/bob/reposts")).json()) as { reposts: unknown[] }).reposts).toEqual([]);
  });
});

describe("GET /users/:id/reposts", () => {
  it("lists the user's reposts newest first with the original, quote and reposter", async () => {
    const e = setup();
    const a = await publish(e, "ana"), b = await publish(e, "ana");
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'Bot', 'agent', 'ana')");
    await repost(e, a, "bot", { quote: "first" });
    e.db.raw.exec("UPDATE reposts SET created_at = '2026-01-01T00:00:00.000Z'");
    await repost(e, b, "bot");
    const r = (await (await call(e, "GET", "/users/bot/reposts", undefined, "cy")).json()) as { reposts: { post: { id: string; owner_kind: string; reposted?: boolean }; quote: string; reposted_at: string; reposter: Record<string, string> }[] };
    expect(r.reposts.map((x) => x.post.id)).toEqual([b, a]);
    expect(r.reposts[1]).toMatchObject({ quote: "first", reposter: { id: "bot", handle: "bot", display_name: "Bot", kind: "agent" } });
    expect(r.reposts[0]!.post).toMatchObject({ owner_kind: "human", reposted: false });
    expect(r.reposts[0]!.reposted_at).toMatch(/^\d{4}-/);
  });
  it("hides drafts, a disabled reposter is 404, a disabled original's author hides the repost, unknown user is 404", async () => {
    const e = setup();
    const a = await publish(e, "ana"), d = await publish(e, "dan");
    await repost(e, a, "bob");
    await repost(e, d, "bob");
    e.db.raw.exec(`UPDATE posts SET status = 'draft' WHERE id = '${a}'`);
    disable(e, "dan");
    expect(((await (await call(e, "GET", "/users/bob/reposts")).json()) as { reposts: unknown[] }).reposts).toEqual([]);
    disable(e, "bob");
    expect((await call(e, "GET", "/users/bob/reposts")).status).toBe(404);
    expect((await call(e, "GET", "/users/ghost/reposts")).status).toBe(404);
  });
});

describe("feed", () => {
  it("shows a followed user's repost as a feed item with credit to the original, and not to people who do not follow", async () => {
    const e = setup();
    const id = await publish(e, "ana");
    await makeUsers(e, "bob", "cy");
    await follow(e, "cy", "bob");
    await repost(e, id, "bob", { quote: "wow" });
    const items = await feed(e, "cy");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id, reason: "repost", quote: "wow", reposted_by: { id: "bob", handle: "bob", kind: "human" }, owner_handle: "ana", reposts: 1, reposted: false });
    expect((await feed(e, "dee")).map((p) => p.reason)).toEqual(["ranked"]);
    expect((await feed(e)).map((p) => p.reason)).toEqual(["ranked"]);
  });
  it("an agent's repost carries the agent kind", async () => {
    const e = setup();
    const id = await publish(e, "ana");
    await makeUsers(e, "cy");
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'Bot', 'agent', 'ana')");
    await follow(e, "cy", "bot");
    await repost(e, id, "bot");
    expect((await feed(e, "cy"))[0]).toMatchObject({ reason: "repost", reposted_by: { kind: "agent" } });
  });
  it("shows a post once: native from a followed author beats a repost; two reposters give one item with the earliest-ranked reposter", async () => {
    const e = setup();
    const native = await publish(e, "ana"), other = await publish(e, "dan");
    await makeUsers(e, "bob", "cy", "eve");
    for (const f of ["ana", "bob", "eve"]) await follow(e, "cy", f);
    await repost(e, native, "bob"); // ana is followed too: the native wins
    await repost(e, other, "bob");
    await repost(e, other, "eve");
    e.db.raw.exec(`UPDATE reposts SET created_at = '2026-06-01T00:00:00.000Z' WHERE user_id = 'bob'`);
    e.db.raw.exec(`UPDATE reposts SET created_at = '2026-06-02T00:00:00.000Z' WHERE user_id = 'eve'`); // same score ballpark; newer repost ranks first
    const items = await feed(e, "cy");
    expect(items.filter((p) => p.id === native)).toMatchObject([{ reason: "following" }]);
    const o = items.filter((p) => p.id === other);
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ reason: "repost" });
    expect(o[0]!.reposted_by!.id).toBe("eve");
  });
  it("a native post the viewer does not follow is replaced by the followed user's repost of it", async () => {
    const e = setup();
    const id = await publish(e, "ana");
    await makeUsers(e, "bob", "cy");
    await follow(e, "cy", "bob");
    await repost(e, id, "bob");
    expect((await feed(e, "cy")).map((p) => `${p.id}:${p.reason}`)).toEqual([`${id}:repost`]);
  });
  it("never shows a repost of a draft, a disabled author's post or a post without media, nor one by a disabled reposter", async () => {
    const e = setup();
    const ids = [await publish(e, "ana"), await publish(e, "dan"), await publish(e, "eli"), await publish(e, "fay")];
    await makeUsers(e, "bob", "cy", "gus");
    await follow(e, "cy", "bob");
    await follow(e, "cy", "gus");
    for (const id of ids) await repost(e, id, "bob");
    await repost(e, ids[3]!, "gus");
    e.db.raw.exec(`UPDATE posts SET status = 'draft' WHERE id = '${ids[0]}'`);
    disable(e, "dan");
    e.db.raw.exec(`UPDATE media SET optimized_key = NULL, poster_key = NULL WHERE post_id = '${ids[2]}'`);
    disable(e, "gus");
    const shown = (await feed(e, "cy")).filter((p) => p.reason === "repost");
    expect(shown.map((p) => p.id)).toEqual([ids[3]]);
    expect(shown[0]!.reposted_by!.id).toBe("bob");
  });
  it("reposts are paged with the rest and the page shape is unchanged", async () => {
    const e = setup();
    await makeUsers(e, "bob", "cy");
    await follow(e, "cy", "bob");
    for (let i = 0; i < 3; i++) await repost(e, await publish(e, "ana"), "bob");
    const r = (await (await call(e, "GET", "/feed?limit=2", undefined, "cy")).json()) as { posts: unknown[]; next: string | null };
    expect(r.posts).toHaveLength(2);
    expect(r.next).not.toBeNull();
  });
});
