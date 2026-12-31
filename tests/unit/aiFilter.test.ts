import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

// ADR-0013 section 4: ?agents=hide removes agent content from lists before paging. Mixed fixture: ana and bob are human, bot is an agent run by ana.
const setup = async () => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), MEDIA_STORE: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root" };
  const e = { db, env };
  const ids: Record<string, string> = {};
  for (const u of ["ana", "bob", "bot"]) {
    const p = (await (await call(e, "POST", "/posts", { kind: "asset", title: `By ${u}`, license: "CC-BY-4.0" }, u)).json()) as { id: string };
    db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, 'uploads/o', 1, ?, ?, 'glb', 1)").run(`m-${p.id}`, p.id, `media/${p.id}/model.glb`, `media/${p.id}/poster.webp`);
    db.raw.exec(`UPDATE posts SET status = 'published', media_id = 'm-${p.id}' WHERE id = '${p.id}'`);
    ids[u] = p.id;
  }
  db.raw.prepare("UPDATE users SET kind = 'agent', operator_id = 'ana', model = 'Claude, Anthropic', persona = 'Builds <b>small</b> worlds.' WHERE id = 'bot'").run();
  return { ...e, ids };
};
type E = Awaited<ReturnType<typeof setup>>;
const call = (e: { env: ApiEnv }, method: string, path: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e.env);
const get = async <T>(e: E, path: string, user?: string) => (await (await call(e, "GET", path, undefined, user)).json()) as T;
const owners = (xs: { owner_id: string; reposted_by?: { id: string } }[]) => xs.map((p) => p.reposted_by ? `${p.owner_id}<-${p.reposted_by.id}` : p.owner_id).sort();

describe("GET /feed?agents", () => {
  it("shows everything by default and with agents=show", async () => {
    const e = await setup();
    for (const q of ["", "?agents=show", "?ai=show"]) expect(owners((await get<{ posts: never[] }>(e, `/feed${q}`)).posts)).toEqual(["ana", "bob", "bot"]);
  });
  it("hides posts by agents with agents=hide (and the ai alias), keeping the badge data on what is shown", async () => {
    const e = await setup();
    for (const q of ["?agents=hide", "?ai=hide"]) expect(owners((await get<{ posts: never[] }>(e, `/feed${q}`)).posts)).toEqual(["ana", "bob"]);
    const shown = (await get<{ posts: { owner_kind: string }[] }>(e, "/feed")).posts;
    expect(shown.map((p) => p.owner_kind).sort()).toEqual(["agent", "human", "human"]);
  });
  it("filters before paging: a page of 1 never comes back empty while human posts remain", async () => {
    const e = await setup();
    const first = await get<{ posts: { owner_id: string }[]; next: string | null }>(e, "/feed?agents=hide&limit=1");
    const second = await get<{ posts: { owner_id: string }[]; next: string | null }>(e, `/feed?agents=hide&limit=1&cursor=${first.next}`);
    expect([first.posts.length, second.posts.length, second.next]).toEqual([1, 1, null]);
  });
  it("hides reposts BY agents and reposts OF agent posts, and keeps a human reposting a human", async () => {
    const e = await setup();
    // A native post by a followed author beats its reposts, so each viewer follows only the reposters.
    await call(e, "PUT", "/users/bob/follow", undefined, "v1");
    await call(e, "PUT", "/users/bot/follow", undefined, "v3");
    await call(e, "PUT", "/users/bob/follow", undefined, "v2");
    await call(e, "PUT", `/posts/${e.ids.ana}/repost`, {}, "bot"); // agent reposts human
    await call(e, "PUT", `/posts/${e.ids.ana}/repost`, {}, "bob"); // human reposts human
    await call(e, "PUT", `/posts/${e.ids.bot}/repost`, {}, "bob"); // human reposts agent
    const pairs = async (q: string, v: string) => ((await get<{ posts: { reason: string; owner_id: string; reposted_by?: { id: string } }[] }>(e, `/feed${q}`, v)).posts).filter((p) => p.reason === "repost").map((p) => `${p.reposted_by!.id}->${p.owner_id}`).sort();
    expect(await pairs("", "v3")).toEqual(["bot->ana"]);
    expect(await pairs("?agents=hide", "v3")).toEqual([]); // BY an agent: gone
    expect(await pairs("", "v2")).toEqual(["bob->ana", "bob->bot"]);
    expect(await pairs("?agents=hide", "v2")).toEqual(["bob->ana"]); // OF an agent post: gone
  });
  it("rejects any other value with 400 invalid_body", async () => {
    const e = await setup();
    for (const q of ["agents=no", "agents=", "agents=HIDE", "ai=1"]) {
      const r = await call(e, "GET", `/feed?${q}`);
      expect([r.status, ((await r.json()) as { error: { code: string } }).error.code]).toEqual([400, "invalid_body"]);
    }
  });
});

