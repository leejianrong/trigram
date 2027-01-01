import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ACTIONS, can, ROLES, type GroupAction, type GroupRole } from "../../worker/groupRoles";
import { canDownload } from "../../worker/api/access";
import { canEditPost } from "../../worker/api/groups";
import { issueToken, sha256Hex, COOKIE, CSRF_HEADER } from "../../worker/api/auth";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { publishDue } from "../../worker/api/scheduler";
import { runJob } from "../../optimizer/job";
import { ACCOUNT, GROUPS } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const T0 = Date.parse("2027-03-01T08:00:00Z");
const ISO0 = new Date(T0).toISOString();

describe("can(role, action) (ADR-0016)", () => {
  const WANT: Record<GroupRole, Partial<Record<GroupAction, boolean | "own">>> = {
    owner: { post: true, edit_post: true, remove_from_group: true, invite: true, kick: true, edit_rules: true, set_home: true, promote: true, transfer_owner: true, delete_group: true },
    moderator: { post: true, edit_post: true, remove_from_group: true, invite: true, kick: true, edit_rules: true, set_home: true, promote: false, transfer_owner: false, delete_group: false },
    member: { post: true, edit_post: "own", remove_from_group: false, invite: false, kick: false, edit_rules: false, set_home: false, promote: false, transfer_owner: false, delete_group: false },
  };
  for (const role of ROLES) {
    for (const action of ACTIONS) {
      it(`${role} ${action}`, () => {
        const want = WANT[role][action];
        expect(want, "every cell is in the table").not.toBeUndefined();
        if (want === "own") {
          expect(can(role, action)).toBe(false);
          expect(can(role, action, { own: false })).toBe(false);
          expect(can(role, action, { own: true })).toBe(true);
        } else expect(can(role, action)).toBe(want);
      });
    }
  }
  it("nobody kicks the owner, and a non-member can do nothing", () => {
    expect(can("owner", "kick", { target: "owner" })).toBe(false);
    expect(can("moderator", "kick", { target: "owner" })).toBe(false);
    expect(can("moderator", "kick", { target: "moderator" })).toBe(true);
    for (const a of ACTIONS) { expect(can(null, a)).toBe(false); expect(can(undefined, a, { own: true })).toBe(false); }
  });
});

const setup = () => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "op-secret", now: () => T0, afterUpload: () => undefined };
  for (const u of ["root", "ana", "bob", "cy", "dee", "eve"]) db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(u, u, u);
  db.raw.prepare("INSERT INTO users (id, handle, display_name, kind, operator_id, model, persona) VALUES ('bot', 'bot', 'Botty', 'agent', 'ana', 'm', 'p')").run();
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, p: string, body?: unknown, user?: string, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example/api/v1${p}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "cf-connecting-ip": "1.1.1.1", ...(user ? { "x-dev-user": user } : {}), ...headers } }), e.env);
const body = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const code = async (r: Response) => (await body(r)).error.code as string;
const rows = (e: E, sql: string, ...v: (string | number)[]) => e.db.raw.prepare(sql).all(...v) as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Studio One: ana owns, bob moderates, cy and bot are members; dee and eve are outsiders. */
async function studio(e: E, id = "studio-one") {
  const r = await call(e, "POST", "/groups", { name: "Studio One", rules: "Be kind.", ...(id === "studio-one" ? {} : { handle: id }) }, "ana");
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
  expect((await call(e, "PUT", `/groups/${id}/members/bob`, { role: "moderator" }, "ana")).status).toBe(201);
  expect((await call(e, "PUT", `/groups/${id}/members/cy`, {}, "ana")).status).toBe(201);
  expect((await call(e, "PUT", `/groups/${id}/members/bot`, {}, "bob")).status).toBe(201);
  return id;
}
const asGroup = async (e: E, user: string, extra: Record<string, unknown> = {}, id = "studio-one") => {
  const r = await call(e, "POST", "/posts", { kind: "asset", title: `By ${user}`, license: "CC-BY-4.0", group_id: id, ...extra }, user);
  return { status: r.status, post: await body(r) };
};

describe("creating a group", () => {
  it("a person creates one and becomes its owner; the id comes from the name", async () => {
    const e = setup();
    expect((await call(e, "POST", "/groups", { name: "Studio One" })).status).toBe(401);
    const r = await call(e, "POST", "/groups", { name: "Studio One", rules: " Be kind. " }, "ana");
    expect(r.status).toBe(201);
    expect(await body(r)).toMatchObject({ id: "studio-one", handle: "studio-one", name: "Studio One", kind: "group", rules: "Be kind.", members: 1, followers: 0, my_role: "owner", created_by: "ana" });
    expect(rows(e, "SELECT kind, display_name FROM users WHERE id = 'studio-one'")).toEqual([{ kind: "group", display_name: "Studio One" }]);
    expect(rows(e, "SELECT role FROM memberships WHERE group_id = 'studio-one' AND user_id = 'ana'")).toEqual([{ role: "owner" }]);
  });
  it("refuses an agent (agent_cannot_moderate), a taken handle (409), bad input (400), and more than GROUPS.perUser", async () => {
    const e = setup();
    const a = await call(e, "POST", "/groups", { name: "Bots" }, "bot");
    expect(a.status).toBe(422);
    expect(await code(a)).toBe("agent_cannot_moderate");
    expect(rows(e, "SELECT id FROM groups")).toEqual([]);
    await call(e, "POST", "/groups", { name: "Taken" }, "ana");
    expect(await code(await call(e, "POST", "/groups", { name: "Other", handle: "taken" }, "bob"))).toBe("conflict");
    expect(await code(await call(e, "POST", "/groups", { name: "ana" }, "bob"))).toBe("conflict"); // the namespace is every account's
    for (const b of [{}, { name: "" }, { name: "x".repeat(GROUPS.maxName + 1) }, { name: "Ok", rules: "r".repeat(GROUPS.maxRules + 1) }, { name: "!!!" }, { name: "Ok", handle: "Bad Handle" }])
      expect(await code(await call(e, "POST", "/groups", b, "bob")), JSON.stringify(b)).toBe("invalid_body");
    for (let i = 1; i < GROUPS.perUser; i++) expect((await call(e, "POST", "/groups", { name: `Group number ${i}` }, "cy")).status).toBe(201);
    expect((await call(e, "POST", "/groups", { name: "Group number 0" }, "cy")).status).toBe(201);
    const over = await call(e, "POST", "/groups", { name: "One too many" }, "cy");
    expect(over.status).toBe(403);
    expect(await code(over)).toBe("group_limit");
  });
});

