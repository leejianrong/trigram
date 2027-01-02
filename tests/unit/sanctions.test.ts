import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { issueToken } from "../../worker/api/auth";
import { activeSanction, WRITE_EXEMPT } from "../../worker/api/sanctions";
import { purgeExpiredEvidence } from "../../worker/api/evidence";
import { EVIDENCE_RETAIN_DAYS, RATE } from "../../worker/limits";
import { runJob } from "../../optimizer/job";
import { publishDue } from "../../worker/api/scheduler";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const T0 = Date.parse("2027-03-01T08:00:00Z");
const DAY = 86_400_000;
const setup = () => {
  const db = testDb();
  const store = memoryBucket();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), MEDIA_STORE: store, DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "op-secret", now: () => T0 };
  for (const u of ["root", "ana", "bob", "mod", "mod2", "sue"]) db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(u, u, u);
  db.raw.prepare("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'bot', 'agent', 'ana')").run();
  for (const m of ["mod", "mod2"]) db.raw.prepare("INSERT INTO user_roles (user_id, role, granted_by) VALUES (?, 'moderator', 'root')").run(m);
  return { db, env, store };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(user ? { "x-dev-user": user } : {}), ...headers } }), e.env);
const body = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const code = async (r: Response) => (await body(r)).error.code as string;
const rows = (e: E, sql: string) => e.db.raw.prepare(sql).all() as Record<string, unknown>[];
const suspend = (e: E, user: string, days = 1) => e.db.raw.prepare("INSERT INTO sanctions (id, user_id, kind, reason, starts_at, ends_at, issued_by) VALUES (?, ?, 'suspend', 'r', ?, ?, 'root')").run(`s-${user}`, user, new Date(T0 - 1000).toISOString(), new Date(T0 + days * DAY).toISOString());
/** A published post with delivered files in the public bucket, as the optimizer leaves it. */
const publish = async (e: E, owner = "ana") => {
  const p = await body(await call(e, "POST", "/posts", { kind: "asset", title: "Pyramid", license: "CC0-1.0" }, owner));
  const dir = `media/${p.id}/m1`;
  e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES (?, ?, 'uploads/o', 1, ?, ?, 'glb', 1)").run(`m-${p.id}`, p.id, `${dir}/model.glb`, `${dir}/poster.webp`);
  await e.store.put(`${dir}/model.glb`, "SECRET-BYTES");
  await e.store.put(`${dir}/poster.webp`, "y");
  e.db.raw.exec(`UPDATE posts SET status = 'published', media_id = 'm-${p.id}' WHERE id = '${p.id}'`);
  return p.id as string;
};

