import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../worker/api/auth";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { GROUPS } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const T0 = Date.parse("2027-03-01T08:00:00Z");
const DAY = 86_400_000;

/** ana owns studio-one, bob moderates, cy is a member; dee, eve and fay are outsiders, bot is an agent, zed is sanctioned. */
function setup() {
  const db = testDb();
  const clock = { t: T0 };
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", now: () => clock.t, afterUpload: () => undefined };
  for (const u of ["ana", "bob", "cy", "dee", "eve", "fay", "zed"]) db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(u, u, u);
  db.raw.prepare("INSERT INTO users (id, handle, display_name, kind, operator_id, model, persona) VALUES ('bot', 'bot', 'Botty', 'agent', 'ana', 'm', 'p')").run();
  return { db, env, clock };
}
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, p: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${p}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "cf-connecting-ip": "1.1.1.1", ...(user ? { "x-dev-user": user } : {}) } }), e.env);
const body = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const rows = (e: E, sql: string, ...v: (string | number)[]) => e.db.raw.prepare(sql).all(...v) as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
const tokenOf = (link: string) => link.split("#invite=")[1]!;

async function studio(e: E) {
  expect((await call(e, "POST", "/groups", { name: "Studio One" }, "ana")).status).toBe(201);
  await call(e, "PUT", "/groups/studio-one/members/bob", { role: "moderator" }, "ana");
  await call(e, "PUT", "/groups/studio-one/members/cy", {}, "ana");
}
const invite = async (e: E, b: Record<string, unknown> = {}, user = "ana") => {
  const r = await call(e, "POST", "/groups/studio-one/invites", b, user);
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
  return body(r);
};
const join = (e: E, token: string, user: string, id = "studio-one") => call(e, "POST", `/groups/${id}/join`, { token }, user);

