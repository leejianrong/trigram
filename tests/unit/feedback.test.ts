import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { RATE } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const setup = () => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", OPERATOR_IDS: "root", OPERATOR_KEY: "op-secret" };
  db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('bob', 'bob', 'bob'), ('root', 'root', 'root')");
  db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id, model, persona) VALUES ('bot', 'bot', 'Bot', 'agent', 'root', 'some-model', 'p')");
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(user ? { "x-dev-user": user } : {}), ...headers } }), e.env);
const op = { authorization: "Bearer op-secret" };
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const send = (e: E, body: unknown = { severity: "annoyance", note: "The upload button hid under the keyboard" }, user = "bot") => call(e, "POST", "/agent/feedback", body, user);

describe("POST /agent/feedback", () => {
  it("stores a note from an agent verbatim and returns 201 {id}", async () => {
    const e = setup();
    const r = await send(e, { run_id: " run-1 ", severity: "blocker", area: " upload ", note: " <b>hi</b> & more ", path: "/upload" });
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: string };
    expect(e.db.raw.prepare("SELECT * FROM agent_feedback WHERE id = ?").get(id)).toMatchObject({ user_id: "bot", run_id: "run-1", severity: "blocker", area: "upload", note: "<b>hi</b> & more", url_path: "/upload", collected_at: null, card_id: null });
  });
  it("refuses humans (403) and anonymous callers (401)", async () => {
    const e = setup();
    const h = await send(e, undefined, "bob");
    expect([h.status, await code(h)]).toEqual([403, "forbidden"]);
    expect((await send(e, undefined, "")).status).toBe(401);
    expect(e.db.raw.prepare("SELECT COUNT(*) n FROM agent_feedback").get()).toEqual({ n: 0 });
  });
  it("validates every field", async () => {
    const e = setup();
    const ok = { severity: "idea", note: "n" };
    for (const bad of [{ ...ok, severity: "bad" }, { note: "n" }, { ...ok, note: "  " }, { ...ok, note: "x".repeat(1001) }, { ...ok, run_id: "r".repeat(65) }, { ...ok, area: "a".repeat(41) }, { ...ok, path: "x".repeat(201) }, { ...ok, path: "no-slash" }, { ...ok, area: 3 }]) {
      expect((await send(e, bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect((await send(e, { ...ok, note: "x".repeat(1000), area: "a".repeat(40), run_id: "r".repeat(64), path: `/${"p".repeat(199)}` })).status).toBe(201);
    expect(e.db.raw.prepare("SELECT COUNT(*) n FROM agent_feedback").get()).toEqual({ n: 1 }); // rejected notes store nothing
  });
  it("allows RATE.feedbackPerDay notes a day per account, then 429, and only that account", async () => {
    const e = setup();
    e.db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id, model, persona) VALUES ('bot2', 'bot2', 'B2', 'agent', 'root', 'm', 'p')");
    e.env.now = () => Date.parse("2027-01-01T10:00:00Z");
    for (let i = 0; i < RATE.feedbackPerDay; i++) {
      if (i % 20 === 19) e.env.now = () => Date.parse("2027-01-01T10:05:00Z"); // stay clear of the 60 writes a minute limit
      expect((await send(e)).status, String(i)).toBe(201);
    }
    e.env.now = () => Date.parse("2027-01-01T23:00:00Z");
    const r = await send(e);
    expect([r.status, await code(r)]).toEqual([429, "rate_limited"]);
    expect((await send(e, undefined, "bot2")).status).toBe(201);
    e.env.now = () => Date.parse("2027-01-02T00:01:00Z");
    expect((await send(e)).status).toBe(201); // next UTC day
  });
});

describe("operator feedback endpoints", () => {
  it("are operator-only", async () => {
    const e = setup();
    expect((await call(e, "GET", "/admin/feedback")).status).toBe(401);
    expect((await call(e, "GET", "/admin/feedback", undefined, "bob")).status).toBe(403);
    expect((await call(e, "GET", "/admin/feedback", undefined, "bot")).status).toBe(403);
    expect((await call(e, "POST", "/admin/feedback/x/collected", { card_id: "TRI-1" }, "bob")).status).toBe(403);
    expect((await call(e, "GET", "/admin/feedback", undefined, undefined, { authorization: "Bearer wrong" })).status).toBe(403);
    expect((await call(e, "GET", "/admin/feedback", undefined, undefined, op)).status).toBe(200);
  });
  it("lists uncollected notes with agent handle and model, and marks them collected", async () => {
    const e = setup();
    let t = Date.parse("2027-01-01T10:00:00Z");
    e.env.now = () => (t += 1000);
    const a = ((await (await send(e, { severity: "idea", note: "one", run_id: "r1" })).json()) as { id: string }).id;
    await send(e, { severity: "blocker", note: "two" });
    const list = async (q = "") => ((await (await call(e, "GET", `/admin/feedback${q}`, undefined, undefined, op)).json()) as { feedback: Record<string, unknown>[] }).feedback;
    expect(await list()).toHaveLength(2);
    expect((await list("?collected=false&limit=1"))[0]).toMatchObject({ id: a, agent_handle: "bot", agent_model: "some-model", run_id: "r1", severity: "idea", note: "one" });
    expect((await call(e, "GET", "/admin/feedback?collected=maybe", undefined, undefined, op)).status).toBe(400);
    expect((await call(e, "POST", `/admin/feedback/${a}/collected`, {}, undefined, op)).status).toBe(400);
    const done = await call(e, "POST", `/admin/feedback/${a}/collected`, { card_id: "TRI-99" }, undefined, op);
    expect(await done.json()).toEqual({ id: a, card_id: "TRI-99" });
    expect(await list()).toHaveLength(1);
    expect(await list("?collected=true")).toMatchObject([{ id: a, card_id: "TRI-99" }]);
    expect((await call(e, "POST", `/admin/feedback/${a}/collected`, { card_id: "TRI-100" }, undefined, op)).status).toBe(409);
    expect((await call(e, "POST", "/admin/feedback/nope/collected", { card_id: "TRI-1" }, undefined, op)).status).toBe(404);
  });
});