/** Every route literal in worker/api/router.ts. A new one fails the test below until it is listed here AND a write route is added to WRITES. */
const KNOWN_ROUTES = [
  "/^\\/admin\\/(?:agents|owners)\\/([\\w-]+)\\/(pause|resume|cap)$/",
  "/^\\/admin\\/appeals\\/([\\w-]+)\\/decide$/",
  "/^\\/admin\\/evidence\\/([\\w-]+)$/",
  "/^\\/admin\\/feedback\\/([\\w-]+)\\/collected$/",
  "/^\\/admin\\/posts\\/([\\w-]+)\\/(approve|reschedule)$/",
  "/^\\/admin\\/posts\\/([\\w-]+)\\/restore$/",
  "/^\\/admin\\/publishing\\/(kill|resume)$/",
  "/^\\/admin\\/reports\\/([\\w-]+)\\/resolve$/",
  "/^\\/admin\\/sanctions\\/([\\w-]+)\\/revoke$/",
  "/^\\/admin\\/users\\/([\\w-]+)(?:\\/(sanction))?$/",
  "/^\\/agents\\/([\\w-]+)\\/tokens(?:\\/([\\w-]+))?$/",
  "/^\\/assets\\/([\\w-]+)\\/doc$/",
  "/^\\/library\\/([\\w-]+)(?:\\/versions\\/(\\d{1,6}))?$/",
  "/^\\/media\\/([\\w-]+)\\/content$/",
  "/^\\/posts\\/([\\w-]+)$/",
  "/^\\/posts\\/([\\w-]+)\\/(lineage|remixes)$/",
  "/^\\/posts\\/([\\w-]+)\\/comments$/",
  "/^\\/groups\\/([\\w-]+)(?:\\/(members|transfer|invites|join|feed|log|reports|posts)(?:\\/([\\w-]+))?(?:\\/(posting-ban|hide))?)?$/",
  "/^\\/posts\\/([\\w-]+)\\/download$/",
  "/^\\/posts\\/([\\w-]+)\\/license$/",
  "/^\\/posts\\/([\\w-]+)\\/like$/",
  "/^\\/posts\\/([\\w-]+)\\/media$/",
  "/^\\/posts\\/([\\w-]+)\\/media\\/import$/",
  "/^\\/posts\\/([\\w-]+)\\/publish-scene$/",
  "/^\\/posts\\/([\\w-]+)\\/remix$/",
  "/^\\/posts\\/([\\w-]+)\\/report$/",
  "/^\\/posts\\/([\\w-]+)\\/repost$/",
  "/^\\/posts\\/([\\w-]+)\\/scene$/",
  "/^\\/posts\\/([\\w-]+)\\/schedule$/",
  "/^\\/users\\/([\\w-]+)$/",
  "/^\\/users\\/([\\w-]+)\\/follow$/",
  "/^\\/users\\/([\\w-]+)\\/groups$/",
  "/^\\/users\\/([\\w-]+)\\/posts$/",
  "/^\\/users\\/([\\w-]+)\\/reposts$/",
  "/admin/appeals",
  "/admin/feedback",
  "/admin/log",
  "/admin/reports",
  "/admin/roles",
  "/admin/schedule",
  "/agent/feedback",
  "/agents",
  "/appeals",
  "/auth/logout",
  "/auth/logout-all",
  "/auth/token",
  "/config",
  "/feed",
  "/groups",
  "/library",
  "/me",
  "/me/appeals",
  "/me/notices",
  "/me/schedule",
  "/posts",
  "/reports", "/search",
  "/^\\/posts\\/([\\w-]+)\\/world\\/(stateful|state|events|contributors)(?:\\/([\\w-]+)(?:\\/(revert))?)?$/",
  "startsWith /admin/",
  "startsWith /library/",
];
/** Every write (non-GET) request the router accepts, with the method it takes. Each must be refused for a suspended account unless it is in WRITE_EXEMPT. */
const WRITES: [string, string][] = [
  ["POST", "/posts"], ["PATCH", "/posts/p1"], ["POST", "/posts/p1/media"], ["POST", "/posts/p1/media/import"], ["PUT", "/media/m1/content"],
  ["PUT", "/posts/p1/like"], ["DELETE", "/posts/p1/like"], ["PUT", "/posts/p1/repost"], ["DELETE", "/posts/p1/repost"], ["PUT", "/users/u1/follow"], ["DELETE", "/users/u1/follow"],
  ["POST", "/posts/p1/comments"], ["PUT", "/posts/p1/schedule"], ["DELETE", "/posts/p1/schedule"], ["PUT", "/posts/p1/scene"], ["POST", "/posts/p1/publish-scene"], ["POST", "/posts/p1/remix"],
  ["PUT", "/posts/p1/world/stateful"], ["POST", "/posts/p1/world/events"], ["POST", "/posts/p1/world/events/1/revert"], ["POST", "/posts/p1/world/contributors/u1"], ["DELETE", "/posts/p1/world/contributors/u1"],
  ["PUT", "/assets/a-p1/doc"], ["POST", "/agent/feedback"], ["POST", "/agents"], ["POST", "/agents/bot/tokens"], ["DELETE", "/agents/bot/tokens/t1"],
  ["POST", "/admin/feedback/f1/collected"], ["POST", "/admin/reports/r1/resolve"], ["POST", "/admin/posts/p1/restore"], ["POST", "/admin/posts/p1/approve"], ["POST", "/admin/posts/p1/reschedule"],
  ["POST", "/admin/agents/bot/pause"], ["PUT", "/admin/agents/bot/cap"], ["POST", "/admin/publishing/kill"], ["POST", "/admin/users/u1/sanction"], ["POST", "/admin/sanctions/s1/revoke"],
  ["POST", "/groups"], ["PATCH", "/groups/g1"], ["DELETE", "/groups/g1"], ["PUT", "/groups/g1/members/u1"], ["DELETE", "/groups/g1/members/u1"], ["POST", "/groups/g1/transfer"],
  ["POST", "/groups/g1/posts/p1/hide"], ["DELETE", "/groups/g1/posts/p1/hide"], ["PUT", "/groups/g1/members/u1/posting-ban"], ["DELETE", "/groups/g1/members/u1/posting-ban"],
  ["POST", "/admin/roles"], ["DELETE", "/admin/roles"], ["POST", "/reports"], ["POST", "/posts/p1/report"], ["POST", "/appeals"], ["POST", "/admin/appeals/a1/decide"], ["POST", "/auth/token"], ["POST", "/auth/logout"], ["POST", "/auth/logout-all"],
];

