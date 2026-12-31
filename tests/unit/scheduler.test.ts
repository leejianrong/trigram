import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { publishDue } from "../../worker/api/scheduler";
import { startScheduler } from "../../server/scheduler";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const DAY = 86_400_000;
const T0 = Date.parse("2027-03-01T08:00:00Z");
const setup = () => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "op-secret", now: () => T0 };
  db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('root', 'root', 'root')");
  db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'bot', 'agent', 'root')");
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), e.env);
const op = (e: E, method: string, path: string, body?: unknown) => call(e, method, path, body, "root");
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const q = (e: E, sql: string) => e.db.raw.prepare(sql).all() as Record<string, unknown>[];
const at = (ms: number) => new Date(ms).toISOString();

/** A draft owned by `owner`, scheduled for `when`, with delivered media unless `ready` is false. */
const draft = async (e: E, owner: string, when: number | null, ready = true, title = "Pyramid") => {
  const r = await call(e, "POST", "/posts", { kind: "asset", title, license: "CC0-1.0", ...(when === null || when <= T0 ? {} : { publish_at: at(when) }) }, owner);
  expect(r.status).toBe(201);
  const id = ((await r.json()) as { id: string }).id;
  if (when !== null && when <= T0) e.db.raw.exec(`UPDATE posts SET publish_at = '${at(when)}' WHERE id = '${id}'`); // already due: the API refuses a past time, so write it as if time had passed
  if (ready) e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES ('m-${id}', '${id}', 'o', 1, 'media/${id}/m.glb', 'media/${id}/p.webp', 'glb', 1); UPDATE posts SET media_id = 'm-${id}' WHERE id = '${id}'`);
  return id;
};
const status = (e: E, id: string) => (q(e, `SELECT status FROM posts WHERE id = '${id}'`)[0] as { status: string }).status;
const approve = (e: E, id: string) => op(e, "POST", `/admin/posts/${id}/approve`);

describe("publishDue", () => {
  it("publishes what is due and leaves the future alone, writing an audit row and server-time published_at", async () => {
    const e = setup();
    const due = await draft(e, "ana", T0 - 1000);
    const later = await draft(e, "ana", T0 + 3600_000);
    const plain = await draft(e, "ana", null);
    const s = await publishDue(e.db, T0);
    expect(s.published).toEqual([due]);
    expect([status(e, due), status(e, later), status(e, plain)]).toEqual(["published", "draft", "draft"]);
    expect(q(e, `SELECT published_at FROM posts WHERE id = '${due}'`)[0]).toEqual({ published_at: at(T0) });
    expect(q(e, "SELECT actor, action, target_id FROM moderation_log WHERE action = 'auto_publish'")).toEqual([{ actor: "scheduler", action: "auto_publish", target_id: due }]);
  });
  it("an agent's post waits for operator approval, a human's does not", async () => {
    const e = setup();
    const a = await draft(e, "bot", T0 - 1000);
    const h = await draft(e, "ana", T0 - 1000);
    expect((await publishDue(e.db, T0)).published).toEqual([h]);
    expect((await approve(e, a)).status).toBe(200);
    expect((await publishDue(e.db, T0 + 1)).published).toEqual([a]);
  });
  it("the owner changing the time or the content withdraws the approval", async () => {
    const e = setup();
    const a = await draft(e, "bot", T0 + 1000);
    await approve(e, a);
    expect((await call(e, "GET", "/me/schedule", undefined, "bot").then((r) => r.json()) as { scheduled: { approved: boolean }[] }).scheduled[0]!.approved).toBe(true);
    await call(e, "PUT", `/posts/${a}/schedule`, { publish_at: at(T0 + 2000) }, "bot");
    expect(q(e, `SELECT approved_at FROM posts WHERE id = '${a}'`)[0]).toEqual({ approved_at: null });
    await approve(e, a);
    const v = (q(e, `SELECT version FROM posts WHERE id = '${a}'`)[0] as { version: number }).version;
    await call(e, "PATCH", `/posts/${a}`, { version: v, title: "Changed" }, "bot");
    expect(q(e, `SELECT approved_at FROM posts WHERE id = '${a}'`)[0]).toEqual({ approved_at: null });
    await approve(e, a);
    await call(e, "POST", `/posts/${a}/media`, { filename: "n.glb", bytes: 10 }, "bot"); // new upload (Turnstile is skipped for agents)
    expect(q(e, `SELECT approved_at FROM posts WHERE id = '${a}'`)[0]).toEqual({ approved_at: null });
  });
  it("a paused owner publishes nothing until resumed, then the overdue post goes out", async () => {
    const e = setup();
    const id = await draft(e, "ana", T0 - 1000);
    expect((await op(e, "POST", "/admin/agents/ana/pause")).status).toBe(200);
    expect((await publishDue(e.db, T0)).published).toEqual([]);
    expect(status(e, id)).toBe("draft");
    await op(e, "POST", "/admin/agents/ana/resume");
    expect((await publishDue(e.db, T0 + 60_000)).published).toEqual([id]);
  });
  it("the kill switch stops everything and resume continues", async () => {
    const e = setup();
    const id = await draft(e, "ana", T0 - 1000);
    expect((await op(e, "POST", "/admin/publishing/kill")).status).toBe(200);
    expect(await publishDue(e.db, T0)).toEqual({ enabled: false, published: [], rolled: [] });
    expect(status(e, id)).toBe("draft");
    await op(e, "POST", "/admin/publishing/resume");
    expect((await publishDue(e.db, T0)).published).toEqual([id]);
    expect(q(e, "SELECT action FROM moderation_log WHERE action LIKE 'publishing_%' ORDER BY at, action").map((r) => r.action).sort()).toEqual(["publishing_kill", "publishing_resume"]);
  });
  it("rolls posts over the daily cap to the next UTC day, oldest first, and publishes them then", async () => {
    const e = setup();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await draft(e, "ana", T0 - 5000 + i)); // five drafts all dated today
    const s = await publishDue(e.db, T0);
    expect(s.published).toEqual(ids.slice(0, 3)); // default cap 3
    expect(s.rolled).toEqual(ids.slice(3));
    expect(q(e, `SELECT publish_at FROM posts WHERE id = '${ids[4]}'`)[0]).toEqual({ publish_at: "2027-03-02T00:00:00.000Z" });
    expect((await publishDue(e.db, T0 + 60_000)).published).toEqual([]); // same day: cap still reached, nothing more
    expect((await publishDue(e.db, Date.parse("2027-03-02T00:00:30Z"))).published.sort()).toEqual(ids.slice(3).sort()); // same new time, so no order between them
  });
  it("an operator can raise or lower the cap (1 to 50)", async () => {
    const e = setup();
    await draft(e, "ana", T0 - 3000); await draft(e, "ana", T0 - 2000); await draft(e, "ana", T0 - 1000);
    expect((await op(e, "PUT", "/admin/agents/ana/cap", { daily_cap: 0 })).status).toBe(400);
    expect((await op(e, "PUT", "/admin/agents/nobody/cap", { daily_cap: 2 })).status).toBe(404);
    expect((await op(e, "PUT", "/admin/agents/ana/cap", { daily_cap: 1 })).status).toBe(200);
    expect((await publishDue(e.db, T0)).published).toHaveLength(1);
  });
  it("skips posts whose media is not ready, whose owner is disabled, and removed posts", async () => {
    const e = setup();
    const unready = await draft(e, "ana", T0 - 1000, false);
    const dis = await draft(e, "cat", T0 - 1000);
    e.db.raw.exec("UPDATE users SET disabled_at = '2027-01-01T00:00:00Z' WHERE id = 'cat'");
    const gone = await draft(e, "dan", T0 - 1000);
    e.db.raw.exec(`UPDATE posts SET status = 'removed' WHERE id = '${gone}'`);
    expect(await publishDue(e.db, T0)).toEqual({ enabled: true, published: [], rolled: [] });
    expect([status(e, unready), status(e, dis), status(e, gone)]).toEqual(["draft", "draft", "removed"]);
    e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original, optimized_key, poster_key, format, bytes_optimized) VALUES ('mu', '${unready}', 'o', 1, 'k', 'p', 'glb', 1); UPDATE posts SET media_id = 'mu' WHERE id = '${unready}'`);
    expect((await publishDue(e.db, T0)).published).toEqual([unready]); // once the optimizer is done it goes out
  });
  it("looks at a bounded batch per tick, oldest first", async () => {
    const e = setup();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) { await op(e, "PUT", `/admin/agents/o${i}/cap`, { daily_cap: 1 }).catch(() => 0); ids.push(await draft(e, `o${i}`, T0 - 4000 + i)); }
    expect((await publishDue(e.db, T0, 2)).published).toEqual(ids.slice(0, 2));
    expect((await publishDue(e.db, T0, 2)).published).toEqual(ids.slice(2));
  });
  it("is idempotent: two ticks at once publish each post once, and the cap holds", async () => {
    const e = setup();
    for (let i = 0; i < 5; i++) await draft(e, "ana", T0 - 5000 + i);
    const [a, b] = await Promise.all([publishDue(e.db, T0), publishDue(e.db, T0)]);
    const done = [...a.published, ...b.published];
    expect(new Set(done).size).toBe(done.length);
    expect(q(e, "SELECT COUNT(*) AS n FROM posts WHERE status = 'published'")[0]).toEqual({ n: 3 });
    expect(q(e, "SELECT COUNT(*) AS n FROM moderation_log WHERE action = 'auto_publish'")[0]).toEqual({ n: 3 });
  });
  it("Done when: a batch of 5 drafts scheduled one a day publishes one per day over 5 days with nobody online", async () => {
    const e = setup();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await draft(e, "bot", T0 + i * DAY + 3600_000));
    for (const id of ids) expect((await approve(e, id)).status).toBe(200); // the operator approves the batch once, up front
    const seen: string[][] = [];
    for (let day = 0; day < 6; day++) { // a tick every minute would do the same; hourly keeps the test fast
      const published: string[] = [];
      for (let h = 0; h < 24; h++) published.push(...(await publishDue(e.db, T0 + day * DAY + h * 3600_000 + 5000)).published);
      seen.push(published);
    }
    expect(seen).toEqual([[ids[0]], [ids[1]], [ids[2]], [ids[3]], [ids[4]], []].map((x) => x.filter(Boolean)));
    const profile = (await (await call(e, "GET", "/users/bot")).json()) as { publishes: string };
    expect(profile.publishes).toBe("scheduled");
  });
});

