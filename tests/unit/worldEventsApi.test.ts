import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { SCENE, WORLD_EVENTS } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

/** Stateful worlds API (TRI-111): permission matrix, caps, sanctions and takedown, concurrency, ETag/304, state. The pure fold is in worldEvents.test.ts. */
const T0 = Date.parse("2027-03-01T08:00:00Z");
const DAY = 86_400_000;
const DOC = { v: 1, title: "Yard", bounds: { w: 40, d: 40, h: 20 }, instances: [{ id: "i0", asset: "a-x", version: 1, pos: [0, 0, 0], rotY: 0, scale: 1, colours: {} }] };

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
const at = (e: E, ms: number) => { e.env.now = () => ms; };
const sql = (e: E, q: string, ...v: (string | number)[]) => e.db.raw.prepare(q).all(...v) as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any

let n = 0;
/** A published world with a compiled scene, written straight into the tables. `stateful` turns contributions on. */
function world(e: E, o: { owner?: string; stateful?: boolean; status?: string; doc?: unknown } = {}): string {
  const id = `w${++n}`;
  e.db.raw.exec(`INSERT INTO posts (id, owner_id, kind, title, license, status) VALUES ('${id}', '${o.owner ?? "ana"}', 'world', 'Yard', 'CC-BY-4.0', '${o.status ?? "published"}')`);
  e.db.raw.prepare("INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES (?, ?, 1, ?, ?)").run(`s-${id}`, id, o.owner ?? "ana", JSON.stringify(o.doc ?? DOC));
  e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('m-${id}', '${id}', 'k', 1)`);
  e.db.raw.exec(`INSERT INTO scene_compiles (scene_id, media_id, status) VALUES ('s-${id}', 'm-${id}', 'ok')`);
  if (o.stateful !== false) e.db.raw.exec(`UPDATE posts SET stateful = 1 WHERE id = '${id}'`);
  return id;
}
const add = (id: string, extra: object = {}) => ({ t: "add", inst: { id, asset: "a-tree", version: 1, pos: [1, 0, 1], ...extra } });
const push = (e: E, w: string, op: unknown, user?: string) => call(e, "POST", `/posts/${w}/world/events`, { op }, user);
/** `user` null = signed out. */
const invite = (e: E, w: string, who: string, user: string | null = "ana") => call(e, "POST", `/posts/${w}/world/contributors/${who}`, undefined, user ?? undefined);
const ids = async (e: E, w: string) => ((await body(await call(e, "GET", `/posts/${w}/world/state`))).scene.instances as { id: string }[]).map((i) => i.id);

describe("turning it on", () => {
  it("only an editor of a published world with a compiled scene; the post shows the flag", async () => {
    const e = setup();
    const w = world(e, { stateful: false });
    for (const [u, s] of [["bob", 403], [undefined, 401]] as const) expect((await call(e, "PUT", `/posts/${w}/world/stateful`, { enabled: true }, u)).status, String(u)).toBe(s);
    expect(await code(await call(e, "PUT", `/posts/${w}/world/stateful`, { enabled: "yes" }, "ana"))).toBe("invalid_body");
    expect(await body(await call(e, "GET", `/posts/${w}`))).toMatchObject({ stateful: false });
    expect(await code(await push(e, w, add("b1"), "ana"))).toBe("world_not_stateful");
    expect(await body(await call(e, "PUT", `/posts/${w}/world/stateful`, { enabled: true }, "ana"))).toEqual({ post_id: w, stateful: true, base_version: 1, head: 0 });
    expect(await body(await call(e, "GET", `/posts/${w}`))).toMatchObject({ stateful: true });
    // An asset post, a draft and a world without a compiled scene are refused.
    e.db.raw.exec("INSERT INTO posts (id, owner_id, kind, title, license, status) VALUES ('asset1', 'ana', 'asset', 'A', 'CC0-1.0', 'published')");
    expect((await call(e, "PUT", "/posts/asset1/world/stateful", { enabled: true }, "ana")).status).toBe(404);
    const draft = world(e, { stateful: false, status: "draft" });
    expect(await code(await call(e, "PUT", `/posts/${draft}/world/stateful`, { enabled: true }, "ana"))).toBe("invalid_body");
    e.db.raw.exec("INSERT INTO posts (id, owner_id, kind, title, license, status) VALUES ('bare', 'ana', 'world', 'B', 'CC0-1.0', 'published')");
    expect(await code(await call(e, "PUT", "/posts/bare/world/stateful", { enabled: true }, "ana"))).toBe("no_base_scene");
  });
  it("turning it off keeps the log and refuses new events", async () => {
    const e = setup();
    const w = world(e);
    expect((await push(e, w, add("b1"), "ana")).status).toBe(201);
    expect(await body(await call(e, "PUT", `/posts/${w}/world/stateful`, { enabled: false }, "ana"))).toMatchObject({ stateful: false, head: 1 });
    expect(await code(await push(e, w, add("b2"), "ana"))).toBe("world_not_stateful");
    expect(sql(e, "SELECT COUNT(*) AS n FROM world_events")[0]!.n).toBe(1);
  });
});

describe("permission matrix", () => {
  it("owner, invited contributor and editor append; everyone else does not", async () => {
    const e = setup();
    const w = world(e);
    expect((await invite(e, w, "bob")).status).toBe(201);
    expect((await push(e, w, add("b1"), "ana")).status).toBe(201);
    expect((await push(e, w, add("b2"), "bob")).status).toBe(201);
    expect((await push(e, w, add("b3"), "cy")).status).toBe(403); // not invited
    expect((await push(e, w, add("b3"))).status).toBe(401);
    expect(await ids(e, w)).toEqual(["i0", "b1", "b2"]);
    expect(sql(e, "SELECT actor_id FROM world_events ORDER BY seq").map((r) => r.actor_id)).toEqual(["ana", "bob"]);
  });
  it("an agent appends only when invited, and its events carry the AI label", async () => {
    const e = setup();
    const w = world(e);
    expect(await code(await push(e, w, add("b1"), "bot"))).toBe("forbidden");
    const inv = await body(await invite(e, w, "bot"));
    expect(inv.user).toMatchObject({ handle: "bot", kind: "agent", ai: true });
    expect((await push(e, w, add("b1"), "bot")).status).toBe(201);
    const list = await body(await call(e, "GET", `/posts/${w}/world/events`));
    expect(list.events[0]).toMatchObject({ seq: 1, ai: true, actor: { handle: "bot", kind: "agent", ai: true } });
    // Removing the invitation takes the right away again; the event stays.
    expect((await call(e, "DELETE", `/posts/${w}/world/contributors/bot`, undefined, "ana")).status).toBe(200);
    expect(await code(await push(e, w, add("b2"), "bot"))).toBe("forbidden");
    expect(sql(e, "SELECT COUNT(*) AS n FROM world_events")[0]!.n).toBe(1);
  });
  it("only editors invite and list; an editor cannot invite a group, a missing account or someone who can already edit", async () => {
    const e = setup();
    const w = world(e);
    for (const [u, s] of [["bob", 403], [null, 401]] as const) {
      expect((await invite(e, w, "cy", u)).status, String(u)).toBe(s);
      expect((await call(e, "GET", `/posts/${w}/world/contributors`, undefined, u ?? undefined)).status, String(u)).toBe(s);
    }
    expect(await code(await invite(e, w, "nobody"))).toBe("not_found");
    expect(await code(await invite(e, w, "ana"))).toBe("conflict");
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind) VALUES ('crew', 'crew', 'Crew', 'group')");
    expect(await code(await invite(e, w, "crew"))).toBe("invalid_body");
    expect((await invite(e, w, "cy")).status).toBe(201);
    expect((await invite(e, w, "cy")).status).toBe(200); // idempotent
    expect(await body(await call(e, "GET", `/posts/${w}/world/contributors`, undefined, "ana"))).toMatchObject({ max: WORLD_EVENTS.maxContributors, contributors: [{ handle: "cy", role: "contributor", invited_by: "ana", ai: false }] });
  });
  it("a contributor can leave, nobody else can remove them except an editor", async () => {
    const e = setup();
    const w = world(e);
    await invite(e, w, "bob");
    await invite(e, w, "cy");
    expect((await call(e, "DELETE", `/posts/${w}/world/contributors/cy`, undefined, "bob")).status).toBe(403);
    expect(await body(await call(e, "DELETE", `/posts/${w}/world/contributors/bob`, undefined, "bob"))).toMatchObject({ removed: true });
    expect(await body(await call(e, "DELETE", `/posts/${w}/world/contributors/bob`, undefined, "ana"))).toMatchObject({ removed: false });
  });
  it("caps the contributors", async () => {
    const e = setup();
    const w = world(e);
    for (let i = 0; i < WORLD_EVENTS.maxContributors; i++) {
      e.db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(`u${i}`, `u${i}`, `u${i}`);
      expect((await invite(e, w, `u${i}`)).status).toBe(201);
    }
    expect(await code(await invite(e, w, "cy"))).toBe("contributor_limit");
  });
});

describe("appending", () => {
  it("checks the op against the current state: 409 for a gone node or a taken id, 422 for invalid and over budget, and appends nothing", async () => {
    const e = setup();
    const w = world(e);
    expect(await code(await push(e, w, { t: "remove", id: "zz" }, "ana"))).toBe("conflict");
    expect(await code(await push(e, w, add("i0"), "ana"))).toBe("conflict");
    expect(await code(await push(e, w, add("b1", { pos: [1, 2] }), "ana"))).toBe("scene_invalid");
    expect(await code(await push(e, w, { t: "nope" }, "ana"))).toBe("scene_invalid");
    expect(await code(await push(e, w, { t: "revert", seq: 1 }, "ana"))).toBe("invalid_body");
    expect(await code(await push(e, w, { t: "set", id: "i0", patch: { behavior: "zzz" } }, "ana"))).toBe("scene_invalid");
    const junk = await handleApi(new Request(`https://t.example/api/v1/posts/${w}/world/events`, { method: "POST", body: "{", headers: { "x-dev-user": "ana", "cf-connecting-ip": "1.1.1.1" } }), e.env);
    expect(await code(junk)).toBe("invalid_body");
    expect(sql(e, "SELECT COUNT(*) AS n FROM world_events")[0]!.n).toBe(0);
    const doc = { ...DOC, instances: Array.from({ length: SCENE.maxInstances }, (_, i) => ({ ...DOC.instances[0], id: `f${i.toString(36)}` })) };
    const full = world(e, { doc });
    const r = await push(e, full, add("extra"), "ana");
    expect(r.status).toBe(422);
    expect((await body(r)).error).toMatchObject({ code: "scene_over_budget", budget: "objects" });
    expect(sql(e, "SELECT COUNT(*) AS n FROM world_events")[0]!.n).toBe(0);
  });
  it("refuses an op over the size cap", async () => {
    const e = setup();
    const w = world(e);
    const r = await push(e, w, { t: "set", id: "i0", patch: { name: "x".repeat(WORLD_EVENTS.maxOpBytes) } }, "ana");
    expect([413, 422]).toContain(r.status);
    expect(sql(e, "SELECT COUNT(*) AS n FROM world_events")[0]!.n).toBe(0);
  });
  it("returns the seq and the hash of the state, and the state endpoint agrees", async () => {
    const e = setup();
    const w = world(e);
    const a = await body(await push(e, w, add("b1"), "ana"));
    const b = await body(await push(e, w, { t: "set", id: "b1", patch: { scale: 2 } }, "ana"));
    expect([a.seq, b.seq, b.head]).toEqual([1, 2, 2]);
    expect(a.hash).not.toBe(b.hash);
    const st = await body(await call(e, "GET", `/posts/${w}/world/state`));
    expect(st).toMatchObject({ base_version: 1, head: 2, hash: b.hash, skipped: [] });
    expect(st.scene.instances[1]).toMatchObject({ id: "b1", scale: 2 });
  });
  it("two appends get distinct seqs, and a lost race is retried once", async () => {
    const e = setup();
    const w = world(e);
    const [x, y] = await Promise.all([push(e, w, add("b1"), "ana"), push(e, w, add("b2"), "ana")]);
    expect([(await body(x)).seq, (await body(y)).seq].sort()).toEqual([1, 2]);
    // Force a collision: the first INSERT of the next append fails as a UNIQUE(post_id, seq) loss would, the retry succeeds.
    const real = e.db.prepare.bind(e.db);
    let failed = 0;
    e.env.DB = { prepare: (q: string) => { const s = real(q); if (q.startsWith("INSERT INTO world_events") && failed === 0) { failed++; return { ...s, bind: () => ({ ...s, run: async () => { throw new Error("UNIQUE constraint failed: world_events.post_id, world_events.seq"); } }) } as typeof s; } return s; } };
    expect((await push(e, w, add("b3"), "ana")).status).toBe(201);
    expect(failed).toBe(1);
    // Two losses in a row: 409 and nothing appended.
    e.env.DB = { prepare: (q: string) => { const s = real(q); return q.startsWith("INSERT INTO world_events") ? ({ ...s, bind: () => ({ ...s, run: async () => { throw new Error("UNIQUE"); } }) } as typeof s) : s; } };
    expect(await code(await push(e, w, add("b4"), "ana"))).toBe("conflict");
    e.env.DB = e.db;
    expect(sql(e, "SELECT seq FROM world_events ORDER BY seq").map((r) => r.seq)).toEqual([1, 2, 3]);
  });
  it("the database refuses a duplicate seq for one post", () => {
    const e = setup();
    const w = world(e);
    const ins = () => e.db.raw.prepare("INSERT INTO world_events (id, post_id, seq, actor_id, op, created_at) VALUES (?, ?, 1, 'ana', '{}', 'x')").run(crypto.randomUUID(), w);
    ins();
    expect(ins).toThrow(/UNIQUE/);
  });
});

