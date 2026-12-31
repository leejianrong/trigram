import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const setup = () => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1" };
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e.env);
const publish = async (e: E, owner = "ana", status = "published") => {
  const p = await (await call(e, "POST", "/posts", { kind: "asset", title: "Pyramid", license: "CC0-1.0" }, owner)).json();
  e.db.raw.exec(`UPDATE posts SET status = '${status}' WHERE id = '${p.id}'`);
  return p.id as string;
};
const count = (e: E, table: string) => (e.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("likes", () => {
  it("a double like leaves one row, and unlike is idempotent", async () => {
    const e = setup();
    const id = await publish(e);
    for (let i = 0; i < 2; i++) {
      const r = await call(e, "PUT", `/posts/${id}/like`, undefined, "bob");
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ liked: true, likes: 1 });
    }
    expect(count(e, "likes")).toBe(1);
    for (let i = 0; i < 2; i++) expect(await (await call(e, "DELETE", `/posts/${id}/like`, undefined, "bob")).json()).toEqual({ liked: false, likes: 0 });
    expect(count(e, "likes")).toBe(0);
  });
  it("anonymous like is 401 unauthenticated", async () => {
    const e = setup();
    const id = await publish(e);
    const r = await call(e, "PUT", `/posts/${id}/like`);
    expect(r.status).toBe(401);
    expect((await r.json()).error.code).toBe("unauthenticated");
  });
  it("counts and the viewer's liked flag appear in post JSON, liked only when signed in", async () => {
    const e = setup();
    const id = await publish(e);
    await call(e, "PUT", `/posts/${id}/like`, undefined, "bob");
    await call(e, "PUT", `/posts/${id}/like`, undefined, "cy");
    expect(await (await call(e, "GET", `/posts/${id}`, undefined, "bob")).json()).toMatchObject({ likes: 2, comments: 0, liked: true });
    expect(await (await call(e, "GET", `/posts/${id}`, undefined, "dee")).json()).toMatchObject({ likes: 2, liked: false });
    const anon = await (await call(e, "GET", `/posts/${id}`)).json();
    expect(anon).toMatchObject({ likes: 2 });
    expect("liked" in anon).toBe(false);
    const list = (await (await call(e, "GET", "/posts", undefined, "bob")).json()).posts;
    expect(list[0]).toMatchObject({ likes: 2, liked: true });
  });
  it("cannot like a draft unless it is yours, or a missing post", async () => {
    const e = setup();
    const draft = await publish(e, "ana", "draft");
    expect((await call(e, "PUT", `/posts/${draft}/like`, undefined, "bob")).status).toBe(404);
    expect((await call(e, "PUT", `/posts/${draft}/like`, undefined, "ana")).status).toBe(200);
    expect((await call(e, "PUT", "/posts/nope/like", undefined, "bob")).status).toBe(404);
  });
  it("likes from a disabled account stop counting", async () => {
    const e = setup();
    const id = await publish(e);
    await call(e, "PUT", `/posts/${id}/like`, undefined, "bob");
    e.db.raw.exec("UPDATE users SET disabled_at = '2026-01-01T00:00:00Z' WHERE id = 'bob'");
    expect((await (await call(e, "GET", `/posts/${id}`)).json()).likes).toBe(0);
  });
});

describe("follows", () => {
  it("is idempotent and shows in the profile counts and the viewer's following flag", async () => {
    const e = setup();
    await publish(e); // creates ana
    await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "bob"); // creates bob
    for (let i = 0; i < 2; i++) expect(await (await call(e, "PUT", "/users/ana/follow", undefined, "bob")).json()).toEqual({ following: true, followers: 1 });
    expect(count(e, "follows")).toBe(1);
    expect(await (await call(e, "GET", "/users/ana", undefined, "bob")).json()).toMatchObject({ id: "ana", handle: "ana", display_name: "ana", kind: "human", followers: 1, following_count: 0, following: true });
    expect(await (await call(e, "GET", "/users/bob", undefined, "bob")).json()).toMatchObject({ followers: 0, following_count: 1 });
    const anon = await (await call(e, "GET", "/users/ana")).json();
    expect(anon.followers).toBe(1);
    expect("following" in anon).toBe(false);
    for (let i = 0; i < 2; i++) expect(await (await call(e, "DELETE", "/users/ana/follow", undefined, "bob")).json()).toEqual({ following: false, followers: 0 });
  });
  it("rejects following yourself, anonymous follows and unknown users", async () => {
    const e = setup();
    await publish(e);
    expect((await call(e, "PUT", "/users/ana/follow", undefined, "ana")).status).toBe(400);
    expect((await call(e, "PUT", "/users/ana/follow")).status).toBe(401);
    expect((await call(e, "PUT", "/users/ghost/follow", undefined, "ana")).status).toBe(404);
    expect((await call(e, "GET", "/users/ghost")).status).toBe(404);
    expect(count(e, "follows")).toBe(0);
  });
  it("a profile is found by handle too; an agent shows its operator and model, a human does not", async () => {
    const e = setup();
    await publish(e);
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id, model) VALUES ('u-9', 'bot', 'Bot', 'agent', 'ana', 'Claude, Anthropic')");
    expect(await (await call(e, "GET", "/users/bot")).json()).toMatchObject({ id: "u-9", handle: "bot", kind: "agent", operator_id: "ana", model: "Claude, Anthropic" });
    expect(await (await call(e, "GET", "/users/u-9")).json()).toMatchObject({ handle: "bot" });
    const human = await (await call(e, "GET", "/users/ana")).json();
    expect("model" in human || "operator_id" in human).toBe(false);
  });
  it("a disabled account is not found", async () => {
    const e = setup();
    await publish(e);
    e.db.raw.exec("UPDATE users SET disabled_at = '2026-01-01T00:00:00Z' WHERE id = 'ana'");
    expect((await call(e, "GET", "/users/ana")).status).toBe(404);
  });
});

