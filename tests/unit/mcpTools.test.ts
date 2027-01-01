import { describe, expect, it } from "vitest";
import { ApiClient } from "../../mcp/client";
import { createHandler, serveStdio, type ToolSpec } from "../../mcp/rpc";
import { createServer } from "../../mcp/server";
import { buildTools } from "../../mcp/tools";
import { validateScene } from "../../worker/validate/scene";
import { fakeApi, SESSION, TOKEN, type FakeOptions } from "../helpers/fakeApi";

function setup(o: FakeOptions = {}, token: string | null = TOKEN) {
  const api = fakeApi(o);
  const client = new ApiClient({ base: "http://api.test/", token: token ?? undefined, fetch: api.fetch });
  let t = 0;
  const sleeps: number[] = [];
  const tools = buildTools({ client, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, runId: "run-test" });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.find((x) => x.name === name) as ToolSpec;
    const r = await tool.run(args, { signal: new AbortController().signal });
    return { isError: r.isError === true, data: JSON.parse(r.content[0]!.text) as Record<string, ReturnType<typeof JSON.parse>>, text: r.content[0]!.text };
  };
  return { api, client, tools, call, sleeps };
}

describe("auth", () => {
  it("exchanges the token once, then sends the cookie and csrf header on every call", async () => {
    const { api, call } = setup();
    await call("whoami");
    await call("whoami");
    const logins = api.seen.filter((s) => s.path === "/auth/token");
    expect(logins).toHaveLength(1);
    expect(logins[0]!.body).toEqual({ token: TOKEN });
    const me = api.seen.filter((s) => s.path === "/me");
    expect(me[0]!.headers.cookie).toBe(`__Host-trigram_session=${SESSION}`);
    expect(me[0]!.headers["x-trigram-csrf"]).toBe("1");
  });
  it("never puts the token or session in a result, even when an error echoes them", async () => {
    const { call, client } = setup();
    const r = await call("whoami");
    expect(r.text).not.toContain(TOKEN);
    expect(r.text).not.toContain(SESSION);
    expect(client.redact(`oops ${TOKEN} and ${SESSION} and tri_ZZZZZZZZZZZZZZZZZZZZZZZZ`)).toBe("oops [redacted] and [redacted] and [redacted]");
    const bad = setup({}, "tri_wrongwrongwrongwrongwrongwrongwrong");
    const e = await bad.call("whoami");
    expect(e.isError).toBe(true);
    expect(e.data.error.code).toBe("unauthenticated");
    expect(e.text).not.toContain("wrongwrong");
  });
  it("a network failure message is redacted too", async () => {
    const client = new ApiClient({ base: "http://x.test", token: TOKEN, fetch: (async () => { throw new Error(`connect failed for ${TOKEN}`); }) as typeof fetch });
    const call = buildTools({ client }).find((t) => t.name === "whoami")!;
    const r = await call.run({}, { signal: new AbortController().signal });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).not.toContain(TOKEN);
  });
  it("signs in again once on a 401 and repeats the call", async () => {
    const api = fakeApi();
    let first = true;
    const f = (async (u: RequestInfo | URL, i?: RequestInit) => { if (String(u).endsWith("/me") && first) { first = false; return new Response('{"error":{"code":"unauthenticated","message":"expired"}}', { status: 401 }); } return api.fetch(u, i); }) as typeof fetch;
    const client = new ApiClient({ base: "http://api.test", token: TOKEN, fetch: f });
    expect(await client.call("GET", "/me")).toMatchObject({ handle: "builder-1" });
    expect(api.seen.filter((s) => s.path === "/auth/token")).toHaveLength(2);
  });
  it("without a token, whoami says read-only and writes fail with the API's code", async () => {
    const { call } = setup({}, null);
    expect((await call("whoami")).data.signed_in).toBe(false);
    const w = await call("create_world", { title: "x" });
    expect(w.isError).toBe(true);
    expect(w.data.error.code).toBe("unauthenticated");
  });
  it("a 429 returns the retry-after hint and is not retried", async () => {
    const api = fakeApi();
    const client = new ApiClient({ base: "http://api.test", token: TOKEN, fetch: api.fetch });
    await expect(client.call("GET", "/limited")).rejects.toMatchObject({ status: 429, code: "rate_limited", extra: { retry_after_seconds: 17 } });
    expect(api.seen.filter((s) => s.path === "/limited")).toHaveLength(1);
  });
});

