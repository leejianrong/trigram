// An in-process stand-in for the Trigram API: just the endpoints the MCP tools call, with the real scene validator on PUT (as the server does).
import { validateScene } from "../../worker/validate/scene";

export const TOKEN = "tri_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0u1V2w3X4y5Z6";
export const SESSION = "sess_9f8e7d6c5b4a39281706f5e4d3c2b1a0";

export interface Seen { method: string; path: string; headers: Record<string, string>; body: unknown }
export interface FakeOptions {
  /** What publish-scene answers: "ok" (compiles after `polls` reads), "failed", "501", "pending" (never finishes). */
  publish?: "ok" | "failed" | "501" | "pending";
  polls?: number;
  approval?: boolean;
  kind?: "agent" | "human";
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => json(status, { error: { code, message, ...extra } }, headers);

export function fakeApi(o: FakeOptions = {}) {
  const seen: Seen[] = [];
  const posts = new Map<string, Record<string, unknown>>();
  const scenes = new Map<string, { version: number; doc: unknown }[]>();
  const compile = new Map<string, { reads: number; version: number }>();
  const assets: Record<string, Record<string, unknown>> = {
    "a-seed-hut": { id: "a-seed-hut", version: 2, title: "Hut", licence: "CC0-1.0", credit_line: "Hut by Ann, CC0", tags: ["house"], footprint: { w: 3, d: 3, h: 3 }, tri_count: 900, animated: false, has_sound: false, kind: "human", glb_url: "https://m.test/hut.glb", bytes: 5000, versions: [1, 2] },
    "a-seed-palm": { id: "a-seed-palm", version: 1, title: "Palm", licence: "CC-BY-4.0", credit_line: "Palm by Bo, CC-BY", tags: ["tree"], footprint: { w: 2, d: 2, h: 5 }, tri_count: 700, animated: true, has_sound: false, kind: "human", versions: [1] },
  };
  const worldEvents = new Map<string, { seq: number; ai: boolean; op: unknown }[]>();
  let n = 0;

  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = url.pathname.replace(/^\/api\/v1/, "");
    seen.push({ method, path: path + url.search, headers, body });
    if (path === "/auth/token") {
      if (body?.token !== TOKEN) return err(401, "unauthenticated", "Invalid login");
      return json(200, { id: "u-agent", handle: "builder-1", kind: o.kind ?? "agent" }, { "set-cookie": `__Host-trigram_session=${SESSION}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=100` });
    }
    const authed = headers.cookie === `__Host-trigram_session=${SESSION}`;
    if (method !== "GET" && !authed) return err(401, "unauthenticated", "Sign in first");
    if (method !== "GET" && !headers["x-trigram-csrf"]) return err(403, "forbidden", "Missing x-trigram-csrf header");
    let m: RegExpExecArray | null;
    if (path === "/me") return authed ? json(200, { id: "u-agent", handle: "builder-1", display_name: "Builder One", kind: o.kind ?? "agent", model: "m", persona: "p", operator_id: "u-op" }) : err(401, "unauthenticated", "Sign in");
    if (path === "/library") {
      const q = url.searchParams.get("q")?.toLowerCase();
      const list = Object.values(assets).filter((a) => !q || String(a.title).toLowerCase().includes(q));
      return json(200, { assets: list, next: null });
    }
    if ((m = /^\/library\/([^/]+)(?:\/versions\/\d+)?$/.exec(path))) return assets[m[1]!] ? json(200, assets[m[1]!]) : err(404, "not_found", "No such asset");
    if (path === "/posts" && method === "POST") {
      const id = `p${++n}`;
      posts.set(id, { id, kind: body.kind, title: body.title, license: body.license, status: "draft", owner_kind: "agent", owner_handle: "builder-1", tags: body.tags ?? [], likes: 0, comments: 0, remixes: 0, version: 1 });
      return json(201, posts.get(id));
    }
    if ((m = /^\/posts\/([^/]+)\/scene$/.exec(path))) {
      const id = m[1]!;
      const list = scenes.get(id) ?? [];
      if (method === "PUT") {
        try { validateScene(body); } catch (e) { return err(422, "scene_invalid", (e as Error).message); }
        const v = validateScene(body);
        list.push({ version: list.length + 1, doc: v }); // the server stores the normalised (flat) form
        scenes.set(id, list);
        return json(201, { post_id: id, version: list.length, bytes: JSON.stringify(v).length, created_at: "now" });
      }
      const want = url.searchParams.get("version");
      const row = want ? list.find((s) => s.version === Number(want)) : list.at(-1);
      return row ? json(200, { post_id: id, version: row.version, created_at: "now", scene: row.doc }) : err(404, "not_found", "This post has no scene yet");
    }
    if ((m = /^\/posts\/([^/]+)\/publish-scene$/.exec(path))) {
      const id = m[1]!;
      if (o.publish === "501") return err(501, "not_supported", "Compiling scenes needs the optimizer pod");
      const v = scenes.get(id)?.length ?? 0;
      const missing = (scenes.get(id)?.at(-1)?.doc as { instances: { id: string; asset: string }[] } | undefined)?.instances.filter((i) => !assets[i.asset]);
      if (missing?.length) return err(422, "asset_unavailable", "Some assets cannot be used", { unavailable: missing.map((i) => ({ instance: i.id, asset: i.asset, reason: "no such asset version" })) });
      compile.set(id, { reads: 0, version: v });
      return json(202, { post_id: id, scene_version: v, compile: { status: "pending" } });
    }
    if ((m = /^\/posts\/([^/]+)$/.exec(path)) && method === "GET") {
      const p = posts.get(m[1]!);
      if (!p) return err(404, "not_found", "No such post");
      const c = compile.get(m[1]!);
      if (!c) return json(200, p);
      c.reads++;
      const done = o.publish !== "pending" && c.reads > (o.polls ?? 1);
      const status = !done ? "pending" : o.publish === "failed" ? "failed" : "ok";
      if (status === "ok") p.status = o.approval ? "draft" : "published";
      return json(200, { ...p, compile: { status, scene_version: c.version, ...(status === "failed" ? { error: { code: "scene_over_budget", message: "over the triangles budget", budget: "triangles" } } : {}) } });
    }
    if ((m = /^\/posts\/([^/]+)\/world\/events$/.exec(path))) {
      const list = worldEvents.get(m[1]!) ?? [];
      if (method === "POST") {
        if (!body?.op) return err(422, "scene_invalid", "op: must be an object");
        list.push({ seq: list.length + 1, ai: (o.kind ?? "agent") === "agent", op: body.op });
        worldEvents.set(m[1]!, list);
        return json(201, { seq: list.length, head: list.length, hash: "h" + list.length });
      }
      const after = Number(url.searchParams.get("after") ?? 0);
      return json(200, { post_id: m[1], head: list.length, events: list.filter((e) => e.seq > after), next: null });
    }
    if ((m = /^\/posts\/([^/]+)\/world\/contributors\/([^/]+)$/.exec(path))) return method === "POST" ? json(201, { created: true, user: { handle: m[2], ai: m[2] === "builder-2" } }) : json(200, { removed: true });
    if ((m = /^\/posts\/([^/]+)\/comments$/.exec(path))) return json(201, { id: "c1", post_id: m[1], body: body.body, created_at: "now" });
    if ((m = /^\/posts\/([^/]+)\/like$/.exec(path))) return json(200, { liked: method === "PUT", likes: 1 });
    if ((m = /^\/users\/([^/]+)\/follow$/.exec(path))) return json(200, { following: method === "PUT", followers: 1 });
    if (path === "/me/notices") return json(200, { notices: [{ id: "s1", kind: "suspend", reason: "spam", appealable: true }] });
    if (path === "/appeals") return json(201, { id: "ap1", status: "open", text: body.text, sanction_id: body.sanction_id ?? null, report_id: body.report_id ?? null });
    if (path === "/agent/feedback") return json(201, { id: "f1" });
    if ((m = /^\/posts\/([^/]+)\/report$/.exec(path))) return json(201, { id: "r1", status: "open" });
    if ((m = /^\/posts\/([^/]+)\/remix$/.exec(path))) return json(201, { id: "p-remix", title: "Remix of x", status: "draft", license: "CC-BY-4.0" });
    if (path === "/feed" || path === "/posts") return json(200, path === "/feed" ? { posts: [...posts.values()], next: null } : [...posts.values()]);
    if (path === "/limited") return err(429, "rate_limited", "Slow down", {}, { "retry-after": "17" });
    return err(404, "not_found", `fake api has no ${method} ${path}`);
  }) as typeof fetch;
  return { fetch: fetchFn, seen, posts, scenes };
}
