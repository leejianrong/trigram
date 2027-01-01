import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { handleRequest } from "../../worker/app";
import { readConfig } from "../../server/config";
import { bootstrapGarage } from "../../server/garageBootstrap";
import { createHttpServer } from "../../server/http";
import { migrate } from "../../server/migrate";
import { pgDb, toPgSql } from "../../server/pg";
import { isPrivateIp } from "../../server/safeFetch";
import { s3Bucket } from "../../server/s3";
import { staticAssets } from "../../server/static";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

describe("toPgSql", () => {
  it("numbers plain placeholders in order and keeps explicit numbers", () => {
    expect(toPgSql("INSERT INTO t (a, b) VALUES (?, ?)")).toBe("INSERT INTO t (a, b) VALUES ($1, $2)");
    expect(toPgSql("SELECT ?2, ?1")).toBe("SELECT $2, $1");
  });
});

describe("pgDb", () => {
  it("runs the handlers' SQL through a pool: first, all and run", async () => {
    const seen: [string, unknown[] | undefined][] = [];
    const db = pgDb({ query: async (sql, v) => (seen.push([sql, v]), { rows: [{ id: "a" }, { id: "b" }], rowCount: 2 }) });
    expect(await db.prepare("SELECT * FROM posts WHERE id = ?").bind("a").first()).toEqual({ id: "a" });
    expect((await db.prepare("SELECT * FROM posts LIMIT ?").bind(5).all()).results).toHaveLength(2);
    expect((await db.prepare("UPDATE posts SET title = ? WHERE id = ?").bind("t", "a").run()).meta.changes).toBe(2);
    expect(seen[0]).toEqual(["SELECT * FROM posts WHERE id = $1", ["a"]]);
  });
  it("first() is null when nothing matches", async () => {
    expect(await pgDb({ query: async () => ({ rows: [], rowCount: 0 }) }).prepare("SELECT 1").first()).toBeNull();
  });
});

describe("migrate", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-"));
  fs.writeFileSync(path.join(dir, "0002_b.sql"), "SELECT 2");
  fs.writeFileSync(path.join(dir, "0001_a.sql"), "SELECT 1");
  fs.writeFileSync(path.join(dir, "notes.txt"), "ignored");
  it("applies new files in name order inside transactions, skips applied ones, always unlocks", async () => {
    const log: string[] = [];
    const client = { query: async (sql: string) => (log.push(sql.split(" ").slice(0, 2).join(" ")), { rows: sql.startsWith("SELECT name") ? [{ name: "0001_a.sql" }] : [], rowCount: 0 }) };
    expect(await migrate(client, dir)).toEqual(["0002_b.sql"]);
    expect(log).toEqual(["SELECT pg_advisory_lock($1)", "CREATE TABLE", "SELECT name", "BEGIN", "SELECT 2", "INSERT INTO", "COMMIT", "SELECT pg_advisory_unlock($1)"]);
  });
  it("rolls back and names the file that failed", async () => {
    const log: string[] = [];
    const client = { query: async (sql: string) => { log.push(sql.slice(0, 8)); if (sql === "SELECT 1") throw new Error("boom"); return { rows: [], rowCount: 0 }; } };
    await expect(migrate(client, dir)).rejects.toThrow("migration 0001_a.sql failed: boom");
    expect(log).toContain("ROLLBACK");
    expect(log.at(-1)).toBe("SELECT p"); // unlock
  });
});

describe("static assets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dist-"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "index.html"), "<html>app</html>");
  fs.writeFileSync(path.join(dir, "assets", "app-abc.js"), "1");
  fs.writeFileSync(path.join(dir, "sw.js"), "2");
  fs.writeFileSync(path.join(dir, "favicon.svg"), "<svg/>");
  fs.writeFileSync(path.join(path.dirname(dir), "secret.txt"), "private");
  const a = staticAssets(dir);
  const get = (p: string, method = "GET") => a.fetch(new Request(`https://t.example${p}`, { method }));
  it("serves files with the right type and cache rules", async () => {
    const js = await get("/assets/app-abc.js");
    expect([js.status, js.headers.get("content-type"), js.headers.get("cache-control")]).toEqual([200, "text/javascript; charset=utf-8", "public, max-age=31536000, immutable"]);
    expect((await get("/sw.js")).headers.get("cache-control")).toBe("no-cache");
    expect((await get("/favicon.svg")).headers.get("content-type")).toBe("image/svg+xml");
    expect(await (await get("/")).text()).toBe("<html>app</html>");
    expect((await get("/", "HEAD")).body).toBeNull();
  });
  it("opens the app for client-side routes but 404s a missing file", async () => {
    expect(await (await get("/explore")).text()).toBe("<html>app</html>");
    expect((await get("/explore")).headers.get("cache-control")).toBe("no-cache");
    expect((await get("/nope.png")).status).toBe(404);
  });
  it("cannot be walked out of the app folder", async () => {
    for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/assets/../../secret.txt", "/%00", "/%zz"]) {
      const r = await get(p);
      expect(r.status, p).not.toBe(200);
      expect(await r.text(), p).not.toContain("private");
    }
  });
});