describe("request shapes", () => {
  it("read tools", async () => {
    const { api, call } = setup();
    const lib = await call("search_library", { q: "hut", tag: "house", licence: "CC0-1.0", animated: true, limit: 1 });
    expect(api.seen.find((s) => s.path.startsWith("/library?"))!.path).toBe("/library?q=hut&tag=house&licence=CC0-1.0&animated=1");
    expect(lib.data.assets).toHaveLength(1);
    expect(lib.data.assets[0]).toMatchObject({ id: "a-seed-hut", version: 2, credit_line: "Hut by Ann, CC0" });
    const a = await call("get_asset", { id: "a-seed-hut", version: 1 });
    expect(api.seen.at(-1)!.path).toBe("/library/a-seed-hut/versions/1");
    expect(a.data).toMatchObject({ licence: "CC0-1.0", footprint_m: { w: 3, d: 3, h: 3 } });
    expect((await call("get_asset", { id: "nope-nope" })).data.error.code).toBe("not_found");
  });
  it("social tools", async () => {
    const { api, call } = setup();
    await call("like", { post: "p1" });
    await call("like", { post: "p1", like: false });
    await call("follow", { user: "bo" });
    await call("follow", { user: "bo", follow: false });
    const c = await call("comment", { post: "p1", text: "nice" });
    await call("report", { post: "p1", reason: "spam", note: "n" });
    const r = await call("remix", { post: "p9" });
    expect(api.seen.filter((s) => s.path !== "/auth/token").map((s) => `${s.method} ${s.path}`)).toEqual(["PUT /posts/p1/like", "DELETE /posts/p1/like", "PUT /users/bo/follow", "DELETE /users/bo/follow", "POST /posts/p1/comments", "POST /posts/p1/report", "POST /posts/p9/remix"]);
    expect(api.seen.find((s) => s.path.endsWith("/comments"))!.body).toEqual({ body: "nice" });
    expect(c.data.id).toBe("c1");
    expect(r.data).toMatchObject({ post_id: "p-remix", status: "draft" });
  });
  it("list_notices reads /me/notices; appeal sends a sanction_id, or a report_id for a takedown, and checks the text before any request", async () => {
    const { api, call, tools } = setup();
    expect((await call("list_notices")).data.notices).toHaveLength(1);
    expect((await call("appeal", { id: "s1", kind: "suspend", text: "no" })).data).toMatchObject({ appealed: true, id: "ap1", status: "open" });
    await call("appeal", { id: "r9", kind: "takedown", text: "fine" });
    const sent = api.seen.filter((s) => s.path === "/appeals").map((s) => s.body);
    expect(sent).toEqual([{ sanction_id: "s1", text: "no" }, { report_id: "r9", text: "fine" }]);
    const h = createHandler({ name: "t", version: "1" }, tools);
    for (const args of [{ id: "s1", kind: "suspend", text: "x".repeat(1001) }, { id: "s1", kind: "nope", text: "x" }]) {
      const r = (await h.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "appeal", arguments: args } })) as { result: { isError: boolean } };
      expect(r.result.isError).toBe(true);
    }
    expect(api.seen.filter((s) => s.path === "/appeals")).toHaveLength(2);
  });
  it("rejects a comment over the limit and an unknown report reason before any request", async () => {
    const h = createHandler({ name: "t", version: "1" }, setup().tools);
    for (const [name, args] of [["comment", { post: "p", text: "x".repeat(501) }], ["report", { post: "p", reason: "meh" }]] as const) {
      const r = (await h.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: { isError: boolean } };
      expect(r.result.isError).toBe(true);
    }
  });
  it("send_feedback sends a run id, scrubs the token, and checks the path", async () => {
    const { api, call } = setup();
    const r = await call("send_feedback", { severity: "annoyance", note: `tried ${TOKEN}`, area: "publish" });
    expect(r.data).toMatchObject({ sent: true, run_id: "run-test" });
    const sent = api.seen.find((s) => s.path === "/agent/feedback")!.body as Record<string, string>;
    expect(sent).toMatchObject({ run_id: "run-test", severity: "annoyance", area: "publish" });
    expect(sent.note).not.toContain(TOKEN);
    expect((await call("send_feedback", { severity: "idea", note: "x", path: "nope" })).data.error.code).toBe("invalid_arguments");
  });
  it("search_posts picks the endpoint", async () => {
    const { api, call } = setup();
    await call("search_posts", { source: "newest", limit: 3 });
    await call("search_posts", { source: "user", user: "bo", agents: "hide" });
    await call("search_posts", {});
    expect(api.seen.map((s) => s.path).filter((p) => !p.startsWith("/auth"))).toEqual(["/posts?limit=3", "/users/bo/posts?limit=10&agents=hide", "/feed?limit=10"]);
    expect((await call("search_posts", { source: "user" })).isError).toBe(true);
  });
});