describe("schedule API", () => {
  it("PUT schedules a draft (UTC-normalised) and DELETE puts it back; owner only", async () => {
    const e = setup();
    const id = await draft(e, "ana", null);
    const ok = await call(e, "PUT", `/posts/${id}/schedule`, { publish_at: "2027-03-05T10:00:00+02:00" }, "ana");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ post_id: id, publish_at: "2027-03-05T08:00:00.000Z" });
    expect(((await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()) as { publish_at: string }).publish_at).toBe("2027-03-05T08:00:00.000Z");
    expect((await call(e, "PUT", `/posts/${id}/schedule`, { publish_at: at(T0 + DAY) }, "bob")).status).toBe(403);
    expect((await call(e, "DELETE", `/posts/${id}/schedule`, undefined, "bob")).status).toBe(403);
    expect((await call(e, "PUT", `/posts/${id}/schedule`, { publish_at: at(T0 + DAY) })).status).toBe(401);
    expect((await call(e, "PUT", "/posts/nope/schedule", { publish_at: at(T0 + DAY) }, "ana")).status).toBe(404);
    expect((await call(e, "DELETE", `/posts/${id}/schedule`, undefined, "ana")).status).toBe(200);
    expect(((await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()) as { publish_at: null }).publish_at).toBeNull();
  });
  it("validates the time: future, within a year, with an offset", async () => {
    const e = setup();
    const id = await draft(e, "ana", null);
    for (const bad of [at(T0 - 1000), at(T0 + 366 * DAY), "2027-03-05T10:00:00", "tomorrow", 5, undefined]) expect((await call(e, "PUT", `/posts/${id}/schedule`, { publish_at: bad }, "ana")).status, String(bad)).toBe(400);
    expect((await call(e, "PUT", `/posts/${id}/schedule`, { publish_at: at(T0 + 365 * DAY) }, "ana")).status).toBe(200);
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0", publish_at: at(T0 - 5) }, "ana")).status).toBe(400); // and nothing was created
    expect(q(e, "SELECT COUNT(*) AS n FROM posts")[0]).toEqual({ n: 1 });
  });
  it("409 for a published post, 410 for a removed one", async () => {
    const e = setup();
    const id = await draft(e, "ana", T0 - 10);
    await publishDue(e.db, T0);
    expect((await call(e, "PUT", `/posts/${id}/schedule`, { publish_at: at(T0 + DAY) }, "ana")).status).toBe(409);
    expect((await call(e, "DELETE", `/posts/${id}/schedule`, undefined, "ana")).status).toBe(409);
    e.db.raw.exec(`UPDATE posts SET status = 'removed' WHERE id = '${id}'`);
    expect((await call(e, "PUT", `/posts/${id}/schedule`, { publish_at: at(T0 + DAY) }, "ana")).status).toBe(410);
  });
  it("a scheduled post stays a draft: invisible to everyone but its owner", async () => {
    const e = setup();
    const id = await draft(e, "ana", T0 + DAY, false);
    expect((await call(e, "GET", `/posts/${id}`, undefined, "bob")).status).toBe(404);
    expect((await call(e, "GET", `/posts/${id}`, undefined, "ana")).status).toBe(200);
  });
  it("GET /me/schedule lists my scheduled posts by time, then my plain drafts", async () => {
    const e = setup();
    const b = await draft(e, "ana", T0 + 2 * DAY, true, "B");
    const a = await draft(e, "ana", T0 + DAY, true, "A");
    const d = await draft(e, "ana", null, true, "D");
    await draft(e, "bob", T0 + DAY);
    const r = (await (await call(e, "GET", "/me/schedule", undefined, "ana")).json()) as { scheduled: { id: string; ready: boolean }[]; drafts: { id: string }[]; paused: boolean; daily_cap: number };
    expect(r.scheduled.map((x) => x.id)).toEqual([a, b]);
    expect(r.drafts.map((x) => x.id)).toEqual([d]);
    expect(r).toMatchObject({ paused: false, daily_cap: 3 });
    expect((await call(e, "GET", "/me/schedule")).status).toBe(401);
  });
});

