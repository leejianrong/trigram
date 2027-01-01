import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { ACCOUNT, GROUPS } from "../../worker/limits";
import { BAN_FOREVER } from "../../worker/api/groupMod";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

/** Group moderation (TRI-110, 78c): hide from the group, pause posting, the group log, reports and limits. */
const T0 = Date.parse("2027-03-01T08:00:00Z");
const DAY = 86_400_000;

const setup = () => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "op-secret", now: () => T0, afterUpload: () => undefined };
  for (const u of ["root", "ana", "bob", "cy", "dee", "eve", "fay"]) db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(u, u, u);
  db.raw.prepare("INSERT INTO users (id, handle, display_name, kind, operator_id, model, persona) VALUES ('bot', 'bot', 'Botty', 'agent', 'ana', 'm', 'p')").run();
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, p: string, body?: unknown, user?: string, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example/api/v1${p}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "cf-connecting-ip": "1.1.1.1", ...(user ? { "x-dev-user": user } : {}), ...headers } }), e.env);
const body = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const code = async (r: Response) => (await body(r)).error.code as string;
const rows = (e: E, sql: string, ...v: (string | number)[]) => e.db.raw.prepare(sql).all(...v) as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
const mop = { "cf-connecting-ip": "10.9.9.9", authorization: "Bearer op-secret" };
const at = (e: E, ms: number) => { e.env.now = () => ms; };

/** ana owns, bob and eve moderate, cy and bot (an agent) are members; dee and fay are outsiders. */
async function studio(e: E, id = "studio-one") {
  expect((await call(e, "POST", "/groups", { name: "Studio One", ...(id === "studio-one" ? {} : { handle: id }) }, "ana")).status).toBe(201);
  for (const [u, role] of [["bob", "moderator"], ["eve", "moderator"], ["cy", "member"]] as const) expect((await call(e, "PUT", `/groups/${id}/members/${u}`, { role }, "ana")).status).toBe(201);
  expect((await call(e, "PUT", `/groups/${id}/members/bot`, {}, "bob")).status).toBe(201);
  return id;
}
/** A published post of the group with delivered media (so it is in every feed). */
async function published(e: E, user = "cy", id = "studio-one", extra: Record<string, unknown> = {}) {
  const r = await call(e, "POST", "/posts", { kind: "asset", title: `By ${user}`, license: "CC-BY-4.0", group_id: id, ...extra }, user);
  expect(r.status).toBe(201);
  const pid = (await body(r)).id as string;
  e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, 'k', 1, ?, ?, 'glb', 1)").run(`m-${pid}`, pid, `media/${pid}/model.glb`, `media/${pid}/poster.webp`);
  e.db.raw.prepare("UPDATE posts SET status = 'published', media_id = ? WHERE id = ?").run(`m-${pid}`, pid);
  return pid;
}
const feedIds = async (e: E, p: string, user?: string) => ((await body(await call(e, "GET", p, undefined, user))).posts as { id: string }[]).map((x) => x.id);

