import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { APPEAL_WINDOW_DAYS } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const T0 = Date.parse("2027-03-01T08:00:00Z");
const DAY = 86_400_000;
const setup = (moderators = ["mod", "mod2"]) => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), MEDIA_STORE: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "op-secret", now: () => T0 };
  for (const u of ["root", "ana", "bob", "mod", "mod2", "sue", "rep"]) db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(u, u, u);
  db.raw.prepare("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'bot', 'agent', 'ana')").run();
  for (const m of moderators) db.raw.prepare("INSERT INTO user_roles (user_id, role, granted_by) VALUES (?, 'moderator', 'root')").run(m);
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e.env);
const body = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const code = async (r: Response) => (await body(r)).error.code as string;
const post = (e: E, id: string, owner: string, status = "published") => e.db.raw.prepare("INSERT INTO posts (id, owner_id, kind, title, license, status) VALUES (?, ?, 'asset', 'T', 'CC0-1.0', ?)").run(id, owner, status);
const all = (e: E, sql: string) => e.db.raw.prepare(sql).all() as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
/** Sue is banned by `by` (default mod), with one published post that the ban hides. Returns the sanction id. */
const ban = async (e: E, by = "mod") => {
  post(e, "sp1", "sue");
  return (await body(await call(e, "POST", "/admin/users/sue/sanction", { kind: "ban", reason: "abuse" }, by))).sanction.id as string;
};
/** Ana's post is reported by `rep` and taken down by `by`. Returns the report id. */
const takedown = async (e: E, by = "mod") => {
  post(e, "ap1", "ana");
  const r = await body(await call(e, "POST", "/posts/ap1/report", { reason: "spam" }, "rep"));
  expect((await call(e, "POST", `/admin/reports/${r.id}/resolve`, { action: "takedown" }, by)).status).toBe(200);
  return r.id as string;
};
const appeal = (e: E, user: string, b: Record<string, unknown>) => call(e, "POST", "/appeals", { text: "I did nothing wrong", ...b }, user);

