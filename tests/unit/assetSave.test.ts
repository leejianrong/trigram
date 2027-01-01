import { describe, expect, it, vi } from "vitest";
import { AssetApi, SaveError, assetIdOf, explainSave, issueLines, saveAsset, type Stage } from "../../src/studio/asset/save";
import { addPart, emptyDoc, type AssetDoc } from "../../src/studio/asset/model";

const doc = (): AssetDoc => { const e = addPart(emptyDoc("Mug"), "cylinder"); if (!e.ok) throw new Error(); return e.doc; };
const res = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A fake server: routes by method and path, records calls. */
function server(routes: Record<string, (body: unknown) => Response | Promise<Response>>) {
  const calls: { key: string; body: unknown }[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url.replace("/api/v1", "")}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const h = routes[key];
    if (!h) return res(404, { error: { code: "not_found", message: "x" } });
    return h(body);
  });
  return { api: new AssetApi(f as never, () => ({ "x-trigram-csrf": "1" })), calls, f };
}
const noSleep = () => Promise.resolve();

describe("save flow", () => {
  it("a new asset: POST the post, PUT the doc, poll until ok", async () => {
    let polls = 0;
    const { api, calls } = server({
      "POST /posts": () => res(201, { id: "p9" }),
      "PUT /assets/a-p9/doc": () => res(202, { asset_id: "a-p9", post_id: "p9", version: 1, compile: { status: "pending" } }),
      "GET /assets/a-p9/doc": () => res(200, { asset_id: "a-p9", version: 1, status: ++polls < 3 ? "pending" : "ok", asset_version: 1, doc: doc() }),
    });
    const stages: Stage[] = [], posts: string[] = [];
    const out = await saveAsset({ api, doc: doc(), postId: null, licence: "CC-BY-4.0", onStage: (s) => stages.push(s), onPost: (p) => posts.push(p), sleep: noSleep });
    expect(out).toEqual({ status: "ok", assetId: "a-p9", postId: "p9", assetVersion: 1, derived: false });
    expect(calls.map((c) => c.key)).toEqual(["POST /posts", "PUT /assets/a-p9/doc", "GET /assets/a-p9/doc", "GET /assets/a-p9/doc", "GET /assets/a-p9/doc"]);
    expect(calls[0]!.body).toEqual({ kind: "asset", title: "Mug", license: "CC-BY-4.0" });
    expect((calls[1]!.body as AssetDoc).parts).toHaveLength(1);
    expect(stages).toEqual(["creating", "saving", "compiling"]);
    expect(posts).toEqual(["p9"]);
  });
  it("an existing post is not created again; a failed compile carries the typed error text", async () => {
    const { api, calls } = server({
      "PUT /assets/a-p1/doc": () => res(202, { asset_id: "a-p1", post_id: "p1", version: 2 }),
      "GET /assets/a-p1/doc": () => res(200, { asset_id: "a-p1", version: 2, status: "failed", doc: doc(), error: { code: "over_budget", message: "Too many triangles.", suggestion: "Use fewer segments." } }),
    });
    const out = await saveAsset({ api, doc: doc(), postId: "p1", licence: "CC0-1.0", sleep: noSleep });
    expect(out).toMatchObject({ status: "failed", message: "Too many triangles. Use fewer segments." });
    expect(calls.some((c) => c.key === "POST /posts")).toBe(false);
  });
  it("someone else's asset: the answer says derived and names the new post", async () => {
    const { api } = server({
      "PUT /assets/a-orig/doc": () => res(202, { asset_id: "a-new1", post_id: "new1", version: 1, derived: true }),
      "GET /assets/a-new1/doc": () => res(200, { asset_id: "a-new1", version: 1, status: "ok", asset_version: 1, doc: doc() }),
    });
    const posts: string[] = [];
    const out = await saveAsset({ api, doc: doc(), postId: "orig", licence: "CC-BY-4.0", onPost: (p) => posts.push(p), sleep: noSleep });
    expect(out).toMatchObject({ status: "ok", postId: "new1", assetId: "a-new1", derived: true });
    expect(posts).toEqual(["new1"]);
  });
  it("polling is bounded and cancellable", async () => {
    let t = 0;
    const { api, f } = server({
      "PUT /assets/a-p1/doc": () => res(202, { asset_id: "a-p1", post_id: "p1", version: 1 }),
      "GET /assets/a-p1/doc": () => res(200, { asset_id: "a-p1", version: 1, status: "pending", doc: doc() }),
    });
    const out = await saveAsset({ api, doc: doc(), postId: "p1", licence: "CC0-1.0", sleep: async (ms) => void (t += ms), now: () => t, intervalMs: 2000, maxMs: 10_000 });
    expect(out.status).toBe("timeout");
    const gets = f.mock.calls.filter((c) => (c[1]?.method ?? "GET") === "GET").length;
    expect(gets).toBe(5);
    const ac = new AbortController();
    const out2 = await saveAsset({ api, doc: doc(), postId: "p1", licence: "CC0-1.0", signal: ac.signal, sleep: async () => ac.abort() });
    expect(out2.status).toBe("cancelled");
  });
});