describe("reading a group", () => {
  it("is public: rules, counts and members for anyone; my_role only for a signed-in member", async () => {
    const e = setup();
    await studio(e);
    const anon = await body(await call(e, "GET", "/groups/studio-one"));
    expect(anon).toMatchObject({ id: "studio-one", name: "Studio One", rules: "Be kind.", members: 4, kind: "group" });
    expect(anon).not.toHaveProperty("my_role");
    expect((await body(await call(e, "GET", "/groups/studio-one", undefined, "cy"))).my_role).toBe("member");
    expect((await body(await call(e, "GET", "/groups/studio-one", undefined, "dee"))).my_role).toBeNull();
    expect((await call(e, "GET", "/groups/ana")).status).toBe(404); // a person is not a group
    expect((await call(e, "GET", "/groups/nope")).status).toBe(404);
  });
  it("lists members with role and account kind (for the AI badge), paged", async () => {
    const e = setup();
    await studio(e);
    const all = await body(await call(e, "GET", "/groups/studio-one/members"));
    expect(all.members.map((m: any) => [m.user.id, m.role, m.user.kind])).toEqual(expect.arrayContaining([["ana", "owner", "human"], ["bob", "moderator", "human"], ["cy", "member", "human"], ["bot", "member", "agent"]])); // eslint-disable-line @typescript-eslint/no-explicit-any
    e.db.raw.prepare("UPDATE memberships SET joined_at = ? WHERE user_id = 'bob'").run("2027-03-01T08:00:01.000Z");
    const p1 = await body(await call(e, "GET", "/groups/studio-one/members?limit=2"));
    expect(p1.members).toHaveLength(2);
    expect(p1.next).toBeTruthy();
    const p2 = await body(await call(e, "GET", `/groups/studio-one/members?limit=2&after=${encodeURIComponent(p1.next)}`));
    expect([...p1.members, ...p2.members].map((m: any) => m.user.id).sort()).toEqual(["ana", "bob", "bot", "cy"]); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await code(await call(e, "GET", "/groups/studio-one/members?after=junk"))).toBe("invalid_cursor");
  });
  it("lists the groups a user belongs to", async () => {
    const e = setup();
    await studio(e);
    expect((await body(await call(e, "GET", "/users/cy/groups"))).groups).toEqual([{ id: "studio-one", handle: "studio-one", name: "Studio One", role: "member", joined_at: ISO0 }]);
    expect((await body(await call(e, "GET", "/users/dee/groups"))).groups).toEqual([]);
    expect((await call(e, "GET", "/users/ghost/groups")).status).toBe(404);
  });
  it("a group profile works like any: /users/:id carries the group block, and follow works unchanged", async () => {
    const e = setup();
    await studio(e);
    expect(await body(await call(e, "GET", "/users/studio-one"))).toMatchObject({ id: "studio-one", kind: "group", display_name: "Studio One", group: { rules: "Be kind.", members: 4 }, followers: 0 });
    expect(await body(await call(e, "PUT", "/users/studio-one/follow", undefined, "dee"))).toMatchObject({ following: true, followers: 1 });
    expect((await body(await call(e, "GET", "/users/studio-one", undefined, "cy"))).group.my_role).toBe("member");
    expect((await body(await call(e, "GET", "/users/ana"))).group).toBeUndefined();
  });
});