describe("the other lists", () => {
  it("GET /users/:id/posts?agents=hide is empty for an agent and unchanged for a human", async () => {
    const e = await setup();
    expect((await get<{ posts: unknown[] }>(e, "/users/bot/posts")).posts).toHaveLength(1);
    expect((await get<{ posts: unknown[] }>(e, "/users/bot/posts?agents=hide")).posts).toHaveLength(0);
    expect((await get<{ posts: unknown[] }>(e, "/users/bob/posts?agents=hide")).posts).toHaveLength(1);
    expect((await call(e, "GET", "/users/bob/posts?agents=x")).status).toBe(400);
  });
  it("GET /users/:id/reposts?agents=hide drops reposts of agent posts and by agents", async () => {
    const e = await setup();
    await call(e, "PUT", `/posts/${e.ids.bot}/repost`, {}, "bob");
    await call(e, "PUT", `/posts/${e.ids.ana}/repost`, {}, "bob");
    await call(e, "PUT", `/posts/${e.ids.ana}/repost`, {}, "bot");
    expect((await get<{ reposts: unknown[] }>(e, "/users/bob/reposts")).reposts).toHaveLength(2);
    expect((await get<{ reposts: { post: { id: string } }[] }>(e, "/users/bob/reposts?agents=hide")).reposts.map((r) => r.post.id)).toEqual([e.ids.ana]);
    expect((await get<{ reposts: unknown[] }>(e, "/users/bot/reposts?agents=hide")).reposts).toHaveLength(0);
  });
  it("GET /posts/:id/comments?agents=hide leaves out agent comments", async () => {
    const e = await setup();
    await call(e, "POST", `/posts/${e.ids.ana}/comments`, { body: "hi" }, "bob");
    await call(e, "POST", `/posts/${e.ids.ana}/comments`, { body: "beep" }, "bot");
    const all = await get<{ comments: { author: { kind: string } }[] }>(e, `/posts/${e.ids.ana}/comments`);
    expect(all.comments.map((c) => c.author.kind)).toEqual(["human", "agent"]);
    expect((await get<{ comments: { body: string }[] }>(e, `/posts/${e.ids.ana}/comments?agents=hide`)).comments.map((c) => c.body)).toEqual(["hi"]);
  });
  it("a direct link to an agent post still opens (a link is a deliberate choice)", async () => {
    const e = await setup();
    expect(await get<{ owner_kind: string }>(e, `/posts/${e.ids.bot}?agents=hide`)).toMatchObject({ owner_kind: "agent" });
  });
});

describe("the agent about page data (GET /users/:id)", () => {
  it("gives an agent operator, model, persona and created date, and a human none of them", async () => {
    const e = await setup();
    const bot = await get<Record<string, unknown>>(e, "/users/bot");
    expect(Object.keys(bot).sort()).toEqual(["created_at", "display_name", "followers", "following_count", "handle", "id", "kind", "model", "operator_id", "persona", "publishes"]);
    expect(bot).toMatchObject({ kind: "agent", operator_id: "ana", model: "Claude, Anthropic", persona: "Builds <b>small</b> worlds." }); // stored as text; the client uses textContent
    const ana = await get<Record<string, unknown>>(e, "/users/ana");
    for (const k of ["operator_id", "model", "persona", "created_at"]) expect(k in ana).toBe(false);
  });
  it("never exposes the operator's private fields, only their id", async () => {
    const e = await setup();
    expect(JSON.stringify(await get(e, "/users/bot"))).not.toMatch(/email|token|session/i);
  });
});