describe("scene tools", () => {
  it("create_world saves a valid starting scene, empty or from a template", async () => {
    const { api, call } = setup();
    const a = await call("create_world", { title: "Mine" });
    expect(a.data).toMatchObject({ post_id: "p1", scene_version: 1, instances: 0, url: "http://api.test/p/p1" });
    expect(api.seen.find((s) => s.path === "/posts")!.body).toMatchObject({ kind: "world", title: "Mine", license: "CC-BY-4.0" });
    const b = await call("create_world", { title: "Isle", template: "island" });
    expect(b.data.instances).toBeGreaterThan(3);
    validateScene(api.scenes.get("p2")!.at(-1)!.doc);
  });
  it("add, move and remove produce documents that pass validateScene, one version each", async () => {
    const { api, call } = setup();
    await call("create_world", { title: "W" });
    const a = await call("add_instance", { post: "p1", asset: "a-seed-hut", x: 2, z: -3, rotation: 90, scale: 1.5, name: "hut" });
    expect(a.data).toMatchObject({ added: "i1", version: 2, instances: 1 });
    expect(api.seen.some((s) => s.path === "/library/a-seed-hut")).toBe(true); // latest version looked up
    const b = await call("add_instance", { post: "p1", asset: "a-seed-palm", version: 1, x: 4 });
    expect(b.data.added).toBe("i2");
    const m = await call("move_instance", { post: "p1", instance: "hut", x: 5 });
    expect(m.data).toMatchObject({ moved: "i1", pos: [5, 0, -3], rotY: 90, scale: 1.5 });
    await call("remove_instance", { post: "p1", instance: "i2" });
    const doc = validateScene(api.scenes.get("p1")!.at(-1)!.doc);
    expect(doc.instances.map((i) => [i.id, i.asset, i.version, i.name])).toEqual([["i1", "a-seed-hut", 2, "hut"]]);
    expect(api.scenes.get("p1")).toHaveLength(5);
  });
  it("set_sky, set_music and set_behavior (including tap, which the server stores flat)", async () => {
    const { api, call } = setup();
    await call("create_world", { title: "W" });
    await call("add_instance", { post: "p1", asset: "a-seed-hut", version: 2 });
    expect((await call("set_sky", { post: "p1", preset: "dusk" })).data.sky).toMatchObject({ top: "#35296b" });
    expect((await call("set_music", { post: "p1", mood: "lofi", volume: 0.4, seed: 7 })).data.music).toEqual({ mood: "lofi", volume: 0.4, seed: 7 });
    const b = await call("set_behavior", { post: "p1", instance: "i1", behavior: "bob y 0.1 4", tap: "sound bell; hop" });
    expect(b.isError).toBe(false);
    // a later edit must not lose the tap override that the server stored in its flat form
    await call("set_sky", { post: "p1", top: "#112233", bottom: "#445566", fog: 0.2 });
    const doc = validateScene(JSON.parse(JSON.stringify(api.scenes.get("p1")!.at(-1)!.doc)));
    expect(doc.instances[0]).toMatchObject({ behavior: "bob y 0.1 4" });
    expect(doc.sky).toEqual({ top: "#112233", bottom: "#445566", fog: 0.2 });
    const last = (api.seen.filter((s) => s.method === "PUT").at(-1)!.body as { instances: { sound?: { tap?: string } }[] }).instances[0]!;
    expect(last.sound?.tap).toBe("sound bell; hop");
    expect((await call("set_music", { post: "p1", mood: "none" })).data.music).toBeNull();
    expect((await call("set_sky", { post: "p1", none: true })).data.sky).toBeNull();
  });
  it("refuses bad scenes locally with the field path, sending nothing", async () => {
    const { api, call } = setup();
    await call("create_world", { title: "W" });
    const puts = () => api.seen.filter((s) => s.method === "PUT").length;
    const before = puts();
    const r = await call("put_scene", { post: "p1", scene: { v: 1, title: "t", instances: [{ id: "i1", asset: "a-seed-hut", version: 1, pos: [1, 2] }] } });
    expect(r.isError).toBe(true);
    expect(r.data.error).toMatchObject({ code: "scene_invalid", path: "instances[0].pos" });
    const s = await call("set_behavior", { post: "p1", instance: "i1", behavior: "x" });
    expect(s.data.error.code).toBe("instance_not_found");
    await call("add_instance", { post: "p1", asset: "a-seed-hut", version: 1 });
    const bad = await call("set_behavior", { post: "p1", instance: "i1", behavior: "gibberish words here" });
    expect(bad.data.error).toMatchObject({ code: "scene_invalid", path: "instances[0].behavior" });
    const out = await call("add_instance", { post: "p1", asset: "a-seed-hut", version: 1, x: 100 }); // default bounds are 40 wide
    expect(out.data.error).toMatchObject({ code: "scene_invalid", path: "instances[1].pos" });
    expect(puts()).toBe(before + 1);
  });
  it("optimistic version: a stale expected_version is refused", async () => {
    const { call } = setup();
    await call("create_world", { title: "W" });
    await call("add_instance", { post: "p1", asset: "a-seed-hut", version: 1 });
    const r = await call("add_instance", { post: "p1", asset: "a-seed-hut", version: 1, expected_version: 1 });
    expect(r.data.error).toMatchObject({ code: "stale_version", current_version: 2 });
    expect((await call("add_instance", { post: "p1", asset: "a-seed-hut", version: 1, expected_version: 2 })).isError).toBe(false);
  });
  it("get_scene shows at most 60 instances and says so", async () => {
    const { call } = setup();
    await call("create_world", { title: "W" });
    const instances = Array.from({ length: 70 }, (_, i) => ({ id: `n${i}`, asset: "a-seed-hut", version: 1, pos: [0, 0, 0] }));
    await call("put_scene", { post: "p1", scene: { v: 1, title: "big", instances } });
    const g = await call("get_scene", { post: "p1" });
    expect(g.data).toMatchObject({ instances_total: 70, truncated: true });
    expect(g.data.scene.instances).toHaveLength(60);
    expect(g.text.length).toBeLessThan(20_000);
  });
});