describe("isPrivateIp", () => {
  it("blocks private, loopback, link-local and metadata addresses, v4 and v6", () => {
    for (const ip of ["10.0.0.1", "192.168.1.5", "172.16.0.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:a00:1", "64:ff9b::a00:1", "2002:a00:1::", "ff02::1", "not-an-ip"]) expect(isPrivateIp(ip), ip).toBe(true);
  });
  it("allows ordinary public addresses", () => {
    for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "::ffff:5db8:d822"]) expect(isPrivateIp(ip), ip).toBe(false);
  });
});

describe("readConfig", () => {
  const ok = { DATABASE_URL: "postgres://x", S3_ENDPOINT: "http://garage:3900", S3_BUCKET: "uploads", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" };
  it("names every missing setting at once", () => {
    expect(() => readConfig({})).toThrow("DATABASE_URL, S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY");
  });
  it("has working defaults", () => {
    expect(readConfig(ok)).toMatchObject({ port: 8080, distDir: "dist", devAuth: false, publicOrigin: null, s3: { region: "garage" } });
  });
  it("reads the optimizer address and media bucket, and wants both or neither", () => {
    expect(readConfig(ok)).toMatchObject({ optimizerUrl: null, mediaBucket: null });
    expect(readConfig({ ...ok, OPTIMIZER_URL: "http://opt:8081/", MEDIA_BUCKET: "media" })).toMatchObject({ optimizerUrl: "http://opt:8081", mediaBucket: "media" });
    expect(() => readConfig({ ...ok, OPTIMIZER_URL: "http://opt:8081" })).toThrow("MEDIA_BUCKET");
  });
  it("refuses dev auth in production and a bad port", () => {
    expect(() => readConfig({ ...ok, DEV_AUTH: "1", NODE_ENV: "production" })).toThrow("DEV_AUTH");
    expect(() => readConfig({ ...ok, PORT: "abc" })).toThrow("PORT");
  });
});

describe("s3Bucket", () => {
  const calls: { method: string; url: string; headers: Headers }[] = [];
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    calls.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.url.includes("missing")) return new Response("", { status: 404 });
    return new Response(req.method === "GET" ? "abc" : null, { status: 200, headers: { "content-length": "3" } });
  }) as typeof fetch;
  const b = s3Bucket({ endpoint: "http://garage:3900/", bucket: "uploads", accessKeyId: "AK", secretAccessKey: "SK", region: "garage" }, fake);
  it("signs path-style requests and sends the stream's size", async () => {
    await b.put("uploads/p1/m 1/original.glb", new Blob(["abc"]).stream(), { size: 3, httpMetadata: { contentType: "model/gltf-binary" } });
    const c = calls.at(-1)!;
    expect([c.method, c.url]).toEqual(["PUT", "http://garage:3900/uploads/uploads/p1/m%201/original.glb"]);
    expect(c.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/garage\/s3\/aws4_request/);
    expect([c.headers.get("content-length"), c.headers.get("x-amz-content-sha256")]).toEqual(["3", "UNSIGNED-PAYLOAD"]);
    await expect(b.put("k", new Blob(["abc"]).stream())).rejects.toThrow("size");
  });
  it("talks to Cloudflare R2: region auto, path-style, no checksum trailer or aws-chunked framing", async () => {
    const r2 = s3Bucket({ endpoint: "https://acct.r2.cloudflarestorage.com", bucket: "trigram-uploads", accessKeyId: "AK", secretAccessKey: "SK", region: "auto" }, fake);
    await r2.put("p1/m1/original.glb", new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "model/gltf-binary" } });
    const c = calls.at(-1)!;
    expect(c.url).toBe("https://acct.r2.cloudflarestorage.com/trigram-uploads/p1/m1/original.glb");
    expect(c.headers.get("authorization")).toMatch(/Credential=AK\/\d{8}\/auto\/s3\/aws4_request/);
    expect([...c.headers.keys()].filter((h) => h.startsWith("x-amz-checksum") || h.startsWith("x-amz-sdk-checksum") || h === "content-encoding" || h === "x-amz-trailer")).toEqual([]);
    expect(c.headers.get("x-amz-content-sha256")).not.toMatch(/STREAMING/);
  });
  it("heads, ranges, deletes, and treats 404 as absent", async () => {
    expect(await b.head("k")).toEqual({ size: 3 });
    expect(await b.head("missing")).toBeNull();
    expect(await b.get("missing")).toBeNull();
    const r = await b.get("k", { range: { offset: 10, length: 5 } });
    expect(calls.at(-1)!.headers.get("range")).toBe("bytes=10-14");
    expect(new TextDecoder().decode(await r!.arrayBuffer())).toBe("abc");
    await b.delete("k");
    expect(calls.at(-1)!.method).toBe("DELETE");
  });
});