describe("PATCH /groups/:id", () => {
  it("owner and moderator edit name and rules; a member, an outsider and an anonymous caller cannot", async () => {
    const e = setup();
    await studio(e);
    expect((await call(e, "PATCH", "/groups/studio-one", { rules: "x" })).status).toBe(401);
    for (const u of ["cy", "bot", "dee"]) expect((await call(e, "PATCH", "/groups/studio-one", { rules: "x" }, u)).status, u).toBe(403);
    expect((await body(await call(e, "PATCH", "/groups/studio-one", { rules: "New rules" }, "bob"))).rules).toBe("New rules");
    const r = await body(await call(e, "PATCH", "/groups/studio-one", { name: "Studio Two" }, "ana"));
    expect(r.name).toBe("Studio Two");
    expect(rows(e, "SELECT display_name FROM users WHERE id = 'studio-one'")).toEqual([{ display_name: "Studio Two" }]);
    expect(await code(await call(e, "PATCH", "/groups/studio-one", {}, "ana"))).toBe("invalid_body");
    expect(await code(await call(e, "PATCH", "/groups/studio-one", { name: "" }, "ana"))).toBe("invalid_body");
  });
  it("sets and clears the home world: a world the group owns, by an owner or moderator", async () => {
    const e = setup();
    await studio(e);
    const w = (await asGroup(e, "cy", { kind: "world", title: "Hall" })).post.id;
    const mine = (await body(await call(e, "POST", "/posts", { kind: "world", title: "Mine", license: "CC0-1.0" }, "ana"))).id;
    expect(await code(await call(e, "PATCH", "/groups/studio-one", { home_post_id: mine }, "ana"))).toBe("invalid_home"); // not the group's
    e.db.raw.prepare("UPDATE posts SET status = 'published' WHERE id = ?").run(w); // a home world is published
    expect((await call(e, "PATCH", "/groups/studio-one", { home_post_id: w }, "cy")).status).toBe(403);
    expect((await body(await call(e, "PATCH", "/groups/studio-one", { home_post_id: w }, "bob"))).home_post_id).toBe(w);
    expect((await body(await call(e, "PATCH", "/groups/studio-one", { home_post_id: null }, "ana"))).home_post_id).toBeNull();
  });
});

describe("members: add, role, remove, leave, transfer, delete", () => {
  it("adding needs invite (owner, moderator); a member, an outsider or anonymous is refused", async () => {
    const e = setup();
    await studio(e);
    expect((await call(e, "PUT", "/groups/studio-one/members/dee", {})).status).toBe(401);
    for (const u of ["cy", "bot", "dee"]) expect((await call(e, "PUT", "/groups/studio-one/members/dee", {}, u)).status, u).toBe(403);
    const r = await call(e, "PUT", "/groups/studio-one/members/dee", {}, "bob");
    expect(r.status).toBe(201);
    expect(await body(r)).toMatchObject({ user_id: "dee", role: "member", created: true });
    expect((await call(e, "PUT", "/groups/studio-one/members/dee", {}, "bob")).status).toBe(200); // idempotent
    expect((await call(e, "PUT", "/groups/studio-one/members/ghost", {}, "bob")).status).toBe(404);
    expect(await code(await call(e, "PUT", "/groups/studio-one/members/dee", { role: "boss" }, "ana"))).toBe("invalid_body");
    expect(await code(await call(e, "PUT", "/groups/studio-one/members/dee", { role: "owner" }, "ana"))).toBe("invalid_body");
  });
  it("only the owner makes or removes a moderator; the owner's role never changes this way; a group is not a member", async () => {
    const e = setup();
    await studio(e);
    expect((await call(e, "PUT", "/groups/studio-one/members/cy", { role: "moderator" }, "bob")).status).toBe(403);
    expect((await call(e, "PUT", "/groups/studio-one/members/bob", { role: "member" }, "bob")).status).toBe(403);
    expect((await body(await call(e, "PUT", "/groups/studio-one/members/cy", { role: "moderator" }, "ana"))).role).toBe("moderator");
    expect((await body(await call(e, "PUT", "/groups/studio-one/members/cy", { role: "member" }, "ana"))).role).toBe("member");
    expect((await call(e, "PUT", "/groups/studio-one/members/ana", { role: "member" }, "bob")).status).toBe(403);
    await call(e, "POST", "/groups", { name: "Second" }, "ana");
    expect(await code(await call(e, "PUT", "/groups/studio-one/members/second", {}, "ana"))).toBe("invalid_body");
  });
  it("agents may be members but never owner or moderator: at creation, role change and transfer", async () => {
    const e = setup();
    await studio(e);
    expect(rows(e, "SELECT role FROM memberships WHERE user_id = 'bot'")).toEqual([{ role: "member" }]);
    const mod = await call(e, "PUT", "/groups/studio-one/members/bot", { role: "moderator" }, "ana");
    expect(mod.status).toBe(422);
    expect(await code(mod)).toBe("agent_cannot_moderate");
    expect(await code(await call(e, "PUT", "/groups/studio-one/members/bot2", { role: "moderator" }, "ana"))).toBe("not_found");
    const tr = await call(e, "POST", "/groups/studio-one/transfer", { user_id: "bot" }, "ana");
    expect(tr.status).toBe(422);
    expect(await code(tr)).toBe("agent_cannot_moderate");
    expect(rows(e, "SELECT role FROM memberships WHERE user_id = 'bot'")).toEqual([{ role: "member" }]);
    expect(rows(e, "SELECT user_id FROM memberships WHERE role IN ('owner', 'moderator') ORDER BY user_id")).toEqual([{ user_id: "ana" }, { user_id: "bob" }]);
    // and an agent cannot add anyone, being a plain member
    expect((await call(e, "PUT", "/groups/studio-one/members/dee", {}, "bot")).status).toBe(403);
  });
  it("leave: a member leaves (DELETE on themselves); a moderator kicks a member; a member cannot kick; nobody kicks the owner", async () => {
    const e = setup();
    await studio(e);
    expect((await call(e, "DELETE", "/groups/studio-one/members/cy", undefined, "bot")).status).toBe(403);
    expect((await call(e, "DELETE", "/groups/studio-one/members/ana", undefined, "bob")).status).toBe(403);
    expect((await call(e, "DELETE", "/groups/studio-one/members/ana", undefined, "ana")).status).toBe(409); // the last owner cannot leave
    expect(await code(await call(e, "DELETE", "/groups/studio-one/members/ana", undefined, "ana"))).toBe("last_owner");
    expect((await call(e, "DELETE", "/groups/studio-one/members/cy", undefined, "bob")).status).toBe(200);
    expect((await call(e, "DELETE", "/groups/studio-one/members/bot", undefined, "bot")).status).toBe(200); // leaving yourself
    expect((await call(e, "DELETE", "/groups/studio-one/members/bot", undefined, "bot")).status).toBe(404);
    expect((await call(e, "DELETE", "/groups/studio-one/members/bob", undefined, "dee")).status).toBe(403);
  });
  it("transfer: only the owner, to a human member; the old owner becomes a moderator and may then leave", async () => {
    const e = setup();
    await studio(e);
    expect((await call(e, "POST", "/groups/studio-one/transfer", { user_id: "cy" }, "bob")).status).toBe(403);
    expect(await code(await call(e, "POST", "/groups/studio-one/transfer", { user_id: "dee" }, "ana"))).toBe("invalid_body"); // not a member
    expect(await code(await call(e, "POST", "/groups/studio-one/transfer", { user_id: "ana" }, "ana"))).toBe("invalid_body");
    expect(await code(await call(e, "POST", "/groups/studio-one/transfer", {}, "ana"))).toBe("invalid_body");
    const r = await call(e, "POST", "/groups/studio-one/transfer", { user_id: "cy" }, "ana");
    expect(r.status).toBe(200);
    expect(rows(e, "SELECT user_id, role FROM memberships WHERE user_id IN ('ana', 'cy') ORDER BY user_id")).toEqual([{ user_id: "ana", role: "moderator" }, { user_id: "cy", role: "owner" }]);
    expect((await call(e, "DELETE", "/groups/studio-one/members/ana", undefined, "ana")).status).toBe(200);
    expect((await call(e, "PUT", "/groups/studio-one/members/ana", {}, "cy")).status).toBe(201);
  });
  it("delete: owner only, 409 group_not_empty while it owns a published post, then the group is gone", async () => {
    const e = setup();
    await studio(e);
    const { post } = await asGroup(e, "cy");
    for (const u of ["bob", "cy", "dee"]) expect((await call(e, "DELETE", "/groups/studio-one", undefined, u)).status, u).toBe(403);
    expect((await call(e, "DELETE", "/groups/studio-one")).status).toBe(401);
    e.db.raw.prepare("UPDATE posts SET status = 'published' WHERE id = ?").run(post.id);
    const busy = await call(e, "DELETE", "/groups/studio-one", undefined, "ana");
    expect(busy.status).toBe(409);
    expect(await code(busy)).toBe("group_not_empty");
    e.db.raw.prepare("UPDATE posts SET status = 'removed' WHERE id = ?").run(post.id);
    expect((await call(e, "DELETE", "/groups/studio-one", undefined, "ana")).status).toBe(200);
    expect((await call(e, "GET", "/groups/studio-one")).status).toBe(404);
    expect((await call(e, "GET", "/users/studio-one")).status).toBe(404);
    expect(rows(e, "SELECT * FROM memberships")).toEqual([]);
    expect(await code(await call(e, "POST", "/groups", { name: "Studio One" }, "ana"))).toBe("conflict"); // the handle stays taken
  });
});

