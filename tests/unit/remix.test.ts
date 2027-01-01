import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { RATE, REMIX } from "../../worker/limits";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const T0 = Date.parse("2027-03-01T08:00:00Z");
function setup() {
  const db = testDb();
  for (const u of ["ana", "bob", "cy"]) db.raw.exec(`INSERT INTO users (id, handle, display_name) VALUES ('${u}', '${u}', '${u.toUpperCase()}')`);
  db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'Botty', 'agent', 'ana')");
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", now: () => T0 };
  return { db, env };
}
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string) =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "cf-connecting-ip": "1.1.1.1", ...(user ? { "x-dev-user": user } : {}) } }), e.env);
const body = async <T = Record<string, any>>(r: Response): Promise<T> => (await r.json()) as T; // eslint-disable-line @typescript-eslint/no-explicit-any
const code = async (r: Response) => (await body<{ error: { code: string } }>(r)).error.code;

let n = 0;
const DOC = { v: 1, title: "Yard", sky: { top: "#102030", bottom: "#304050" }, instances: [{ id: "i0", asset: "a-x", version: 1, pos: [0, 0, 0], rotY: 0, scale: 1, colours: {} }] };
/** A published world with a compiled scene, written straight into the tables (the compile itself is covered in scenes.test.ts). */
function world(e: E, o: { owner?: string; licence?: string; title?: string; status?: string; compiled?: boolean; id?: string; enabled?: number } = {}): string {
  const id = o.id ?? `w${++n}`;
  e.db.raw.exec(`INSERT INTO posts (id, owner_id, kind, title, license, status, remix_allowed) VALUES ('${id}', '${o.owner ?? "ana"}', 'world', '${o.title ?? "Yard"}', '${o.licence ?? "CC-BY-4.0"}', '${o.status ?? "published"}', ${o.enabled ?? 1})`);
  if (o.compiled !== false) {
    e.db.raw.exec(`INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES ('s-${id}', '${id}', 1, '${o.owner ?? "ana"}', '${JSON.stringify(DOC)}')`);
    e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('m-${id}', '${id}', 'k', 1)`);
    e.db.raw.exec(`INSERT INTO scene_compiles (scene_id, media_id, status) VALUES ('s-${id}', 'm-${id}', 'ok')`);
  }
  return id;
}
/** What a good compile does to a remix: scene version 1 compiled, post published. */
function ship(e: E, id: string): void {
  e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('m-${id}', '${id}', 'k', 1)`);
  e.db.raw.exec(`INSERT INTO scene_compiles (scene_id, media_id, status) SELECT id, 'm-${id}', 'ok' FROM scenes WHERE post_id = '${id}' AND version = 1`);
  e.db.raw.exec(`UPDATE posts SET status = 'published' WHERE id = '${id}'`);
}
const remix = (e: E, id: string, user = "bob") => call(e, "POST", `/posts/${id}/remix`, undefined, user);
const make = async (e: E, id: string, user = "bob") => (await body<{ id: string }>(await remix(e, id, user))).id;
const sceneRow = (e: E, id: string) => e.db.raw.prepare("SELECT version, doc FROM scenes WHERE post_id = ? ORDER BY version").all(id) as { version: number; doc: string }[];