describe("caps", () => {
  it("events per account per UTC day, resetting at midnight; other accounts are unaffected", async () => {
    const e = setup();
    const w = world(e);
    await invite(e, w, "bob");
    for (let i = 0; i < WORLD_EVENTS.perContributorPerDay; i++) e.db.raw.prepare("INSERT INTO world_events (id, post_id, seq, actor_id, op, created_at) VALUES (?, ?, ?, 'bob', '{\"t\":\"world\",\"sky\":null}', ?)").run(`e${i}`, w, i + 1, new Date(T0).toISOString());
    const r = await push(e, w, add("b1"), "bob");
    expect(r.status).toBe(429);
    expect((await body(r)).error).toMatchObject({ code: "world_events_daily" });
    expect(r.headers.get("retry-after")).toBeTruthy();
    expect((await push(e, w, add("b1"), "ana")).status).toBe(201);
    at(e, T0 + DAY);
    expect((await push(e, w, add("b2"), "bob")).status).toBe(201);
  });
  it("events per world", async () => {
    const e = setup();
    const w = world(e);
    const ins = e.db.raw.prepare("INSERT INTO world_events (id, post_id, seq, actor_id, op, created_at) VALUES (?, ?, ?, ?, '{\"t\":\"world\",\"sky\":null}', ?)");
    for (let i = 0; i < WORLD_EVENTS.maxEvents; i++) ins.run(`e${i}`, w, i + 1, "bob", new Date(T0 - 2 * DAY).toISOString()); // old enough not to count against today
    const r = await push(e, w, add("b1"), "ana");
    expect(r.status).toBe(409);
    expect((await body(r)).error.code).toBe("world_full");
    expect(await code(await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "ana"))).toBe("world_full");
  });
});