describe("publishing under a group", () => {
  it("a member publishes as the group: owner_id is the group, created_by the caller; an outsider cannot", async () => {
    const e = setup();
    await studio(e);
    const r = await asGroup(e, "cy");
    expect(r.status).toBe(201);
    expect(r.post).toMatchObject({ owner_id: "studio-one", owner_kind: "group", owner_handle: "studio-one", owner_name: "Studio One", created_by: { id: "cy", handle: "cy", kind: "human" }, status: "draft" });
    expect(rows(e, "SELECT owner_id, created_by FROM posts")).toEqual([{ owner_id: "studio-one", created_by: "cy" }]);
    const out = await asGroup(e, "dee");
    expect(out.status).toBe(403);
    expect(out.post.error.code).toBe("forbidden");
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0", group_id: "studio-one" })).status).toBe(401);
    expect((await asGroup(e, "cy", {}, "nope")).status).toBe(404);
    expect((await asGroup(e, "cy", { group_id: 7 })).status).toBe(400);
    expect(rows(e, "SELECT COUNT(*) AS n FROM posts")).toEqual([{ n: 1 }]);
  });
  it("a personal post names the owner as created_by, and an agent member publishes as the group with its own kind in created_by", async () => {
    const e = setup();
    await studio(e);
    expect((await body(await call(e, "POST", "/posts", { kind: "asset", title: "Mine", license: "CC0-1.0" }, "dee"))).created_by).toMatchObject({ id: "dee", kind: "human" });
    const r = await asGroup(e, "bot");
    expect(r.status).toBe(201);
    expect(r.post).toMatchObject({ owner_kind: "group", created_by: { id: "bot", kind: "agent" } });
    e.db.raw.prepare("INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('old', 'dee', 'asset', 'Old', 'CC0-1.0')").run(); // a row from before 0017: created_by is NULL
    expect((await body(await call(e, "GET", "/posts/old", undefined, "dee"))).created_by).toMatchObject({ id: "dee", handle: "dee" });
  });
  it("the quota counts the group as one account and each member against the per-account cap", async () => {
    const e = setup();
    await studio(e);
    const mine = (await asGroup(e, "cy")).post.id;
    const bobs = (await asGroup(e, "bob")).post.id;
    const put = (post: string, n: number, user: string) => call(e, "POST", `/posts/${post}/media`, { filename: `f${n}.glb`, bytes: 100 }, user);
    const fill = (post: string, n: number) => { for (let i = 0; i < n; i++) e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, filename, bytes_original, created_at, uploaded_at) VALUES (?, ?, 'k', 'a.glb', 1, ?, ?)").run(`m-${post}-${i}-${Math.random()}`, post, ISO0, ISO0); };
    fill(mine, ACCOUNT.uploadsPerDay); // cy has used the per-account cap
    const over = await put(mine, 2, "cy");
    expect(over.status).toBe(429);
    expect(await code(over)).toBe("quota_daily");
    expect((await put(bobs, 1, "bob")).status).toBe(201); // another member is not held back by cy's
    fill(bobs, ACCOUNT.groupUploadsPerDay - ACCOUNT.uploadsPerDay); // the group is now at its own cap
    const grp = await put(bobs, 2, "bob");
    expect(grp.status).toBe(429);
    expect((await body(grp)).error.message).toMatch(/group/);
    expect((await put((await asGroup(e, "ana")).post.id, 3, "ana")).status).toBe(429); // the owner shares the group's cap
    const solo = (await body(await call(e, "POST", "/posts", { kind: "asset", title: "Solo", license: "CC0-1.0" }, "dee"))).id;
    expect((await put(solo, 1, "dee")).status).toBe(201); // a person's own cap is separate
  });
});

