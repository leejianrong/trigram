import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { RATE } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const setup = () => {
  const db = testDb();
  const store = memoryBucket();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), MEDIA_STORE: store, DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "op-secret" };
  return { db, env, store };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(user ? { "x-dev-user": user } : {}), ...headers } }), e.env);
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
/** A published post with delivered files in the public bucket, as the optimizer leaves it. */
const publish = async (e: E, owner = "ana", status = "published") => {
  const p = (await (await call(e, "POST", "/posts", { kind: "asset", title: "Pyramid", license: "CC0-1.0" }, owner)).json()) as { id: string };
  const dir = `media/${p.id}/m1`;
  e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, 'uploads/o', 1, ?, ?, 'glb', 1)").run(`m-${p.id}`, p.id, `${dir}/model.glb`, `${dir}/poster.webp`);
  await e.store.put(`${dir}/model.glb`, "x");
  await e.store.put(`${dir}/poster.webp`, "y");
  e.db.raw.exec(`UPDATE posts SET status = '${status}', media_id = 'm-${p.id}' WHERE id = '${p.id}'`);
  return p.id;
};
const report = (e: E, id: string, user = "bob", reason = "spam", extra: object = {}) => call(e, "POST", `/posts/${id}/report`, { reason, ...extra }, user);
const rows = (e: E, sql: string) => e.db.raw.prepare(sql).all() as Record<string, unknown>[];

describe("reporting a post", () => {
  it("creates a report (201) and a repeat returns the same one (200), so one row per user and post", async () => {
    const e = setup();
    const id = await publish(e);
    const a = await report(e, id, "bob", "spam", { note: "  ads " });
    expect(a.status).toBe(201);
    const first = (await a.json()) as { id: string; note: string; status: string };
    expect(first).toMatchObject({ status: "open", note: "ads" });
    const b = await report(e, id, "bob", "hate");
    expect(b.status).toBe(200);
    expect(((await b.json()) as { id: string }).id).toBe(first.id);
    expect(rows(e, "SELECT * FROM reports")).toHaveLength(1);
    expect((await report(e, id, "cat")).status).toBe(201); // another user is a second report
  });
  it("agents can report too", async () => {
    const e = setup();
    const id = await publish(e);
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'bot', 'agent', 'ana')");
    expect((await report(e, id, "bot")).status).toBe(201);
  });
  it("validates reason and note, and needs a sign-in", async () => {
    const e = setup();
    const id = await publish(e);
    expect(await code(await report(e, id, "bob", "meh"))).toBe("invalid_body");
    expect(await code(await call(e, "POST", `/posts/${id}/report`, {}, "bob"))).toBe("invalid_body");
    expect(await code(await report(e, id, "bob", "spam", { note: "x".repeat(501) }))).toBe("invalid_body");
    const anon = await call(e, "POST", `/posts/${id}/report`, { reason: "spam" });
    expect(anon.status).toBe(401);
    expect(rows(e, "SELECT * FROM reports")).toHaveLength(0);
  });
  it("404 for a draft or unknown post, 410 for a removed one", async () => {
    const e = setup();
    const draft = await publish(e, "ana", "draft");
    expect((await report(e, draft)).status).toBe(404);
    expect((await report(e, "nope")).status).toBe(404);
    const gone = await publish(e, "ana", "removed");
    expect((await report(e, gone)).status).toBe(410);
  });
  it("429 on the 6th new report in an hour; a repeat does not use the allowance; the window resets", async () => {
    const e = setup();
    let t = Date.parse("2027-01-01T10:00:00Z");
    e.env.now = () => t;
    const ids: string[] = [];
    for (let i = 0; i < RATE.reportsPerHour + 1; i++) ids.push(await publish(e));
    for (const id of ids.slice(0, RATE.reportsPerHour)) expect((await report(e, id)).status).toBe(201);
    expect((await report(e, ids[0]!)).status).toBe(200);
    const over = await report(e, ids[RATE.reportsPerHour]!);
    expect(over.status).toBe(429);
    expect(await code(over)).toBe("rate_limited");
    expect((await report(e, ids[RATE.reportsPerHour]!, "cat")).status).toBe(201); // per account
    t += 3600_000;
    expect((await report(e, ids[RATE.reportsPerHour]!)).status).toBe(201);
  });
});