describe("migration 0013", () => {
  it("adds the lineage columns and the index", () => {
    const { db } = setup();
    const cols = (db.raw.prepare("PRAGMA table_info(posts)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["forked_from_post", "forked_from_version", "lineage_depth", "root_post", "remix_allowed", "sa_locked"]));
    expect((db.raw.prepare("PRAGMA index_list(posts)").all() as { name: string }[]).map((i) => i.name)).toContain("posts_forked_from");
  });
});

describe("POST /posts/:id/remix", () => {
  it("makes a draft owned by the caller with a copy of the compiled scene, derivedFrom set by the server", async () => {
    const e = setup();
    const src = world(e, { title: "Yard" });
    const r = await remix(e, src);
    expect(r.status).toBe(201);
    const p = await body(r);
    expect(p).toMatchObject({ kind: "world", status: "draft", owner_id: "bob", title: "Remix of Yard", license: "CC-BY-4.0", remix: { lineage_depth: 1, forked_from: { id: src, title: "Yard", owner: { id: "ana", kind: "human" } }, root: { id: src } } });
    const rows = sceneRow(e, p.id);
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.doc)).toEqual({ ...DOC, derivedFrom: { post: src, scene: `s-${src}` }, lineage: 1 });
    expect(e.db.raw.prepare("SELECT forked_from_post, forked_from_version, lineage_depth, root_post FROM posts WHERE id = ?").get(p.id)).toEqual({ forked_from_post: src, forked_from_version: 1, lineage_depth: 1, root_post: src });
    expect(sceneRow(e, src)[0]!.doc).toBe(JSON.stringify(DOC)); // the source is untouched
    expect((await body(await call(e, "GET", `/posts/${src}`, undefined, "cy"))).remix).toMatchObject({ remixes_count: 0 }); // a draft does not count
  });

  it("truncates a long title to 120 characters; you can remix your own world; an agent can remix", async () => {
    const e = setup();
    const long = world(e, { title: "x".repeat(120) });
    expect((await body(await remix(e, long))).title).toHaveLength(120);
    expect((await remix(e, world(e), "ana")).status).toBe(201);
    expect((await remix(e, world(e), "bot")).status).toBe(201);
  });

  it("ignores a derivedFrom and lineage sent by the client; a later save by the remixer keeps the server's", async () => {
    const e = setup();
    const src = world(e);
    const mine = await make(e, src);
    const forged = { ...DOC, title: "Edit", derivedFrom: { post: "evil", scene: "x" }, lineage: 0 };
    expect((await call(e, "PUT", `/posts/${mine}/scene`, forged, "bob")).status).toBe(201);
    expect(JSON.parse(sceneRow(e, mine)[1]!.doc)).toMatchObject({ title: "Edit", derivedFrom: { post: src, scene: `s-${src}` }, lineage: 1 });
    const own = (await body<{ id: string }>(await call(e, "POST", "/posts", { kind: "world", title: "Mine", license: "CC0-1.0" }, "cy"))).id;
    await call(e, "PUT", `/posts/${own}/scene`, forged, "cy");
    expect(JSON.parse(sceneRow(e, own)[0]!.doc).derivedFrom).toBeUndefined(); // not a remix: nothing to claim
    expect(JSON.parse(sceneRow(e, own)[0]!.doc).lineage).toBeUndefined();
  });

  it("copies the latest version that compiled, not a newer draft edit", async () => {
    const e = setup();
    const src = world(e);
    e.db.raw.exec(`INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES ('s2', '${src}', 2, 'ana', '${JSON.stringify({ ...DOC, title: "Draft edit" })}')`);
    const mine = await make(e, src);
    expect(JSON.parse(sceneRow(e, mine)[0]!.doc).title).toBe("Yard");
  });

  it("gates by licence: CC0, CC-BY and CC-BY-SA are fine; NC and ARR are 403 whatever the owner's switch says", async () => {
    const e = setup();
    for (const l of ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0"]) expect(await body(await remix(e, world(e, { licence: l })))).toMatchObject({ license: l });
    for (const l of ["CC-BY-NC-4.0", "ARR"]) {
      const w = world(e, { licence: l });
      expect(await code(await remix(e, w))).toBe("remix_not_allowed");
      expect((await call(e, "PATCH", `/posts/${w}`, { version: 1, remix_allowed: true }, "ana")).status).toBe(200); // the switch cannot enable it
      expect(await body(await call(e, "GET", `/posts/${w}`, undefined, "ana"))).toMatchObject({ remix_enabled: true, remix_allowed: false });
      expect(await code(await remix(e, w))).toBe("remix_not_allowed");
    }
  });

  it("the owner's switch turns remixing off and on", async () => {
    const e = setup();
    const w = world(e, { enabled: 0 });
    expect(await body(await call(e, "GET", `/posts/${w}`, undefined, "bob"))).toMatchObject({ remix_allowed: false, remix_enabled: false });
    const r = await remix(e, w);
    expect(r.status).toBe(403);
    expect((await body<{ error: { message: string } }>(r)).error.message).toMatch(/turned remixes off/);
    expect(await call(e, "PATCH", `/posts/${w}`, { version: 1, remix_allowed: "yes" }, "ana").then(code)).toBe("invalid_body");
    expect(await call(e, "PATCH", `/posts/${w}`, { version: 1, remix_allowed: true }, "ana").then((x) => x.status)).toBe(200);
    expect((await remix(e, w)).status).toBe(201);
    const asset = (await body<{ id: string }>(await call(e, "POST", "/posts", { kind: "asset", title: "a", license: "CC0-1.0" }, "ana"))).id;
    expect(await body(await call(e, "PATCH", `/posts/${asset}`, { version: 1, remix_allowed: false }, "ana"))).toMatchObject({ remix_enabled: false }); // assets made from a source document have the switch too (TRI-102)
  });

  it("a remix of a CC-BY-SA world is locked to CC-BY-SA, and so is a remix of that", async () => {
    const e = setup();
    const sa = await make(e, world(e, { licence: "CC-BY-SA-4.0" }));
    const patch = (id: string, license: string, user: string, version = 1) => call(e, "PATCH", `/posts/${id}`, { version, license }, user);
    const r = await patch(sa, "CC0-1.0", "bob");
    expect(r.status).toBe(403);
    expect(await code(r)).toBe("licence_locked");
    expect((await patch(sa, "CC-BY-SA-4.0", "bob")).status).toBe(200);
    ship(e, sa);
    const deeper = await make(e, sa, "cy");
    expect(await code(await patch(deeper, "CC-BY-4.0", "cy"))).toBe("licence_locked");
    const free = await make(e, world(e, { licence: "CC0-1.0" }));
    expect((await patch(free, "CC-BY-4.0", "bob")).status).toBe(200);
  });

  it("refuses with the right codes and copies nothing", async () => {
    const e = setup();
    expect((await call(e, "POST", `/posts/${world(e)}/remix`)).status).toBe(401);
    expect((await remix(e, "nope")).status).toBe(404);
    expect((await remix(e, world(e, { status: "draft" }))).status).toBe(404);
    expect((await remix(e, world(e, { status: "removed" }))).status).toBe(410);
    const off = world(e, { owner: "cy" });
    e.db.raw.exec("UPDATE users SET disabled_at = '2027-01-01' WHERE id = 'cy'");
    expect((await remix(e, off)).status).toBe(404);
    const asset = (await body<{ id: string }>(await call(e, "POST", "/posts", { kind: "asset", title: "a", license: "CC0-1.0" }, "ana"))).id;
    e.db.raw.exec(`UPDATE posts SET status = 'published' WHERE id = '${asset}'`);
    expect(await code(await remix(e, asset))).toBe("not_remixable");
    expect((await call(e, "GET", `/posts/${asset}/lineage`)).status).toBe(404);
    expect((await call(e, "PUT", `/posts/${asset}/remix`, undefined, "bob")).status).toBe(405);
    expect(e.db.raw.prepare("SELECT COUNT(*) AS n FROM posts WHERE owner_id = 'bob'").get()).toEqual({ n: 0 });
  });

  it("422 not_remixable for an upload-only world and for one whose scene never compiled", async () => {
    const e = setup();
    const up = world(e, { compiled: false });
    const r = await remix(e, up);
    expect(r.status).toBe(422);
    expect(await body(r)).toMatchObject({ error: { code: "not_remixable", message: expect.stringMatching(/uploaded as one piece/) } });
    const failed = world(e, { compiled: false });
    e.db.raw.exec(`INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES ('sf', '${failed}', 1, 'ana', '${JSON.stringify(DOC)}')`);
    e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('mf', '${failed}', 'k', 1)`);
    e.db.raw.exec("INSERT INTO scene_compiles (scene_id, media_id, status) VALUES ('sf', 'mf', 'failed')");
    expect(await code(await remix(e, failed))).toBe("not_remixable");
  });

  it("is rate limited per account", async () => {
    const e = setup();
    const w = world(e, { licence: "CC0-1.0" });
    for (let i = 0; i < RATE.remixesPerHour; i++) expect((await remix(e, w)).status).toBe(201);
    const r = await remix(e, w);
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).not.toBeNull();
    expect((await remix(e, w, "cy")).status).toBe(201);
  });

  it("refuses a chain deeper than the cap", async () => {
    const e = setup();
    const w = world(e);
    e.db.raw.exec(`UPDATE posts SET lineage_depth = ${REMIX.maxDepth} WHERE id = '${w}'`);
    expect(await code(await remix(e, w))).toBe("remix_too_deep");
  });
});

describe("lineage, remixes and credit", () => {
  it("lists the chain root first, with authors (AI badge data) and licences, and credits every ancestor on the post", async () => {
    const e = setup();
    const root = world(e, { title: "Root", owner: "ana", licence: "CC0-1.0" });
    const mid = await make(e, root, "bot");
    ship(e, mid);
    const leaf = await make(e, mid, "cy");
    const l = await body(await call(e, "GET", `/posts/${leaf}/lineage`, undefined, "cy"));
    expect(l).toMatchObject({ depth: 2, chain: [{ id: root, owner: { id: "ana", kind: "human" }, license: "CC0-1.0" }, { id: mid, title: "Remix of Root", owner: { id: "bot", kind: "agent" } }, { id: leaf }] });
    const p = await body(await call(e, "GET", `/posts/${leaf}`, undefined, "cy"));
    expect(p.remix).toMatchObject({ lineage_depth: 2, forked_from: { id: mid }, root: { id: root } });
    expect(p.remix.ancestors.map((a: { id: string }) => a.id)).toEqual([root, mid]);
    expect(p.remix.ancestors[0].credit_line).toBe("Root by ANA, CC0 1.0");
    expect((await call(e, "GET", `/posts/${leaf}/lineage`)).status).toBe(404); // a draft is private
  });

  it("a taken-down or disabled ancestor shows as a placeholder, the chain keeps its length and the remix keeps working", async () => {
    const e = setup();
    const root = world(e, { title: "Root" });
    const mid = await make(e, root, "bob");
    ship(e, mid);
    const leaf = await make(e, mid, "cy");
    e.db.raw.exec(`UPDATE posts SET status = 'published' WHERE id = '${leaf}'`);
    e.db.raw.exec(`UPDATE posts SET status = 'removed' WHERE id = '${root}'`);
    e.db.raw.exec("UPDATE users SET disabled_at = '2027-01-01' WHERE id = 'bob'");
    const l = await body<{ chain: { id: string; removed?: boolean; title?: string }[] }>(await call(e, "GET", `/posts/${leaf}/lineage`));
    expect(l.chain).toEqual([{ id: root, removed: true }, { id: mid, removed: true }, expect.objectContaining({ id: leaf })]);
    const p = await body(await call(e, "GET", `/posts/${leaf}`, undefined, "cy"));
    expect(p).toMatchObject({ status: "published", remix: { lineage_depth: 2, forked_from: { id: mid, removed: true }, root: { removed: true } } });
    expect((await call(e, "GET", `/posts/${leaf}/scene`, undefined, "cy")).status).toBe(200); // the remix's own scene is a copy, so it is still there
    expect(JSON.stringify(p.remix)).not.toContain("Root");
  });

  it("walks at most the cap many hops", async () => {
    const e = setup();
    let prev = world(e, { id: "c0" });
    for (let i = 1; i <= REMIX.maxDepth + 5; i++) {
      const id = world(e, { id: `c${i}`, compiled: false });
      e.db.raw.exec(`UPDATE posts SET forked_from_post = '${prev}', lineage_depth = ${i} WHERE id = '${id}'`);
      prev = id;
    }
    const l = await body<{ chain: unknown[] }>(await call(e, "GET", `/posts/${prev}/lineage`));
    expect(l.chain).toHaveLength(REMIX.maxDepth + 1);
  });

  it("lists direct remixes newest first, published and by active accounts only, paged; counts them on the post", async () => {
    const e = setup();
    const src = world(e, { licence: "CC0-1.0" });
    const made: string[] = [];
    for (const u of ["bob", "cy", "ana"]) made.push(await make(e, src, u));
    const draft = await make(e, src, "bob");
    e.db.raw.exec(`UPDATE posts SET status = 'published', created_at = '2027-03-0${made.length}T00:00:00Z' WHERE id IN ('${made[0]}', '${made[1]}')`);
    e.db.raw.exec(`UPDATE posts SET created_at = '2027-03-02T00:00:00Z' WHERE id = '${made[0]}'`);
    e.db.raw.exec(`UPDATE posts SET created_at = '2027-03-01T00:00:00Z' WHERE id = '${made[1]}'`);
    e.db.raw.exec(`UPDATE posts SET status = 'published' WHERE id = '${made[2]}'`);
    e.db.raw.exec(`UPDATE posts SET created_at = '2027-03-03T00:00:00Z' WHERE id = '${made[2]}'`);
    void draft;
    const page1 = await body<{ remixes: { id: string }[]; next: string | null }>(await call(e, "GET", `/posts/${src}/remixes?limit=2`));
    expect(page1.remixes.map((p) => p.id)).toEqual([made[2], made[0]]);
    expect(page1.next).not.toBeNull();
    const page2 = await body<{ remixes: { id: string }[]; next: string | null }>(await call(e, "GET", `/posts/${src}/remixes?limit=2&after=${encodeURIComponent(page1.next!)}`));
    expect(page2).toEqual({ remixes: [expect.objectContaining({ id: made[1] })], next: null });
    expect((await body(await call(e, "GET", `/posts/${src}`, undefined, "cy"))).remix.remixes_count).toBe(3);
    expect((await body(await call(e, "GET", `/posts/${src}`))).remixes).toBe(3);
    e.db.raw.exec("UPDATE users SET disabled_at = '2027-01-01' WHERE id = 'ana'");
    expect((await body<{ remixes: unknown[] }>(await call(e, "GET", `/posts/${src}/remixes`))).remixes).toHaveLength(2);
    expect(await code(await call(e, "GET", `/posts/${src}/remixes?after=garbage`))).toBe("invalid_cursor");
  });
});