describe("every edit check goes through canEditPost", () => {
  /** who may edit a post made by cy (member) or bob (moderator) in Studio One */
  const WHO: Record<string, { cyPost: boolean; bobPost: boolean }> = { ana: { cyPost: true, bobPost: true }, bob: { cyPost: true, bobPost: true }, cy: { cyPost: true, bobPost: false }, bot: { cyPost: false, bobPost: false }, dee: { cyPost: false, bobPost: false } };

  it("the helper itself", async () => {
    const e = setup();
    await studio(e);
    const cyPost = (await asGroup(e, "cy")).post as { id: string; owner_id: string };
    const bobPost = (await asGroup(e, "bob")).post as { id: string; owner_id: string };
    const mine = (await body(await call(e, "POST", "/posts", { kind: "asset", title: "Mine", license: "CC0-1.0" }, "dee"))).id;
    for (const [u, w] of Object.entries(WHO)) {
      expect(await canEditPost(e.db, u, cyPost), `${u} cyPost`).toBe(w.cyPost);
      expect(await canEditPost(e.db, { id: u }, bobPost), `${u} bobPost`).toBe(w.bobPost);
    }
    expect(await canEditPost(e.db, "dee", { id: mine, owner_id: "dee" })).toBe(true);
    expect(await canEditPost(e.db, undefined, cyPost)).toBe(false);
    expect(await canEditPost(e.db, null, cyPost)).toBe(false);
    expect(await canEditPost(e.db, "bob", { id: cyPost.id, owner_id: "studio-one", created_by: "someone-else" })).toBe(true); // moderators edit any post of the group
    expect(await canEditPost(e.db, "cy", { id: cyPost.id, owner_id: "studio-one", created_by: "someone-else" })).toBe(false); // the row's created_by is what counts, not the id in hand
    await call(e, "DELETE", "/groups/studio-one/members/cy", undefined, "ana");
    expect(await canEditPost(e.db, "cy", cyPost)).toBe(false); // leaving ends it
  });

  it("PATCH, schedule, scene, publish-scene, media start and upload, draft read, like: allowed for exactly the editors", async () => {
    const e = setup();
    await studio(e);
    const mk = async (user: string, kind: "asset" | "world") => (await asGroup(e, user, { kind, title: `${kind} by ${user}` })).post.id as string;
    const posts = { cyPost: { asset: await mk("cy", "asset"), world: await mk("cy", "world") }, bobPost: { asset: await mk("bob", "asset"), world: await mk("bob", "world") } };
    const future = new Date(T0 + 3600_000).toISOString();
    for (const [user, w] of Object.entries(WHO)) {
      for (const which of ["cyPost", "bobPost"] as const) {
        const ok = w[which];
        const { asset, world } = posts[which];
        const expectEdit = async (label: string, res: Response, okStatus: number[]) => {
          const status = res.status;
          if (ok) expect(okStatus, `${user} ${which} ${label} -> ${status}`).toContain(status);
          else expect([403, 404], `${user} ${which} ${label} -> ${status}`).toContain(status);
          if (!ok && !label.startsWith("read")) expect(status, `${user} ${which} ${label}`).toBe(403);
        };
        await expectEdit("patch", await call(e, "PATCH", `/posts/${asset}`, { version: 1, title: `t-${user}` }, user), [200, 409]);
        await expectEdit("schedule", await call(e, "PUT", `/posts/${asset}/schedule`, { publish_at: future }, user), [200]);
        await expectEdit("unschedule", await call(e, "DELETE", `/posts/${asset}/schedule`, undefined, user), [200]);
        await expectEdit("scene", await call(e, "PUT", `/posts/${world}/scene`, { v: 1 }, user), [201, 400, 422]);
        await expectEdit("publish-scene", await call(e, "POST", `/posts/${world}/publish-scene`, {}, user), [404, 422, 409, 202]);
        await expectEdit("media", await call(e, "POST", `/posts/${asset}/media`, { filename: "a.glb", bytes: 10 }, user), [201]);
        await expectEdit("import", await call(e, "POST", `/posts/${asset}/media/import`, { url: "not a url" }, user), [400]);
        await expectEdit("read", await call(e, "GET", `/posts/${asset}`, undefined, user), [200]);
        await expectEdit("read-scene", await call(e, "GET", `/posts/${world}/scene`, undefined, user), [200, 404]);
        if (!ok) expect((await call(e, "PUT", `/posts/${asset}/like`, undefined, user)).status, `${user} like draft`).toBe(404);
      }
    }
    // the upload of bytes: a media row made by an editor can be filled by editors only
    const made = await body(await call(e, "POST", `/posts/${posts.cyPost.asset}/media`, { filename: "b.glb", bytes: 10 }, "cy"));
    for (const [user, w] of Object.entries(WHO)) {
      const r = await call(e, "PUT", `/media/${made.media_id}/content`, "x", user, { "content-length": "1" });
      if (w.cyPost) expect(r.status, user).not.toBe(403);
      else expect(r.status, user).toBe(403);
    }
    expect((await call(e, "PUT", `/media/${made.media_id}/content`, "x", undefined)).status).toBe(401);
  });

  it("asset documents: an editor saves a new version of the group's asset; an outsider gets a derived copy or a refusal, and a draft is invisible to them", async () => {
    const e = setup();
    await studio(e);
    const DOC = { v: 1, name: "Mill", parts: [{ id: "p1", prim: "box", size: [1, 1, 1], pos: [0, 0.5, 0], rot: [0, 0, 0], colour: "#aa8844" }] };
    const a = (await asGroup(e, "cy")).post.id as string;
    expect(await body(await call(e, "PUT", `/assets/a-${a}/doc`, DOC, "cy"))).toMatchObject({ derived: false, post_id: a });
    expect(await body(await call(e, "PUT", `/assets/a-${a}/doc`, DOC, "bob"))).toMatchObject({ derived: false, post_id: a });
    expect((await call(e, "PUT", `/assets/a-${a}/doc`, DOC, "bot")).status).toBe(404); // a plain member who did not create it, on a draft
    expect((await call(e, "PUT", `/assets/a-${a}/doc`, DOC, "dee")).status).toBe(404);
    expect((await call(e, "GET", `/assets/a-${a}/doc`, undefined, "dee")).status).toBe(404);
    expect((await call(e, "GET", `/assets/a-${a}/doc`, undefined, "cy")).status).toBe(200);
    e.db.raw.prepare("UPDATE posts SET status = 'published', remix_allowed = 1 WHERE id = ?").run(a);
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES ('ma', ?, 'k', 1, 'a', 'b', 'glb', 1)").run(a);
    e.db.raw.prepare("INSERT INTO assets (id, version, post_id, owner_id, title, licence, credit_author, kind, footprint_w, footprint_d, footprint_h, glb_media_id, source_kind, source_doc) VALUES (?, 1, ?, 'studio-one', 'Mill', 'CC-BY-4.0', 'Studio One', 'human', 1, 1, 1, 'ma', 'doc', ?)").run(`a-${a}`, a, JSON.stringify(DOC));
    const derived = await body(await call(e, "PUT", `/assets/a-${a}/doc`, DOC, "bot")); // a published, remixable asset: bot is not the creator, so it forks
    expect(derived.derived).toBe(true);
    expect(rows(e, "SELECT owner_id, created_by FROM posts WHERE id = ?", derived.post_id)).toEqual([{ owner_id: "bot", created_by: "bot" }]);
    const into = await body(await call(e, "PUT", `/assets/a-${a}/doc?group_id=studio-one`, DOC, "bot")); // ... and can publish the copy as the group
    expect(rows(e, "SELECT owner_id, created_by FROM posts WHERE id = ?", into.post_id)).toEqual([{ owner_id: "studio-one", created_by: "bot" }]);
    expect((await call(e, "PUT", `/assets/a-${a}/doc?group_id=studio-one`, DOC, "dee")).status).toBe(403);
  });

  it("remixing a world can publish the remix as a group, for members only", async () => {
    const e = setup();
    await studio(e);
    e.db.raw.prepare("INSERT INTO posts (id, owner_id, kind, title, license, status, remix_allowed) VALUES ('w1', 'dee', 'world', 'Src', 'CC-BY-4.0', 'published', 1)").run();
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('wm', 'w1', 'k', 1)").run();
    e.db.raw.prepare("INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES ('sc', 'w1', 1, 'dee', '{\"v\":1,\"instances\":[]}')").run();
    e.db.raw.prepare("INSERT INTO scene_compiles (scene_id, media_id, status, updated_at) VALUES ('sc', 'wm', 'ok', ?)").run(ISO0);
    expect((await call(e, "POST", "/posts/w1/remix", { group_id: "studio-one" }, "eve")).status).toBe(403);
    const r = await call(e, "POST", "/posts/w1/remix", { group_id: "studio-one" }, "cy");
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
    expect(await body(r)).toMatchObject({ owner_id: "studio-one", created_by: { id: "cy" }, status: "draft" });
    expect(rows(e, "SELECT s.owner_id FROM scenes s JOIN posts p ON p.id = s.post_id WHERE p.forked_from_post = 'w1'")).toEqual([{ owner_id: "cy" }]); // the version's author is the person
    const own = await body(await call(e, "POST", "/posts/w1/remix", undefined, "cy"));
    expect(own).toMatchObject({ owner_id: "cy" });
  });

  it("downloads: an editor gets the original of a draft, and canDownload stays pure", () => {
    const post = { owner_id: "studio-one", download_allowed: false, status: "draft" as const };
    expect(canDownload({ id: "cy", kind: "human" }, post, true)).toEqual({ ok: true });
    expect(canDownload({ id: "dee", kind: "human" }, post, false)).toEqual({ ok: false, reason: "not_found" });
    expect(canDownload({ id: "studio-one", kind: "human" }, { ...post, status: "draft" })).toEqual({ ok: true }); // the default: the owner
    expect(canDownload({ id: "dee", kind: "human" }, { ...post, status: "published" as never }, false)).toEqual({ ok: false, reason: "forbidden" });
  });

  it("no route compares an owner id itself: the source has one such comparison, inside canEditPost", () => {
    const dir = path.resolve(import.meta.dirname, "../../worker");
    const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(d, f.name)) : f.name.endsWith(".ts") ? [path.join(d, f.name)] : []));
    const CMP = /\bowner_id\s*[!=]==|[!=]==\s*[\w.?]*\bowner_id\b/;
    const hits = files(dir).flatMap((f) => fs.readFileSync(f, "utf8").split("\n").flatMap((line, i) => (CMP.test(line) && !/^\s*(\/\/|\*)/.test(line) ? [`${path.relative(dir, f)}:${i + 1}: ${line.trim().slice(0, 100)}`] : [])));
    expect(hits.map((h) => h.split(":").slice(0, 1)[0]).sort(), hits.join("\n")).toEqual(["api/access.ts", "api/groups.ts"]);
  });
});