describe("the node server", () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "dist2-"));
  fs.writeFileSync(path.join(dist, "index.html"), "<html>app</html>");
  const db = testDb();
  const env = { DB: db, UPLOADS: memoryBucket(), ASSETS: staticAssets(dist), DEV_AUTH: "1" };
  let ready = true;
  const server = createHttpServer({ handler: (r) => handleRequest(r, env), ready: async () => { if (!ready) throw new Error("down"); }, publicOrigin: null });
  const started = new Promise<string>((res) => server.listen(0, "127.0.0.1", () => res(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  afterAll(() => void server.close());
  it("reports health and readiness", async () => {
    const base = await started;
    expect((await fetch(base + "/healthz")).status).toBe(200);
    expect((await fetch(base + "/readyz")).status).toBe(200);
    ready = false;
    expect((await fetch(base + "/readyz")).status).toBe(503);
  });
  it("serves the app, the API and an upload end to end", async () => {
    const base = await started;
    expect(await (await fetch(base + "/explore")).text()).toBe("<html>app</html>");
    const post = await (await fetch(base + "/api/v1/posts", { method: "POST", headers: { "x-dev-user": "ana" }, body: JSON.stringify({ kind: "asset", title: "Cube", license: "CC0-1.0" }) })).json() as { id: string };
    expect(post.id).toBeTruthy();
    const media = await (await fetch(`${base}/api/v1/posts/${post.id}/media`, { method: "POST", headers: { "x-dev-user": "ana" }, body: JSON.stringify({ filename: "a.glb", bytes: 4 }) })).json() as { upload_url: string };
    const bad = await fetch(base + media.upload_url, { method: "PUT", headers: { "x-dev-user": "ana" }, body: new Uint8Array([1, 2, 3, 4]) });
    expect(bad.status).toBe(422); // four bytes are not a glb: the validator rejects it
    expect((await bad.json() as { error: { code: string } }).error.code).toBe("not_a_glb");
  });
});

describe("safeFetch", () => {
  it("refuses a name that resolves to a private address, before any connection", async () => {
    const { safeFetch } = await import("../../server/safeFetch");
    await expect(safeFetch("https://localhost/a.glb")).rejects.toThrow("blocked address");
  });
});

describe("garage bootstrap", () => {
  const cfg = { adminUrl: "http://g:3903", adminToken: "t", accessKeyId: "GK" + "a".repeat(24), secretAccessKey: "b".repeat(64), zone: "home", capacityBytes: 1e9, buckets: ["uploads"], publicBuckets: ["media"] };
  /** A small stateful stand-in for Garage's admin API v1, answering the way the real one does (checked against v1.0.1). */
  const fakeGarage = () => {
    const st = { layoutVersion: 0, roles: [] as { id: string }[], staged: false, keys: new Set<string>(), buckets: new Map<string, { id: string; websiteAccess: boolean; allowed: Set<string> }>(), calls: [] as string[], up: 0 };
    const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input));
      const m = `${init?.method ?? "GET"} ${u.pathname}`;
      st.calls.push(m);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      const res = (s: number, j: unknown) => new Response(JSON.stringify(j), { status: s });
      if (new Headers(init?.headers).get("authorization") !== "Bearer t") return res(403, {});
      if (m === "GET /v1/status") return st.up++ < 2 ? res(503, {}) : res(200, { node: "n1" });
      if (m === "GET /v1/layout") return res(200, { version: st.layoutVersion, roles: st.roles });
      if (m === "POST /v1/layout") return (st.staged = true, res(200, {}));
      if (m === "POST /v1/layout/apply") return body.version === st.layoutVersion + 1 && st.staged ? (st.layoutVersion++, st.roles.push({ id: "n1" }), res(200, {})) : res(400, {});
      if (m === "GET /v1/key") return st.keys.has(u.searchParams.get("id")!) ? res(200, {}) : res(400, { message: "Access key not found" });
      if (m === "POST /v1/key/import") return (st.keys.add(body.accessKeyId), res(200, {}));
      if (m === "GET /v1/bucket") { const b = st.buckets.get(u.searchParams.get("globalAlias")!); return b ? res(200, b) : res(404, { code: "NoSuchBucket" }); }
      if (m === "POST /v1/bucket") { const b = { id: "id-" + body.globalAlias, websiteAccess: false, allowed: new Set<string>() }; st.buckets.set(body.globalAlias, b); return res(200, b); }
      if (m === "POST /v1/bucket/allow") { [...st.buckets.values()].find((b) => b.id === body.bucketId)!.allowed.add(body.accessKeyId); return res(200, {}); }
      if (m === "PUT /v1/bucket") { [...st.buckets.values()].find((b) => b.id === u.searchParams.get("id"))!.websiteAccess = body.websiteAccess.enabled; return res(200, {}); }
      return res(404, {});
    }) as typeof fetch;
    return { st, doFetch };
  };
  const nap = async () => {};

  it("waits for Garage, then sets up layout, key and buckets", async () => {
    const { st, doFetch } = fakeGarage();
    await bootstrapGarage(cfg, doFetch, nap, () => {});
    expect(st.layoutVersion).toBe(1);
    expect(st.keys.has(cfg.accessKeyId)).toBe(true);
    expect([...st.buckets.keys()]).toEqual(["uploads", "media"]);
    expect(st.buckets.get("uploads")).toMatchObject({ websiteAccess: false });
    expect(st.buckets.get("media")).toMatchObject({ websiteAccess: true });
    expect([...st.buckets.values()].every((b) => b.allowed.has(cfg.accessKeyId))).toBe(true);
  });
  it("is safe to run again: nothing is staged, imported or created twice", async () => {
    const { st, doFetch } = fakeGarage();
    await bootstrapGarage(cfg, doFetch, nap, () => {});
    st.calls.length = 0;
    await bootstrapGarage(cfg, doFetch, nap, () => {});
    expect(st.calls.filter((c) => /^(POST \/v1\/(layout|key|bucket)$|POST \/v1\/layout\/apply|PUT)/.test(c))).toEqual([]);
    expect(st.layoutVersion).toBe(1);
  });
  it("fails clearly on a wrong admin token and when Garage never comes up", async () => {
    const { doFetch } = fakeGarage();
    await expect(bootstrapGarage({ ...cfg, adminToken: "wrong" }, doFetch, nap, () => {})).rejects.toThrow("did not become ready");
  });
  it("checks the key formats before talking to Garage", async () => {
    const { readBootstrapConfig } = await import("../../server/garageBootstrap");
    const env = { GARAGE_ADMIN_URL: "http://g", GARAGE_ADMIN_TOKEN: "t", S3_ACCESS_KEY_ID: cfg.accessKeyId, S3_SECRET_ACCESS_KEY: cfg.secretAccessKey };
    expect(readBootstrapConfig(env)).toMatchObject({ zone: "home", buckets: ["uploads"], publicBuckets: ["media"] });
    expect(() => readBootstrapConfig({ ...env, S3_ACCESS_KEY_ID: "nope" })).toThrow("GK");
    expect(() => readBootstrapConfig({})).toThrow("GARAGE_ADMIN_URL");
  });
});
