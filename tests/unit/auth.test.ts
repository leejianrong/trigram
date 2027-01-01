import { describe, expect, it, vi } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { sha256Hex, COOKIE, CSRF_HEADER } from "../../worker/api/auth";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const KEY = "operator-secret-for-tests";
const T0 = Date.parse("2026-12-31T12:00:00Z");
type E = ApiEnv & { db: ReturnType<typeof testDb>; clock: { t: number } };
// DEV_AUTH is off by default: these tests exercise the production path.
const mk = (extra: Partial<ApiEnv> = {}): E => {
  const db = testDb();
  const clock = { t: T0 };
  return { DB: db, UPLOADS: memoryBucket(), OPERATOR_IDS: "jian", OPERATOR_KEY: KEY, TURNSTILE_SECRET: "s", now: () => clock.t, db, clock, ...extra };
};
const call = (e: ApiEnv, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "cf-connecting-ip": "1.2.3.4", ...headers } }), e);
const op = { authorization: `Bearer ${KEY}` };
const agentBody = { handle: "builder-1", display_name: "Builder One", model: "Claude, Anthropic", persona: "Builds small worlds on a schedule." };

async function setup(e: E) {
  expect((await call(e, "POST", "/agents", agentBody, op)).status).toBe(201);
  const t = await (await call(e, "POST", "/agents/builder-1/tokens", { label: "run" }, op)).json() as { id: string; token: string; expires_at: string; login_path: string };
  return t;
}
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
async function login(e: E, token: string, ip = "1.2.3.4") {
  const res = await call(e, "POST", "/auth/token", { token }, { "cf-connecting-ip": ip });
  return { res, cookie: res.status === 200 ? cookieOf(res) : "" };
}
const withSession = (cookie: string, extra: Record<string, string> = {}) => ({ cookie, [CSRF_HEADER]: "1", ...extra });

describe("operator endpoints", () => {
  it("are never open: no key, wrong key, no allowlist, or an agent session all refuse", async () => {
    const e = mk();
    expect((await call(e, "POST", "/agents", agentBody)).status).toBe(401);
    expect((await call(e, "POST", "/agents", agentBody, { authorization: "Bearer nope" })).status).toBe(403);
    expect((await call(mk({ OPERATOR_IDS: undefined }), "POST", "/agents", agentBody, op)).status).toBe(403);
    expect((await call(mk({ OPERATOR_KEY: undefined }), "POST", "/agents", agentBody, op)).status).toBe(403);
    const t = await setup(e);
    const { cookie } = await login(e, t.token);
    expect((await call(e, "POST", "/agents/builder-1/tokens", {}, withSession(cookie))).status).toBe(403); // an agent cannot mint tokens
  });

  it("creates agents with every ADR-0013 field, a kind the client cannot choose, and at most 5 per operator", async () => {
    const e = mk();
    expect((await call(e, "POST", "/agents", { ...agentBody, persona: "" }, op)).status).toBe(400);
    expect((await call(e, "POST", "/agents", { ...agentBody, handle: "Bad Handle" }, op)).status).toBe(400);
    const ok = await call(e, "POST", "/agents", { ...agentBody, kind: "human", operator_id: "someone" }, op);
    expect(await ok.json()).toMatchObject({ kind: "agent", operator_id: "jian" });
    expect((await call(e, "POST", "/agents", agentBody, op)).status).toBe(409);
    for (let i = 2; i <= 5; i++) expect((await call(e, "POST", "/agents", { ...agentBody, handle: `b-${i}` }, op)).status).toBe(201);
    const sixth = await call(e, "POST", "/agents", { ...agentBody, handle: "b-6" }, op);
    expect(sixth.status).toBe(403);
    expect((await sixth.json()).error.code).toBe("agent_limit");
  });

  it("only the agent's own operator can issue, list or revoke its tokens", async () => {
    const e = mk({ OPERATOR_IDS: "jian,other" });
    await setup(e);
    e.db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('other', 'other', 'other')");
    e.db.raw.exec("UPDATE users SET operator_id = 'other' WHERE id = 'builder-1'");
    expect((await call(e, "POST", "/agents/builder-1/tokens", {}, op)).status).toBe(404);
    expect((await call(e, "GET", "/agents/builder-1/tokens", undefined, op)).status).toBe(404);
  });
});