describe("revert", () => {
  it("the actor reverts their own change; an editor reverts anyone's; a non-author contributor cannot; the row stays", async () => {
    const e = setup();
    const w = world(e);
    await invite(e, w, "bob");
    await invite(e, w, "cy");
    await push(e, w, add("b1"), "bob");
    await push(e, w, add("c1"), "cy");
    expect(await code(await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "cy"))).toBe("forbidden");
    expect((await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "dee")).status).toBe(403);
    expect((await call(e, "POST", `/posts/${w}/world/events/1/revert`)).status).toBe(401);
    expect(await body(await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "bob"))).toMatchObject({ seq: 3, reverts: 1, head: 3 });
    expect(await ids(e, w)).toEqual(["i0", "c1"]);
    expect((await call(e, "POST", `/posts/${w}/world/events/2/revert`, undefined, "ana")).status).toBe(201);
    expect(await ids(e, w)).toEqual(["i0"]);
    expect(sql(e, "SELECT COUNT(*) AS n FROM world_events")[0]!.n).toBe(4); // nothing deleted
    const list = await body(await call(e, "GET", `/posts/${w}/world/events`));
    expect(list.events.map((x: { reverted: boolean }) => x.reverted)).toEqual([true, true, false, false]);
    expect(list.events[2]).toMatchObject({ reverts_seq: 1, op: { t: "revert", seq: 1 } });
  });
  it("409 for a revert of a revert and for an already reverted event; 404 for a missing one; 400 for junk", async () => {
    const e = setup();
    const w = world(e);
    await push(e, w, add("b1"), "ana");
    await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "ana");
    const r = await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "ana");
    expect(r.status).toBe(409);
    expect((await body(r)).error).toMatchObject({ reason: "already_reverted" });
    const rr = await call(e, "POST", `/posts/${w}/world/events/2/revert`, undefined, "ana");
    expect(rr.status).toBe(409);
    expect((await body(rr)).error).toMatchObject({ reason: "revert_of_revert" });
    expect((await call(e, "POST", `/posts/${w}/world/events/99/revert`, undefined, "ana")).status).toBe(404);
    expect((await call(e, "POST", `/posts/${w}/world/events/0/revert`, undefined, "ana")).status).toBe(400);
    expect(sql(e, "SELECT COUNT(*) AS n FROM world_events")[0]!.n).toBe(2);
  });
  it("a removed contributor can no longer revert", async () => {
    const e = setup();
    const w = world(e);
    await invite(e, w, "bob");
    await push(e, w, add("b1"), "bob");
    await call(e, "DELETE", `/posts/${w}/world/contributors/bob`, undefined, "ana");
    expect((await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "bob")).status).toBe(403);
  });
});