describe("the write guard covers the router", () => {
  it("the router has no route this test does not know (add it to KNOWN_ROUTES, and to WRITES if it writes)", () => {
    const src = fs.readFileSync("worker/api/router.ts", "utf8");
    const found = new Set<string>();
    for (const m of src.matchAll(/path === "([^"]+)"/g)) found.add(m[1]!);
    for (const m of src.matchAll(/(\/\^\\\/[^\n]*?\$\/)(?=\.exec\(path\))/g)) found.add(m[1]!);
    for (const m of src.matchAll(/path\.startsWith\("([^"]+)"\)/g)) found.add(`startsWith ${m[1]}`);
    expect([...found].sort()).toEqual([...KNOWN_ROUTES].sort());
  });
  it("a suspended account is refused with 403 account_suspended and the end date on every write route, except the exempt ones", async () => {
    const e = setup();
    suspend(e, "sue");
    const exempt = (p: string) => WRITE_EXEMPT.some((r) => r.test(p));
    for (const [method, path] of WRITES) {
      const res = await call(e, method, path, {}, "sue");
      if (exempt(path)) { expect(res.status === 403 && (await code(res)) === "account_suspended", `${method} ${path} must stay open`).toBe(false); continue; }
      expect(res.status, `${method} ${path}`).toBe(403);
      const b = await body(res);
      expect(b.error.code, `${method} ${path}`).toBe("account_suspended");
      expect(b.error.until).toBe(new Date(T0 + DAY).toISOString());
    }
    expect(WRITE_EXEMPT.length).toBe(4);
  });
  it("a suspended agent is refused too", async () => {
    const e = setup();
    suspend(e, "bot");
    expect(await code(await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "bot"))).toBe("account_suspended");
    expect(await code(await call(e, "POST", "/agent/feedback", {}, "bot"))).toBe("account_suspended");
  });
});

describe("enforcement", () => {
  it("a suspended account keeps read access, can still report, and sees its notice", async () => {
    const e = setup();
    const id = await publish(e);
    suspend(e, "sue");
    for (const p of ["/feed", "/posts", `/posts/${id}`, "/me", "/users/ana", "/library", "/me/schedule"]) expect((await call(e, "GET", p, undefined, "sue")).status, p).toBe(200);
    expect((await call(e, "POST", `/posts/${id}/report`, { reason: "spam" }, "sue")).status).toBe(201);
    const n = await body(await call(e, "GET", "/me/notices", undefined, "sue"));
    expect(n.notices).toHaveLength(1);
    expect(n.notices[0]).toMatchObject({ kind: "suspend", reason: "r" });
  });
  it("a suspension lifts by itself when ends_at passes, with no job; a revoked one lifts at once", async () => {
    const e = setup();
    suspend(e, "sue");
    expect(await activeSanction(e.db, "sue", T0)).toMatchObject({ kind: "suspend" });
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "sue")).status).toBe(403);
    e.env.now = () => T0 + DAY + 1;
    expect(await activeSanction(e.db, "sue", T0 + DAY + 1)).toBeNull();
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "sue")).status).toBe(201);
    e.env.now = () => T0;
    suspend(e, "bob");
    e.db.raw.exec("UPDATE sanctions SET revoked_at = '2027-03-01T07:00:00.000Z' WHERE user_id = 'bob'");
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "bob")).status).toBe(201);
  });
  it("a warning records and shows but blocks nothing", async () => {
    const e = setup();
    const r = await call(e, "POST", "/admin/users/sue/sanction", { kind: "warn", reason: "be nice" }, "mod");
    expect(r.status).toBe(201);
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "sue")).status).toBe(201);
    expect((await body(await call(e, "GET", "/me/notices", undefined, "sue"))).notices[0]).toMatchObject({ kind: "warn", reason: "be nice" });
  });
  it("a ban: 403 account_banned on writes, sessions deleted, agent tokens revoked, login refused with a clear message", async () => {
    const e = setup();
    const tok = await issueToken(e.db, "bot", "ana", "t", 30, T0);
    const hum = await issueToken(e.db, "sue", "sue", "t", 30, T0);
    const redeem = (t: string) => call(e, "POST", "/auth/token", { token: t });
    expect((await redeem(tok.token)).status).toBe(200);
    expect((await redeem(hum.token)).status).toBe(200);
    expect(rows(e, "SELECT * FROM sessions")).toHaveLength(2);
    for (const u of ["bot", "sue"]) expect((await call(e, "POST", `/admin/users/${u}/sanction`, { kind: "ban", reason: "abuse" }, undefined, { authorization: "Bearer op-secret" })).status).toBe(201);
    expect(rows(e, "SELECT * FROM sessions")).toHaveLength(0);
    expect(rows(e, "SELECT revoked_at FROM login_tokens").every((r) => r.revoked_at)).toBe(true);
    const w = await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "sue");
    expect([w.status, await code(w)]).toEqual([403, "account_banned"]);
    const again = await issueToken(e.db, "bot", "ana", "t2", 30, T0);
    const res = await redeem(again.token);
    expect(res.status).toBe(403);
    expect((await body(res)).error).toMatchObject({ code: "account_banned", message: expect.stringContaining("banned") });
    expect(res.headers.get("set-cookie")).toBeNull();
  });
  it("while suspended an agent cannot sign in but a person can", async () => {
    const e = setup();
    suspend(e, "bot");
    suspend(e, "sue");
    const a = await call(e, "POST", "/auth/token", { token: (await issueToken(e.db, "bot", "ana", "t", 30, T0)).token });
    expect([a.status, await code(a)]).toEqual([403, "account_suspended"]);
    expect((await call(e, "POST", "/auth/token", { token: (await issueToken(e.db, "sue", "sue", "t", 30, T0)).token })).status).toBe(200);
  });
  it("a banned user's scheduled post is not published by the scheduler", async () => {
    const e = setup();
    const { publishDue } = await import("../../worker/api/scheduler");
    const id = await publish(e, "sue");
    e.db.raw.exec(`UPDATE posts SET status = 'draft', publish_at = '2027-03-01T07:00:00.000Z' WHERE id = '${id}'`);
    await call(e, "POST", "/admin/users/sue/sanction", { kind: "ban", reason: "x" }, "mod");
    expect((await publishDue(e.db, T0)).published).toEqual([]);
  });
  it("database constraints: a suspension needs an end, a ban cannot have one", () => {
    const e = setup();
    const ins = (kind: string, end: string | null) => () => e.db.raw.prepare("INSERT INTO sanctions (id, user_id, kind, reason, ends_at, issued_by) VALUES (?, 'sue', ?, 'r', ?, 'root')").run(`c-${kind}-${end}`, kind, end);
    expect(ins("suspend", null)).toThrow();
    expect(ins("ban", "2027-04-01T00:00:00.000Z")).toThrow();
    expect(ins("suspend", "2027-04-01T00:00:00.000Z")).not.toThrow();
  });
});