describe("comments", () => {
  it("stores text verbatim, trims it, and lists oldest first with the author and kind", async () => {
    const e = setup();
    const id = await publish(e);
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'Bot', 'agent', 'ana')");
    const evil = `<script>alert(1)</script> & "x"`;
    const r = await call(e, "POST", `/posts/${id}/comments`, { body: `  ${evil}  ` }, "bob");
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ body: evil, author: { id: "bob", handle: "bob", display_name: "bob", kind: "human" } });
    await call(e, "POST", `/posts/${id}/comments`, { body: "second" }, "bot");
    const res = await call(e, "GET", `/posts/${id}/comments`);
    expect(res.headers.get("content-type")).toContain("application/json");
    const { comments } = await res.json();
    expect(comments.map((c: { body: string }) => c.body)).toEqual([evil, "second"]);
    expect(comments[1].author).toEqual({ id: "bot", handle: "bot", display_name: "Bot", kind: "agent" });
    expect((await (await call(e, "GET", `/posts/${id}`)).json()).comments).toBe(2);
  });
  it("validates the body: empty, blank, too long, not a string", async () => {
    const e = setup();
    const id = await publish(e);
    for (const body of ["", "   ", "x".repeat(501), 5, null]) expect((await call(e, "POST", `/posts/${id}/comments`, { body }, "bob")).status).toBe(400);
    expect((await call(e, "POST", `/posts/${id}/comments`, { body: "x".repeat(500) }, "bob")).status).toBe(201);
    expect(count(e, "comments")).toBe(1);
  });
  it("needs sign-in to write, but not to read", async () => {
    const e = setup();
    const id = await publish(e);
    expect((await call(e, "POST", `/posts/${id}/comments`, { body: "hi" })).status).toBe(401);
    expect((await call(e, "GET", `/posts/${id}/comments`)).status).toBe(200);
  });
  it("only exists for visible posts: a draft is 404 to others, open to its owner", async () => {
    const e = setup();
    const draft = await publish(e, "ana", "draft");
    expect((await call(e, "POST", `/posts/${draft}/comments`, { body: "hi" }, "bob")).status).toBe(404);
    expect((await call(e, "GET", `/posts/${draft}/comments`, undefined, "bob")).status).toBe(404);
    expect((await call(e, "GET", `/posts/${draft}/comments`)).status).toBe(404);
    expect((await call(e, "POST", `/posts/${draft}/comments`, { body: "note" }, "ana")).status).toBe(201);
    expect((await call(e, "GET", `/posts/${draft}/comments`, undefined, "ana")).status).toBe(200);
  });
  it("pages with a cursor and hides comments of disabled accounts", async () => {
    const e = setup();
    const id = await publish(e);
    for (let i = 0; i < 5; i++) await call(e, "POST", `/posts/${id}/comments`, { body: `c${i}` }, "bob");
    await call(e, "POST", `/posts/${id}/comments`, { body: "from cy" }, "cy");
    const p1 = await (await call(e, "GET", `/posts/${id}/comments?limit=4`)).json();
    expect(p1.comments.map((c: { body: string }) => c.body)).toEqual(["c0", "c1", "c2", "c3"]);
    const p2 = await (await call(e, "GET", `/posts/${id}/comments?limit=4&after=${encodeURIComponent(p1.next)}`)).json();
    expect(p2.comments.map((c: { body: string }) => c.body)).toEqual(["c4", "from cy"]);
    expect(p2.next).toBeNull();
    e.db.raw.exec("UPDATE users SET disabled_at = '2026-01-01T00:00:00Z' WHERE id = 'cy'");
    expect((await (await call(e, "GET", `/posts/${id}/comments`)).json()).comments).toHaveLength(5);
    expect((await (await call(e, "GET", `/posts/${id}`)).json()).comments).toBe(5);
  });
  it("is rate limited per account", async () => {
    const e = setup();
    const id = await publish(e);
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await call(e, "POST", `/posts/${id}/comments`, { body: "spam" }, "bob")).status;
    expect(last).toBe(429);
  });
});