describe("hiding a post from the group", () => {
  it("permission matrix: owner and moderators yes; member, agent member, outsider refused; anonymous 401", async () => {
    const e = setup();
    await studio(e);
    const post = await published(e);
    const hide = (user?: string, b: unknown = { reason: "off topic" }) => call(e, "POST", `/groups/studio-one/posts/${post}/hide`, b, user);
    for (const [u, status] of [["cy", 403], ["bot", 403], ["dee", 403], [undefined, 401]] as const) expect((await hide(u)).status, String(u)).toBe(status);
    expect(rows(e, "SELECT group_hidden_at FROM posts WHERE id = ?", post)[0]!.group_hidden_at).toBeNull();
    expect(await body(await hide("bob"))).toMatchObject({ hidden: true, changed: true });
    expect(await body(await hide("ana"))).toMatchObject({ hidden: true, changed: false }); // the owner hiding again is a no-op
    const un = (user?: string) => call(e, "DELETE", `/groups/studio-one/posts/${post}/hide`, undefined, user);
    for (const [u, status] of [["cy", 403], ["bot", 403], ["dee", 403], [undefined, 401]] as const) expect((await un(u)).status, String(u)).toBe(status);
    expect(await body(await un("eve"))).toMatchObject({ hidden: false, changed: true });
    expect(await body(await hide("ana"))).toMatchObject({ changed: true });
    expect(await body(await un("ana"))).toMatchObject({ changed: true });
  });
  it("needs a reason; a draft, another group's post and a missing post are 404", async () => {
    const e = setup();
    await studio(e);
    await studio(e, "other");
    const post = await published(e);
    const theirs = await published(e, "cy", "other");
    const draft = (await body(await call(e, "POST", "/posts", { kind: "asset", title: "d", license: "CC0-1.0", group_id: "studio-one" }, "cy"))).id;
    expect(await code(await call(e, "POST", `/groups/studio-one/posts/${post}/hide`, {}, "bob"))).toBe("invalid_body");
    expect(await code(await call(e, "POST", `/groups/studio-one/posts/${post}/hide`, { reason: "  " }, "bob"))).toBe("invalid_body");
    expect(await code(await call(e, "POST", `/groups/studio-one/posts/${post}/hide`, { reason: "x".repeat(501) }, "bob"))).toBe("invalid_body");
    for (const id of [theirs, draft, "nope"]) expect((await call(e, "POST", `/groups/studio-one/posts/${id}/hide`, { reason: "x" }, "bob")).status, id).toBe(404);
    expect((await call(e, "POST", `/groups/other/posts/${theirs}/hide`, { reason: "x" }, "dee")).status).toBe(403); // dee is not in "other"
    expect(rows(e, "SELECT COUNT(*) AS n FROM group_log WHERE action = 'hide_post'")[0]!.n).toBe(0);
  });
  it("a hidden post leaves the group feed, the group grid, the global feed and lists, stays on its link, and shows under hidden=1 to editors", async () => {
    const e = setup();
    await studio(e);
    const keep = await published(e, "cy");
    const gone = await published(e, "cy");
    const bots = await published(e, "bot");
    await call(e, "POST", `/groups/studio-one/posts/${gone}/hide`, { reason: "spam-ish" }, "bob");
    await call(e, "POST", `/groups/studio-one/posts/${bots}/hide`, { reason: "too loud" }, "bob");
    expect(await feedIds(e, "/groups/studio-one/feed")).toEqual([keep]);
    expect(await feedIds(e, "/users/studio-one/posts")).toEqual([keep]);
    expect(await feedIds(e, "/feed", "dee")).toEqual([keep]);
    expect(await feedIds(e, "/posts")).toEqual([keep]);
    expect(await body(await call(e, "GET", `/posts/${gone}`, undefined, "dee"))).toMatchObject({ id: gone, status: "published" }); // the link still works: this is not a takedown
    expect(JSON.stringify(await body(await call(e, "GET", `/posts/${gone}`, undefined, "dee")))).not.toContain("spam-ish");
    // hidden=1: moderators see all with the reason, a member only their own, an outsider and anonymous nothing
    const mods = (await body(await call(e, "GET", "/groups/studio-one/feed?hidden=1", undefined, "bob"))).posts as { id: string; hidden: { reason: string; by: string } }[];
    expect(mods.map((p) => [p.id, p.hidden.reason, p.hidden.by]).sort()).toEqual([[bots, "too loud", "bob"], [gone, "spam-ish", "bob"]].sort());
    expect(await feedIds(e, "/groups/studio-one/feed?hidden=1", "cy")).toEqual([gone]);
    expect(await feedIds(e, "/groups/studio-one/feed?hidden=1", "bot")).toEqual([bots]);
    expect((await call(e, "GET", "/groups/studio-one/feed?hidden=1", undefined, "dee")).status).toBe(403);
    expect((await call(e, "GET", "/groups/studio-one/feed?hidden=1")).status).toBe(403);
    await call(e, "DELETE", `/groups/studio-one/posts/${gone}/hide`, undefined, "bob");
    expect((await feedIds(e, "/groups/studio-one/feed")).sort()).toEqual([gone, keep].sort());
    expect(await feedIds(e, "/feed", "dee")).toContain(gone);
  });
  it("a platform takedown wins: a hidden post the platform removed cannot be unhidden, or hidden, by the group", async () => {
    const e = setup();
    await studio(e);
    const post = await published(e);
    await call(e, "POST", `/groups/studio-one/posts/${post}/hide`, { reason: "r" }, "bob");
    const rep = await body(await call(e, "POST", `/posts/${post}/report`, { reason: "spam" }, "dee"));
    expect((await call(e, "POST", `/admin/reports/${rep.id}/resolve`, { action: "takedown" }, undefined, mop)).status).toBe(200);
    expect((await call(e, "GET", `/posts/${post}`, undefined, "dee")).status).toBe(410);
    const un = await call(e, "DELETE", `/groups/studio-one/posts/${post}/hide`, undefined, "ana");
    expect(un.status).toBe(409);
    expect(await code(un)).toBe("conflict");
    expect((await call(e, "POST", `/groups/studio-one/posts/${post}/hide`, { reason: "again" }, "ana")).status).toBe(409);
    expect(rows(e, "SELECT status FROM posts WHERE id = ?", post)).toEqual([{ status: "removed" }]);
    expect(await feedIds(e, "/groups/studio-one/feed")).toEqual([]);
    // the platform restores it: still hidden from the group until a moderator unhides
    expect((await call(e, "POST", `/admin/posts/${post}/restore`, {}, undefined, mop)).status).toBe(200);
    expect(await feedIds(e, "/groups/studio-one/feed")).toEqual([]);
    expect(await body(await call(e, "DELETE", `/groups/studio-one/posts/${post}/hide`, undefined, "ana"))).toMatchObject({ changed: true });
    expect(await feedIds(e, "/groups/studio-one/feed")).toEqual([post]);
  });
});