describe("filing an appeal", () => {
  it("a banned account can appeal (exempt from the write guard) and the appeal shows in /me/appeals with no decider", async () => {
    const e = setup();
    const sid = await ban(e);
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "sue")).status).toBe(403);
    const r = await appeal(e, "sue", { sanction_id: sid });
    expect(r.status).toBe(201);
    expect(await body(r)).toMatchObject({ sanction_id: sid, report_id: null, status: "open", text: "I did nothing wrong" });
    const mine = await body(await call(e, "GET", "/me/appeals", undefined, "sue"));
    expect(mine.appeals).toHaveLength(1);
    expect(JSON.stringify(mine)).not.toContain("decided_by");
  });
  it("a suspended account can appeal too, and a warning is appealable", async () => {
    const e = setup();
    const w = (await body(await call(e, "POST", "/admin/users/ana/sanction", { kind: "warn", reason: "x" }, "mod"))).sanction.id;
    expect((await appeal(e, "ana", { sanction_id: w })).status).toBe(201);
  });
  it("404 for somebody else's sanction or an unknown one; 400 without exactly one target or with bad text", async () => {
    const e = setup();
    const sid = await ban(e);
    expect(await code(await appeal(e, "bob", { sanction_id: sid }))).toBe("not_found");
    expect(await code(await appeal(e, "sue", { sanction_id: "nope" }))).toBe("not_found");
    expect(await code(await appeal(e, "sue", {}))).toBe("invalid_body");
    expect(await code(await appeal(e, "sue", { sanction_id: sid, report_id: "r" }))).toBe("invalid_body");
    expect(await code(await appeal(e, "sue", { sanction_id: sid, text: "  " }))).toBe("invalid_body");
    expect(await code(await appeal(e, "sue", { sanction_id: sid, text: "x".repeat(1001) }))).toBe("invalid_body");
    expect((await appeal(e, "sue", { sanction_id: sid, text: "x".repeat(1000) })).status).toBe(201);
  });
  it("the window is exactly 14 days from the sanction: the last millisecond is in, the next is 410 appeal_window_closed", async () => {
    const e = setup();
    const sid = await ban(e);
    e.env.now = () => T0 + APPEAL_WINDOW_DAYS * DAY;
    const late = e.env.now!() + 1;
    e.env.now = () => late;
    const closed = await appeal(e, "sue", { sanction_id: sid });
    expect(closed.status).toBe(410);
    expect(await code(closed)).toBe("appeal_window_closed");
    e.env.now = () => T0 + APPEAL_WINDOW_DAYS * DAY;
    expect((await appeal(e, "sue", { sanction_id: sid })).status).toBe(201);
  });
  it("one appeal per sanction: a second is 409, even after the decision", async () => {
    const e = setup();
    const sid = await ban(e);
    const a = await body(await appeal(e, "sue", { sanction_id: sid }));
    expect(await code(await appeal(e, "sue", { sanction_id: sid }))).toBe("conflict");
    await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "mod2");
    expect(await code(await appeal(e, "sue", { sanction_id: sid }))).toBe("conflict");
    expect(all(e, "SELECT id FROM appeals")).toHaveLength(1);
  });
  it("is rate limited", async () => {
    const e = setup();
    for (let i = 0; i < 10; i++) {
      const w = (await body(await call(e, "POST", "/admin/users/ana/sanction", { kind: "warn", reason: `x${i}` }, "mod"))).sanction.id;
      expect((await appeal(e, "ana", { sanction_id: w })).status).toBe(201);
    }
    const w = (await body(await call(e, "POST", "/admin/users/ana/sanction", { kind: "warn", reason: "more" }, "mod"))).sanction.id;
    expect(await code(await appeal(e, "ana", { sanction_id: w }))).toBe("rate_limited");
  });
  it("an agent can appeal its own sanction", async () => {
    const e = setup();
    const w = (await body(await call(e, "POST", "/admin/users/bot/sanction", { kind: "warn", reason: "x" }, "mod"))).sanction.id;
    expect((await appeal(e, "bot", { sanction_id: w })).status).toBe(201);
  });
  it("needs a signed-in caller", async () => {
    expect((await appeal(setup(), "", { sanction_id: "x" })).status).toBe(401);
  });
  it("a takedown of your own post is appealable by report id; another person's is 404, an open or dismissed report is 404, a second is 409 whichever report names it", async () => {
    const e = setup();
    const rid = await takedown(e);
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason, status, resolved_at, resolved_by) VALUES ('r2', 'post', 'ap1', 'bob', 'hate', 'actioned', ?, 'mod')").run(new Date(T0).toISOString());
    expect(await code(await appeal(e, "bob", { report_id: rid }))).toBe("not_found");
    expect(await code(await appeal(e, "rep", { report_id: rid }))).toBe("not_found"); // the reporter cannot appeal it
    post(e, "bp1", "bob");
    const open = await body(await call(e, "POST", "/posts/bp1/report", { reason: "spam" }, "rep"));
    expect(await code(await appeal(e, "bob", { report_id: open.id }))).toBe("not_found");
    const ok = await appeal(e, "ana", { report_id: rid });
    expect(ok.status).toBe(201);
    expect(await code(await appeal(e, "ana", { report_id: "r2" }))).toBe("conflict");
  });
  it("a takedown appeal is closed after 14 days from the resolve", async () => {
    const e = setup();
    const rid = await takedown(e);
    e.env.now = () => T0 + APPEAL_WINDOW_DAYS * DAY + 1;
    expect(await code(await appeal(e, "ana", { report_id: rid }))).toBe("appeal_window_closed");
  });
});

describe("notices", () => {
  it("each notice says whether it is appealable, until when, and carries the appeal and the decision note", async () => {
    const e = setup();
    const sid = await ban(e);
    let n = (await body(await call(e, "GET", "/me/notices", undefined, "sue"))).notices[0];
    expect(n).toMatchObject({ id: sid, kind: "ban", appealable: true, appeal_deadline: new Date(T0 + 14 * DAY).toISOString(), appeal_id: null, appeal_status: null });
    const a = await body(await appeal(e, "sue", { sanction_id: sid }));
    n = (await body(await call(e, "GET", "/me/notices", undefined, "sue"))).notices[0];
    expect(n).toMatchObject({ appealable: false, appeal_id: a.id, appeal_status: "open" });
    await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned", note: "Sorry, our mistake" }, "mod2");
    n = (await body(await call(e, "GET", "/me/notices", undefined, "sue"))).notices[0]; // the revoked ban still shows, because it has a decided appeal
    expect(n).toMatchObject({ revoked: true, appeal_status: "overturned", decision_note: "Sorry, our mistake", appealable: false });
  });
  it("a sanction older than the window is listed only while in force, and is no longer appealable", async () => {
    const e = setup();
    await ban(e);
    e.env.now = () => T0 + 15 * DAY;
    const n = (await body(await call(e, "GET", "/me/notices", undefined, "sue"))).notices[0];
    expect(n).toMatchObject({ kind: "ban", appealable: false });
  });
  it("a takedown notice names the reason category and the kind of content, once however many reports settled it, and never the reporter or the moderator", async () => {
    const e = setup();
    const rid = await takedown(e);
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason, status, resolved_at, resolved_by) VALUES ('r2', 'post', 'ap1', 'bob', 'hate', 'actioned', ?, 'mod')").run(new Date(T0).toISOString());
    const b = await body(await call(e, "GET", "/me/notices", undefined, "ana"));
    expect(b.notices).toHaveLength(1);
    expect(b.notices[0]).toMatchObject({ id: rid, kind: "takedown", reason: "spam", target_type: "post", appealable: true });
    const text = JSON.stringify(b);
    for (const secret of ["rep", "bob", "mod", "reporter"]) expect(text, secret).not.toContain(`"${secret}"`);
    expect(text).not.toMatch(/reporter|resolved_by|issued_by|decided_by/);
    expect((await body(await call(e, "GET", "/me/notices", undefined, "rep"))).notices).toEqual([]); // the reporter sees nothing
  });
});