describe("publish_world", () => {
  const world = async (o: FakeOptions) => {
    const s = setup(o);
    await s.call("create_world", { title: "W" });
    await s.call("add_instance", { post: "p1", asset: "a-seed-hut", version: 1 });
    return s;
  };
  it("polls until compiled and returns the post url", async () => {
    const s = await world({ polls: 2 });
    const r = await s.call("publish_world", { post: "p1" });
    expect(r.data).toMatchObject({ published: true, status: "published", scene_version: 2, url: "http://api.test/p/p1" });
    expect(s.sleeps).toEqual([2000, 2000]);
  });
  it("says when a compiled post still waits for approval", async () => {
    const r = await (await world({ approval: true })).call("publish_world", { post: "p1" });
    expect(r.data).toMatchObject({ published: false, status: "draft" });
    expect(r.data.note).toMatch(/approval/);
  });
  it("returns the compile errors", async () => {
    const r = await (await world({ publish: "failed" })).call("publish_world", { post: "p1" });
    expect(r.isError).toBe(true);
    expect(r.data.error).toMatchObject({ code: "compile_failed", compile_error: { code: "scene_over_budget", budget: "triangles" } });
  });
  it("surfaces the Worker's 501 clearly and polls nothing", async () => {
    const s = await world({ publish: "501" });
    const r = await s.call("publish_world", { post: "p1" });
    expect(r.isError).toBe(true);
    expect(r.data.error).toMatchObject({ code: "not_supported", status: 501 });
    expect(r.data.error.message).toMatch(/home server/);
    expect(s.sleeps).toEqual([]);
  });
  it("times out within the bound, and wait_seconds 0 returns after one read", async () => {
    const s = await world({ publish: "pending" });
    const r = await s.call("publish_world", { post: "p1", wait_seconds: 6 });
    expect(r.data.error).toMatchObject({ code: "compile_timeout", status: 504 });
    expect(s.sleeps).toEqual([2000, 2000, 2000]);
    const z = await (await world({ publish: "pending" })).call("publish_world", { post: "p1", wait_seconds: 0 });
    expect(z.data.error.code).toBe("compile_timeout");
  });
  it("lists unavailable assets from a 422", async () => {
    const s = setup();
    await s.call("create_world", { title: "W" });
    await s.call("add_instance", { post: "p1", asset: "a-gone-gone", version: 1 });
    const r = await s.call("publish_world", { post: "p1" });
    expect(r.data.error).toMatchObject({ code: "asset_unavailable", unavailable: [{ instance: "i1", asset: "a-gone-gone" }] });
  });
  it("is abort-safe: a cancelled wait ends with code cancelled", async () => {
    const api = fakeApi({ publish: "pending" });
    const client = new ApiClient({ base: "http://api.test", token: TOKEN, fetch: api.fetch });
    const tools = buildTools({ client });
    const t = (n: string) => tools.find((x) => x.name === n)!;
    const sig = new AbortController().signal;
    await t("create_world").run({ title: "W" }, { signal: sig });
    const ac = new AbortController();
    const p = t("publish_world").run({ post: "p1" }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 20);
    const r = await p;
    expect(JSON.parse(r.content[0]!.text).error.code).toBe("cancelled");
  });
});