describe("reading", () => {
  it("is public for a published world, 304 when nothing changed, and a draft is invisible to others", async () => {
    const e = setup();
    const w = world(e);
    await push(e, w, add("b1"), "ana");
    const r = await call(e, "GET", `/posts/${w}/world/events?after=0`);
    expect(r.status).toBe(200);
    const tag = r.headers.get("etag")!;
    expect(tag).toBe('"1"');
    expect(r.headers.get("cache-control")).toBe("private, no-cache");
    const again = await call(e, "GET", `/posts/${w}/world/events?after=1`, undefined, undefined, { "if-none-match": tag });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    await push(e, w, add("b2"), "ana");
    const fresh = await call(e, "GET", `/posts/${w}/world/events?after=1`, undefined, undefined, { "if-none-match": tag });
    expect(fresh.status).toBe(200);
    expect((await body(fresh)).events.map((x: { seq: number }) => x.seq)).toEqual([2]);
    const st = await call(e, "GET", `/posts/${w}/world/state`);
    expect(st.headers.get("etag")).toBe('"1.2"');
    expect((await call(e, "GET", `/posts/${w}/world/state`, undefined, undefined, { "if-none-match": '"1.2"' })).status).toBe(304);
    const draft = world(e, { status: "draft" });
    expect((await call(e, "GET", `/posts/${draft}/world/events`, undefined, "bob")).status).toBe(404);
    expect((await call(e, "GET", `/posts/${draft}/world/events`, undefined, "ana")).status).toBe(200);
    const off = world(e, { stateful: false });
    expect((await call(e, "GET", `/posts/${off}/world/events`)).status).toBe(404);
  });
  it("pages with after and limit and says when more follow", async () => {
    const e = setup();
    const w = world(e);
    for (let i = 0; i < 5; i++) await push(e, w, { t: "set", id: "i0", patch: { rotY: i * 10 } }, "ana");
    const p1 = await body(await call(e, "GET", `/posts/${w}/world/events?limit=2`));
    expect([p1.events.length, p1.next, p1.head]).toEqual([2, 2, 5]);
    const p3 = await body(await call(e, "GET", `/posts/${w}/world/events?after=4&limit=2`));
    expect([p3.events.length, p3.next]).toEqual([1, null]);
    for (const bad of ["after=-1", "after=x", "limit=0", `limit=${WORLD_EVENTS.maxPageSize + 1}`]) expect((await call(e, "GET", `/posts/${w}/world/events?${bad}`)).status, bad).toBe(400);
  });
  it("the state survives a revert and reports skipped ops", async () => {
    const e = setup();
    const w = world(e);
    await push(e, w, add("b1"), "ana");
    await push(e, w, { t: "set", id: "b1", patch: { scale: 3 } }, "ana");
    await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "ana");
    expect(await body(await call(e, "GET", `/posts/${w}/world/state`))).toMatchObject({ head: 3, skipped: [{ seq: 2, reason: "missing_node" }], reverted: [1] });
  });
});