describe("deciding", () => {
  it("only a moderator or the operator decides; an agent never does; a plain user is 403", async () => {
    const e = setup();
    const a = await body(await appeal(e, "sue", { sanction_id: await ban(e) }));
    expect((await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "ana")).status).toBe(403);
    e.db.raw.prepare("INSERT INTO user_roles (user_id, role, granted_by) VALUES ('bot', 'moderator', 'root')").run(); // even a role row cannot make an agent a decider
    expect((await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "bot")).status).toBe(403);
    expect((await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" })).status).toBe(401);
  });
  it("the moderator who issued the sanction cannot decide its appeal; another moderator can", async () => {
    const e = setup();
    const a = await body(await appeal(e, "sue", { sanction_id: await ban(e, "mod") }));
    const self = await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "mod");
    expect(self.status).toBe(403);
    expect(all(e, "SELECT status FROM appeals")[0]!.status).toBe("open");
    expect((await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "mod2")).status).toBe(200);
  });
  it("the moderator who took a post down cannot decide its appeal either", async () => {
    const e = setup();
    const a = await body(await appeal(e, "ana", { report_id: await takedown(e, "mod") }));
    expect((await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned" }, "mod")).status).toBe(403);
    expect((await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned" }, "mod2")).status).toBe(200);
  });
  it("the operator who acted may decide only while no moderator role exists", async () => {
    const solo = setup([]);
    const a = await body(await appeal(solo, "sue", { sanction_id: await ban(solo, "root") }));
    expect((await call(solo, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "root")).status).toBe(200);
    const two = setup(["mod2"]);
    const b = await body(await appeal(two, "sue", { sanction_id: await ban(two, "root") }));
    expect(await code(await call(two, "POST", `/admin/appeals/${b.id}/decide`, { decision: "upheld" }, "root"))).toBe("forbidden");
    expect((await call(two, "POST", `/admin/appeals/${b.id}/decide`, { decision: "upheld" }, "mod2")).status).toBe(200);
    two.db.raw.exec("UPDATE user_roles SET revoked_at = '2027-01-01T00:00:00.000Z'"); // a revoked role does not count
    const c = await body(await appeal(two, "ana", { sanction_id: (await body(await call(two, "POST", "/admin/users/ana/sanction", { kind: "warn", reason: "x" }, "root"))).sanction.id }));
    expect((await call(two, "POST", `/admin/appeals/${c.id}/decide`, { decision: "upheld" }, "root")).status).toBe(200);
  });
  it("a moderator cannot decide their own appeal, and a decided appeal cannot be decided again", async () => {
    const e = setup();
    const w = (await body(await call(e, "POST", "/admin/users/mod2/sanction", { kind: "warn", reason: "x" }, "root"))).sanction.id;
    const a = await body(await appeal(e, "mod2", { sanction_id: w }));
    expect((await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned" }, "mod2")).status).toBe(403);
    expect((await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned" }, "mod")).status).toBe(200);
    expect(await code(await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "mod"))).toBe("conflict");
  });
  it("rejects a bad decision and an unknown appeal", async () => {
    const e = setup();
    expect(await code(await call(e, "POST", "/admin/appeals/x/decide", { decision: "maybe" }, "mod"))).toBe("invalid_body");
    expect(await code(await call(e, "POST", "/admin/appeals/x/decide", { decision: "upheld" }, "mod"))).toBe("not_found");
  });
  it("overturning a ban revokes it, restores the posts it hid (not others), lets the user write again and logs before and after", async () => {
    const e = setup();
    post(e, "sp2", "sue", "removed"); // taken down on its own, must stay removed
    const sid = await ban(e);
    const a = await body(await appeal(e, "sue", { sanction_id: sid }));
    const d = await body(await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned", note: "mistake" }, "mod2"));
    expect(d).toMatchObject({ status: "overturned", sanction_revoked: true, restored_posts: 1 });
    expect(all(e, "SELECT id, status FROM posts ORDER BY id")).toEqual([{ id: "sp1", status: "published" }, { id: "sp2", status: "removed" }]);
    expect(all(e, "SELECT revoked_by FROM sanctions")[0]!.revoked_by).toBe("mod2");
    expect(all(e, "SELECT status, decided_by, decision_note FROM appeals")[0]).toEqual({ status: "overturned", decided_by: "mod2", decision_note: "mistake" });
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "sue")).status).toBe(201);
    const log = all(e, "SELECT * FROM moderation_log WHERE action = 'decide_appeal'");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actor: "mod2", target_type: "appeal", target_id: a.id });
    expect(JSON.parse(log[0]!.note)).toMatchObject({ before: { status: "open", sanction_id: sid }, after: { status: "overturned", sanction_revoked: true, restored_posts: 1 }, note: "mistake" });
  });
  it("overturning a takedown restores the post; the log says so", async () => {
    const e = setup();
    const a = await body(await appeal(e, "ana", { report_id: await takedown(e) }));
    expect(all(e, "SELECT status FROM posts WHERE id = 'ap1'")[0]!.status).toBe("removed");
    const d = await body(await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned" }, "mod2"));
    expect(d).toMatchObject({ status: "overturned", post_restored: true });
    expect(all(e, "SELECT status FROM posts WHERE id = 'ap1'")[0]!.status).toBe("published");
    expect(JSON.parse(all(e, "SELECT note FROM moderation_log WHERE action = 'decide_appeal'")[0]!.note).after).toMatchObject({ post_restored: true });
    expect((await body(await call(e, "GET", "/me/notices", undefined, "ana"))).notices[0]).toMatchObject({ kind: "takedown", appeal_status: "overturned" });
  });
  it("overturning a takedown of a comment or an asset brings it back; a post hidden by a ban is not restored as a takedown", async () => {
    const e = setup();
    post(e, "ap2", "ana");
    e.db.raw.prepare("INSERT INTO comments (id, post_id, author_id, body) VALUES ('c1', 'ap2', 'ana', 'hi')").run();
    const r = await body(await call(e, "POST", "/reports", { target_type: "comment", target_id: "c1", reason: "spam" }, "rep"));
    await call(e, "POST", `/admin/reports/${r.id}/resolve`, { action: "takedown" }, "mod");
    expect(all(e, "SELECT hidden_at FROM comments")[0]!.hidden_at).not.toBeNull();
    const a = await body(await appeal(e, "ana", { report_id: r.id }));
    await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned" }, "mod2");
    expect(all(e, "SELECT hidden_at FROM comments")[0]!.hidden_at).toBeNull();
  });
  it("upholding leaves everything as it was and the user is told through the notice", async () => {
    const e = setup();
    const sid = await ban(e);
    const a = await body(await appeal(e, "sue", { sanction_id: sid }));
    const d = await body(await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld", note: "Stands" }, "mod2"));
    expect(d).toMatchObject({ status: "upheld" });
    expect(all(e, "SELECT revoked_at FROM sanctions")[0]!.revoked_at).toBeNull();
    expect(all(e, "SELECT status FROM posts")[0]!.status).toBe("removed");
    expect((await body(await call(e, "GET", "/me/notices", undefined, "sue"))).notices[0]).toMatchObject({ kind: "ban", revoked: false, appeal_status: "upheld", decision_note: "Stands" });
  });
  it("overturning an appeal on an already revoked sanction just closes it", async () => {
    const e = setup();
    const sid = await ban(e);
    const a = await body(await appeal(e, "sue", { sanction_id: sid }));
    await call(e, "POST", `/admin/sanctions/${sid}/revoke`, {}, "mod2");
    expect(await body(await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "overturned" }, "mod2"))).toMatchObject({ status: "overturned", sanction_revoked: false, restored_posts: 0 });
  });
});

describe("the admin appeals queue", () => {
  it("lists open appeals oldest first with what was appealed, for moderators only", async () => {
    const e = setup();
    const a = await body(await appeal(e, "sue", { sanction_id: await ban(e) }));
    e.env.now = () => T0 + 1000;
    const t = await body(await appeal(e, "ana", { report_id: await takedown(e) }));
    expect((await call(e, "GET", "/admin/appeals", undefined, "ana")).status).toBe(403);
    const q = await body(await call(e, "GET", "/admin/appeals?status=open", undefined, "mod2"));
    expect(q.appeals.map((x: { id: string }) => x.id)).toEqual([a.id, t.id]);
    expect(q.appeals[0]).toMatchObject({ user_handle: "sue", text: "I did nothing wrong", context: { type: "sanction", kind: "ban", reason: "abuse", issued_by: "mod" } });
    expect(q.appeals[1]).toMatchObject({ context: { type: "takedown", target_type: "post", target_id: "ap1", reason: "spam", resolved_by: "mod" } });
    await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "mod2");
    expect((await body(await call(e, "GET", "/admin/appeals", undefined, "mod2"))).appeals).toHaveLength(1);
    expect((await body(await call(e, "GET", "/admin/appeals?status=upheld", undefined, "mod2"))).appeals).toHaveLength(1);
    expect(await code(await call(e, "GET", "/admin/appeals?status=zzz", undefined, "mod2"))).toBe("invalid_body");
  });
});

