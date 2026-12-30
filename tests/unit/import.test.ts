import { describe, expect, it } from "vitest";
import { isBlockedHost, parseImportUrl } from "../../worker/api/import";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";
import { makeGlb, meshJson } from "../helpers/glb";

type Reply = Response | ((url: string) => Response);
function setup(routes: Record<string, Reply>) {
  const calls: string[] = [];
  const bucket = memoryBucket();
  const fetchFake = async (input: string) => {
    calls.push(input);
    const r = routes[input];
    if (!r) throw new Error("unreachable");
    return typeof r === "function" ? r(input) : r.clone();
  };
  return { env: { DB: testDb(), UPLOADS: bucket, DEV_AUTH: "1", fetch: fetchFake } as ApiEnv, bucket, calls };
}
const file = (bytes: Uint8Array, headers: Record<string, string> = {}) => new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]), { headers: { "content-length": String(bytes.length), ...headers } });
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
const api = (env: ApiEnv, method: string, path: string, body?: unknown, user = "ana") =>
  handleApi(new Request(`https://t.example${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "x-dev-user": user } }), env);
async function draft(env: ApiEnv) {
  return ((await (await api(env, "POST", "/api/v1/posts", { kind: "world", title: "W", license: "CC0-1.0" })).json()) as { id: string }).id;
}
const imp = async (env: ApiEnv, url: unknown, user = "ana") => api(env, "POST", `/api/v1/posts/${await draft(env)}/media/import`, { url }, user);
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;

const GOOD = "https://files.example.com/garden.glb";
const glb = makeGlb(meshJson(100));

describe("blocked hosts", () => {
  it.each(["localhost", "app.localhost", "printer.local", "db.internal", "intranet", "metadata", "127.0.0.1", "127.9.9.9", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "198.18.0.1", "[::1]", "[fd00::1]"])("blocks %s", (h) => expect(isBlockedHost(h)).toBe(true));
  it.each(["files.example.com", "8.8.8.8", "172.32.0.1", "172.15.0.1", "100.63.0.1", "cdn.worldlabs.ai"])("allows %s", (h) => expect(isBlockedHost(h)).toBe(false));
  it("sees through alternative spellings of 127.0.0.1", () => {
    for (const raw of ["https://2130706433/a.glb", "https://0x7f.1/a.glb", "https://0177.0.0.1/a.glb", "https://127.1/a.glb"]) expect(() => parseImportUrl(raw), raw).toThrow(/not allowed/);
  });
});

describe("parseImportUrl", () => {
  it("accepts a direct https file link and ignores the query string", () => expect(parseImportUrl("https://files.example.com/a/b.spz?sig=abc&exp=1").pathname).toBe("/a/b.spz"));
  it.each([
    ["http://files.example.com/a.glb", "blocked_url"],
    ["https://user:pw@files.example.com/a.glb", "blocked_url"],
    ["https://files.example.com:8443/a.glb", "blocked_url"],
    ["https://files.example.com/viewer", "unsupported_type"],
    ["https://files.example.com/a.exe", "unsupported_type"],
    ["ftp://files.example.com/a.glb", "blocked_url"],
    ["not a url", "invalid_body"],
  ])("refuses %s", (u, c) => expect(() => parseImportUrl(u)).toThrow(expect.objectContaining({ code: c })));
  it("tells creators to export from viewer-only services", () => {
    for (const u of ["https://poly.cam/capture/123", "https://lumalabs.ai/capture/abc", "https://marble.worldlabs.ai/world/xyz"]) expect(() => parseImportUrl(u), u).toThrow(expect.objectContaining({ code: "unsupported_link" }));
  });
  it("still takes a real file link from those hosts", () => expect(parseImportUrl("https://cdn.worldlabs.ai/exports/w.spz?X-Signature=1").pathname).toBe("/exports/w.spz"));
});

describe("importing over the API", () => {
  it("fetches a public file into the private bucket and records it", async () => {
    const { env, bucket, calls } = setup({ [GOOD]: file(glb) });
    const res = await imp(env, GOOD);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ bytes: glb.length, uploaded_at: expect.any(String) });
    expect(calls).toEqual([GOOD]);
    expect(bucket.keys()).toHaveLength(1);
    expect(bucket.keys()[0]).toMatch(/^uploads\/.+\/original\.glb$/);
  });

  it("follows a redirect to another public host", async () => {
    const { env, bucket } = setup({ [GOOD]: redirect("https://cdn.example.net/garden.glb"), "https://cdn.example.net/garden.glb": file(glb) });
    expect((await imp(env, GOOD)).status).toBe(201);
    expect(bucket.keys()).toHaveLength(1);
  });

  it.each(["http://169.254.169.254/latest/meta-data/x.glb", "https://127.0.0.1/a.glb", "https://10.1.2.3/a.glb", "https://intranet/a.glb"])("refuses a redirect to %s and never calls it", async (target) => {
    const { env, bucket, calls } = setup({ [GOOD]: redirect(target) });
    const res = await imp(env, GOOD);
    expect([res.status, await code(res)]).toEqual([400, "blocked_url"]);
    expect(calls).toEqual([GOOD]);
    expect(bucket.keys()).toEqual([]);
  });

  it("gives up on redirect loops", async () => {
    const { env } = setup({ [GOOD]: redirect(GOOD) });
    expect(await code(await imp(env, GOOD))).toBe("import_failed");
  });

  it("refuses the link itself when it is private, without fetching", async () => {
    const { env, calls } = setup({});
    expect(await code(await imp(env, "https://192.168.0.10/a.glb"))).toBe("blocked_url");
    expect(calls).toEqual([]);
  });

  it("refuses a web page, an unknown size, and an oversize file", async () => {
    expect(await code(await imp(setup({ [GOOD]: file(glb, { "content-type": "text/html" }) }).env, GOOD))).toBe("unsupported_link");
    expect(await code(await imp(setup({ [GOOD]: new Response(new Blob([glb as Uint8Array<ArrayBuffer>])) }).env, GOOD))).toBe("import_failed");
    expect(await code(await imp(setup({ [GOOD]: new Response("x", { headers: { "content-length": String(200 * 1024 * 1024) } }) }).env, GOOD))).toBe("file_too_large");
  });

  it("stops a server that sends more than it declared", async () => {
    const { env, bucket } = setup({ [GOOD]: new Response(new Blob([glb as Uint8Array<ArrayBuffer>, new Uint8Array(500)]), { headers: { "content-length": String(glb.length) } }) });
    const res = await imp(env, GOOD);
    expect(res.ok).toBe(false);
    expect(bucket.keys()).toEqual([]);
  });

  it("runs the validator on what it fetched", async () => {
    const evil = makeGlb(meshJson(10, { buffers: [{ byteLength: 1, uri: "https://evil.example/x" }] }));
    const { env, bucket } = setup({ [GOOD]: file(evil) });
    const res = await imp(env, GOOD);
    expect([res.status, await code(res)]).toEqual([422, "external_uri"]);
    expect(bucket.keys()).toEqual([]);
  });

  it("only the post owner can import, and an unreachable link is a 502", async () => {
    const { env } = setup({});
    const id = await draft(env);
    expect(await code(await api(env, "POST", `/api/v1/posts/${id}/media/import`, { url: GOOD }, "bob"))).toBe("forbidden");
    expect((await api(env, "POST", `/api/v1/posts/${id}/media/import`, { url: GOOD })).status).toBe(502);
  });
});