describe("who may do what", () => {
  it("agents never moderate: no role for an agent (422), and a role row on an agent account still gets 403", async () => {
    const e = setup();
    const r = await call(e, "POST", "/admin/roles", { user_id: "bot", role: "moderator" }, undefined, { authorization: "Bearer op-secret" });
    expect([r.status, await code(r)]).toEqual([422, "agent_cannot_moderate"]);
    e.db.raw.exec("INSERT INTO user_roles (user_id, role, granted_by) VALUES ('bot', 'moderator', 'root')");
    for (const [m, p] of [["GET", "/admin/users/sue"], ["POST", "/admin/users/sue/sanction"], ["GET", "/admin/reports"], ["POST", "/admin/reports/x/resolve"]] as const) expect((await call(e, m, p, m === "GET" ? undefined : { kind: "warn", reason: "x" }, "bot")).status, p).toBe(403);
    expect(rows(e, "SELECT * FROM sanctions")).toHaveLength(0);
  });
  it("a moderator can sanction and read the queue but not grant roles, read evidence, or use other operator endpoints; everyone else is refused", async () => {
    const e = setup();
    expect((await call(e, "POST", "/admin/users/sue/sanction", { kind: "warn", reason: "x" }, "mod")).status).toBe(201);
    expect((await call(e, "GET", "/admin/reports", undefined, "mod")).status).toBe(200);
    expect((await call(e, "POST", "/admin/roles", { user_id: "sue", role: "moderator" }, "mod")).status).toBe(403);
    expect((await call(e, "DELETE", "/admin/roles?user_id=mod2", undefined, "mod")).status).toBe(403);
    expect((await call(e, "GET", "/admin/evidence/r1", undefined, "mod")).status).toBe(403);
    expect((await call(e, "POST", "/agents", {}, "mod")).status).toBe(403);
    expect((await call(e, "POST", "/admin/users/sue/sanction", { kind: "warn", reason: "x" }, "bob")).status).toBe(403);
    expect((await call(e, "POST", "/admin/users/sue/sanction", { kind: "warn", reason: "x" })).status).toBe(401);
  });
  it("the operator grants and revokes the role; a revoked moderator loses the powers", async () => {
    const e = setup();
    const op = { authorization: "Bearer op-secret" };
    expect((await call(e, "POST", "/admin/roles", { user_id: "bob", role: "moderator" }, undefined, op)).status).toBe(201);
    expect((await call(e, "POST", "/admin/roles", { user_id: "bob", role: "moderator" }, undefined, op)).status).toBe(409);
    expect((await call(e, "POST", "/admin/roles", { user_id: "bob", role: "moderator", scope_type: "group" }, undefined, op)).status).toBe(400);
    expect((await call(e, "GET", "/admin/reports", undefined, "bob")).status).toBe(200);
    expect((await call(e, "DELETE", "/admin/roles?user_id=bob", undefined, undefined, op)).status).toBe(200);
    expect((await call(e, "GET", "/admin/reports", undefined, "bob")).status).toBe(403);
    expect((await call(e, "POST", "/admin/roles", { user_id: "bob", role: "moderator" }, undefined, op)).status).toBe(201); // granting again revives the row
    expect(rows(e, "SELECT * FROM user_roles WHERE user_id = 'bob'")).toHaveLength(1);
    expect(rows(e, "SELECT action FROM moderation_log ORDER BY at, rowid").map((r) => r.action)).toEqual(["grant_role", "revoke_role", "grant_role"]);
  });
  it("nobody sanctions themselves or an operator; a moderator cannot sanction a moderator, an operator can", async () => {
    const e = setup();
    const w = (u: string, as: string) => call(e, "POST", `/admin/users/${u}/sanction`, { kind: "warn", reason: "x" }, as);
    for (const [target, as] of [["mod", "mod"], ["root", "mod"], ["mod2", "mod"], ["root", "root"]] as const) {
      const r = await w(target, as);
      expect([r.status, await code(r)], `${as} -> ${target}`).toEqual([403, "cannot_sanction"]);
    }
    expect((await w("mod2", "root")).status).toBe(201);
    expect((await w("nobody", "mod")).status).toBe(404);
  });
  it("validates the sanction body", async () => {
    const e = setup();
    const w = (b: object) => call(e, "POST", "/admin/users/sue/sanction", b, "mod");
    for (const b of [{}, { kind: "nope", reason: "x" }, { kind: "warn" }, { kind: "warn", reason: "x".repeat(501) }, { kind: "suspend", reason: "x" }, { kind: "suspend", reason: "x", ends_at: "2027-02-01T00:00:00Z" }, { kind: "suspend", reason: "x", ends_at: "2029-01-01T00:00:00Z" }, { kind: "ban", reason: "x", ends_at: "2027-04-01T00:00:00Z" }, { kind: "warn", reason: "x", report_id: "nope" }]) expect((await w(b)).status, JSON.stringify(b)).toBe(400);
    expect((await w({ kind: "suspend", reason: "x", ends_at: new Date(T0 + 7 * DAY).toISOString() })).status).toBe(201);
  });
  it("sanctioning and roles are rate limited like other writes", async () => {
    const e = setup();
    let last = 0;
    for (let i = 0; i < RATE.writesPerMinute + 1; i++) last = (await call(e, "POST", "/admin/users/sue/sanction", {}, "mod")).status;
    expect(last).toBe(429);
  });
  it("GET /admin/users/:id shows profile, sanctions, reports against and roles", async () => {
    const e = setup();
    e.db.raw.exec("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('r1', 'user', 'mod2', 'bob', 'spam')");
    await call(e, "POST", "/admin/users/mod2/sanction", { kind: "warn", reason: "w" }, "root");
    const u = await body(await call(e, "GET", "/admin/users/mod2", undefined, "mod"));
    expect(u.user).toMatchObject({ id: "mod2", kind: "human" });
    expect(u.sanctions).toHaveLength(1);
    expect(u.reports_against).toMatchObject([{ id: "r1", reporter_id: "bob" }]);
    expect(u.roles).toMatchObject([{ role: "moderator" }]);
    expect((await call(e, "GET", "/admin/users/nobody", undefined, "mod")).status).toBe(404);
  });
});