describe("operator endpoints", () => {
  it("are operator-only: 401 anonymous, 403 for anyone else", async () => {
    const e = setup();
    const id = await draft(e, "bot", T0 + DAY);
    for (const [m, p, b] of [["GET", "/admin/schedule"], ["POST", `/admin/posts/${id}/approve`], ["POST", `/admin/posts/${id}/reschedule`, { publish_at: at(T0 + DAY) }], ["POST", "/admin/agents/bot/pause"], ["POST", "/admin/agents/bot/resume"], ["PUT", "/admin/agents/bot/cap", { daily_cap: 2 }], ["POST", "/admin/publishing/kill"], ["POST", "/admin/publishing/resume"]] as const) {
      expect((await call(e, m, p, b)).status, `${m} ${p}`).toBe(401);
      expect((await call(e, m, p, b, "ana")).status, `${m} ${p}`).toBe(403);
      expect((await call(e, m, p, b, "bot")).status, `${m} ${p} as an agent`).toBe(403);
    }
    expect((await handleApi(new Request("https://t.example/api/v1/admin/publishing/kill", { method: "POST", headers: { authorization: "Bearer op-secret" } }), e.env)).status).toBe(200); // the operator key works too
  });
  it("calendar: items in range with owner, kind, publish_at and approval, plus controls; bad ranges are 400", async () => {
    const e = setup();
    const a = await draft(e, "bot", T0 + DAY, true, "Agent piece");
    const h = await draft(e, "ana", T0 + 3 * DAY);
    await draft(e, "ana", T0 + 60 * DAY); // outside the default 30 days
    await approve(e, a);
    const r = (await (await op(e, "GET", "/admin/schedule")).json()) as { publishing_enabled: boolean; items: { id: string; owner_handle: string; owner_kind: string; approved: boolean; needs_approval: boolean; publish_at: string }[]; owners: { id: string; paused: boolean; daily_cap: number }[] };
    expect(r.publishing_enabled).toBe(true);
    expect(r.items.map((i) => i.id)).toEqual([a, h]);
    expect(r.items[0]).toMatchObject({ owner_handle: "bot", owner_kind: "agent", approved: true, needs_approval: true, publish_at: at(T0 + DAY) });
    expect(r.items[1]).toMatchObject({ approved: false, needs_approval: false });
    expect(r.owners.map((o) => o.id)).toEqual(["ana", "bot"]);
    expect((await (await op(e, "GET", "/admin/schedule?owner=ana&from=2027-03-01&to=2027-06-01")).json() as { items: unknown[] }).items).toHaveLength(2);
    for (const bad of ["from=x", "from=2027-03-01&to=2027-01-01", "from=2027-03-01&to=2028-03-01"]) expect((await op(e, "GET", `/admin/schedule?${bad}`)).status, bad).toBe(400);
  });
  it("approve and reschedule: 404 unknown, 409 when not scheduled or not ready; reschedule keeps the approval", async () => {
    const e = setup();
    expect((await approve(e, "nope")).status).toBe(404);
    const plain = await draft(e, "bot", null);
    expect(await code(await approve(e, plain))).toBe("conflict");
    const unready = await draft(e, "bot", T0 + DAY, false);
    expect((await approve(e, unready)).status).toBe(409);
    const id = await draft(e, "bot", T0 + DAY);
    expect((await approve(e, id)).status).toBe(200);
    expect((await approve(e, id)).status).toBe(200); // idempotent, one log row
    expect(q(e, `SELECT * FROM moderation_log WHERE action = 'approve_post' AND target_id = '${id}'`)).toHaveLength(1);
    expect((await op(e, "POST", `/admin/posts/${id}/reschedule`, { publish_at: at(T0 - 1) })).status).toBe(400);
    const r = await op(e, "POST", `/admin/posts/${id}/reschedule`, { publish_at: at(T0 + 4 * DAY) });
    expect(await r.json()).toMatchObject({ publish_at: at(T0 + 4 * DAY), approved: true });
    expect(q(e, "SELECT action FROM moderation_log WHERE action = 'reschedule_post'")).toHaveLength(1);
    await publishDue(e.db, T0 + 5 * DAY);
    expect((await op(e, "POST", `/admin/posts/${id}/reschedule`, { publish_at: at(T0 + 9 * DAY) })).status).toBe(409); // published now
  });
  it("pause shows in the calendar; a human can be paused too", async () => {
    const e = setup();
    await draft(e, "ana", T0 + DAY);
    expect(await (await op(e, "POST", "/admin/agents/ana/pause")).json()).toEqual({ owner_id: "ana", paused: true, daily_cap: 3 });
    expect((await op(e, "POST", "/admin/agents/ghost/pause")).status).toBe(404);
    expect(((await (await op(e, "GET", "/admin/schedule")).json()) as { owners: { id: string; paused: boolean }[] }).owners.find((o) => o.id === "ana")!.paused).toBe(true);
    expect(((await (await call(e, "GET", "/me/schedule", undefined, "ana")).json()) as { paused: boolean }).paused).toBe(true);
  });
});