describe("admin queue", () => {
  it("is operators only: 401 anonymous, 403 for others, allowlisted human and the bearer key work", async () => {
    const e = setup();
    const id = await publish(e);
    await report(e, id);
    expect((await call(e, "GET", "/admin/reports")).status).toBe(401);
    expect((await call(e, "GET", "/admin/reports", undefined, "bob")).status).toBe(403);
    expect((await call(e, "GET", "/admin/reports", undefined, undefined, { authorization: "Bearer wrong" })).status).toBe(403);
    expect((await call(e, "POST", "/admin/reports/x/resolve", { action: "dismiss" }, "bob")).status).toBe(403);
    expect((await call(e, "POST", `/admin/posts/${id}/restore`, {}, "bob")).status).toBe(403);
    expect((await call(e, "GET", "/admin/reports", undefined, "root")).status).toBe(200);
    expect((await call(e, "GET", "/admin/reports", undefined, undefined, { authorization: "Bearer op-secret" })).status).toBe(200);
  });
  it("lists open reports newest first with post, owner and a per-post count", async () => {
    const e = setup();
    const a = await publish(e);
    const b = await publish(e, "dan");
    let t = Date.parse("2027-01-01T10:00:00Z");
    for (const [id, who, reason] of [[a, "bob", "spam"], [a, "cat", "hate"], [b, "bob", "illegal"]] as const) {
      e.db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(who, who, who);
      e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason, created_at) VALUES (?, 'post', ?, ?, ?, ?)").run(`${id}-${who}`, id, who, reason, new Date((t += 1000)).toISOString());
    }
    const q = (await (await call(e, "GET", "/admin/reports?status=open&limit=2", undefined, "root")).json()) as { reports: Record<string, unknown>[] };
    expect(q.reports).toHaveLength(2);
    expect(q.reports[0]).toMatchObject({ target_type: "post", target_id: b, reason: "illegal", target: { title: "Pyramid", post_kind: "asset", owner_id: "dan" }, report_count: 1 });
    expect(q.reports[1]).toMatchObject({ target_id: a, report_count: 2 });
    expect((await call(e, "GET", "/admin/reports?status=bogus", undefined, "root")).status).toBe(400);
  });
});