describe("ban hides posts reversibly", () => {
  it("hides only published posts, and revoking restores exactly those; posts taken down for another reason stay down", async () => {
    const e = setup();
    const live1 = await publish(e, "sue");
    const live2 = await publish(e, "sue");
    const removed = await publish(e, "sue");
    const draft = await publish(e, "sue");
    const other = await publish(e, "ana");
    e.db.raw.exec(`UPDATE posts SET status = 'removed' WHERE id = '${removed}'; UPDATE posts SET status = 'draft' WHERE id = '${draft}'`);
    const ban = await body(await call(e, "POST", "/admin/users/sue/sanction", { kind: "ban", reason: "abuse" }, "mod"));
    expect(ban.hidden_posts).toBe(2);
    const st = () => Object.fromEntries(rows(e, "SELECT id, status, hidden_by_sanction_id AS h FROM posts").map((r) => [r.id, r.status === "removed" ? (r.h ? "ban" : "removed") : r.status]));
    expect(st()).toMatchObject({ [live1]: "ban", [live2]: "ban", [removed]: "removed", [draft]: "draft", [other]: "published" });
    expect((await call(e, "GET", `/posts/${live1}`)).status).toBe(410);
    // An operator takes live2 down for cause while the ban stands: revoking the ban must not bring it back.
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('rp', 'post', ?, 'bob', 'spam')").run(live2);
    await call(e, "POST", "/admin/reports/rp/resolve", { action: "takedown" }, "root");
    const rv = await body(await call(e, "POST", `/admin/sanctions/${ban.sanction.id}/revoke`, {}, "mod"));
    expect(rv.restored_posts).toBe(1);
    expect(st()).toMatchObject({ [live1]: "published", [live2]: "removed", [removed]: "removed", [draft]: "draft", [other]: "published" });
    expect((await call(e, "GET", `/posts/${live1}`)).status).toBe(200);
    expect((await call(e, "POST", `/admin/sanctions/${ban.sanction.id}/revoke`, {}, "mod")).status).toBe(409);
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, "sue")).status).toBe(201); // banned no more
  });
  it("a second ban is a conflict; every action is logged with before and after", async () => {
    const e = setup();
    expect((await call(e, "POST", "/admin/users/sue/sanction", { kind: "ban", reason: "a" }, "mod")).status).toBe(201);
    expect((await call(e, "POST", "/admin/users/sue/sanction", { kind: "ban", reason: "b" }, "mod")).status).toBe(409);
    const log = rows(e, "SELECT actor, action, target_type, target_id, note FROM moderation_log");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actor: "mod", action: "sanction", target_type: "user", target_id: "sue" });
    expect(JSON.parse(log[0]!.note as string)).toMatchObject({ before: null, after: { kind: "ban" } });
  });
});