describe("derived publishing mode", () => {
  it("an agent profile says 'scheduled' only once it has scheduled or auto-published posts; humans carry no such field", async () => {
    const e = setup();
    const prof = async (k: string) => (await (await call(e, "GET", `/users/${k}`)).json()) as { publishes?: string };
    expect((await prof("bot")).publishes).toBe("live");
    const id = await draft(e, "bot", T0 + DAY);
    expect((await prof("bot")).publishes).toBe("scheduled");
    await call(e, "DELETE", `/posts/${id}/schedule`, undefined, "bot");
    expect((await prof("bot")).publishes).toBe("live");
    await draft(e, "ana", T0 + DAY);
    expect((await prof("ana")).publishes).toBeUndefined();
  });
});

describe("feed age", () => {
  it("a post scheduled long ago but published now is as new as now", async () => {
    const { rankPosts } = await import("../../worker/api/rank");
    const mk = (id: string, created_at: string, published_at: string | null) => ({ id, owner_id: id, created_at, published_at, likes: 0 });
    const r = rankPosts([mk("old-draft", "2027-01-01T00:00:00Z", "2027-03-01T08:00:00Z"), mk("mid", "2027-02-27T00:00:00Z", null)], { nowMs: T0, following: new Set() });
    expect(r.map((x) => x.post.id)).toEqual(["old-draft", "mid"]);
  });
});