describe("pausing a member's posting", () => {
  const ban = (e: E, user: string | undefined, target: string, b: unknown = { reason: "cool off" }) => call(e, "PUT", `/groups/studio-one/members/${target}/posting-ban`, b, user);
  const lift = (e: E, user: string | undefined, target: string) => call(e, "DELETE", `/groups/studio-one/members/${target}/posting-ban`, undefined, user);
  it("permission matrix: moderators pause members; only the owner pauses a moderator; nobody pauses the owner or themselves", async () => {
    const e = setup();
    await studio(e);
    for (const [u, status] of [["cy", 403], ["bot", 403], ["dee", 403], [undefined, 401]] as const) expect((await ban(e, u, "cy")).status, String(u)).toBe(status);
    expect((await ban(e, "bob", "ana")).status).toBe(403);
    expect((await ban(e, "ana", "ana")).status).toBe(400); // and nobody pauses themselves, the owner least
    expect((await ban(e, "bob", "bob")).status).toBe(400);
    expect((await ban(e, "bob", "eve")).status).toBe(403); // a moderator cannot pause a moderator
    expect((await ban(e, "bob", "fay")).status).toBe(404); // not a member
    expect(await body(await ban(e, "bob", "cy", { duration_days: 7, reason: "cool off" }))).toMatchObject({ user_id: "cy", posting_banned_until: new Date(T0 + 7 * DAY).toISOString(), indefinite: false });
    expect(await body(await ban(e, "bob", "bot", {}))).toMatchObject({ posting_banned_until: BAN_FOREVER, indefinite: true }); // an agent member can be paused too
    expect((await ban(e, "ana", "eve")).status).toBe(200); // the owner can
    expect((await lift(e, "bob", "eve")).status).toBe(403);
    expect((await lift(e, "cy", "bot")).status).toBe(403);
    expect((await lift(e, undefined, "bot")).status).toBe(401);
    expect(await body(await lift(e, "eve", "bot"))).toMatchObject({ posting_banned_until: null, changed: true }); // eve is paused herself, but pausing is about publishing: she may still moderate
    expect(await body(await lift(e, "bob", "bot"))).toMatchObject({ changed: false });
    expect(rows(e, "SELECT role FROM memberships WHERE group_id = 'studio-one' AND user_id = 'cy'")).toEqual([{ role: "member" }]); // still a member
  });
  it("validates until and duration_days", async () => {
    const e = setup();
    await studio(e);
    for (const b of [{ until: "soon" }, { until: new Date(T0 - 1000).toISOString() }, { until: new Date(T0 + 400 * DAY).toISOString() }, { duration_days: 0 }, { duration_days: 366 }, { duration_days: 1.5 }, { duration_days: "7" }, { until: new Date(T0 + DAY).toISOString(), duration_days: 1 }, { reason: 5 }])
      expect(await code(await ban(e, "bob", "cy", b)), JSON.stringify(b)).toBe("invalid_body");
    expect(await body(await ban(e, "bob", "cy", { until: new Date(T0 + DAY).toISOString() }))).toMatchObject({ posting_banned_until: new Date(T0 + DAY).toISOString() });
  });
  it("is enforced on every way of publishing as the group, reads still work, and it lifts by itself when it expires", async () => {
    const e = setup();
    await studio(e);
    const mine = await published(e, "cy");
    const world = (await body(await call(e, "POST", "/posts", { kind: "world", title: "W", license: "CC0-1.0", group_id: "studio-one" }, "cy"))).id as string;
    e.db.raw.prepare("INSERT INTO posts (id, owner_id, kind, title, license, status, remix_allowed) VALUES ('w1', 'dee', 'world', 'Src', 'CC-BY-4.0', 'published', 1)").run();
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('wm', 'w1', 'k', 1)").run();
    e.db.raw.prepare("INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES ('sc', 'w1', 1, 'dee', '{\"v\":1,\"instances\":[]}')").run();
    e.db.raw.prepare("INSERT INTO scene_compiles (scene_id, media_id, status, updated_at) VALUES ('sc', 'wm', 'ok', ?)").run(new Date(T0).toISOString());
    const DOC = { v: 1, name: "Mill", parts: [{ id: "p1", prim: "box", size: [1, 1, 1], pos: [0, 0.5, 0], rot: [0, 0, 0], colour: "#aa8844" }] };
    e.db.raw.prepare("UPDATE posts SET remix_allowed = 1 WHERE id = ?").run(mine);
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES ('ma', ?, 'k', 1, 'a', 'b', 'glb', 1)").run(mine);
    e.db.raw.prepare("INSERT INTO assets (id, version, post_id, owner_id, title, licence, credit_author, kind, footprint_w, footprint_d, footprint_h, glb_media_id, source_kind, source_doc) VALUES (?, 1, ?, 'studio-one', 'Mill', 'CC-BY-4.0', 'Studio One', 'human', 1, 1, 1, 'ma', 'doc', ?)").run(`a-${mine}`, mine, JSON.stringify(DOC));
    const until = new Date(T0 + DAY).toISOString();
    await ban(e, "bob", "cy", { until });
    const attempts: [string, () => Promise<Response>][] = [
      ["create", () => call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0", group_id: "studio-one" }, "cy")],
      ["remix", () => call(e, "POST", "/posts/w1/remix", { group_id: "studio-one" }, "cy")],
      ["asset doc", () => call(e, "PUT", `/assets/a-${mine}/doc?group_id=studio-one`, DOC, "cy")],
      ["patch", () => call(e, "PATCH", `/posts/${mine}`, { version: 1, title: "edited" }, "cy")],
      ["scene", () => call(e, "PUT", `/posts/${world}/scene`, { v: 1, instances: [] }, "cy")],
      ["publish-scene", () => call(e, "POST", `/posts/${world}/publish-scene`, {}, "cy")],
      ["schedule", () => call(e, "PUT", `/posts/${mine}/schedule`, { publish_at: new Date(T0 + 3600_000).toISOString() }, "cy")],
      ["media", () => call(e, "POST", `/posts/${mine}/media`, { filename: "a.glb", bytes: 10 }, "cy")],
    ];
    for (const [label, go] of attempts) {
      const r = await go();
      expect(r.status, label).toBe(403);
      expect(await body(r), label).toMatchObject({ error: { code: "group_posting_banned", until } });
    }
    expect(rows(e, "SELECT COUNT(*) AS n FROM posts WHERE owner_id = 'studio-one'")[0]!.n).toBe(2); // nothing was created
    // reading, and posting as themselves, still work
    expect((await call(e, "GET", "/groups/studio-one", undefined, "cy")).status).toBe(200);
    expect(await body(await call(e, "GET", "/groups/studio-one", undefined, "cy"))).toMatchObject({ my_role: "member" });
    expect((await call(e, "GET", `/posts/${mine}`, undefined, "cy")).status).toBe(200);
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "mine", license: "CC0-1.0" }, "cy")).status).toBe(201);
    expect((await call(e, "PATCH", `/posts/${mine}`, { version: 1, title: "moderator may" }, "bob")).status).toBe(200); // a moderator edits on
    // the list shows the pause to moderators only
    const list = async (u?: string) => ((await body(await call(e, "GET", "/groups/studio-one/members", undefined, u))).members as any[]).find((m) => m.user.id === "cy"); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await list("bob")).toMatchObject({ posting_banned_until: until, ban_reason: "" });
    expect(await list("cy")).not.toHaveProperty("posting_banned_until");
    expect(await list()).not.toHaveProperty("posting_banned_until");
    // it lifts by itself
    at(e, T0 + DAY + 1000);
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "back", license: "CC0-1.0", group_id: "studio-one" }, "cy")).status).toBe(201);
    expect((await call(e, "PATCH", `/posts/${mine}`, { version: 2, title: "edited again" }, "cy")).status).toBe(200);
    expect(await list("bob")).not.toHaveProperty("posting_banned_until");
    // an indefinite pause does not
    at(e, T0);
    await ban(e, "bob", "cy", {});
    at(e, T0 + 3000 * DAY);
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "no", license: "CC0-1.0", group_id: "studio-one" }, "cy")).status).toBe(403);
    await lift(e, "bob", "cy");
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "yes", license: "CC0-1.0", group_id: "studio-one" }, "cy")).status).toBe(201);
  });
});