describe("the audit log", () => {
  const seed = (e: E) => {
    const ins = e.db.raw.prepare("INSERT INTO moderation_log (id, actor, action, target_type, target_id, note, at) VALUES (?, ?, ?, ?, ?, '', ?)");
    for (let i = 0; i < 7; i++) ins.run(`l${i}`, i % 2 ? "mod" : "mod2", i < 4 ? "sanction" : "takedown", i < 4 ? "user" : "post", i < 4 ? "sue" : `p${i}`, `2027-01-01T00:00:0${i === 6 ? 5 : i}.000Z`); // l5 and l6 share a timestamp
  };
  it("filters by actor, target, action; newest first; only moderators and the operator read it", async () => {
    const e = setup();
    seed(e);
    const ids = async (q: string) => ((await body(await call(e, "GET", `/admin/log${q}`, undefined, "mod"))).log as { id: string }[]).map((x) => x.id);
    expect(await ids("")).toEqual(["l6", "l5", "l4", "l3", "l2", "l1", "l0"]);
    expect(await ids("?actor=mod")).toEqual(["l5", "l3", "l1"]);
    expect(await ids("?action=takedown")).toEqual(["l6", "l5", "l4"]);
    expect(await ids("?target_type=user&target_id=sue")).toEqual(["l3", "l2", "l1", "l0"]);
    expect(await ids("?actor=mod2&action=sanction")).toEqual(["l2", "l0"]);
    expect((await call(e, "GET", "/admin/log", undefined, "ana")).status).toBe(403);
    expect((await call(e, "GET", "/admin/log", undefined, "root")).status).toBe(200);
  });
  it("pages with next_before without skipping rows that share a timestamp", async () => {
    const e = setup();
    seed(e);
    const seen: string[] = [];
    let before = "";
    for (let i = 0; i < 5; i++) {
      const b = await body(await call(e, "GET", `/admin/log?limit=2${before}`, undefined, "mod"));
      seen.push(...b.log.map((x: { id: string }) => x.id));
      if (!b.next_before) break;
      before = `&before=${encodeURIComponent(b.next_before)}`;
    }
    expect(seen).toEqual(["l6", "l5", "l4", "l3", "l2", "l1", "l0"]);
    expect(await code(await call(e, "GET", "/admin/log?before=junk", undefined, "mod"))).toBe("invalid_cursor");
  });
  it("records an appeal decision for the log view", async () => {
    const e = setup();
    const a = await body(await appeal(e, "sue", { sanction_id: await ban(e) }));
    await call(e, "POST", `/admin/appeals/${a.id}/decide`, { decision: "upheld" }, "mod2");
    const l = await body(await call(e, "GET", "/admin/log?action=decide_appeal", undefined, "mod"));
    expect(l.log).toHaveLength(1);
    expect(l.log[0]).toMatchObject({ actor: "mod2", target_type: "appeal", target_id: a.id });
  });
});