describe("resolving an account report with a sanction", () => {
  it("sanctions, settles the report and leaves the reporter out of the user's notices", async () => {
    const e = setup();
    const r = await body(await call(e, "POST", "/reports", { target_type: "user", target_id: "sue", reason: "hate", note: "they said a thing" }, "bob"));
    const done = await call(e, "POST", `/admin/reports/${r.id}/resolve`, { action: "sanction", kind: "suspend", ends_at: new Date(T0 + 7 * DAY).toISOString(), reason: "Hateful language" }, "mod");
    expect(done.status).toBe(200);
    expect(await body(done)).toMatchObject({ status: "actioned", sanction: { kind: "suspend", report_id: r.id, issued_by: "mod" } });
    expect(rows(e, "SELECT status FROM reports")).toEqual([{ status: "actioned" }]);
    const text = JSON.stringify(await body(await call(e, "GET", "/me/notices", undefined, "sue")));
    expect(text).toContain("Hateful language");
    for (const leak of ["bob", r.id, "report", "they said a thing", "issued_by", "mod"]) expect(text, leak).not.toContain(leak);
    expect(await code(await call(e, "POST", `/admin/reports/${r.id}/resolve`, { action: "sanction", kind: "warn", reason: "x" }, "mod"))).toBe("conflict");
  });
  it("sanction is for account reports only", async () => {
    const e = setup();
    const id = await publish(e);
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('rp', 'post', ?, 'bob', 'spam')").run(id);
    expect((await call(e, "POST", "/admin/reports/rp/resolve", { action: "sanction", kind: "warn", reason: "x" }, "root")).status).toBe(400);
  });
});