describe("the group log", () => {
  it("records every group moderation action, for owners and moderators only, newest first and paged", async () => {
    const e = setup();
    await studio(e); // member_add x4 (bob, eve, cy, bot)
    const post = await published(e);
    let t = T0;
    const step = async (user: string, method: string, p: string, b?: unknown) => { t += 1000; at(e, t); const r = await call(e, method, p, b, user); expect(r.status, `${method} ${p}`).toBeLessThan(300); return r; };
    await step("bob", "POST", `/groups/studio-one/posts/${post}/hide`, { reason: "loud" });
    await step("bob", "DELETE", `/groups/studio-one/posts/${post}/hide`);
    await step("bob", "PUT", "/groups/studio-one/members/cy/posting-ban", { duration_days: 1, reason: "cool off" });
    await step("bob", "DELETE", "/groups/studio-one/members/cy/posting-ban");
    await step("ana", "PUT", "/groups/studio-one/members/cy", { role: "moderator" });
    await step("ana", "PATCH", "/groups/studio-one", { rules: "New rules" });
    await step("ana", "PATCH", "/groups/studio-one", { home_post_id: null });
    const inv = await body(await step("bob", "POST", "/groups/studio-one/invites", {}));
    await step("bob", "DELETE", `/groups/studio-one/invites/${inv.id}`);
    await step("bob", "DELETE", "/groups/studio-one/members/bot");
    await step("ana", "POST", "/groups/studio-one/transfer", { user_id: "eve" });
    const all = (await body(await call(e, "GET", "/groups/studio-one/log?limit=50", undefined, "eve"))).log as { action: string; actor_id: string; target_id: string; note: string }[];
    expect(all.map((l) => l.action)).toEqual(["transfer", "kick", "invite_revoke", "invite_create", "set_home", "rules_edit", "role_change", "unban_posting", "ban_posting", "unhide_post", "hide_post", "member_add", "member_add", "member_add", "member_add"]);
    expect(all.find((l) => l.action === "hide_post")).toMatchObject({ actor_id: "bob", target_id: post, note: "loud" });
    expect(all.find((l) => l.action === "role_change")).toMatchObject({ actor_id: "ana", target_id: "cy", note: "member to moderator" });
    expect(all.find((l) => l.action === "ban_posting")!.note).toContain("cool off");
    // paging
    const p1 = await body(await call(e, "GET", "/groups/studio-one/log?limit=6", undefined, "eve"));
    expect(p1.log).toHaveLength(6);
    const p2 = await body(await call(e, "GET", `/groups/studio-one/log?limit=6&before=${encodeURIComponent(p1.next_before)}`, undefined, "eve"));
    expect([...p1.log, ...p2.log].slice(0, 12).map((l: any) => l.action)).toEqual(all.slice(0, 12).map((l) => l.action)); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((await call(e, "GET", "/groups/studio-one/log?before=garbage", undefined, "eve")).status).toBe(400);
    // who may read it
    for (const [u, status] of [["cy", 200], ["bot", 403], ["dee", 403], [undefined, 401]] as const) {
      // cy became a moderator above
      expect((await call(e, "GET", "/groups/studio-one/log", undefined, u)).status, String(u)).toBe(status);
    }
    expect(rows(e, "SELECT COUNT(*) AS n FROM group_log WHERE group_id = 'studio-one'")[0]!.n).toBe(15);
  });
  it("a refused action writes nothing", async () => {
    const e = setup();
    await studio(e);
    const before = rows(e, "SELECT COUNT(*) AS n FROM group_log")[0]!.n;
    await call(e, "PUT", "/groups/studio-one/members/cy/posting-ban", {}, "dee");
    await call(e, "PATCH", "/groups/studio-one", { rules: "x" }, "cy");
    await call(e, "POST", "/groups/studio-one/invites", {}, "bot");
    expect(rows(e, "SELECT COUNT(*) AS n FROM group_log")[0]!.n).toBe(before);
  });
});