describe("save errors in words", () => {
  const fail = async (status: number, body: unknown, headers?: Record<string, string>) => {
    const { api } = server({ "POST /posts": () => res(201, { id: "p1" }), "PUT /assets/a-p1/doc": () => res(status, body, headers) });
    return saveAsset({ api, doc: doc(), postId: null, licence: "CC-BY-4.0", sleep: noSleep }).then(() => { throw new Error("should fail"); }, (e: unknown) => e as SaveError);
  };
  it("422 carries the server's issues, which map to lines with the part id", async () => {
    const e = await fail(422, { error: { code: "asset_doc_invalid", message: "x", errors: [{ path: "parts[0].size[1]", message: "must be a finite number from 0.01 to 10 m" }, { path: "name", message: "bad" }] } });
    expect(e.kind).toBe("invalid");
    expect(e.issues).toHaveLength(2);
    expect(issueLines(doc(), e.issues)).toEqual(["p1 size[1]: must be a finite number from 0.01 to 10 m", "name: bad"]);
  });
  it("501 on the Worker says it needs the optimizer, and the post is kept for a retry", async () => {
    const posts: string[] = [];
    const { api } = server({ "POST /posts": () => res(201, { id: "p1" }), "PUT /assets/a-p1/doc": () => res(501, { error: { code: "not_supported", message: "no pod" } }) });
    const e = await saveAsset({ api, doc: doc(), postId: null, licence: "CC-BY-4.0", onPost: (p) => posts.push(p), sleep: noSleep }).catch((x: SaveError) => x);
    expect(e).toBeInstanceOf(SaveError);
    expect((e as SaveError).kind).toBe("optimizer");
    expect((e as SaveError).message).toMatch(/needs the optimizer/);
    expect(posts).toEqual(["p1"]);
  });
  it("429 keeps the asset and says when to try again", async () => {
    const e = await fail(429, { error: { code: "rate_limited", message: "slow" } }, { "retry-after": "120" });
    expect(e.kind).toBe("rate");
    expect(e.retryAfter).toBe(120);
    expect(e.message).toMatch(/Too many saves/);
  });
  it("401, 413, 403, 404 and a dropped connection", async () => {
    expect(explainSave(401, null).kind).toBe("auth");
    expect(explainSave(413, null).kind).toBe("too_big");
    expect(explainSave(403, { error: { code: "remix_not_allowed", message: "Remixing is off" } })).toMatchObject({ kind: "forbidden", message: "Remixing is off" });
    expect(explainSave(404, null).kind).toBe("gone");
    expect(explainSave(null, null).kind).toBe("offline");
    const api = new AssetApi((() => Promise.reject(new Error("net"))) as never, () => ({}));
    await expect(api.put(assetIdOf("p1"), doc())).rejects.toMatchObject({ kind: "offline" });
  });
  it("signedIn needs a real id, not an SPA fallback", async () => {
    const api = new AssetApi((async () => res(200, {})) as never, () => ({}));
    expect(await api.signedIn()).toBeNull();
    expect(await new AssetApi((async () => res(200, { id: "u1" })) as never, () => ({})).signedIn()).toBe("u1");
  });
  it("canEdit follows the API's can_edit, so a group's asset is 'mine' for a member who may edit it (TRI-113)", async () => {
    const at = (body: unknown, ok = true) => new AssetApi((async () => (ok ? res(200, body) : res(404, {}))) as never, () => ({}));
    expect(await at({ owner_id: "studio-one", can_edit: true }).canEdit("p1")).toBe(true);
    expect(await at({ owner_id: "studio-one", can_edit: false }).canEdit("p1")).toBe(false);
    expect(await at({ owner_id: "ana" }).canEdit("p1")).toBe(false); // older API or signed out: assume a copy
    expect(await at({}, false).canEdit("p1")).toBe(false);
  });
});
