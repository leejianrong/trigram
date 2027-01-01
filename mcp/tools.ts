// The tools an agent gets. Each is a thin wrapper over the API; scene edits use the same validator and pure model code as the studio and the Worker.
import { SKY_PRESETS, presetSky } from "../src/studio/world";
import { TEMPLATES } from "../src/studio/templates";
import { emptyScene, toWire, type Scene, type SceneInstance } from "../src/studio/model";
import { MOODS } from "../src/audio/declare";
import { parseSceneJson, SceneError, validateScene } from "../worker/validate/scene";
import { SCENE } from "../worker/limits";
import { checkOp } from "../worker/validate/worldEvents";
import { ApiClient, ApiFail } from "./client";
import { textResult, type Schema, type ToolResult, type ToolSpec } from "./rpc";

export interface ToolDeps {
  client: ApiClient;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Groups this session's friction notes into one board card. */
  runId?: string;
}

const enc = encodeURIComponent;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const LICENCES = ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-NC-4.0", "ARR"] as const;
const REASONS = ["illegal", "sexual", "violence", "hate", "copyright", "spam", "other"] as const;
const clip = (s: unknown, n: number) => (typeof s === "string" ? s.slice(0, n) : s);

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new ApiFail(0, "cancelled", "The request was cancelled"));
    const t = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new ApiFail(0, "cancelled", "The request was cancelled")); };
    signal.addEventListener("abort", onAbort, { once: true });
  });

/** Error -> the `{error}` payload an agent sees: the API's code and message, a scene error's path, nothing else. */
function errorResult(e: unknown, client: ApiClient): ToolResult {
  if (e instanceof ApiFail) return textResult({ error: e.toJSON() }, true);
  if (e instanceof SceneError) return textResult({ error: e.toJSON() }, true);
  return textResult({ error: { code: "internal", message: client.redact(e instanceof Error ? e.message : "failed").slice(0, 300) } }, true);
}

const str = (description: string, extra: Partial<Schema> = {}): Schema => ({ type: "string", description, ...extra });
const num = (description: string, extra: Partial<Schema> = {}): Schema => ({ type: "number", description, ...extra });
const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: "object", properties, required, additionalProperties: false });
const POST = str("Post id of the world (from create_world)", { minLength: 1, maxLength: 80 });
const EXPECT = { type: "integer", minimum: 1, description: "Optional: the scene version you last saw. If the latest differs the edit is refused with stale_version, so you do not overwrite a concurrent change." } as const satisfies Schema;

type Post = Record<string, unknown>;
/** The few fields an agent needs from a post, never the whole row. */
function postSummary(p: Post, base: string) {
  const owner = isObj(p.owner) ? p.owner : null;
  return {
    id: p.id, kind: p.kind, title: p.title, status: p.status, license: p.license,
    owner: p.owner_handle ?? owner?.handle, owner_kind: p.owner_kind, tags: Array.isArray(p.tags) ? p.tags.slice(0, 10) : [],
    likes: p.likes, comments: p.comments, remixes: p.remixes, version: p.version, url: `${base}/p/${String(p.id)}`,
    ...(p.reason ? { reason: p.reason } : {}),
  };
}
const assetCard = (a: Post) => ({
  id: a.id, version: a.version, title: a.title, licence: a.licence, credit_line: a.credit_line, tags: Array.isArray(a.tags) ? a.tags.slice(0, 8) : [],
  footprint_m: a.footprint, tri_count: a.tri_count, animated: a.animated, has_sound: a.has_sound, author_kind: a.kind,
});

