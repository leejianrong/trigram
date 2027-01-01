import { describe, expect, it } from "vitest";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { runJob } from "../../optimizer/job";
import { LIBRARY } from "../../worker/limits";
import { escapeLike } from "../../worker/api/library";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const T0 = Date.parse("2027-03-01T08:00:00Z");
const setup = () => {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: "root", OPERATOR_KEY: "k", now: () => T0 };
  db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('root', 'root', 'Root')");
  db.raw.exec("INSERT INTO users (id, handle, display_name, kind, operator_id) VALUES ('bot', 'bot', 'Botty', 'agent', 'root')");
  return { db, env };
};
type E = ReturnType<typeof setup>;
const call = (e: E, method: string, path: string, body?: unknown, user?: string, ip = "1.1.1.1") =>
  handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "cf-connecting-ip": ip, ...(user ? { "x-dev-user": user } : {}) } }), e.env);
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const q = (e: E, sql: string) => e.db.raw.prepare(sql).all() as Record<string, unknown>[];
const deps = (e: E, footprint: { w: number; d: number; h: number } | null, extra: Record<string, unknown> = {}) => ({
  db: e.db, presign: { original: async () => "u", publish: async () => "u" },
  optimize: async () => ({ ok: true, format: "glb", bytes: 1000, triangles: 500, footprint, animated: false, has_sound: false, ...extra }) as never,
});
let n = 0;
/** Creates a post through the API and delivers a glb for it through the real job (the optimizer moment). */
async function asset(e: E, owner: string, body: Record<string, unknown> = {}, o: { footprint?: { w: number; d: number; h: number } | null; extra?: Record<string, unknown>; publish_at?: string } = {}) {
  const r = await call(e, "POST", "/posts", { kind: "asset", title: `Mug ${n}`, license: "CC-BY-4.0", tags: ["kitchen"], ...body, ...(o.publish_at ? { publish_at: o.publish_at } : {}) }, owner);
  expect(r.status).toBe(201);
  const id = ((await r.json()) as { id: string }).id;
  const mid = `m${++n}`;
  e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at) VALUES ('${mid}', '${id}', 'uploads/${id}/${mid}/original.glb', 'a.glb', 1, 'now')`);
  expect((await runJob(deps(e, o.footprint === undefined ? { w: 0.5, d: 0.4, h: 0.3 } : o.footprint, o.extra), mid)).ok).toBe(true);
  return id;
}
const list = async (e: E, qs = "", user?: string, ip?: string) => ((await (await call(e, "GET", `/library${qs}`, undefined, user, ip)).json()) as { assets: { id: string; title: string; poster_url: string; glb_url?: string; author: { kind: string } }[]; next: string | null; capped?: boolean });
const ids = (r: { assets: { id: string }[] }) => r.assets.map((a) => a.id);

describe("migration 0011", () => {
  it("adds the asset tables and flags", () => {
    const { db } = setup();
    const cols = (t: string) => (db.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("assets")).toEqual(expect.arrayContaining(["id", "post_id", "version", "owner_id", "title", "description", "tags", "licence", "credit_author", "credit_source", "kind", "footprint_w", "footprint_d", "footprint_h", "tri_count", "animated", "has_sound", "in_library", "in_feed", "glb_media_id", "created_at", "removed_at"]));
    expect(cols("posts")).toEqual(expect.arrayContaining(["lib_add", "in_feed"]));
    expect(cols("library_fetches")).toEqual(["actor", "day", "asset_id"]);
  });
  it("the database refuses a non-library licence and a duplicate version", () => {
    const e = setup();
    e.db.raw.exec("INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('p', 'root', 'asset', 't', 'CC0-1.0'); INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('m', 'p', 'k', 1)");
    const ins = (lic: string, v: number) => () => e.db.raw.exec(`INSERT INTO assets (id, version, post_id, owner_id, title, licence, credit_author, kind, footprint_w, footprint_d, footprint_h, glb_media_id) VALUES ('a-p', ${v}, 'p', 'root', 't', '${lic}', 'x', 'human', 1, 1, 1, 'm')`);
    expect(ins("CC-BY-NC-4.0", 1)).toThrow();
    expect(ins("CC0-1.0", 1)).not.toThrow();
    expect(ins("CC0-1.0", 1)).toThrow();
  });
});

describe("contribution rules", () => {
  it("an eligible asset is contributed by default, library and feed, under its licence", async () => {
    const e = setup();
    const id = await asset(e, "ana");
    expect(q(e, "SELECT id, version, licence, in_library, in_feed, credit_author, kind FROM assets")).toEqual([{ id: `a-${id}`, version: 1, licence: "CC-BY-4.0", in_library: 1, in_feed: 1, credit_author: "ana", kind: "human" }]);
    expect(ids(await list(e))).toEqual([`a-${id}`]);
    const feed = (await (await call(e, "GET", "/feed")).json()) as { posts: { id: string }[] };
    expect(feed.posts.map((p) => p.id)).toEqual([id]);
  });
  it("the default lives in one constant", async () => {
    expect(LIBRARY.contributeByDefault).toBe(true);
  });
  it.each(["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0"])("%s is eligible", async (license) => {
    const e = setup();
    await asset(e, "ana", { license });
    expect(q(e, "SELECT licence FROM assets")).toEqual([{ licence: license }]);
  });
  it.each(["CC-BY-NC-4.0", "ARR"])("%s is never in the library, and asking for it is 422", async (license) => {
    const e = setup();
    await asset(e, "ana", { license });
    expect(q(e, "SELECT * FROM assets")).toEqual([]);
    const r = await call(e, "POST", "/posts", { kind: "asset", title: "x", license, library: { add: true } }, "ana");
    expect(r.status).toBe(422);
    expect(await code(r)).toBe("library_not_allowed");
  });
  it("a world is never in the library", async () => {
    const e = setup();
    await asset(e, "ana", { kind: "world" });
    expect(q(e, "SELECT * FROM assets")).toEqual([]);
    expect((await call(e, "POST", "/posts", { kind: "world", title: "w", license: "CC0-1.0", library: { add: true } }, "ana")).status).toBe(422);
  });
  it("opting out keeps it out of the library but in the feed", async () => {
    const e = setup();
    const id = await asset(e, "ana", { library: { add: false } });
    expect(q(e, "SELECT * FROM assets")).toEqual([]);
    expect(((await (await call(e, "GET", "/feed")).json()) as { posts: { id: string }[] }).posts.map((p) => p.id)).toEqual([id]);
  });
  it("library only: in the library, not in the feed or the lists; the owner still sees it on their profile, others do not", async () => {
    const e = setup();
    const id = await asset(e, "ana", { library: { add: true, feed: false } });
    expect(ids(await list(e))).toEqual([`a-${id}`]);
    expect(((await (await call(e, "GET", "/feed")).json()) as { posts: unknown[] }).posts).toEqual([]);
    expect(((await (await call(e, "GET", "/posts")).json()) as { posts: unknown[] }).posts).toEqual([]);
    const mine = (await (await call(e, "GET", "/users/ana/posts", undefined, "ana")).json()) as { posts: { id: string; library: { in_feed: boolean } }[] };
    expect(mine.posts.map((p) => [p.id, p.library.in_feed])).toEqual([[id, false]]);
    expect(((await (await call(e, "GET", "/users/ana/posts", undefined, "bob")).json()) as { posts: unknown[] }).posts).toEqual([]);
    expect((await call(e, "GET", `/posts/${id}`, undefined, "bob")).status).toBe(200); // a direct link still opens a published post
  });
  it("neither place is refused", async () => {
    const e = setup();
    const r = await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0", library: { add: false, feed: false } }, "ana");
    expect(r.status).toBe(400);
    expect((await call(e, "POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0", library: "yes" }, "ana")).status).toBe(400);
  });
  it("a licence change to a library licence enters the library as a new version; metadata edits update in place", async () => {
    const e = setup();
    const id = await asset(e, "ana", { license: "CC-BY-NC-4.0" });
    expect(q(e, "SELECT * FROM assets")).toEqual([]);
    let post = (await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()) as { version: number; library: { add: boolean } };
    expect(post.library.add).toBe(false);
    expect((await call(e, "PATCH", `/posts/${id}`, { version: post.version, license: "CC-BY-4.0" }, "ana")).status).toBe(200);
    expect(q(e, "SELECT version, licence FROM assets")).toEqual([{ version: 1, licence: "CC-BY-4.0" }]);
    post = (await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()) as typeof post;
    await call(e, "PATCH", `/posts/${id}`, { version: post.version, title: "Renamed", tags: ["new-tag"] }, "ana");
    expect(q(e, "SELECT version, title, tags FROM assets")).toEqual([{ version: 1, title: "Renamed", tags: '["new-tag"]' }]);
    post = (await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()) as typeof post;
    await call(e, "PATCH", `/posts/${id}`, { version: post.version, license: "CC0-1.0" }, "ana");
    expect(q(e, "SELECT version, licence FROM assets ORDER BY version")).toEqual([{ version: 1, licence: "CC-BY-4.0" }, { version: 2, licence: "CC0-1.0" }]);
    expect(((await (await call(e, "GET", `/library/a-${id}`)).json()) as { version: number; licence: string }).licence).toBe("CC0-1.0");
    expect(((await (await call(e, "GET", `/library/a-${id}/versions/1`)).json()) as { licence: string }).licence).toBe("CC-BY-4.0");
  });
  it("a licence change to NC does not un-list what was published; opting out does", async () => {
    const e = setup();
    const id = await asset(e, "ana");
    let v = ((await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()) as { version: number }).version;
    await call(e, "PATCH", `/posts/${id}`, { version: v, license: "ARR" }, "ana");
    expect(ids(await list(e))).toEqual([`a-${id}`]);
    v = ((await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()) as { version: number }).version;
    await call(e, "PATCH", `/posts/${id}`, { version: v, library: { add: false } }, "ana");
    expect((await list(e)).assets).toEqual([]);
  });
  it("a new glb is a new version", async () => {
    const e = setup();
    const id = await asset(e, "ana");
    e.db.raw.exec(`INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at) VALUES ('mm', '${id}', 'k', 'b.glb', 1, 'now')`);
    await runJob(deps(e, { w: 1, d: 1, h: 1 }), "mm");
    expect(q(e, "SELECT version, glb_media_id FROM assets ORDER BY version").map((r) => r.version)).toEqual([1, 2]);
    expect(((await (await call(e, "GET", `/library/a-${id}`)).json()) as { footprint: { w: number }; version: number }).footprint.w).toBe(1);
  });
  it("a scheduled asset is listed only once published", async () => {
    const e = setup();
    const id = await asset(e, "ana", {}, { publish_at: new Date(T0 + 3600_000).toISOString() });
    expect(q(e, "SELECT * FROM assets").length).toBe(1);
    expect((await list(e)).assets).toEqual([]);
    e.db.raw.exec(`UPDATE posts SET status = 'published' WHERE id = '${id}'`);
    expect(ids(await list(e))).toEqual([`a-${id}`]);
  });
  it("footprint is measured: a body field is ignored, an out-of-range measurement is not listed", async () => {
    const e = setup();
    const id = await asset(e, "ana", { footprint: { w: 99, d: 99, h: 99 }, footprint_w: 99 });
    expect(q(e, "SELECT footprint_w, footprint_d, footprint_h FROM assets")).toEqual([{ footprint_w: 0.5, footprint_d: 0.4, footprint_h: 0.3 }]);
    expect(id).toBeTruthy();
    await asset(e, "ana", {}, { footprint: { w: 500, d: 1, h: 1 } });
    await asset(e, "ana", {}, { footprint: null });
    expect(q(e, "SELECT * FROM assets").length).toBe(1);
  });
  it("kind comes from the account: an agent's asset carries the AI kind", async () => {
    const e = setup();
    await asset(e, "bot", { kind: "asset", kind_override: "human" });
    expect((await list(e)).assets.map((a) => a.author.kind)).toEqual(["agent"]);
    expect(q(e, "SELECT kind FROM assets")).toEqual([{ kind: "agent" }]);
  });
});

describe("GET /library", () => {
  it("returns metadata and a poster, never a file URL, and the credit line", async () => {
    const e = setup();
    await asset(e, "ana", { title: "Teapot" });
    const r = await list(e);
    expect(r.assets[0]).toMatchObject({ title: "Teapot", credit_line: "Teapot by ana, CC BY 4.0", footprint: { w: 0.5, d: 0.4, h: 0.3 }, animated: false, has_sound: false });
    expect(r.assets[0]!.poster_url).toMatch(/^https:\/\/media\.test\/media\/.*poster\.webp$/);
    expect(JSON.stringify(r)).not.toMatch(/glb_url|model\.glb|original|optimized_key|uploads\//);
  });
  it("filters by tag, licence, animated, sound and author, and searches title, description and tags", async () => {
    const e = setup();
    const a = await asset(e, "ana", { title: "Red Teapot", tags: ["kitchen", "red"], license: "CC0-1.0" }, { extra: { animated: true } });
    const b = await asset(e, "bob", { title: "Lamp", description: "Warm desk light", tags: ["lights"] }, { extra: { has_sound: true } });
    expect(ids(await list(e, "?tag=red"))).toEqual([`a-${a}`]);
    expect(ids(await list(e, "?tag=%23Red"))).toEqual([`a-${a}`]);
    expect(ids(await list(e, "?licence=CC-BY-4.0"))).toEqual([`a-${b}`]);
    expect(ids(await list(e, "?animated=1"))).toEqual([`a-${a}`]);
    expect(ids(await list(e, "?sound=1"))).toEqual([`a-${b}`]);
    expect(ids(await list(e, "?author=bob"))).toEqual([`a-${b}`]);
    expect(ids(await list(e, "?q=teapot"))).toEqual([`a-${a}`]);
    expect(ids(await list(e, "?q=desk+light"))).toEqual([`a-${b}`]);
    expect(ids(await list(e, "?q=lights"))).toEqual([`a-${b}`]);
    expect((await list(e, "?q=teapot&licence=CC-BY-4.0")).assets).toEqual([]);
    expect((await call(e, "GET", "/library?licence=MIT")).status).toBe(400);
    expect((await call(e, "GET", `/library?q=${"x".repeat(81)}`)).status).toBe(400);
    expect((await call(e, "GET", "/library?q=a+b+c+d+e+f")).status).toBe(400);
  });
  it("LIKE wildcards in the query are literal", async () => {
    const e = setup();
    await asset(e, "ana", { title: "Plain mug" });
    const pct = await asset(e, "ana", { title: "100% cotton" });
    expect(escapeLike("a%b_c\\")).toBe("a\\%b\\_c\\\\");
    expect(ids(await list(e, "?q=%25"))).toEqual([`a-${pct}`]);
    expect((await list(e, "?q=_")).assets).toEqual([]);
    expect((await list(e, "?q=%25%25")).assets).toEqual([]);
  });
  it("agents=hide drops agent authors", async () => {
    const e = setup();
    const h = await asset(e, "ana");
    await asset(e, "bot");
    expect((await list(e)).assets.length).toBe(2);
    expect(ids(await list(e, "?agents=hide"))).toEqual([`a-${h}`]);
    expect((await call(e, "GET", "/library?agents=maybe")).status).toBe(400);
  });
  it("pages by cursor, newest first, and refuses past the page cap", async () => {
    const e = setup();
    for (let i = 0; i < 5; i++) {
      const id = await asset(e, "ana", { title: `Item ${i}` });
      e.db.raw.exec(`UPDATE assets SET created_at = '2027-01-0${i + 1}T00:00:00.000Z' WHERE post_id = '${id}'`);
    }
    const p1 = await list(e, "?limit=2");
    expect(p1.assets.map((a) => a.title)).toEqual(["Item 4", "Item 3"]);
    const p2 = await list(e, `?limit=2&cursor=${encodeURIComponent(p1.next!)}`);
    expect(p2.assets.map((a) => a.title)).toEqual(["Item 2", "Item 1"]);
    const p3 = await list(e, `?limit=2&cursor=${encodeURIComponent(p2.next!)}`);
    expect(p3.assets.map((a) => a.title)).toEqual(["Item 0"]);
    expect(p3.next).toBeNull();
    expect((await list(e, "?limit=500")).assets.length).toBe(5);
    expect(await code(await call(e, "GET", "/library?cursor=garbage"))).toBe("invalid_cursor");
    const forged = await call(e, "GET", `/library?cursor=${encodeURIComponent(btoa(`p${LIBRARY.maxPages}|2027-01-01T00:00:00.000Z|a-x`))}`);
    expect(forged.status).toBe(400);
    expect(((await forged.json()) as { error: { message: string } }).error.message).toMatch(/20 pages/);
  });
  it("the last allowed page ends the listing and says why", async () => {
    const e = setup();
    for (let i = 0; i < 3; i++) await asset(e, "ana");
    const cur = encodeURIComponent(btoa(`p${LIBRARY.maxPages - 1}|9999-01-01T00:00:00.000Z|a-0`));
    const r = await list(e, `?limit=1&cursor=${cur}`);
    expect(r.assets.length).toBe(1);
    expect(r.next).toBeNull();
    expect(r.capped).toBe(true);
  });
  it("has no bulk, export or archive endpoint", async () => {
    const e = setup();
    await asset(e, "ana");
    for (const p of ["/library/all", "/library/export", "/library/download", "/library.zip", "/library/zip", "/library/dump", "/library/a-x/versions", "/library/a-x/download"]) expect((await call(e, "GET", p)).status, p).toBe(404);
    for (const m of ["POST", "PUT", "DELETE", "PATCH"]) expect((await call(e, m, "/library", {}, "ana")).status, m).toBe(405);
  });
  it("a removed or disabled-owner asset is not listed or served", async () => {
    const e = setup();
    const gone = await asset(e, "ana");
    const off = await asset(e, "bob");
    e.db.raw.exec(`UPDATE users SET disabled_at = 'x' WHERE id = 'bob'`);
    e.db.raw.exec(`UPDATE assets SET removed_at = 'x' WHERE post_id = '${gone}'`);
    expect((await list(e)).assets).toEqual([]);
    expect((await call(e, "GET", `/library/a-${gone}`)).status).toBe(404);
    expect((await call(e, "GET", `/library/a-${off}`)).status).toBe(404);
  });
});

describe("GET /library/:id", () => {
  it("opens one asset with its glb URL, licence link, versions and credit; a withdrawn one is the owner's only", async () => {
    const e = setup();
    const id = await asset(e, "ana", { title: "Teapot", license: "CC0-1.0" });
    const r = (await (await call(e, "GET", `/library/a-${id}`)).json()) as Record<string, unknown>;
    expect(r).toMatchObject({ id: `a-${id}`, glb_url: expect.stringMatching(/model\.glb$/), licence_url: "https://creativecommons.org/publicdomain/zero/1.0/", credit_line: "Teapot by ana, CC0 1.0", versions: [{ version: 1, licence: "CC0-1.0" }] });
    expect(JSON.stringify(r)).not.toMatch(/uploads\/|original/);
    const v = ((await (await call(e, "GET", `/posts/${id}`, undefined, "ana")).json()) as { version: number }).version;
    await call(e, "PATCH", `/posts/${id}`, { version: v, library: { add: false } }, "ana");
    expect((await call(e, "GET", `/library/a-${id}`)).status).toBe(404);
    expect((await call(e, "GET", `/library/a-${id}`, undefined, "ana")).status).toBe(200);
    expect((await call(e, "GET", "/library/a-nope")).status).toBe(404);
  });
});

describe("limits", () => {
  it("the hourly glb fetch limit per address is 429 with Retry-After", async () => {
    const e = setup();
    const id = await asset(e, "ana");
    for (let i = 0; i < LIBRARY.fetchesPerHour.ip; i++) expect((await call(e, "GET", `/library/a-${id}`)).status).toBe(200);
    const r = await call(e, "GET", `/library/a-${id}`);
    expect(r.status).toBe(429);
    expect(await code(r.clone())).toBe("rate_limited");
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await call(e, "GET", `/library/a-${id}`, undefined, undefined, "9.9.9.9")).status).toBe(200); // another address is unaffected
  });
  it("a signed-in caller is held to the account limit too, from several addresses", async () => {
    const e = setup();
    const id = await asset(e, "ana");
    e.db.raw.prepare("INSERT INTO rate_limits (key, window_start, hits) VALUES ('lf:u:bob', ?, ?)").run(Math.floor(T0 / 1000 / 3600) * 3600, LIBRARY.fetchesPerHour.account);
    expect((await call(e, "GET", `/library/a-${id}`, undefined, "bob", "2.2.2.2")).status).toBe(429);
  });
  it("distinct assets per day are capped, repeats of one asset are not distinct", async () => {
    const e = setup();
    const id = await asset(e, "ana");
    const day = new Date(T0).toISOString().slice(0, 10);
    const ins = e.db.raw.prepare("INSERT INTO library_fetches (actor, day, asset_id) VALUES (?, ?, ?)");
    for (let i = 0; i < LIBRARY.distinctPerDay.ip; i++) ins.run("ip:3.3.3.3", day, `a-other${i}`);
    expect((await call(e, "GET", `/library/a-${id}`, undefined, undefined, "3.3.3.3")).status).toBe(429);
    ins.run("ip:3.3.3.3", day, `a-${id}`); // already fetched today: not a new distinct asset
    expect((await call(e, "GET", `/library/a-${id}`, undefined, undefined, "3.3.3.3")).status).toBe(200);
  });
  it("listing is limited per minute per address, and 404s do not count as fetches", async () => {
    const e = setup();
    for (let i = 0; i < LIBRARY.listPerMinute.ip; i++) expect((await call(e, "GET", "/library")).status).toBe(200);
    expect((await call(e, "GET", "/library")).status).toBe(429);
    for (let i = 0; i < 130; i++) await call(e, "GET", "/library/a-nope", undefined, undefined, "4.4.4.4");
    expect(q(e, "SELECT * FROM rate_limits WHERE key = 'lf:ip:4.4.4.4'")).toEqual([]);
  });
});

describe("takedown", () => {
  it("a report takedown removes the library entry, a restore brings the row back (files do not)", async () => {
    const e = setup();
    const id = await asset(e, "ana");
    expect((await call(e, "POST", `/posts/${id}/report`, { reason: "copyright" }, "bob")).status).toBe(201);
    const rep = q(e, "SELECT id FROM reports")[0]!.id;
    expect((await call(e, "POST", `/admin/reports/${rep}/resolve`, { action: "takedown" }, "root")).status).toBe(200);
    expect(q(e, "SELECT removed_at IS NOT NULL AS r FROM assets")).toEqual([{ r: 1 }]);
    expect((await list(e)).assets).toEqual([]);
    expect((await call(e, "GET", `/library/a-${id}`)).status).toBe(404);
    expect((await call(e, "POST", `/admin/posts/${id}/restore`, {}, "root")).status).toBe(200);
    expect(q(e, "SELECT removed_at FROM assets")).toEqual([{ removed_at: null }]);
  });
  it("an asset in the library can be reported like any post", async () => {
    const e = setup();
    const id = await asset(e, "ana", { library: { add: true, feed: false } });
    expect((await call(e, "POST", `/posts/${id}/report`, { reason: "spam" }, "bob")).status).toBe(201);
  });
});

describe("?agents=hide uses created_by (TRI-113)", () => {
  it("drops an asset an agent published as a group, keeps one a human published as it", async () => {
    const e = setup();
    for (const u of ["ana", "cy"]) e.db.raw.exec(`INSERT INTO users (id, handle, display_name) VALUES ('${u}', '${u}', '${u}')`);
    expect((await call(e, "POST", "/groups", { name: "Studio One" }, "ana")).status).toBe(201);
    expect((await call(e, "PUT", "/groups/studio-one/members/bot", {}, "ana")).status).toBe(201);
    expect((await call(e, "PUT", "/groups/studio-one/members/cy", {}, "ana")).status).toBe(201);
    const bots = await asset(e, "bot", { group_id: "studio-one", title: "Bot made" });
    const human = await asset(e, "cy", { group_id: "studio-one", title: "Human made" });
    expect(ids(await list(e)).sort()).toEqual([`a-${bots}`, `a-${human}`].sort());
    expect(ids(await list(e, "?agents=hide"))).toEqual([`a-${human}`]);
  });
});