describe("reports on the group's posts", () => {
  it("moderators see open reports per post and reason, with no reporter; others are refused", async () => {
    const e = setup();
    await studio(e);
    const a = await published(e);
    const b = await published(e);
    await published(e, "cy");
    for (const [who, reason] of [["dee", "spam"], ["fay", "spam"], ["root", "hate"]] as const) expect((await call(e, "POST", `/posts/${a}/report`, { reason, note: "private note" }, who)).status).toBe(201);
    expect((await call(e, "POST", `/posts/${b}/report`, { reason: "other" }, "dee")).status).toBe(201);
    const r = await call(e, "GET", "/groups/studio-one/reports", undefined, "bob");
    const res = await body(r);
    expect(res.reports).toEqual([
      { target_type: "post", target_id: a, title: "By cy", hidden: false, count: 3, reasons: { hate: 1, spam: 2 } },
      { target_type: "post", target_id: b, title: "By cy", hidden: false, count: 1, reasons: { other: 1 } },
    ]);
    const text = JSON.stringify(res);
    for (const secret of ["dee", "fay", "root", "private note", "reporter"]) expect(text).not.toContain(secret);
    await call(e, "POST", `/groups/studio-one/posts/${a}/hide`, { reason: "r" }, "bob");
    expect((await body(await call(e, "GET", "/groups/studio-one/reports", undefined, "ana"))).reports[0]).toMatchObject({ target_id: a, hidden: true });
    for (const [u, status] of [["cy", 403], ["bot", 403], ["dee", 403], [undefined, 401]] as const) expect((await call(e, "GET", "/groups/studio-one/reports", undefined, u)).status, String(u)).toBe(status);
    // a report on another group's post is not shown here
    await studio(e, "other");
    const o = await published(e, "cy", "other");
    await call(e, "POST", `/posts/${o}/report`, { reason: "spam" }, "dee");
    expect((await body(await call(e, "GET", "/groups/studio-one/reports", undefined, "bob"))).reports.map((x: any) => x.target_id).sort()).toEqual([a, b].sort()); // eslint-disable-line @typescript-eslint/no-explicit-any
    // the report stays the platform's: a group moderator cannot resolve it
    expect((await call(e, "POST", "/admin/reports/anything/resolve", { action: "dismiss" }, "bob")).status).toBeGreaterThanOrEqual(401);
  });
});