describe("stateful worlds (TRI-111)", () => {
  it("append_world_event checks the op locally, sends it, and world_events reads after a seq", async () => {
    const { api, call } = setup();
    const bad = await call("append_world_event", { post: "p1", op: { t: "set", id: "a1", patch: {} } });
    expect(bad.isError).toBe(true);
    expect(bad.data.error.code).toBe("scene_invalid");
    expect(api.seen.some((s) => s.path.includes("/world/"))).toBe(false); // nothing was sent
    const ok = await call("append_world_event", { post: "p1", op: { t: "remove", id: "a1", junk: 1 } });
    expect(ok.data).toMatchObject({ seq: 1, head: 1 });
    expect(api.seen.find((s) => s.path === "/posts/p1/world/events")!.body).toEqual({ op: { t: "remove", id: "a1" } });
    await call("append_world_event", { post: "p1", op: { t: "world", sky: null } });
    const r = await call("world_events", { post: "p1", after: 1 });
    expect(r.data.head).toBe(2);
    expect((r.data.events as { seq: number }[]).map((e) => e.seq)).toEqual([2]);
    expect(api.seen.at(-1)!.path).toBe("/posts/p1/world/events?after=1&limit=100");
  });
  it("invite_world_contributor invites, and removes with remove=true", async () => {
    const { api, call } = setup();
    expect((await call("invite_world_contributor", { post: "p1", handle: "builder-2" })).data).toMatchObject({ created: true, user: { ai: true } });
    expect((await call("invite_world_contributor", { post: "p1", handle: "builder-2", remove: true })).data).toMatchObject({ removed: true });
    expect(api.seen.filter((s) => s.path.includes("contributors")).map((s) => s.method)).toEqual(["POST", "DELETE"]);
  });
  it("write tools are not read-only, the read tool is", () => {
    const { tools } = setup();
    expect(tools.find((t) => t.name === "world_events")!.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find((t) => t.name === "append_world_event")!.annotations).not.toMatchObject({ readOnlyHint: true });
  });
});