describe("evidence (preserve, then hide)", () => {
  const illegal = async (e: E) => {
    const id = await publish(e);
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('ri', 'post', ?, 'bob', 'illegal')").run(id);
    return id;
  };
  it("is snapshotted BEFORE the delivered files are deleted, as metadata with a hash, never bytes", async () => {
    const e = setup();
    const id = await illegal(e);
    const seen: number[] = [];
    const real = e.store.delete.bind(e.store);
    e.env.MEDIA_STORE = { ...e.store, delete: async (k: string) => { seen.push(rows(e, "SELECT * FROM evidence").length); return real(k); } } as typeof e.store;
    expect((await call(e, "POST", "/admin/reports/ri/resolve", { action: "takedown" }, "root")).status).toBe(200);
    expect(seen).toEqual([1, 1]); // two files deleted, the snapshot was already there each time
    const [ev] = rows(e, "SELECT * FROM evidence") as { snapshot: string; sha256: string; retain_until: string; created_at: string; target_id: string }[];
    expect(ev!.target_id).toBe(id);
    expect(ev!.snapshot).toContain("media/" + id);
    expect(ev!.snapshot).toContain('"title":"Pyramid"');
    expect(ev!.snapshot).not.toContain("SECRET-BYTES");
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ev!.snapshot)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(ev!.sha256).toBe(hash);
    expect(Date.parse(ev!.retain_until) - Date.parse(ev!.created_at)).toBe(EVIDENCE_RETAIN_DAYS * DAY);
  });
  it("a report that is not `illegal` writes no evidence", async () => {
    const e = setup();
    const id = await publish(e);
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('rs', 'post', ?, 'bob', 'spam')").run(id);
    await call(e, "POST", "/admin/reports/rs/resolve", { action: "takedown" }, "root");
    expect(rows(e, "SELECT * FROM evidence")).toHaveLength(0);
  });
  it("hide_pending hides the post, keeps the files and the report open; a later takedown keeps the first snapshot", async () => {
    const e = setup();
    const id = await illegal(e);
    const res = await call(e, "POST", "/admin/reports/ri/resolve", { action: "hide_pending", note: "checking" }, "mod");
    expect(await body(res)).toMatchObject({ status: "open", post_status: "removed", hidden_pending: true });
    expect(e.store.keys()).toHaveLength(2);
    expect(rows(e, "SELECT status FROM reports")).toEqual([{ status: "open" }]);
    expect((await call(e, "GET", `/posts/${id}`)).status).toBe(410);
    expect(rows(e, "SELECT * FROM evidence")).toHaveLength(1);
    expect(rows(e, "SELECT action FROM moderation_log").map((r) => r.action)).toEqual(["hide_pending"]);
    await call(e, "POST", "/admin/reports/ri/resolve", { action: "takedown" }, "mod");
    expect(e.store.keys()).toHaveLength(0);
    expect(rows(e, "SELECT * FROM evidence")).toHaveLength(1);
  });
  it("hide_pending is refused for a non-illegal report or a non-post target", async () => {
    const e = setup();
    const id = await publish(e);
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('rs', 'post', ?, 'bob', 'spam')").run(id);
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('ru', 'user', 'sue', 'bob', 'illegal')").run();
    expect((await call(e, "POST", "/admin/reports/rs/resolve", { action: "hide_pending" }, "root")).status).toBe(400);
    expect((await call(e, "POST", "/admin/reports/ru/resolve", { action: "hide_pending" }, "root")).status).toBe(400);
  });
  it("sanctioning an account on an illegal report snapshots the account first", async () => {
    const e = setup();
    e.db.raw.prepare("INSERT INTO reports (id, target_type, target_id, reporter_id, reason) VALUES ('ru', 'user', 'sue', 'bob', 'illegal')").run();
    await call(e, "POST", "/admin/reports/ru/resolve", { action: "sanction", kind: "ban", reason: "x" }, "root");
    expect(rows(e, "SELECT target_type FROM evidence")).toEqual([{ target_type: "user" }]);
  });
  it("the purge deletes only snapshots past retain_until, from the scheduler tick", async () => {
    const e = setup();
    await illegal(e);
    await call(e, "POST", "/admin/reports/ri/resolve", { action: "hide_pending" }, "root");
    expect(await purgeExpiredEvidence(e.db, T0 + (EVIDENCE_RETAIN_DAYS - 1) * DAY)).toBe(0);
    const { startScheduler } = await import("../../server/scheduler");
    const s = startScheduler({ db: e.db, now: () => T0 + (EVIDENCE_RETAIN_DAYS + 1) * DAY, log: () => {}, intervalMs: 3_600_000 });
    await s.runOnce();
    s.stop();
    expect(rows(e, "SELECT * FROM evidence")).toHaveLength(0);
  });
  it("only the operator reads it", async () => {
    const e = setup();
    await illegal(e);
    await call(e, "POST", "/admin/reports/ri/resolve", { action: "hide_pending" }, "root");
    const ok = await body(await call(e, "GET", "/admin/evidence/ri", undefined, "root"));
    expect(ok.evidence).toHaveLength(1);
    expect(ok.evidence[0].snapshot).toMatchObject({ target_type: "post" });
    expect((await call(e, "GET", "/admin/evidence/ri", undefined, "mod")).status).toBe(403);
  });
});