describe("a group never signs in", () => {
  it("no login token, no session and no dev stub for a group row", async () => {
    const e = setup();
    await studio(e);
    await expect(issueToken(e.db, "studio-one", "ana", "x", 1, T0)).rejects.toMatchObject({ code: "forbidden" });
    const token = "tri_" + "a".repeat(43);
    e.db.raw.prepare("INSERT INTO login_tokens (id, user_id, token_hash, created_by, expires_at) VALUES ('t1', 'studio-one', ?, 'ana', '2099-01-01T00:00:00.000Z')").run(await sha256Hex(token));
    expect((await call(e, "POST", "/auth/token", { token })).status).toBe(401); // a row planted behind the API's back still cannot redeem
    const sid = "s".repeat(43);
    e.db.raw.prepare("INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, 'studio-one', '2099-01-01T00:00:00.000Z')").run(await sha256Hex(sid));
    expect((await call(e, "GET", "/me", undefined, undefined, { cookie: `${COOKIE}=${sid}` })).status).toBe(401);
    expect((await call(e, "GET", "/me", undefined, "studio-one")).status).toBe(401); // the dev stub
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "studio-one")).status).toBe(401);
    void CSRF_HEADER;
  });
});

describe("feeds, agents and the AI label", () => {
  const deliver = (e: E, id: string) => {
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, 'k', 1, ?, ?, 'glb', 1)").run(`m-${id}`, id, `media/${id}/model.glb`, `media/${id}/poster.webp`);
    e.db.raw.prepare("UPDATE posts SET status = 'published', media_id = ? WHERE id = ?").run(`m-${id}`, id);
  };
  it("a group's post shows the group as owner; ?agents=hide drops a post an agent member made, never a group as such", async () => {
    const e = setup();
    await studio(e);
    const human = (await asGroup(e, "cy")).post.id;
    const agent = (await asGroup(e, "bot")).post.id;
    deliver(e, human);
    deliver(e, agent);
    const feed = async (qs = "") => (await body(await call(e, "GET", `/feed${qs}`, undefined, "dee"))).posts as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    const all = await feed();
    expect(all.map((p) => p.id).sort()).toEqual([agent, human].sort());
    expect(all.find((p) => p.id === human)).toMatchObject({ owner_id: "studio-one", owner_kind: "group", created_by: { id: "cy", kind: "human" } });
    expect((await feed("?agents=hide")).map((p) => p.id)).toEqual([human]);
    const posts = async (qs = "") => (await body(await call(e, "GET", `/users/studio-one/posts${qs}`))).posts.map((p: any) => p.id); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((await posts()).sort()).toEqual([agent, human].sort());
    expect(await posts("?agents=hide")).toEqual([human]);
  });
  it("following a group puts its posts in the followed tier", async () => {
    const e = setup();
    await studio(e);
    const p = (await asGroup(e, "cy")).post.id;
    deliver(e, p);
    await call(e, "PUT", "/users/studio-one/follow", undefined, "dee");
    const posts = (await body(await call(e, "GET", "/feed", undefined, "dee"))).posts;
    expect(posts.find((x: any) => x.id === p).reason).toBe("following"); // eslint-disable-line @typescript-eslint/no-explicit-any
  });
  it("a scheduled post an agent member makes under a group still needs approval", async () => {
    const e = setup();
    await studio(e);
    const mk = async (user: string) => {
      const p = (await asGroup(e, user, { publish_at: new Date(T0 + 1000).toISOString() })).post.id as string;
      e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, 'k', 1, 'a', 'b', 'glb', 1)").run(`m-${p}`, p);
      e.db.raw.prepare("UPDATE posts SET media_id = ? WHERE id = ?").run(`m-${p}`, p);
      return p;
    };
    const human = await mk("cy");
    const agent = await mk("bot");
    expect((await publishDue(e.db, T0 + 5000)).published).toEqual([human]);
    await call(e, "POST", `/admin/posts/${agent}/approve`, undefined, undefined, { authorization: "Bearer op-secret" });
    expect((await publishDue(e.db, T0 + 6000)).published).toEqual([agent]);
  });
  it("a delivery that finishes while the member who published it is suspended is held, then published once the sanction is gone", async () => {
    const e = setup();
    await studio(e);
    const p = (await asGroup(e, "cy")).post.id as string;
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at) VALUES ('m1', ?, 'k', 'a.glb', 1, ?)").run(p, ISO0);
    e.db.raw.prepare("INSERT INTO sanctions (id, user_id, kind, reason, starts_at, ends_at, issued_by) VALUES ('s1', 'cy', 'suspend', 'r', ?, ?, 'root')").run(new Date(T0 - 1000).toISOString(), new Date(T0 + 86_400_000).toISOString());
    const deps = { db: e.db, now: () => T0, presign: { original: async () => "u", publish: async () => "u" }, optimize: (async () => ({ ok: true, format: "glb", bytes: 10, triangles: 5, footprint: { w: 1, d: 1, h: 1 }, animated: false, has_sound: false })) as never };
    expect(await runJob(deps, "m1")).toMatchObject({ ok: true, held: "owner_sanctioned" });
    expect(rows(e, "SELECT status, held_for_sanction AS h FROM posts WHERE id = ?", p)).toEqual([{ status: "draft", h: 1 }]);
    await publishDue(e.db, T0 + 2000);
    expect(rows(e, "SELECT status FROM posts WHERE id = ?", p)).toEqual([{ status: "draft" }]);
    await publishDue(e.db, T0 + 2 * 86_400_000);
    expect(rows(e, "SELECT status FROM posts WHERE id = ?", p)).toEqual([{ status: "published" }]);
  });
  it("the library credits the group, and labels AI when an agent member made the asset", async () => {
    const e = setup();
    await studio(e);
    const { syncLibrary } = await import("../../worker/api/library");
    for (const [u, kind] of [["cy", "human"], ["bot", "agent"]] as const) {
      const id = (await asGroup(e, u)).post.id as string;
      e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized, footprint_w, footprint_d, footprint_h) VALUES (?, ?, 'k', 1, 'a', 'b', 'glb', 1, 1, 1, 1)").run(`m-${id}`, id);
      e.db.raw.prepare("UPDATE posts SET media_id = ?, status = 'published' WHERE id = ?").run(`m-${id}`, id);
      await syncLibrary(e.db, id);
      expect(rows(e, "SELECT kind, credit_author, owner_id FROM assets WHERE post_id = ?", id)).toEqual([{ kind, credit_author: "Studio One", owner_id: "studio-one" }]);
    }
  });
});