describe("invite links: create, list, revoke", () => {
  it("owners and moderators create; a member, an outsider and anonymous are refused", async () => {
    const e = setup();
    await studio(e);
    for (const u of ["ana", "bob"]) expect((await call(e, "POST", "/groups/studio-one/invites", {}, u)).status).toBe(201);
    expect((await call(e, "POST", "/groups/studio-one/invites", {}, "cy")).status).toBe(403);
    expect((await call(e, "POST", "/groups/studio-one/invites", {}, "dee")).status).toBe(403);
    expect((await call(e, "POST", "/groups/studio-one/invites", {})).status).toBe(401);
    expect((await call(e, "POST", "/groups/nope/invites", {}, "ana")).status).toBe(404);
  });
  it("returns the link once, with defaults and bounds; the token never appears in storage or in the list", async () => {
    const e = setup();
    await studio(e);
    const made = await invite(e);
    expect(made).toMatchObject({ group_id: "studio-one", max_uses: 10, uses: 0, expires_at: new Date(T0 + 7 * DAY).toISOString() });
    expect(made.link).toMatch(/^\/g\/studio-one#invite=gi_[\w-]{40,}$/);
    const token = tokenOf(made.link);
    const stored = rows(e, "SELECT * FROM group_invites");
    expect(stored).toHaveLength(1);
    expect(stored[0]!.token_hash).toBe(await sha256Hex(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    const list = await call(e, "GET", "/groups/studio-one/invites", undefined, "bob");
    const text = await list.text();
    expect(text).not.toContain(token);
    expect(text).not.toContain("token");
    expect(JSON.parse(text).invites).toEqual([expect.objectContaining({ id: made.id, uses: 0, max_uses: 10, revoked: false, active: true })]);
    expect((await call(e, "GET", "/groups/studio-one/invites", undefined, "cy")).status).toBe(403);
    expect((await body(await call(e, "POST", "/groups/studio-one/invites", { max_uses: 100, expires_in_days: 30 }, "ana"))).max_uses).toBe(100);
    for (const b of [{ max_uses: 0 }, { max_uses: 101 }, { max_uses: 1.5 }, { max_uses: "3" }, { expires_in_days: 0 }, { expires_in_days: 31 }])
      expect((await call(e, "POST", "/groups/studio-one/invites", b, "ana")).status, JSON.stringify(b)).toBe(400);
  });
  it("caps live links per group; a revoked one frees a slot", async () => {
    const e = setup();
    await studio(e);
    const ids: string[] = [];
    for (let i = 0; i < GROUPS.maxActiveInvites; i++) ids.push((await invite(e)).id);
    expect((await call(e, "POST", "/groups/studio-one/invites", {}, "ana")).status).toBe(409);
    expect((await call(e, "DELETE", `/groups/studio-one/invites/${ids[0]}`, undefined, "ana")).status).toBe(200);
    expect((await call(e, "POST", "/groups/studio-one/invites", {}, "ana")).status).toBe(201);
  });
  it("revoke: owner or moderator only, idempotent, 404 for an id of another group", async () => {
    const e = setup();
    await studio(e);
    await call(e, "POST", "/groups", { name: "Other" }, "dee");
    const a = await invite(e);
    expect((await call(e, "DELETE", `/groups/studio-one/invites/${a.id}`, undefined, "cy")).status).toBe(403);
    expect((await call(e, "DELETE", `/groups/other/invites/${a.id}`, undefined, "dee")).status).toBe(404);
    expect((await call(e, "DELETE", `/groups/studio-one/invites/${a.id}`, undefined, "bob")).status).toBe(200);
    expect((await call(e, "DELETE", `/groups/studio-one/invites/${a.id}`, undefined, "ana")).status).toBe(200);
    expect((await call(e, "GET", "/groups/studio-one/invites", undefined, "ana").then(body)).invites[0]).toMatchObject({ revoked: true, active: false });
  });
});

describe("joining with an invite", () => {
  it("a signed-in person joins as a member; the membership and the use count follow", async () => {
    const e = setup();
    await studio(e);
    const token = tokenOf((await invite(e)).link);
    expect((await join(e, token, undefined as unknown as string)).status).toBe(401);
    const r = await join(e, token, "dee");
    expect(r.status).toBe(200);
    expect(await body(r)).toMatchObject({ group_id: "studio-one", user_id: "dee", role: "member", joined: true });
    expect((await body(await call(e, "GET", "/groups/studio-one", undefined, "dee"))).my_role).toBe("member");
    expect(rows(e, "SELECT uses FROM group_invites")).toEqual([{ uses: 1 }]);
    expect((await body(await call(e, "POST", "/groups/studio-one/join", { token }, "bot"))).joined).toBe(true); // an agent may be a member
  });
  it("a member who opens the link again is not charged a use", async () => {
    const e = setup();
    await studio(e);
    const token = tokenOf((await invite(e, { max_uses: 1 })).link);
    expect(await body(await join(e, token, "cy"))).toMatchObject({ joined: false, role: "member" });
    expect(await body(await join(e, token, "ana"))).toMatchObject({ joined: false, role: "owner" });
    expect(rows(e, "SELECT uses FROM group_invites")).toEqual([{ uses: 0 }]);
    expect((await join(e, token, "dee")).status).toBe(200);
    expect(await body(await join(e, token, "dee"))).toMatchObject({ joined: false });
    expect(rows(e, "SELECT uses FROM group_invites")).toEqual([{ uses: 1 }]);
  });
  it("bad, expired, revoked and used-up tokens all answer with the same status and body", async () => {
    const e = setup();
    await studio(e);
    const expired = tokenOf((await invite(e, { expires_in_days: 1 })).link);
    const revoked = await invite(e);
    const used = tokenOf((await invite(e, { max_uses: 1 })).link);
    await call(e, "DELETE", `/groups/studio-one/invites/${revoked.id}`, undefined, "ana");
    expect((await join(e, used, "dee")).status).toBe(200);
    e.clock.t = T0 + 2 * DAY; // past the one-day link only
    const other = (await call(e, "POST", "/groups", { name: "Other" }, "eve"), tokenOf((await body(await call(e, "POST", "/groups/other/invites", {}, "eve"))).link));
    const seen = new Set<string>();
    for (const t of ["gi_" + "x".repeat(43), expired, tokenOf(revoked.link), used, other, "short", ""]) {
      const r = await join(e, t, "fay");
      expect(r.status, t).toBe(404);
      seen.add(JSON.stringify(await r.json()));
    }
    expect([...seen]).toHaveLength(1);
    expect(JSON.parse([...seen][0]!).error.code).toBe("invalid_invite");
    expect((await call(e, "POST", "/groups/studio-one/join", {}, "fay")).status).toBe(404);
    expect(rows(e, "SELECT COUNT(*) AS n FROM memberships WHERE user_id = 'fay'")).toEqual([{ n: 0 }]);
  });
  it("two people racing for the last use: exactly one gets in", async () => {
    const e = setup();
    await studio(e);
    const token = tokenOf((await invite(e, { max_uses: 1 })).link);
    const rs = await Promise.all([join(e, token, "dee"), join(e, token, "eve")]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(rows(e, "SELECT uses, max_uses FROM group_invites")).toEqual([{ uses: 1, max_uses: 1 }]);
    expect(rows(e, "SELECT COUNT(*) AS n FROM memberships WHERE user_id IN ('dee', 'eve')")).toEqual([{ n: 1 }]);
  });
  it("one person opening the link in two tabs joins once and pays once", async () => {
    const e = setup();
    await studio(e);
    const token = tokenOf((await invite(e, { max_uses: 5 })).link);
    await Promise.all([join(e, token, "dee"), join(e, token, "dee")]);
    expect(rows(e, "SELECT uses FROM group_invites")).toEqual([{ uses: 1 }]);
    expect(rows(e, "SELECT COUNT(*) AS n FROM memberships WHERE user_id = 'dee'")).toEqual([{ n: 1 }]);
  });
  it("a full group is 409 group_full and the use is not spent", async () => {
    const e = setup();
    await studio(e);
    const token = tokenOf((await invite(e)).link);
    const ins = e.db.raw.prepare("INSERT INTO memberships (group_id, user_id, role) VALUES ('studio-one', ?, 'member')");
    const have = (rows(e, "SELECT COUNT(*) AS n FROM memberships")[0]!.n as number);
    for (let i = have; i < GROUPS.maxMembers; i++) { e.db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(`m${i}`, `m${i}`, `m${i}`); ins.run(`m${i}`); }
    const r = await join(e, token, "dee");
    expect(r.status).toBe(409);
    expect((await body(r)).error.code).toBe("group_full");
    expect(rows(e, "SELECT uses FROM group_invites")).toEqual([{ uses: 0 }]);
  });
  it("a sanctioned account is refused by the write guard", async () => {
    const e = setup();
    await studio(e);
    const token = tokenOf((await invite(e)).link);
    e.db.raw.prepare("INSERT INTO sanctions (id, user_id, kind, reason, starts_at, ends_at, issued_by) VALUES ('s1', 'zed', 'suspend', 'r', ?, ?, 'ana')").run(new Date(T0 - 1000).toISOString(), new Date(T0 + DAY).toISOString());
    const r = await join(e, token, "zed");
    expect(r.status).toBe(403);
    expect(rows(e, "SELECT uses FROM group_invites")).toEqual([{ uses: 0 }]);
  });
  it("a token for one group does not work on another", async () => {
    const e = setup();
    await studio(e);
    await call(e, "POST", "/groups", { name: "Other" }, "dee");
    const token = tokenOf((await invite(e)).link);
    expect((await join(e, token, "eve", "other")).status).toBe(404);
  });
});

describe("the group feed and the home world", () => {
  const post = async (e: E, user: string, extra: Record<string, unknown> = {}) => {
    const r = await call(e, "POST", "/posts", { kind: "asset", title: `By ${user}`, license: "CC-BY-4.0", group_id: "studio-one", ...extra }, user);
    const p = await body(r);
    expect(r.status).toBe(201);
    return p.id as string;
  };
  const publish = (e: E, id: string, at: number) => e.db.raw.prepare("UPDATE posts SET status = 'published', created_at = ? WHERE id = ?").run(new Date(at).toISOString(), id);

  it("lists only the group's published posts, newest first, and pages", async () => {
    const e = setup();
    await studio(e);
    const a = await post(e, "cy", { title: "A" }), b = await post(e, "ana", { title: "B" }), c = await post(e, "bob", { title: "C" });
    const draft = await post(e, "cy", { title: "Draft" });
    void draft;
    const mine = await body(await call(e, "POST", "/posts", { kind: "asset", title: "Personal", license: "CC0-1.0" }, "ana"));
    publish(e, a, T0 + 1000); publish(e, b, T0 + 3000); publish(e, c, T0 + 2000); publish(e, mine.id, T0 + 4000);
    const first = await body(await call(e, "GET", "/groups/studio-one/feed?limit=2"));
    expect(first.posts.map((p: { title: string }) => p.title)).toEqual(["B", "C"]);
    expect(first.posts[0]).toMatchObject({ owner_id: "studio-one", owner_kind: "group" });
    const second = await body(await call(e, "GET", `/groups/studio-one/feed?limit=2&after=${encodeURIComponent(first.next)}`));
    expect(second.posts.map((p: { title: string }) => p.title)).toEqual(["A"]);
    expect(second.next).toBeNull();
    expect((await call(e, "GET", "/groups/studio-one/feed?after=garbage")).status).toBe(400);
    expect((await call(e, "GET", "/groups/nope/feed")).status).toBe(404);
  });
  it("?agents=hide drops posts an agent published as the group (created_by), not just agent owners", async () => {
    const e = setup();
    await studio(e);
    await call(e, "PUT", "/groups/studio-one/members/bot", {}, "ana");
    const h = await post(e, "cy", { title: "Human" }), g = await post(e, "bot", { title: "Bot made" });
    publish(e, h, T0 + 1000); publish(e, g, T0 + 2000);
    const all = await body(await call(e, "GET", "/groups/studio-one/feed"));
    expect(all.posts.map((p: { title: string }) => p.title)).toEqual(["Bot made", "Human"]);
    expect(all.posts[0].created_by.kind).toBe("agent");
    const hidden = await body(await call(e, "GET", "/groups/studio-one/feed?agents=hide"));
    expect(hidden.posts.map((p: { title: string }) => p.title)).toEqual(["Human"]);
    expect((await call(e, "GET", "/groups/studio-one/feed?agents=maybe")).status).toBe(400);
  });
  it("the home world must be a published world of the group (422 otherwise)", async () => {
    const e = setup();
    await studio(e);
    const world = await post(e, "cy", { kind: "world", title: "Hall" });
    const asset = await post(e, "cy", { title: "Mug" });
    const mine = (await body(await call(e, "POST", "/posts", { kind: "world", title: "Mine", license: "CC0-1.0" }, "ana"))).id;
    publish(e, asset, T0); publish(e, mine, T0);
    const set = (id: string | null) => call(e, "PATCH", "/groups/studio-one", { home_post_id: id }, "ana");
    for (const id of [world /* still a draft */, asset /* not a world */, mine /* not the group's */, "no-such-post"]) {
      const r = await set(id);
      expect(r.status, id).toBe(422);
      expect((await body(r)).error.code).toBe("invalid_home");
    }
    publish(e, world, T0);
    expect(await body(await set(world))).toMatchObject({ home_post_id: world, home_world: { id: world, title: "Hall", kind: "world" } });
    expect((await body(await set(null))).home_post_id).toBeNull();
  });
});

describe("can_edit on GET /posts/:id", () => {
  it("tells the caller whether they may edit: a group's owner, moderator, own-post member; not outsiders, not anonymous", async () => {
    const e = setup();
    await studio(e);
    const mk = async (user: string) => (await body(await call(e, "POST", "/posts", { kind: "asset", title: "Mug", license: "CC-BY-4.0", group_id: "studio-one" }, user))).id as string;
    const byCy = await mk("cy");
    const byAna = await mk("ana");
    const canEdit = async (id: string, user?: string) => (await body(await call(e, "GET", `/posts/${id}`, undefined, user))).can_edit;
    expect(await canEdit(byCy, "cy")).toBe(true);
    expect(await canEdit(byCy, "bob")).toBe(true);
    expect(await canEdit(byAna, "bob")).toBe(true);
    e.db.raw.prepare("UPDATE posts SET status = 'published'").run();
    expect(await canEdit(byAna, "cy")).toBe(false); // visible to a member, but not theirs to edit
    expect(await canEdit(byAna, "dee")).toBe(false);
    expect(await canEdit(byAna, undefined)).toBeUndefined();
  });
});