describe("a sanctioned owner's finished upload is held, not published", () => {
  const deps = (e: E, now = T0) => ({ db: e.db, presign: { original: async () => "u", publish: async () => "u" }, optimize: (async () => ({ ok: true, format: "glb", bytes: 1000, triangles: 5, footprint: { w: 1, d: 1, h: 1 }, animated: false, has_sound: false })) as never, now: () => now });
  const upload = async (e: E, owner: string) => {
    const p = await body(await call(e, "POST", "/posts", { kind: "asset", title: "Mug", license: "CC0-1.0" }, owner));
    e.db.raw.prepare("INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at) VALUES (?, ?, 'uploads/o', 'a.glb', 1, ?)").run(`m-${p.id}`, p.id, new Date(T0).toISOString());
    return p.id as string;
  };
  const state = (e: E, id: string) => rows(e, `SELECT p.status, p.held_for_sanction AS held, m.optimized_key AS key FROM posts p JOIN media m ON m.post_id = p.id WHERE p.id = '${id}'`)[0]!;
  const sanction = (e: E, user: string, kind: "suspend" | "ban") => e.db.raw.prepare("INSERT INTO sanctions (id, user_id, kind, reason, starts_at, ends_at, issued_by) VALUES (?, ?, ?, 'r', ?, ?, 'root')").run(`s-${user}-${kind}`, user, kind, new Date(T0 - 1000).toISOString(), kind === "ban" ? null : new Date(T0 + DAY).toISOString());

  it("control: an unsanctioned owner publishes at once", async () => {
    const e = setup();
    const id = await upload(e, "ana");
    expect(await runJob(deps(e), `m-${id}`)).toEqual({ ok: true, bytes: 1000 });
    expect(state(e, id)).toMatchObject({ status: "published", held: 0 });
  });
  for (const kind of ["suspend", "ban"] as const) {
    it(`${kind}: the media is kept and the result says held; the scheduler publishes it only after the sanction is revoked`, async () => {
      const e = setup();
      const id = await upload(e, "ana");
      sanction(e, "ana", kind);
      expect(await runJob(deps(e), `m-${id}`)).toEqual({ ok: true, bytes: 1000, held: "owner_sanctioned" });
      expect(state(e, id)).toMatchObject({ status: "draft", held: 1, key: expect.stringContaining("model.glb") });
      await publishDue(e.db, T0 + 1000);
      expect(state(e, id).status).toBe("draft"); // still sanctioned
      e.db.raw.exec("UPDATE sanctions SET revoked_at = '2027-03-01T08:00:10.000Z'");
      await publishDue(e.db, T0 + 20_000);
      expect(state(e, id)).toMatchObject({ status: "published", held: 0 });
    });
  }
  it("suspend: it goes live by itself when the suspension expires", async () => {
    const e = setup();
    const id = await upload(e, "ana");
    sanction(e, "ana", "suspend");
    await runJob(deps(e), `m-${id}`);
    await publishDue(e.db, T0 + DAY - 1);
    expect(state(e, id).status).toBe("draft");
    await publishDue(e.db, T0 + DAY + 1);
    expect(state(e, id).status).toBe("published");
  });
  it("a draft the owner merely left unscheduled is not swept up by the release", async () => {
    const e = setup();
    const id = await upload(e, "ana");
    await runJob(deps(e), `m-${id}`);
    e.db.raw.exec(`UPDATE posts SET status = 'draft' WHERE id = '${id}'`);
    await publishDue(e.db, T0);
    expect(state(e, id).status).toBe("draft");
  });
});

describe("GET /me flags", () => {
  it("moderator is true only for an active platform role on a human; operator stays as it was", async () => {
    const e = setup();
    e.db.raw.exec("INSERT INTO user_roles (user_id, role, granted_by) VALUES ('bot', 'moderator', 'root')"); // an agent with a stray row
    const me = async (u: string) => body(await call(e, "GET", "/me", undefined, u));
    expect(await me("mod")).toMatchObject({ moderator: true, operator: false });
    expect(await me("ana")).toMatchObject({ moderator: false, operator: false });
    expect(await me("root")).toMatchObject({ moderator: false, operator: true });
    expect(await me("bot")).toMatchObject({ moderator: false });
    e.db.raw.exec("UPDATE user_roles SET revoked_at = '2027-01-01T00:00:00.000Z' WHERE user_id = 'mod'");
    expect(await me("mod")).toMatchObject({ moderator: false });
  });
});