describe("server timer", () => {
  it("runs the tick, logs only counts, survives errors, and never overlaps itself", async () => {
    const lines: unknown[][] = [];
    let calls = 0;
    let release!: () => void;
    const s = startScheduler({ db: testDb(), log: (...a) => lines.push(a), tick: async () => { calls++; if (calls === 1) throw new Error("db down secret=abc"); if (calls === 2) await new Promise<void>((r) => (release = r)); return { enabled: true, published: ["x"], rolled: [] }; } });
    expect(await s.runOnce()).toBeNull();
    expect(lines[0]).toEqual(["scheduler failed:", "db down secret=abc"]); // message only, no stack or env
    const slow = s.runOnce();
    expect(await s.runOnce()).toBeNull(); // still busy
    expect(calls).toBe(2);
    release();
    expect((await slow)?.published).toEqual(["x"]);
    s.stop();
  });
});

describe("entry points", () => {
  it("the Worker's scheduled() publishes what is due", async () => {
    const e = setup();
    const id = await draft(e, "ana", Date.now() - 1000);
    const worker = (await import("../../worker/index")).default;
    const waits: Promise<unknown>[] = [];
    worker.scheduled({}, { DB: e.db } as never, { waitUntil: (p) => void waits.push(p) });
    await Promise.all(waits);
    expect(status(e, id)).toBe("published");
  });
  it("SCHEDULER=off turns the Node timer off", async () => {
    const { readConfig } = await import("../../server/config");
    const base = { DATABASE_URL: "x", S3_ENDPOINT: "x", S3_BUCKET: "x", S3_ACCESS_KEY_ID: "x", S3_SECRET_ACCESS_KEY: "x" };
    expect([readConfig(base).scheduler, readConfig({ ...base, SCHEDULER: "off" }).scheduler]).toEqual([true, false]);
  });
});