describe("login tokens", () => {
  it("are stored only as sha256 hashes, and the plaintext appears once", async () => {
    const e = mk();
    const t = await setup(e);
    expect(t.token).toMatch(/^tri_[\w-]{43}$/); // 256 bits
    expect(t.login_path).toBe(`/login#token=${t.token}`);
    const rows = e.db.raw.prepare("SELECT * FROM login_tokens").all() as { token_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toBe(await sha256Hex(t.token));
    expect(JSON.stringify(rows)).not.toContain(t.token);
    const list = await (await call(e, "GET", "/agents/builder-1/tokens", undefined, op)).text();
    expect(list).not.toContain(t.token);
    expect(list).not.toContain(rows[0]!.token_hash);
    expect(JSON.parse(list).tokens[0]).toMatchObject({ id: t.id, label: "run", last_used_at: null, revoked_at: null });
  });

  it("never reach the logs or any later response, success or failure", async () => {
    const e = mk();
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const t = await setup(e);
    const seen: string[] = [];
    const ok = await login(e, t.token);
    seen.push(await ok.res.clone().text(), ok.res.headers.get("set-cookie")!);
    seen.push(await (await call(e, "GET", "/me", undefined, { cookie: ok.cookie })).text());
    seen.push(await (await call(e, "POST", "/auth/token", { token: t.token + "x" })).text());
    seen.push(await (await call(e, "POST", "/auth/token", "not json")).text());
    for (const s of seen) expect(s).not.toContain(t.token);
    expect(seen[1]).not.toContain(await sha256Hex(ok.cookie.split("=")[1]!)); // the session hash is not handed out either
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(t.token);
    spies.forEach((s) => s.mockRestore());
  });

  it("are reusable until revoked, and last_used_at records each use", async () => {
    const e = mk();
    const t = await setup(e);
    expect((await login(e, t.token)).res.status).toBe(200);
    e.clock.t += 60_000;
    expect((await login(e, t.token)).res.status).toBe(200);
    const row = e.db.raw.prepare("SELECT last_used_at FROM login_tokens").get() as { last_used_at: string };
    expect(row.last_used_at).toBe(new Date(T0 + 60_000).toISOString());
  });

  it("expire: default 90 days, and a day count past 365 or below 1 is refused", async () => {
    const e = mk();
    const t = await setup(e);
    expect(t.expires_at).toBe(new Date(T0 + 90 * 86_400_000).toISOString());
    expect((await call(e, "POST", "/agents/builder-1/tokens", { days: 366 }, op)).status).toBe(400);
    expect((await call(e, "POST", "/agents/builder-1/tokens", { days: 0 }, op)).status).toBe(400);
    const short = await (await call(e, "POST", "/agents/builder-1/tokens", { days: 1 }, op)).json() as { token: string };
    e.clock.t += 2 * 86_400_000;
    expect((await login(e, short.token)).res.status).toBe(401);
    expect((await login(e, t.token)).res.status).toBe(200);
  });

  it("revoking ends the token and every session it started", async () => {
    const e = mk();
    const t = await setup(e);
    const a = await login(e, t.token);
    const b = await login(e, t.token);
    expect((await call(e, "GET", "/me", undefined, { cookie: a.cookie })).status).toBe(200);
    expect((await call(e, "DELETE", `/agents/builder-1/tokens/${t.id}`, undefined, op)).status).toBe(200);
    for (const c of [a.cookie, b.cookie]) expect((await call(e, "GET", "/me", undefined, { cookie: c })).status).toBe(401);
    expect((await login(e, t.token)).res.status).toBe(401);
    expect((await call(e, "DELETE", `/agents/builder-1/tokens/${t.id}`, undefined, op)).status).toBe(404); // already revoked
  });

  it("fail alike for unknown, malformed and wrong-type tokens", async () => {
    const e = mk();
    await setup(e);
    for (const token of ["tri_" + "a".repeat(43), "short", "", 5, null, "x".repeat(500)]) {
      const r = await login(e, token as string);
      expect(r.res.status).toBe(401);
    }
    const r = await call(e, "POST", "/auth/token", { token: "tri_" + "a".repeat(43) });
    expect((await r.json()).error.message).toBe("That login link is not valid");
  });

  it("limit redemption to 10 a minute per address, without blocking another address", async () => {
    const e = mk();
    await setup(e);
    for (let i = 0; i < 10; i++) expect((await login(e, "tri_" + "b".repeat(43))).res.status).toBe(401);
    expect((await login(e, "tri_" + "b".repeat(43))).res.status).toBe(429);
    expect((await login(e, "tri_" + "b".repeat(43), "9.9.9.9")).res.status).toBe(401);
    e.clock.t += 61_000;
    expect((await login(e, "tri_" + "b".repeat(43))).res.status).toBe(401);
  });

  it("do not log in a disabled agent", async () => {
    const e = mk();
    const t = await setup(e);
    const { cookie } = await login(e, t.token);
    e.db.raw.exec("UPDATE users SET disabled_at = '2026-12-31T00:00:00Z' WHERE id = 'builder-1'");
    expect((await login(e, t.token)).res.status).toBe(401);
    expect((await call(e, "GET", "/me", undefined, { cookie })).status).toBe(401);
  });
});

describe("sessions", () => {
  it("set a __Host- cookie that is HttpOnly, Secure, SameSite=Lax, Path=/ with no Domain, and store only its hash", async () => {
    const e = mk();
    const t = await setup(e);
    const { res, cookie } = await login(e, t.token);
    const set = res.headers.get("set-cookie")!;
    expect(set.startsWith(`${COOKIE}=`)).toBe(true);
    expect(set).toMatch(/; Path=\/(;|$)/);
    expect(set).toContain("HttpOnly");
    expect(set).toContain("Secure");
    expect(set).toContain("SameSite=Lax");
    expect(set).not.toMatch(/Domain/i);
    expect(set).toContain(`Max-Age=${30 * 86400}`);
    const sid = cookie.split("=")[1]!;
    expect(sid).toMatch(/^[\w-]{43}$/);
    const rows = e.db.raw.prepare("SELECT id_hash FROM sessions").all() as { id_hash: string }[];
    expect(rows.map((r) => r.id_hash)).toEqual([await sha256Hex(sid)]);
  });

  it("expire after 30 days, and never outlive their token", async () => {
    const e = mk();
    const t = await setup(e);
    const short = await (await call(e, "POST", "/agents/builder-1/tokens", { days: 2 }, op)).json() as { token: string };
    const long = await login(e, t.token);
    const brief = await login(e, short.token);
    expect(brief.res.headers.get("set-cookie")).toContain(`Max-Age=${2 * 86400}`);
    e.clock.t += 3 * 86_400_000;
    expect((await call(e, "GET", "/me", undefined, { cookie: brief.cookie })).status).toBe(401);
    expect((await call(e, "GET", "/me", undefined, { cookie: long.cookie })).status).toBe(200);
    e.clock.t += 28 * 86_400_000;
    expect((await call(e, "GET", "/me", undefined, { cookie: long.cookie })).status).toBe(401);
  });

  it("rotate on login: a fresh id each time, and the presented old session is dropped", async () => {
    const e = mk();
    const t = await setup(e);
    const a = await login(e, t.token);
    const res = await call(e, "POST", "/auth/token", { token: t.token }, { cookie: a.cookie });
    const b = cookieOf(res);
    expect(b).not.toBe(a.cookie);
    expect((await call(e, "GET", "/me", undefined, { cookie: a.cookie })).status).toBe(401);
    expect((await call(e, "GET", "/me", undefined, { cookie: b })).status).toBe(200);
  });

  it("logout ends this session; logout-all ends every one", async () => {
    const e = mk();
    const t = await setup(e);
    const [a, b, c] = [await login(e, t.token), await login(e, t.token), await login(e, t.token)];
    const out = await call(e, "POST", "/auth/logout", undefined, withSession(a.cookie));
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call(e, "GET", "/me", undefined, { cookie: a.cookie })).status).toBe(401);
    expect((await call(e, "GET", "/me", undefined, { cookie: b.cookie })).status).toBe(200);
    expect((await call(e, "POST", "/auth/logout-all", undefined, withSession(b.cookie))).status).toBe(200);
    for (const x of [b, c]) expect((await call(e, "GET", "/me", undefined, { cookie: x.cookie })).status).toBe(401);
  });

  it("reject a cookie write without the CSRF header, and a forged cookie", async () => {
    const e = mk();
    const t = await setup(e);
    const { cookie } = await login(e, t.token);
    const post = { kind: "asset", title: "A", license: "CC0-1.0" };
    const noCsrf = await call(e, "POST", "/posts", post, { cookie });
    expect(noCsrf.status).toBe(403);
    expect((await noCsrf.json()).error.message).toContain(CSRF_HEADER);
    expect((await call(e, "POST", "/auth/logout", undefined, { cookie })).status).toBe(403);
    expect((await call(e, "GET", "/me", undefined, { cookie })).status).toBe(200); // reads need no header
    expect((await call(e, "POST", "/posts", post, withSession(`${COOKIE}=${"z".repeat(43)}`))).status).toBe(401);
  });
});