describe("takedown", () => {
  const setupTakedown = async () => {
    const e = setup();
    const id = await publish(e);
    const r = (await (await report(e, id)).json()) as { id: string };
    await report(e, id, "cat");
    return { e, id, rid: r.id };
  };
  it("removes the post, actions every open report, logs it, deletes the delivered files and bumps the version", async () => {
    const { e, id, rid } = await setupTakedown();
    const v0 = (rows(e, `SELECT version FROM posts WHERE id = '${id}'`)[0] as { version: number }).version;
    const res = await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown", note: "illegal" }, "root");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "actioned", post_status: "removed", revoked: { deleted: 2, failed: 0 } });
    expect(rows(e, `SELECT status, version FROM posts WHERE id = '${id}'`)[0]).toEqual({ status: "removed", version: v0 + 1 });
    expect(rows(e, "SELECT status, resolved_by FROM reports").map((r) => `${r.status}:${r.resolved_by}`)).toEqual(["actioned:root", "actioned:root"]);
    expect(rows(e, "SELECT actor, action, target_type, target_id FROM moderation_log")).toEqual([{ actor: "root", action: "takedown", target_type: "post", target_id: id }]);
    expect(e.store.keys()).toEqual([]);
    expect(rows(e, "SELECT optimized_key, poster_key FROM media")[0]).toEqual({ optimized_key: null, poster_key: null });
    expect((await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "dismiss" }, "root")).status).toBe(409); // already resolved
  });
  it("the post is 410 for everyone, and gone from feed, lists, comments, likes and edits, at once", async () => {
    const { e, id, rid } = await setupTakedown();
    const other = await publish(e, "ana");
    await call(e, "POST", `/posts/${id}/comments`, { body: "hi" }, "bob");
    await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown" }, "root");
    for (const user of [undefined, "ana", "bob", "root"]) {
      const r = await call(e, "GET", `/posts/${id}`, undefined, user);
      expect(r.status).toBe(410);
      const body = (await r.json()) as { error: { code: string; message: string }; title?: string };
      expect(body.error.code).toBe("gone");
      expect(JSON.stringify(body)).not.toContain("Pyramid");
    }
    const feed = (await (await call(e, "GET", "/feed")).json()) as { posts: { id: string }[] };
    expect(feed.posts.map((p) => p.id)).toEqual([other]);
    for (const [viewer, path] of [[undefined, "/users/ana/posts"], ["ana", "/users/ana/posts"], [undefined, "/posts"]] as const) {
      const l = (await (await call(e, "GET", path, undefined, viewer)).json()) as { posts: { id: string }[] };
      expect(l.posts.map((p) => p.id), `${viewer} ${path}`).toEqual([other]);
    }
    expect((await call(e, "GET", `/posts/${id}/comments`)).status).toBe(410);
    expect((await call(e, "POST", `/posts/${id}/comments`, { body: "x" }, "bob")).status).toBe(410);
    expect((await call(e, "PUT", `/posts/${id}/like`, undefined, "bob")).status).toBe(410);
    expect((await call(e, "PATCH", `/posts/${id}`, { version: 1, title: "x" }, "ana")).status).toBe(410);
    expect((await call(e, "POST", `/posts/${id}/media`, { filename: "a.glb", bytes: 10 }, "ana")).status).toBe(410);
  });
  it("never deletes outside the post's own media prefix, and keeps the key when a delete fails", async () => {
    const e = setup();
    const id = await publish(e);
    e.db.raw.prepare("UPDATE media SET poster_key = 'seed/poster.webp' WHERE post_id = ?").run(id);
    await e.store.put("seed/poster.webp", "keep");
    const bad = e.store.delete;
    e.store.delete = async (k) => { if (k.endsWith("model.glb")) throw new Error("boom"); return bad(k); };
    const rid = ((await (await report(e, id)).json()) as { id: string }).id;
    const res = (await (await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown" }, "root")).json()) as { post_status: string; revoked: { deleted: number; failed: number } };
    expect(res).toMatchObject({ post_status: "removed", revoked: { deleted: 0, failed: 2 } });
    expect(e.store.keys().sort()).toEqual([`media/${id}/m1/model.glb`, `media/${id}/m1/poster.webp`, "seed/poster.webp"].sort());
    expect((rows(e, "SELECT optimized_key FROM media")[0] as { optimized_key: string }).optimized_key).toBeTruthy(); // kept for a retry
  });
  it("still removes the post when there is no media store (the Worker today), and says nothing was deleted", async () => {
    const e = setup();
    delete e.env.MEDIA_STORE;
    const id = await publish(e);
    const rid = ((await (await report(e, id)).json()) as { id: string }).id;
    const res = (await (await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown" }, "root")).json()) as { revoked: { deleted: number; failed: number } };
    expect(res.revoked).toEqual({ deleted: 0, failed: 2 });
    expect((await call(e, "GET", `/posts/${id}`)).status).toBe(410);
  });
  it("dismiss closes only that report, leaves the post up and logs it", async () => {
    const { e, id, rid } = await setupTakedown();
    expect((await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "dismiss", note: "fine" }, "root")).status).toBe(200);
    expect(rows(e, "SELECT status FROM reports ORDER BY created_at, id").map((r) => r.status).sort()).toEqual(["dismissed", "open"]);
    expect((await call(e, "GET", `/posts/${id}`)).status).toBe(200);
    expect(rows(e, "SELECT action, target_type FROM moderation_log")).toEqual([{ action: "dismiss", target_type: "report" }]);
    expect((await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "ban" }, "root")).status).toBe(400);
  });
  it("restore reverses a takedown, logged; it needs a removed post", async () => {
    const { e, id, rid } = await setupTakedown();
    expect((await call(e, "POST", `/admin/posts/${id}/restore`, {}, "root")).status).toBe(409);
    await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown" }, "root");
    expect((await call(e, "POST", `/admin/posts/${id}/restore`, { note: "mistake" }, "root")).status).toBe(200);
    expect((await call(e, "GET", `/posts/${id}`)).status).toBe(200);
    expect(rows(e, "SELECT action FROM moderation_log ORDER BY at, rowid").map((r) => r.action)).toEqual(["takedown", "restore"]);
    expect((await call(e, "POST", "/admin/posts/nope/restore", {}, "root")).status).toBe(404);
  });
  it("the optimizer finishing late cannot bring a removed post back", async () => {
    const e = setup();
    const id = await publish(e, "ana", "removed");
    e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at) VALUES ('m9', '${id}', 'uploads/x', 'a.glb', 1, 'now')`);
    const { runJob } = await import("../../optimizer/job");
    const r = await runJob({ db: e.db, optimize: async () => ({ ok: true, format: "glb", bytes: 5 }) as never, presign: { original: async () => "u", publish: async () => "u" } }, "m9");
    expect(r.ok).toBe(true);
    expect(rows(e, `SELECT status FROM posts WHERE id = '${id}'`)[0]).toEqual({ status: "removed" });
  });
});

describe("GET /me", () => {
  it("says operator: true only for an allowlisted human", async () => {
    const e = setup();
    e.db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('root', 'root', 'root'), ('bob', 'bob', 'bob')");
    expect(((await (await call(e, "GET", "/me", undefined, "root")).json()) as { operator: boolean }).operator).toBe(true);
    expect(((await (await call(e, "GET", "/me", undefined, "bob")).json()) as { operator: boolean }).operator).toBe(false);
  });
});

describe("reports on any target (TRI-98)", () => {
  const file = (e: E, body: object, user = "bob") => call(e, "POST", "/reports", body, user);
  const world = async () => {
    const e = setup();
    const post = await publish(e, "ana");
    const assetId = `a-${post}`;
    e.db.raw.prepare("INSERT INTO assets (id, version, post_id, owner_id, title, licence, credit_author, kind, footprint_w, footprint_d, footprint_h, glb_media_id) VALUES (?, 1, ?, 'ana', 'Pyramid', 'CC0-1.0', 'ana', 'human', 1, 1, 1, ?)").run(assetId, post, `m-${post}`);
    const c = (await (await call(e, "POST", `/posts/${post}/comments`, { body: "rude words" }, "ana")).json()) as { id: string };
    e.db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES ('dan', 'dan', 'Dan') ON CONFLICT DO NOTHING").run();
    const targets = { post: post, asset: assetId, comment: c.id, user: "dan" } as const;
    return { e, post, assetId, comment: c.id, targets };
  };
  const owned = { post: "ana", asset: "ana", comment: "ana", user: "dan" } as const;

  it("reports each kind, idempotently, and the response never names the reporter", async () => {
    const { e, targets } = await world();
    for (const [type, id] of Object.entries(targets)) {
      const a = await file(e, { target_type: type, target_id: id, reason: "spam", note: "x" });
      expect(a.status, type).toBe(201);
      const first = (await a.json()) as Record<string, unknown>;
      expect(first).toMatchObject({ target_type: type, target_id: id, status: "open" });
      expect(JSON.stringify(first)).not.toContain("bob");
      const b = await file(e, { target_type: type, target_id: id, reason: "hate" });
      expect(b.status).toBe(200);
      expect(((await b.json()) as { id: string }).id).toBe(first.id);
    }
    expect(rows(e, "SELECT target_type FROM reports ORDER BY target_type").map((r) => r.target_type)).toEqual(["asset", "comment", "post", "user"]);
  });
  it("agents can report any kind, with the same rules", async () => {
    const { e, targets } = await world();
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'bot', 'agent', 'ana')");
    for (const [type, id] of Object.entries(targets)) expect((await file(e, { target_type: type, target_id: id, reason: "spam" }, "bot")).status, type).toBe(201);
  });
  it("refuses reporting your own content or account (422 own_content)", async () => {
    const { e, targets } = await world();
    for (const [type, id] of Object.entries(targets)) {
      const r = await file(e, { target_type: type, target_id: id, reason: "spam" }, owned[type as keyof typeof owned]);
      expect(r.status, type).toBe(422);
      expect(await code(r)).toBe("own_content");
    }
    expect(rows(e, "SELECT * FROM reports")).toHaveLength(0);
  });
  it("404 for a target that does not exist or is not visible, 401 anonymous, 400 bad body", async () => {
    const { e, post, assetId, comment } = await world();
    for (const [type, id] of [["post", "nope"], ["asset", "a-nope"], ["comment", "nope"], ["user", "nobody"]]) expect((await file(e, { target_type: type, target_id: id, reason: "spam" })).status, type).toBe(404);
    e.db.raw.exec(`UPDATE posts SET status = 'draft' WHERE id = '${post}'`); // hides the post, its asset and its comments
    for (const [type, id] of [["post", post], ["asset", assetId], ["comment", comment]]) expect((await file(e, { target_type: type, target_id: id, reason: "spam" })).status, type).toBe(404);
    e.db.raw.exec("UPDATE users SET disabled_at = '2027-01-01' WHERE id = 'dan'");
    expect((await file(e, { target_type: "user", target_id: "dan", reason: "spam" })).status).toBe(404);
    expect((await call(e, "POST", "/reports", { target_type: "user", target_id: "dan", reason: "spam" })).status).toBe(401);
    expect(await code(await file(e, { target_type: "thing", target_id: "x", reason: "spam" }))).toBe("invalid_body");
    expect(await code(await file(e, { target_type: "user", reason: "spam" }))).toBe("invalid_body");
    expect(await code(await file(e, { target_type: "user", target_id: "dan", reason: "meh" }))).toBe("invalid_body");
  });
  it("shares one hourly allowance across kinds; a repeat is free", async () => {
    const { e, targets } = await world();
    e.env.now = () => Date.parse("2027-01-01T10:00:00Z");
    const ids = [targets.post, targets.asset, targets.comment, targets.user];
    for (let i = 0; i < RATE.reportsPerHour - 1; i++) e.db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(`x${i}`, `x${i}`, "x");
    for (let i = 0; i < RATE.reportsPerHour - 1; i++) expect((await file(e, { target_type: "user", target_id: `x${i}`, reason: "spam" })).status).toBe(201);
    expect((await file(e, { target_type: "post", target_id: ids[0], reason: "spam" })).status).toBe(201); // 5th
    expect((await file(e, { target_type: "post", target_id: ids[0], reason: "spam" })).status).toBe(200);
    expect((await file(e, { target_type: "asset", target_id: ids[1], reason: "spam" })).status).toBe(429);
  });
  it("keeps POST /posts/:id/report working, with post_id in the answer, and refuses your own post", async () => {
    const { e, post } = await world();
    const r = await report(e, post);
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ post_id: post, target_type: "post", target_id: post });
    expect(rows(e, "SELECT target_type, target_id FROM reports")).toEqual([{ target_type: "post", target_id: post }]);
    expect(await code(await report(e, post, "ana"))).toBe("own_content");
  });
  it("the queue shows the kind and a summary, and filters by target_type", async () => {
    const { e, targets, assetId } = await world();
    for (const [type, id] of Object.entries(targets)) await file(e, { target_type: type, target_id: id, reason: "spam" });
    const list = async (q = "") => ((await (await call(e, "GET", `/admin/reports${q}`, undefined, "root")).json()) as { reports: { target_type: string; target: Record<string, unknown> }[] }).reports;
    const all = await list();
    expect(all.map((r) => r.target_type).sort()).toEqual(["asset", "comment", "post", "user"]);
    const by = Object.fromEntries(all.map((r) => [r.target_type, r.target]));
    expect(by.asset).toMatchObject({ title: "Pyramid", owner_id: "ana", status: "live" });
    expect(by.comment).toMatchObject({ excerpt: "rude words", owner_handle: "ana" });
    expect(by.user).toMatchObject({ title: "Dan", owner_handle: "dan" });
    expect((await list("?target_type=comment")).map((r) => r.target_type)).toEqual(["comment"]);
    expect((await call(e, "GET", "/admin/reports?target_type=nope", undefined, "root")).status).toBe(400);
    expect(assetId).toBeTruthy();
  });
  it("takedown of an asset hides it from the library and new scenes, and logs it with target_type asset", async () => {
    const { e, assetId } = await world();
    e.db.raw.exec(`UPDATE assets SET in_library = 1 WHERE id = '${assetId}'`);
    const rid = ((await (await file(e, { target_type: "asset", target_id: assetId, reason: "copyright" })).json()) as { id: string }).id;
    const res = await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown", note: "dmca" }, "root");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "actioned", target_type: "asset", target_id: assetId });
    expect(rows(e, "SELECT removed_at FROM assets")[0]!.removed_at).toBeTruthy();
    expect((await call(e, "GET", `/library/${assetId}`, undefined, "bob")).status).toBe(404);
    expect(rows(e, "SELECT actor, action, target_type, target_id FROM moderation_log")).toEqual([{ actor: "root", action: "takedown", target_type: "asset", target_id: assetId }]);
    expect(e.store.keys()).toHaveLength(2); // delivered files stay: worlds already compiled keep working (ADR-0012 #4)
    expect((await call(e, "GET", `/posts/${rows(e, "SELECT post_id FROM assets")[0]!.post_id}`)).status).toBe(200); // the post itself is not touched
  });
  it("takedown of a comment hides it from the list and the count, and logs target_type comment", async () => {
    const { e, post, comment } = await world();
    const rid = ((await (await file(e, { target_type: "comment", target_id: comment, reason: "hate" })).json()) as { id: string }).id;
    await file(e, { target_type: "comment", target_id: comment, reason: "spam" }, "cat");
    expect((await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown" }, "root")).status).toBe(200);
    expect((await (await call(e, "GET", `/posts/${post}/comments`)).json() as { comments: unknown[] }).comments).toEqual([]);
    expect((await (await call(e, "GET", `/posts/${post}`)).json() as { comments: number }).comments).toBe(0);
    expect(rows(e, "SELECT status FROM reports").map((r) => r.status)).toEqual(["actioned", "actioned"]);
    expect(rows(e, "SELECT action, target_type, target_id FROM moderation_log")).toEqual([{ action: "takedown", target_type: "comment", target_id: comment }]);
    expect((await file(e, { target_type: "comment", target_id: comment, reason: "spam" }, "dan")).status).toBe(404); // hidden: no longer reportable
    expect(rows(e, "SELECT body FROM comments")).toHaveLength(1); // soft: the row stays
  });
  it("a post takedown also settles open reports on its library entry", async () => {
    const { e, post, assetId } = await world();
    const rid = ((await (await file(e, { target_type: "post", target_id: post, reason: "spam" })).json()) as { id: string }).id;
    await file(e, { target_type: "asset", target_id: assetId, reason: "spam" }, "cat");
    await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown" }, "root");
    expect(rows(e, "SELECT status FROM reports").map((r) => r.status)).toEqual(["actioned", "actioned"]);
  });
  it("an account report can be dismissed (logged) but not actioned yet: 501 not_yet", async () => {
    const { e } = await world();
    const rid = ((await (await file(e, { target_type: "user", target_id: "dan", reason: "spam" })).json()) as { id: string }).id;
    const no = await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "takedown" }, "root");
    expect(no.status).toBe(501);
    expect(await code(no)).toBe("not_yet");
    expect(rows(e, "SELECT status FROM reports")[0]).toEqual({ status: "open" });
    expect(rows(e, "SELECT * FROM moderation_log")).toHaveLength(0);
    expect((await call(e, "POST", `/admin/reports/${rid}/resolve`, { action: "dismiss" }, "root")).status).toBe(200);
    expect(rows(e, "SELECT action, target_type, target_id FROM moderation_log")).toEqual([{ action: "dismiss", target_type: "report", target_id: rid }]);
  });
});

describe("migration 0014 carry-over", () => {
  it("keeps an existing post report as target_type post, and the comment and index changes exist", async () => {
    const fs = await import("node:fs");
    const { DatabaseSync } = await import("node:sqlite");
    const raw = new DatabaseSync(":memory:");
    const dir = "migrations";
    const files = fs.readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
    for (const f of files.filter((n) => n < "0014")) raw.exec(fs.readFileSync(`${dir}/${f}`, "utf8"));
    raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('a', 'a', 'a'), ('b', 'b', 'b')");
    raw.exec("INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('p1', 'a', 'asset', 't', 'CC0-1.0')");
    raw.exec("INSERT INTO reports (id, post_id, reporter_id, reason, note, status, resolved_by) VALUES ('r1', 'p1', 'b', 'spam', 'n', 'actioned', 'root')");
    for (const f of files.filter((n) => n >= "0014")) raw.exec(fs.readFileSync(`${dir}/${f}`, "utf8"));
    expect(raw.prepare("SELECT id, target_type, target_id, reporter_id, reason, note, status, resolved_by FROM reports").all()).toEqual([{ id: "r1", target_type: "post", target_id: "p1", reporter_id: "b", reason: "spam", note: "n", status: "actioned", resolved_by: "root" }]);
    expect(() => raw.exec("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('r2', 'post', 'p1', 'b', 'spam')")).toThrow(); // still unique per reporter
    expect(() => raw.exec("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('r3', 'thing', 'p1', 'b', 'spam')")).toThrow();
    raw.exec("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('r4', 'user', 'a', 'b', 'spam')");
    const idx = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'reports'").all() as { name: string }[]).map((r) => r.name);
    expect(idx).toEqual(expect.arrayContaining(["reports_queue", "reports_target"]));
  });
});