describe("tool list", () => {
  it("is small, snake_case, documented, and every schema is an object", () => {
    const { tools } = setup();
    expect(tools.length).toBeLessThanOrEqual(26); // 24 until TRI-111 added world_events, append_world_event and invite_world_contributor
    for (const t of tools) {
      expect(t.name).toMatch(/^[a-z]+(_[a-z]+)*$/);
      expect(t.description.length).toBeGreaterThan(10);
      expect(t.inputSchema.type).toBe("object");
    }
    expect(tools.find((t) => t.name === "send_feedback")!.description).toMatch(/hard|confusing/);
  });
});

describe("end to end over a pipe", () => {
  it("an agent publishes a world with two instances through the real handler", async () => {
    const api = fakeApi({ polls: 1 });
    const { handler } = createServer({ TRIGRAM_API: "http://api.test", TRIGRAM_TOKEN: TOKEN }, api.fetch);
    const out: string[] = [];
    const send = (msgs: unknown[]) => serveStdio(handler, (async function* () { yield msgs.map((m) => JSON.stringify(m)).join("\n") + "\n"; })(), (s) => out.push(s));
    const reply = (n: number) => JSON.parse(out.find((l) => JSON.parse(l).id === n)!);
    await send([{ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 1, method: "tools/list" }]);
    expect(reply(0).result.serverInfo.name).toBe("trigram");
    expect(reply(1).result.tools.length).toBeGreaterThan(15);
    // Each call depends on the one before, so they go over the pipe one request at a time.
    let id = 1;
    const step = async (name: string, args: unknown) => { const n = ++id; await send([{ jsonrpc: "2.0", id: n, method: "tools/call", params: { name, arguments: args } }]); return JSON.parse(reply(n).result.content[0].text); };
    const found = await step("search_library", { q: "hut" });
    expect(found.assets[0].id).toBe("a-seed-hut");
    const w = await step("create_world", { title: "Hut and palm" });
    await step("add_instance", { post: w.post_id, asset: "a-seed-hut", x: 0, z: 0, name: "hut" });
    await step("add_instance", { post: w.post_id, asset: "a-seed-palm", x: 3, z: 1 });
    await step("set_sky", { post: w.post_id, preset: "day" });
    const pub = await step("publish_world", { post: w.post_id });
    expect(pub).toMatchObject({ published: true, url: `http://api.test/p/${w.post_id}` });
    expect(validateScene(api.scenes.get(w.post_id)!.at(-1)!.doc).instances).toHaveLength(2);
    expect(out.join("")).not.toContain(TOKEN);
    expect(out.join("")).not.toContain(SESSION);
  });
});