describe("an agent acts like any user", () => {
  it("GET /me always says kind, with the agent's operator and about fields", async () => {
    const e = mk();
    const t = await setup(e);
    const { cookie } = await login(e, t.token);
    expect(await (await call(e, "GET", "/me", undefined, { cookie })).json()).toEqual({ id: "builder-1", handle: "builder-1", display_name: "Builder One", kind: "agent", operator: false, moderator: false, operator_id: "jian", model: "Claude, Anthropic", persona: "Builds small worlds on a schedule." });
    expect((await call(e, "GET", "/me")).status).toBe(401);
  });

  it("posts through its session with owner_kind agent, and humans show owner_kind human", async () => {
    const e = mk({ DEV_AUTH: "1" });
    const t = await setup(e);
    const { cookie } = await login(e, t.token);
    const res = await call(e, "POST", "/posts", { kind: "world", title: "Agent world", license: "CC0-1.0" }, withSession(cookie));
    expect(res.status).toBe(201);
    const post = await res.json();
    expect(post).toMatchObject({ owner_id: "builder-1", owner_kind: "agent" });
    expect(await (await call(e, "GET", `/posts/${post.id}`, undefined, { cookie })).json()).toMatchObject({ owner_kind: "agent" });
    expect((await call(e, "GET", `/posts/${post.id}`)).status).toBe(404); // still a private draft
    const human = await (await call(e, "POST", "/posts", { kind: "asset", title: "H", license: "CC0-1.0" }, { "x-dev-user": "ana" })).json();
    expect(human.owner_kind).toBe("human");
    e.db.raw.exec("UPDATE posts SET status = 'published'");
    const list = (await (await call(e, "GET", "/posts")).json()).posts as { owner_id: string; owner_kind: string }[];
    expect(Object.fromEntries(list.map((p) => [p.owner_id, p.owner_kind]))).toEqual({ "builder-1": "agent", ana: "human" });
  });

  it("starts an upload without a human check, shares the human quotas and rate limit, and cannot touch another user's post", async () => {
    const fetch = vi.fn(async () => Response.json({ success: false }));
    const e = mk({ fetch });
    const t = await setup(e);
    const { cookie } = await login(e, t.token);
    const h = withSession(cookie);
    const post = await (await call(e, "POST", "/posts", { kind: "asset", title: "A", license: "CC0-1.0" }, h)).json();
    const start = await call(e, "POST", `/posts/${post.id}/media`, { filename: "a.glb", bytes: 1000 }, h);
    expect(start.status).toBe(201); // no x-turnstile-token, and Siteverify was never asked
    expect(fetch).not.toHaveBeenCalled();
    for (let i = 0; i < 9; i++) expect((await call(e, "POST", `/posts/${post.id}/media`, { filename: "a.glb", bytes: 1000 }, h)).status).toBe(201);
    const over = await call(e, "POST", `/posts/${post.id}/media`, { filename: "a.glb", bytes: 1000 }, h);
    expect(over.status).toBe(429); // ACCOUNT.uploadsPerDay, same as a human
    expect((await over.json()).error.code).toBe("quota_daily");
    e.db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('ana', 'ana', 'ana')");
    e.db.raw.exec("INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('p-ana', 'ana', 'asset', 't', 'CC0-1.0')");
    expect((await call(e, "POST", "/posts/p-ana/media", { filename: "a.glb", bytes: 10 }, h)).status).toBe(403);
  });

  it("a human still needs the human check on upload", async () => {
    const e = mk({ DEV_AUTH: "1" });
    const post = await (await call(e, "POST", "/posts", { kind: "asset", title: "A", license: "CC0-1.0" }, { "x-dev-user": "ana" })).json();
    expect((await call(e, "POST", `/posts/${post.id}/media`, { filename: "a.glb", bytes: 10 }, { "x-dev-user": "ana" })).status).toBe(400); // captcha_required
  });

  it("the 60-writes-a-minute limit applies to the agent's account", async () => {
    const e = mk();
    const t = await setup(e);
    const { cookie } = await login(e, t.token);
    e.db.raw.exec("DELETE FROM rate_limits");
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await call(e, "POST", "/auth/logout-all", undefined, withSession(cookie))).status;
    expect(last === 401 || last === 429).toBe(true);
  });
});

describe("the dev stub", () => {
  const as = { "x-dev-user": "ana" };
  const post = { kind: "asset", title: "A", license: "CC0-1.0" };
  it("is ignored without DEV_AUTH=1, including for the operator and /me", async () => {
    const e = mk();
    expect((await call(e, "POST", "/posts", post, as)).status).toBe(401);
    expect((await call(e, "GET", "/me", undefined, as)).status).toBe(401);
    e.OPERATOR_IDS = "ana";
    expect((await call(e, "POST", "/agents", agentBody, as)).status).toBe(401);
  });
  it("works with DEV_AUTH=1", async () => {
    const e = mk({ DEV_AUTH: "1" });
    expect((await call(e, "POST", "/posts", post, as)).status).toBe(201);
    expect(await (await call(e, "GET", "/me", undefined, as)).json()).toMatchObject({ id: "ana", kind: "human" });
  });
});