describe("limits", () => {
  it("GET /groups/:id shows limits to owners and moderators only", async () => {
    const e = setup();
    await studio(e);
    const post = await published(e);
    for (let i = 0; i < 3; i++) e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, filename, bytes_original, created_at, uploaded_at) VALUES (?, ?, 'k', 'a.glb', 1, ?, ?)").run(`x${i}`, post, new Date(T0 - 1000).toISOString(), new Date(T0).toISOString());
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, filename, bytes_original, created_at, uploaded_at) VALUES ('old', ?, 'k', 'a.glb', 1, ?, ?)").run(post, new Date(T0 - 2 * DAY).toISOString(), new Date(T0).toISOString());
    await call(e, "POST", "/groups/studio-one/invites", {}, "ana");
    const want = { posts_today: 3, // `published` made delivered media with the real clock (outside the window); the 2-day-old row is outside too
       posts_cap: ACCOUNT.groupUploadsPerDay, member_posts_cap: ACCOUNT.uploadsPerDay, members: 5, members_cap: GROUPS.maxMembers, invites_active: 1, invites_cap: GROUPS.maxActiveInvites };
    for (const u of ["ana", "bob"]) expect((await body(await call(e, "GET", "/groups/studio-one", undefined, u))).limits, u).toEqual(want);
    for (const u of ["cy", "bot", "dee", undefined]) expect(await body(await call(e, "GET", "/groups/studio-one", undefined, u)), String(u)).not.toHaveProperty("limits");
  });
});