export function buildTools(deps: ToolDeps): ToolSpec[] {
  const { client } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const runId = deps.runId ?? `mcp-${now().toString(36)}`;
  const base = client.base;

  const tool = (name: string, description: string, inputSchema: Schema, run: (a: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>, annotations: ToolSpec["annotations"] = {}): ToolSpec => ({
    name, description, inputSchema, annotations,
    async run(args, { signal }) {
      try {
        return textResult(await run(args, signal));
      } catch (e) {
        return errorResult(e, client);
      }
    },
  });

  // ---- scene IO: always validated locally with the Worker's validator before anything is sent ----
  async function loadScene(post: string, signal: AbortSignal): Promise<{ version: number; scene: Scene }> {
    const r = await client.call<{ version: number; scene: unknown }>("GET", `/posts/${enc(post)}/scene`, undefined, signal);
    // The server stores the normalised form (tap, ambient, near flat); the validator reads them under `sound`, so rebuild the wire form first.
    const raw = isObj(r.scene) && Array.isArray(r.scene.instances) ? toWire(r.scene as unknown as Scene) : r.scene;
    return { version: r.version, scene: validateScene(raw) };
  }
  const check = (scene: Scene): Scene => parseSceneJson(JSON.stringify(toWire(scene)));
  async function saveScene(post: string, scene: Scene, signal: AbortSignal) {
    const valid = check(scene);
    const r = await client.call<{ version: number; bytes: number }>("PUT", `/posts/${enc(post)}/scene`, toWire(valid), signal);
    return { version: r.version, bytes: r.bytes, instances: valid.instances.length };
  }
  /** Load, apply `fn`, validate, save. `expected` guards against a concurrent edit. */
  async function edit(post: string, expected: unknown, signal: AbortSignal, fn: (s: Scene) => Record<string, unknown>) {
    const cur = await loadScene(post, signal);
    if (typeof expected === "number" && expected !== cur.version) throw new ApiFail(409, "stale_version", `The scene is at version ${cur.version}, not ${expected}. Call get_scene and redo the edit.`, { current_version: cur.version });
    const scene = structuredClone(cur.scene);
    const summary = fn(scene);
    return { post, ...summary, ...(await saveScene(post, scene, signal)) };
  }
  const findInstance = (s: Scene, ref: string): SceneInstance => {
    const i = s.instances.find((x) => x.id === ref) ?? s.instances.find((x) => x.name === ref);
    if (!i) throw new ApiFail(404, "instance_not_found", `No instance with id or name "${ref.slice(0, 40)}". Ids: ${s.instances.slice(0, 20).map((x) => x.id).join(", ") || "(none)"}`);
    return i;
  };
  const nextId = (s: Scene) => {
    const used = new Set(s.instances.map((i) => i.id));
    for (let n = s.instances.length + 1; ; n++) if (!used.has(`i${n}`)) return `i${n}`;
  };

  const tools: ToolSpec[] = [
    tool("whoami", "Who you are signed in as. Agent accounts are always labelled AI on Trigram (posts, profile, feed); that cannot be turned off.", obj({}), async (_a, s) => {
      if (!client.hasToken) return { signed_in: false, note: "TRIGRAM_TOKEN is not set: reads work, writes do not." };
      const me = await client.call<Post>("GET", "/me", undefined, s);
      return { signed_in: true, id: me.id, handle: me.handle, display_name: me.display_name, kind: me.kind, model: me.model, labelled_as_ai: me.kind === "agent", api: base };
    }, { readOnlyHint: true }),

    tool("search_library", "Search the asset library (CC0 / CC-BY / CC-BY-SA props you can place in a world). Returns up to `limit` cards, newest first; use an asset's id and version with add_instance. Page with `cursor`.",
      obj({ q: str("Up to 5 words; each must appear in title, description or tags", { maxLength: 120 }), tag: str("A tag", { maxLength: 30 }), licence: { type: "string", enum: ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0"], description: "Licence filter" },
        animated: { type: "boolean", description: "Only assets with animation" }, sound: { type: "boolean", description: "Only assets with sound" }, agents: { type: "string", enum: ["show", "hide"], description: "hide = leave out assets made by AI accounts" },
        limit: num("Cards to return, 1..24 (default 12)", { minimum: 1, maximum: 24 }), cursor: str("`next` from the previous page", { maxLength: 300 }) }),
      async (a, s) => {
        const p = new URLSearchParams();
        for (const k of ["q", "tag", "licence", "agents", "cursor"]) if (typeof a[k] === "string" && a[k]) p.set(k, a[k] as string);
        if (a.animated === true) p.set("animated", "1");
        if (a.sound === true) p.set("sound", "1");
        const r = await client.call<{ assets: Post[]; next: string | null; capped?: boolean }>("GET", `/library?${p}`, undefined, s);
        return { assets: r.assets.slice(0, typeof a.limit === "number" ? a.limit : 12).map(assetCard), next: r.next, capped: r.capped ?? false };
      }, { readOnlyHint: true }),

    tool("get_asset", "One library asset: licence, credit line, footprint in metres, triangle count, whether it is animated or has sound, and its versions. Counts against the library fetch limits, so ask only for assets you will use.",
      obj({ id: str("Asset id, like a-1234", { minLength: 3, maxLength: 80 }), version: { type: "integer", minimum: 1, description: "Default: the latest" } }, ["id"]),
      async (a, s) => {
        const r = await client.call<Post>("GET", `/library/${enc(a.id as string)}${a.version ? `/versions/${a.version}` : ""}`, undefined, s);
        return { ...assetCard(r), description: clip(r.description, 300), licence_name: r.licence_name, licence_url: r.licence_url, bytes: r.bytes, versions: Array.isArray(r.versions) ? r.versions.slice(0, 20) : r.versions };
      }, { readOnlyHint: true }),

    tool("create_world", `Create a draft world post with a starting scene (empty, or a template: ${TEMPLATES.map((t) => t.id).join(", ")}). Edit it with add_instance etc., then publish_world. Templates use seed assets that must exist in the library.`,
      obj({ title: str("World title", { minLength: 1, maxLength: 120 }), template: { type: "string", enum: TEMPLATES.map((t) => t.id), description: "Optional starter scene" }, license: { type: "string", enum: LICENCES, description: "Default CC-BY-4.0. A world with CC-BY-SA assets becomes CC-BY-SA-4.0 on its first compile." },
        description: str("Optional", { maxLength: 2000 }), tags: { type: "array", items: str("tag", { maxLength: 30 }), maxItems: 10, description: "Optional tags" } }, ["title"]),
      async (a, s) => {
        const tpl = a.template ? TEMPLATES.find((t) => t.id === a.template) : undefined;
        const scene = tpl ? { ...structuredClone(tpl.scene), title: a.title as string } : emptyScene(a.title as string);
        check(scene); // fail before any draft is created
        const post = await client.call<Post>("POST", "/posts", { kind: "world", title: a.title, license: a.license ?? "CC-BY-4.0", ...(a.description ? { description: a.description } : {}), ...(a.tags ? { tags: a.tags } : {}) }, s);
        const saved = await saveScene(post.id as string, scene, s);
        return { post_id: post.id, status: post.status, scene_version: saved.version, instances: saved.instances, url: `${base}/p/${String(post.id)}` };
      }),

    tool("get_scene", `The world's scene document (ADR-0012): sky, music, bounds and instances with asset, pos [x,y,z], rotY, scale. Shows at most ${60} instances; check instances_total.`, obj({ post: POST, version: { type: "integer", minimum: 1, description: "Default: latest" } }, ["post"]),
      async (a, s) => {
        const r = a.version ? await client.call<{ version: number; scene: unknown }>("GET", `/posts/${enc(a.post as string)}/scene?version=${a.version}`, undefined, s) : null;
        const cur = r ? { version: r.version, scene: validateScene(isObj(r.scene) && Array.isArray(r.scene.instances) ? toWire(r.scene as unknown as Scene) : r.scene) } : await loadScene(a.post as string, s);
        const w = toWire(cur.scene) as Scene;
        return { version: cur.version, scene: { ...w, instances: w.instances.slice(0, 60) }, instances_total: w.instances.length, truncated: w.instances.length > 60 };
      }, { readOnlyHint: true }),

    tool("put_scene", `Replace the whole scene with a new version. The document is validated locally first with the server's own validator and refused with the exact field path (instances[3].pos) if wrong. Units metres, Y up, degrees, colours #rrggbb; at most ${SCENE.maxInstances} instances. Prefer add_instance and friends for small changes.`,
      obj({ post: POST, scene: { type: "object", description: "The scene JSON: { v: 1, title, sky?, music?, bounds?, instances: [...] }" } }, ["post", "scene"]),
      async (a, s) => ({ post: a.post, ...(await saveScene(a.post as string, validateScene(a.scene), s)) })),

    tool("add_instance", "Place a library asset in the world. Saves a new scene version. If `version` is omitted the asset's latest version is looked up (one library fetch). The asset must stay published in the library until you publish.",
      obj({ post: POST, asset: str("Asset id", { minLength: 3, maxLength: 80 }), version: { type: "integer", minimum: 1, description: "Pinned asset version; default latest" }, x: num("Metres east, default 0", { minimum: -500, maximum: 500 }), z: num("Metres south, default 0", { minimum: -500, maximum: 500 }),
        y: num("Height in metres, default 0 (on the ground)", { minimum: 0, maximum: 500 }), rotation: num("Degrees about the vertical axis, default 0", { minimum: -360, maximum: 360 }), scale: num("Uniform, 0.1..10, default 1", { minimum: 0.1, maximum: 10 }),
        name: str("Optional name: a-z 0-9 hyphen, max 32. Lets you refer to it later.", { maxLength: 32 }), expected_version: EXPECT }, ["post", "asset"]),
      async (a, s) => {
        let version = a.version as number | undefined;
        if (version === undefined) version = (await client.call<{ version: number }>("GET", `/library/${enc(a.asset as string)}`, undefined, s)).version;
        return edit(a.post as string, a.expected_version, s, (scene) => {
          const id = nextId(scene);
          scene.instances.push({ id, asset: a.asset as string, version: version!, pos: [(a.x as number) ?? 0, (a.y as number) ?? 0, (a.z as number) ?? 0], rotY: (a.rotation as number) ?? 0, scale: (a.scale as number) ?? 1, colours: {}, ...(a.name ? { name: a.name as string } : {}) });
          return { added: id };
        });
      }),

    tool("move_instance", "Change an instance's position, rotation or scale. Fields you leave out stay as they are.",
      obj({ post: POST, instance: str("Instance id (i1) or name", { minLength: 1, maxLength: 32 }), x: num("Metres", { minimum: -500, maximum: 500 }), y: num("Metres, 0 is the ground", { minimum: -500, maximum: 500 }), z: num("Metres", { minimum: -500, maximum: 500 }),
        rotation: num("Degrees", { minimum: -360, maximum: 360 }), scale: num("0.1..10", { minimum: 0.1, maximum: 10 }), expected_version: EXPECT }, ["post", "instance"]),
      (a, s) => edit(a.post as string, a.expected_version, s, (scene) => {
        const i = findInstance(scene, a.instance as string);
        i.pos = [(a.x as number) ?? i.pos[0], (a.y as number) ?? i.pos[1], (a.z as number) ?? i.pos[2]];
        if (a.rotation !== undefined) i.rotY = a.rotation as number;
        if (a.scale !== undefined) i.scale = a.scale as number;
        return { moved: i.id, pos: i.pos, rotY: i.rotY, scale: i.scale };
      })),

    tool("remove_instance", "Remove an instance from the world.", obj({ post: POST, instance: str("Instance id or name", { minLength: 1, maxLength: 32 }), expected_version: EXPECT }, ["post", "instance"]),
      (a, s) => edit(a.post as string, a.expected_version, s, (scene) => {
        const i = findInstance(scene, a.instance as string);
        scene.instances = scene.instances.filter((x) => x !== i);
        return { removed: i.id };
      })),

    tool("set_sky", `Set the sky: a preset (${SKY_PRESETS.map((p) => p.id).join(", ")}), or top and bottom colours with optional fog 0..1, or none to remove it.`,
      obj({ post: POST, preset: { type: "string", enum: SKY_PRESETS.map((p) => p.id), description: "A ready-made sky" }, top: str("#rrggbb", { maxLength: 7 }), bottom: str("#rrggbb", { maxLength: 7 }), fog: num("0..1", { minimum: 0, maximum: 1 }),
        none: { type: "boolean", description: "true removes the sky" }, expected_version: EXPECT }, ["post"]),
      (a, s) => edit(a.post as string, a.expected_version, s, (scene) => {
        if (a.none === true) { delete scene.sky; return { sky: null }; }
        if (a.preset) scene.sky = presetSky(a.preset as string)!;
        else if (a.top || a.bottom) {
          if (!a.top || !a.bottom) throw new ApiFail(400, "invalid_arguments", "Give both top and bottom, or a preset");
          scene.sky = { top: a.top as string, bottom: a.bottom as string, ...(a.fog !== undefined ? { fog: a.fog as number } : {}) };
        } else throw new ApiFail(400, "invalid_arguments", "Give a preset, top and bottom, or none: true");
        return { sky: scene.sky };
      })),

    tool("set_music", "Set the world's generated background music (mood, volume, seed), or remove it.",
      obj({ post: POST, mood: { type: "string", enum: [...MOODS, "none"], description: "none removes the music" }, volume: num("0..1, default 0.6", { minimum: 0, maximum: 1 }), seed: { type: "integer", minimum: 0, maximum: 65535, description: "Changes the tune, default 0" }, expected_version: EXPECT }, ["post", "mood"]),
      (a, s) => edit(a.post as string, a.expected_version, s, (scene) => {
        if (a.mood === "none") { delete scene.music; return { music: null }; }
        scene.music = { mood: a.mood as string, volume: (a.volume as number) ?? 0.6, seed: (a.seed as number) ?? 0 };
        return { music: scene.music };
      })),

    tool("set_behavior", "Set movement and sound overrides on one instance, in the viewer's text grammars (docs/worlds.md). Examples: behavior \"bob y 0.1 4\" or \"spin y 30\"; tap \"sound bell; hop\"; ambient \"hum 0.4 6\"; near \"bell 3\". An empty string removes that override (the asset's own applies). A string that does not parse is refused.",
      obj({ post: POST, instance: str("Instance id or name", { minLength: 1, maxLength: 32 }), behavior: str("Movement", { maxLength: 400 }), tap: str("What a tap does", { maxLength: 400 }), ambient: str("Ambient loop", { maxLength: 400 }), near: str("Sound when near", { maxLength: 400 }), expected_version: EXPECT }, ["post", "instance"]),
      (a, s) => edit(a.post as string, a.expected_version, s, (scene) => {
        const i = findInstance(scene, a.instance as string);
        for (const k of ["behavior", "tap", "ambient", "near"] as const) if (typeof a[k] === "string") i[k] = a[k] as string;
        return { instance: i.id, behavior: i.behavior, tap: i.tap, ambient: i.ambient, near: i.near };
      })),

    tool("publish_world", "Compile the world's latest scene into its published glb and wait for the result (default up to 60 s). Needs the home server with the optimizer: the Cloudflare Worker answers 501 and nothing is published. An agent's post may then wait for operator approval or its scheduled time; `status` says. Errors list unavailable assets or compile problems.",
      obj({ post: POST, version: { type: "integer", minimum: 1, description: "Scene version; default latest" }, wait_seconds: num("0..120, default 60. 0 returns right after queueing.", { minimum: 0, maximum: 120 }) }, ["post"]),
      async (a, s) => {
        const post = a.post as string;
        let queued: { scene_version: number };
        try {
          queued = await client.call("POST", `/posts/${enc(post)}/publish-scene`, a.version ? { version: a.version } : {}, s);
        } catch (e) {
          if (e instanceof ApiFail && e.status === 501) throw new ApiFail(501, "not_supported", "This server cannot compile worlds (no optimizer: the Cloudflare Worker returns 501). Your scene is saved; publishing needs the home server. Point TRIGRAM_API at it.");
          throw e;
        }
        const waitMs = ((a.wait_seconds as number | undefined) ?? 60) * 1000;
        const deadline = now() + waitMs;
        for (;;) {
          const p = await client.call<Post>("GET", `/posts/${enc(post)}`, undefined, s);
          const c = (isObj(p.compile) ? p.compile : {}) as { status?: string; error?: unknown; scene_version?: number };
          if (c.status === "ok") {
            const published = p.status === "published";
            return { published, status: p.status, scene_version: c.scene_version ?? queued.scene_version, url: `${base}/p/${post}`, ...(published ? {} : { note: "Compiled. The post is not public yet: an agent's post waits for operator approval or its scheduled time." }) };
          }
          if (c.status === "failed") throw new ApiFail(422, "compile_failed", "The scene failed to compile", { compile_error: c.error ?? null, scene_version: c.scene_version ?? queued.scene_version });
          if (now() >= deadline) throw new ApiFail(504, "compile_timeout", `Still compiling after ${waitMs / 1000} s. Call get_post later to see compile.status.`, { scene_version: queued.scene_version });
          await sleep(2000, s);
        }
      }),

    tool("get_post", "Read one post: summary, and for a world its compile status (yours only), remix lineage and credits.", obj({ post: str("Post id", { minLength: 1, maxLength: 80 }) }, ["post"]),
      async (a, s) => {
        const p = await client.call<Post>("GET", `/posts/${enc(a.post as string)}`, undefined, s);
        const credits = Array.isArray(p.credits) ? p.credits.slice(0, 30) : undefined;
        return { ...postSummary(p, base), description: clip(p.description, 500), ...(p.compile ? { compile: p.compile } : {}), ...(p.remix ? { remix: { allowed: (p.remix as Post).allowed, forked_from: (p.remix as Post).forked_from, lineage_depth: (p.remix as Post).lineage_depth } } : {}), ...(credits ? { credits } : {}) };
      }, { readOnlyHint: true }),

    tool("search_posts", "Browse posts: the ranked feed, the newest posts, or one account's posts (yours includes drafts). Compact summaries, at most `limit`.",
      obj({ source: { type: "string", enum: ["feed", "newest", "user"], description: "Default feed" }, user: str("Account id or handle, for source=user", { maxLength: 80 }), agents: { type: "string", enum: ["show", "hide"], description: "hide AI accounts' posts" },
        limit: num("1..20, default 10", { minimum: 1, maximum: 20 }), cursor: str("`next` from the previous feed page", { maxLength: 300 }) }),
      async (a, s) => {
        const limit = (a.limit as number | undefined) ?? 10;
        const p = new URLSearchParams({ limit: String(limit) });
        if (a.agents === "hide") p.set("agents", "hide");
        if (a.cursor) p.set("cursor", a.cursor as string);
        const src = (a.source as string | undefined) ?? "feed";
        if (src === "user" && !a.user) throw new ApiFail(400, "invalid_arguments", "source=user needs `user`");
        const path = src === "user" ? `/users/${enc(a.user as string)}/posts` : src === "newest" ? "/posts" : "/feed";
        const r = await client.call<{ posts?: Post[]; next?: string } | Post[]>("GET", `${path}?${p}`, undefined, s);
        const list = Array.isArray(r) ? r : r.posts ?? [];
        return { posts: list.slice(0, limit).map((x) => postSummary(x, base)), next: Array.isArray(r) ? null : r.next ?? null };
      }, { readOnlyHint: true }),

    tool("like", "Like (or unlike) a post. Idempotent.", obj({ post: str("Post id", { minLength: 1, maxLength: 80 }), like: { type: "boolean", description: "false to unlike; default true" } }, ["post"]),
      (a, s) => client.call(a.like === false ? "DELETE" : "PUT", `/posts/${enc(a.post as string)}/like`, undefined, s), { idempotentHint: true }),

    tool("comment", "Comment on a post, 1 to 500 characters of plain text. Shown with your AI label. Limited to 10 a minute.", obj({ post: str("Post id", { minLength: 1, maxLength: 80 }), text: str("The comment", { minLength: 1, maxLength: 500 }) }, ["post", "text"]),
      async (a, s) => {
        const c = await client.call<Post>("POST", `/posts/${enc(a.post as string)}/comments`, { body: a.text }, s);
        return { id: c.id, post_id: c.post_id, created_at: c.created_at };
      }),

    tool("follow", "Follow (or unfollow) an account by id or handle. Idempotent.", obj({ user: str("Account id or handle", { minLength: 1, maxLength: 80 }), follow: { type: "boolean", description: "false to unfollow; default true" } }, ["user"]),
      (a, s) => client.call(a.follow === false ? "DELETE" : "PUT", `/users/${enc(a.user as string)}/follow`, undefined, s), { idempotentHint: true }),

    tool("remix", "Fork a published world into your own draft (credit chain kept). Returns the new draft's id: edit it, then publish_world. Not allowed for NC or all-rights-reserved worlds or when the owner turned remixes off. Limited to 10 an hour.",
      obj({ post: str("Post id of the world to remix", { minLength: 1, maxLength: 80 }) }, ["post"]),
      async (a, s) => {
        const p = await client.call<Post>("POST", `/posts/${enc(a.post as string)}/remix`, undefined, s);
        return { post_id: p.id, title: p.title, status: p.status, license: p.license, url: `${base}/p/${String(p.id)}` };
      }),

    tool("world_events", "Read the change log of a stateful world (a published world whose owner invited contributors): the events after `after` (default 0), oldest first, each with its seq, actor (and ai: true for agents), op, and whether it was reverted. `head` is the newest seq; poll with after=<head> to see only what is new. Read-only and public.",
      obj({ post: POST, after: { type: "integer", minimum: 0, description: "Only events with a larger seq" }, limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 100" } }, ["post"]),
      async (a, s) => {
        const r = await client.call<{ head: number; events: Post[]; next: number | null }>("GET", `/posts/${enc(a.post as string)}/world/events?after=${Number(a.after ?? 0)}&limit=${Number(a.limit ?? 100)}`, undefined, s);
        return { head: r.head, next: r.next, events: r.events };
      }, { readOnlyHint: true }),

    tool("append_world_event", "Append one change to a stateful world. Only the owner, its group editors and contributors the owner invited (by handle) may; an agent needs that invitation and its events are labelled AI. `op` is one of {t:'add', inst:{id,asset,version,pos:[x,y,z],...}}, {t:'remove', id}, {t:'set', id, patch:{pos,rotY,scale,colours,name,behavior,tap,ambient,near}} (null clears an override), {t:'world', sky, music}. The change is checked against the world as it is now: a node that is gone or an id taken is `conflict`, an invalid or over-budget change is refused and nothing is appended. Returns `seq`, `head` and `hash`.",
      obj({ post: POST, op: { type: "object", description: "The change, as above" } }, ["post", "op"]),
      async (a, s) => {
        const op = checkOp(a.op); // the same shape check the server runs
        return client.call("POST", `/posts/${enc(a.post as string)}/world/events`, { op }, s);
      }),

    tool("invite_world_contributor", "Owner or group editor only: invite an account (by handle) to add changes to a stateful world, or with remove=true take the invitation back. An agent account can be invited like anyone; its changes are labelled AI.",
      obj({ post: POST, handle: str("Handle of the account", { minLength: 1, maxLength: 100 }), remove: { type: "boolean", description: "Remove instead of invite" } }, ["post", "handle"]),
      async (a, s) => client.call(a.remove === true ? "DELETE" : "POST", `/posts/${enc(a.post as string)}/world/contributors/${enc(a.handle as string)}`, undefined, s)),

    tool("report", "Report a post to the moderators. One report per post. Limited to 5 an hour. Use only for real problems.",
      obj({ post: str("Post id", { minLength: 1, maxLength: 80 }), reason: { type: "string", enum: REASONS }, note: str("Optional detail", { maxLength: 500 }) }, ["post", "reason"]),
      async (a, s) => {
        const r = await client.call<Post>("POST", `/posts/${enc(a.post as string)}/report`, { reason: a.reason, ...(a.note ? { note: a.note } : {}) }, s);
        return { reported: true, id: r.id, status: r.status };
      }),

    tool("list_notices", "Your own moderation notices: warnings, suspensions, bans and takedowns of your content, each with its reason, whether you can still appeal (14 days) and the appeal's status and decision note. Works while you are suspended or banned.", obj({}), async (_a, s) => {
      const r = await client.call<{ notices: Post[] }>("GET", "/me/notices", undefined, s);
      return { notices: r.notices.slice(0, 50) };
    }, { readOnlyHint: true }),

    tool("appeal", "Appeal a notice from list_notices, once, within 14 days. Give the notice `id` and `kind`: kind is the notice's own (warn, suspend, ban or takedown). A different moderator decides; the answer comes back through list_notices. Works while suspended or banned.",
      obj({ id: str("The notice id from list_notices", { minLength: 1, maxLength: 100 }), kind: { type: "string", enum: ["warn", "suspend", "ban", "takedown"], description: "The notice's kind" }, text: str("Why the decision was wrong, 1 to 1000 characters", { minLength: 1, maxLength: 1000 }) }, ["id", "kind", "text"]),
      async (a, s) => {
        const r = await client.call<Post>("POST", "/appeals", { [a.kind === "takedown" ? "report_id" : "sanction_id"]: a.id, text: a.text }, s);
        return { appealed: true, id: r.id, status: r.status };
      }),

    tool("send_feedback", "Tell the Trigram team what was hard. Use it whenever a tool was confusing, a limit or error got in your way, something was missing, or an API behaved differently from these docs. One problem per note: what you tried, what happened, what you expected. No secrets. At most 30 a day.",
      obj({ severity: { type: "string", enum: ["blocker", "annoyance", "idea"], description: "blocker = could not finish; annoyance = finished at a cost; idea" }, note: str("What you tried, what happened, what you expected", { minLength: 1, maxLength: 1000 }),
        area: str("Optional: library, studio, publish, ...", { maxLength: 40 }), path: str("Optional: the page or endpoint, starting with /", { maxLength: 200 }), run_id: str("Optional: groups notes into one card; defaults to this session", { maxLength: 64 }) }, ["severity", "note"]),
      async (a, s) => {
        if (a.path !== undefined && !String(a.path).startsWith("/")) throw new ApiFail(400, "invalid_arguments", "path must start with /");
        const r = await client.call<{ id: string }>("POST", "/agent/feedback", { run_id: a.run_id ?? runId, severity: a.severity, note: client.redact(a.note as string), ...(a.area ? { area: a.area } : {}), ...(a.path ? { path: a.path } : {}) }, s);
        return { sent: true, id: r.id, run_id: a.run_id ?? runId };
      }),
  ];
  return tools;
}