describe("sanctions and reports with groups", () => {
  const op = { authorization: "Bearer op-secret" };
  it("a group row is not sanctioned (422); a sanctioned member cannot post under the group", async () => {
    const e = setup();
    await studio(e);
    const r = await call(e, "POST", "/admin/users/studio-one/sanction", { kind: "ban", reason: "x" }, undefined, op);
    expect(r.status).toBe(422);
    expect(await code(r)).toBe("group_not_sanctionable");
    expect(rows(e, "SELECT * FROM sanctions")).toEqual([]);
    e.db.raw.prepare("INSERT INTO sanctions (id, user_id, kind, reason, starts_at, ends_at, issued_by) VALUES ('s1', 'cy', 'suspend', 'r', ?, ?, 'root')").run(new Date(T0 - 1000).toISOString(), new Date(T0 + 86_400_000).toISOString());
    const post = await asGroup(e, "cy");
    expect(post.status).toBe(403);
    expect(post.post.error.code).toBe("account_suspended");
    expect((await asGroup(e, "bob")).status).toBe(201); // the others are not affected
  });
  it("banning a member hides the posts they made under a group, and revoking restores them", async () => {
    const e = setup();
    await studio(e);
    const a = (await asGroup(e, "cy")).post.id;
    const b = (await asGroup(e, "bob")).post.id;
    e.db.raw.prepare("UPDATE posts SET status = 'published'").run();
    const s = await body(await call(e, "POST", "/admin/users/cy/sanction", { kind: "ban", reason: "x" }, undefined, op));
    expect(s.hidden_posts).toBe(1);
    expect(rows(e, "SELECT id, status FROM posts ORDER BY id").find((r) => r.id === a)!.status).toBe("removed");
    expect(rows(e, "SELECT id, status FROM posts ORDER BY id").find((r) => r.id === b)!.status).toBe("published");
    await call(e, "POST", `/admin/sanctions/${s.sanction.id}/revoke`, {}, undefined, op);
    expect(rows(e, "SELECT status FROM posts WHERE id = ?", a)).toEqual([{ status: "published" }]);
  });
  it("a group account can be reported like any profile", async () => {
    const e = setup();
    await studio(e);
    const r = await call(e, "POST", "/reports", { target_type: "user", target_id: "studio-one", reason: "spam" }, "dee");
    expect(r.status).toBe(201);
    expect(await body(r)).toMatchObject({ target_type: "user", target_id: "studio-one" });
    const q = await body(await call(e, "GET", "/admin/reports?target_type=user", undefined, undefined, op));
    expect(q.reports[0].target).toMatchObject({ owner_kind: "group", owner_handle: "studio-one" });
    expect((await call(e, "POST", `/admin/reports/${q.reports[0].id}/resolve`, { action: "dismiss" }, undefined, op)).status).toBe(200);
  });
});