describe("moderation interplay", () => {
  it("a suspended or banned account cannot append or revert but can still read; a takedown is 410 for everyone", async () => {
    const e = setup();
    const w = world(e);
    await invite(e, w, "bob");
    await push(e, w, add("b1"), "bob");
    const sanction = (kind: string, extra: object = {}) => call(e, "POST", "/admin/users/bob/sanction", { kind, reason: "test", ...extra }, undefined, { authorization: "Bearer op-secret" });
    expect((await sanction("suspend", { ends_at: new Date(T0 + DAY).toISOString() })).status).toBe(201);
    expect(await code(await push(e, w, add("b2"), "bob"))).toBe("account_suspended");
    expect(await code(await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "bob"))).toBe("account_suspended");
    expect((await call(e, "GET", `/posts/${w}/world/events`, undefined, "bob")).status).toBe(200);
    at(e, T0 + 2 * DAY); // expired
    expect((await push(e, w, add("b2"), "bob")).status).toBe(201);
    expect((await sanction("ban")).status).toBe(201);
    expect(await code(await push(e, w, add("b3"), "bob"))).toBe("account_banned");
    // Takedown of the world wins over everything, including its owner.
    e.db.raw.exec(`UPDATE posts SET status = 'removed' WHERE id = '${w}'`);
    for (const u of ["ana", "cy", undefined]) {
      expect((await call(e, "GET", `/posts/${w}/world/events`, undefined, u)).status).toBe(410);
      expect((await call(e, "GET", `/posts/${w}/world/state`, undefined, u)).status).toBe(410);
    }
    expect((await push(e, w, add("b9"), "ana")).status).toBe(410);
    expect((await invite(e, w, "cy")).status).toBe(410);
  });
  it("a banned owner's world is taken down with them; an invited contributor is not protected from a ban on the contributor", async () => {
    const e = setup();
    const w = world(e);
    await invite(e, w, "cy");
    expect((await call(e, "POST", "/admin/users/ana/sanction", { kind: "ban", reason: "x" }, undefined, { authorization: "Bearer op-secret" })).status).toBe(201);
    expect((await push(e, w, add("b1"), "cy")).status).toBe(410); // the ban hid the owner's published posts
    expect(await code(await push(e, w, add("b1"), "ana"))).toBe("account_banned");
  });
  it("a group world: moderators edit and invite, a member only on their own post, a paused member cannot append (even as an invited contributor)", async () => {
    const e = setup();
    expect((await call(e, "POST", "/groups", { name: "Crew One", handle: "crew-one" }, "ana")).status).toBe(201);
    for (const [u, role] of [["bob", "moderator"], ["cy", "member"], ["dee", "member"]] as const) expect((await call(e, "PUT", `/groups/crew-one/members/${u}`, { role }, "ana")).status).toBe(201);
    const w = world(e, { owner: "crew-one" });
    e.db.raw.exec(`UPDATE posts SET created_by = 'cy' WHERE id = '${w}'`);
    expect((await invite(e, w, "eve", "bob")).status).toBe(201); // a moderator invites
    expect((await invite(e, w, "eve", "dee")).status).toBe(403); // a member who did not create it cannot
    expect(sql(e, "SELECT action FROM group_log WHERE action = 'world_invite'")).toHaveLength(1);
    expect((await push(e, w, add("b1"), "cy")).status).toBe(201); // creator
    expect((await push(e, w, add("b2"), "dee")).status).toBe(403); // member who did not create it, not invited
    expect((await invite(e, w, "dee", "cy")).status).toBe(201);
    expect((await push(e, w, add("b2"), "dee")).status).toBe(201);
    expect((await call(e, "POST", `/posts/${w}/world/events/1/revert`, undefined, "bob")).status).toBe(201); // a moderator reverts anyone's
    // Posting ban: the contributor is a member of the group, so the pause applies to them.
    expect((await call(e, "PUT", "/groups/crew-one/members/dee/posting-ban", { duration_days: 2, reason: "spam" }, "bob")).status).toBe(200);
    expect(await code(await push(e, w, add("b3"), "dee"))).toBe("group_posting_banned");
    expect((await push(e, w, add("b3"), "cy")).status).toBe(201); // the pause is per member
  });
});
