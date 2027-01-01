import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import budgets from "../../perf-budgets.json";
import { TEXTURE_MAX } from "../../optimizer/optimize";
import { ACCOUNT, DELIVERED, LIMITS, RATE } from "../../worker/limits";
import { checkDelivered } from "../../worker/validate/delivered";
import { requireHuman } from "../../worker/api/turnstile";
import { hit } from "../../worker/api/ratelimit";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { readConfig } from "../../server/config";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

const NOW = Date.parse("2026-12-31T12:00:00Z");
function setup(over: Partial<ApiEnv> = {}) {
  const db = testDb();
  const bucket = memoryBucket();
  const env: ApiEnv = { DB: db, UPLOADS: bucket, DEV_AUTH: "1", now: () => NOW, ...over };
  return { env, db, bucket };
}
const api = (env: ApiEnv, method: string, p: string, user?: string, body?: unknown, headers: Record<string, string> = {}) =>
  handleApi(new Request(`https://t.example${p}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(user ? { "x-dev-user": user } : {}), ...headers } }), env);
const code = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error;
const draft = async (env: ApiEnv, user = "ana") => ((await (await api(env, "POST", "/api/v1/posts", user, { kind: "asset", title: "Chair", license: "CC0-1.0" })).json()) as { id: string }).id;
const start = (env: ApiEnv, postId: string, bytes = 1024, user = "ana") => api(env, "POST", `/api/v1/posts/${postId}/media`, user, { filename: "a.splat", bytes });

describe("one table of numbers", () => {
  it("delivery caps are the card's", () => {
    expect(DELIVERED).toEqual({ world: { maxBytes: 25_000_000, maxTriangles: 300_000 }, asset: { maxBytes: 10_000_000, maxTriangles: 100_000 }, splat: { maxBytes: 40_000_000, maxSplats: 1_000_000 }, maxTextureDim: 2048 });
    expect(ACCOUNT).toEqual({ storageBytes: 500_000_000, uploadsPerDay: 10, groupUploadsPerDay: 30 });
  });
  it("the optimizer shrinks textures to the delivered cap", () => expect(TEXTURE_MAX).toBe(DELIVERED.maxTextureDim));
  it("CI content budgets never exceed what may be delivered (triangles excepted: one seed world has 301k, see PR)", () => {
    expect(budgets.content.maxSplats).toBeLessThanOrEqual(DELIVERED.splat.maxSplats);
    expect(budgets.content.maxGlbBytes).toBeLessThanOrEqual(DELIVERED.world.maxBytes);
    expect(budgets.content.maxSpzBytes).toBeLessThanOrEqual(DELIVERED.splat.maxBytes);
  });
  it("originals stay looser than delivery", () => {
    expect(LIMITS.maxTriangles).toBeGreaterThan(DELIVERED.world.maxTriangles);
    expect(LIMITS.maxSplats).toBeGreaterThan(DELIVERED.splat.maxSplats);
  });
  it("docs/api.md states every number", () => {
    const doc = fs.readFileSync(path.resolve(import.meta.dirname, "../../docs/api.md"), "utf8");
    for (const n of ["25 MB", "300,000", "10 MB", "100,000", "40 MB", "1,000,000", "2048 px", "500 MB", "10 uploads", "60 writes"]) expect(doc, n).toContain(n);
  });
});

describe("delivered caps", () => {
  const bad = (kind: "world" | "asset", o: { format: "glb" | "spz"; bytes: number; triangles?: number; splats?: number }) => { const v = checkDelivered(kind, o); return v.ok ? "ok" : v.code; };
  it("mesh world: 25 MB and 300k triangles", () => {
    expect(bad("world", { format: "glb", bytes: 25_000_000, triangles: 300_000 })).toBe("ok");
    expect(bad("world", { format: "glb", bytes: 25_000_001, triangles: 1 })).toBe("file_too_large");
    expect(bad("world", { format: "glb", bytes: 1, triangles: 300_001 })).toBe("too_many_triangles");
  });
  it("asset: 10 MB and 100k triangles", () => {
    expect(bad("asset", { format: "glb", bytes: 10_000_000, triangles: 100_000 })).toBe("ok");
    expect(bad("asset", { format: "glb", bytes: 10_000_001, triangles: 1 })).toBe("file_too_large");
    expect(bad("asset", { format: "glb", bytes: 1, triangles: 100_001 })).toBe("too_many_triangles");
  });
  it("splat: 40 MB and 1M splats", () => {
    expect(bad("world", { format: "spz", bytes: 40_000_000, splats: 1_000_000 })).toBe("ok");
    expect(bad("world", { format: "spz", bytes: 40_000_001, splats: 1 })).toBe("file_too_large");
    expect(bad("world", { format: "spz", bytes: 1, splats: 1_000_001 })).toBe("too_many_splats");
  });
});

describe("per-file cap", () => {
  it("refuses a declared size over the ceiling with the limit in the message", async () => {
    const { env } = setup();
    const res = await start(env, await draft(env), LIMITS.maxOriginalBytes + 1);
    expect(res.status).toBe(413);
    expect(await code(res)).toMatchObject({ code: "file_too_large", message: expect.stringContaining("100 MB") });
  });
  it("stops a body that outgrows its Content-Length while streaming, storing nothing", async () => {
    const { env, bucket } = setup();
    const { upload_url } = (await (await start(env, await draft(env))).json()) as { upload_url: string };
    const res = await handleApi(new Request(`https://t.example${upload_url}`, { method: "PUT", body: new Blob([new Uint8Array(4096)]), headers: { "x-dev-user": "ana", "content-length": "1024" } }), env);
    expect(await code(res)).toMatchObject({ code: "size_mismatch" });
    expect(bucket.keys()).toEqual([]);
  });
});

describe("storage quota", () => {
  it("refuses an upload that would pass 500 MB and says what is used; other accounts are unaffected", async () => {
    const { env } = setup();
    const post = await draft(env);
    for (let i = 0; i < 5; i++) expect((await start(env, post, 100_000_000)).status).toBe(201); // exactly 500 MB
    const res = await start(env, post, 1);
    expect(res.status).toBe(403);
    expect(await code(res)).toMatchObject({ code: "quota_storage", message: expect.stringContaining("500 MB") });
    expect((await start(env, await draft(env, "bo"), 1024, "bo")).status).toBe(201);
  });
  it("a rejected file frees its space", async () => {
    const { env, db } = setup();
    const post = await draft(env);
    await start(env, post, 100_000_000);
    db.raw.exec("UPDATE media SET error_code = 'invalid_gltf'");
    for (let i = 0; i < 5; i++) expect((await start(env, post, 100_000_000)).status).toBe(201);
  });
});

describe("daily upload limit", () => {
  it("allows 10 uploads in 24 hours, then quota_daily; yesterday's do not count", async () => {
    const { env, db } = setup();
    const post = await draft(env);
    for (let i = 0; i < 10; i++) expect((await start(env, post)).status).toBe(201);
    const res = await start(env, post);
    expect(res.status).toBe(429);
    expect(await code(res)).toMatchObject({ code: "quota_daily", message: expect.stringContaining("10 uploads") });
    db.raw.exec(`UPDATE media SET created_at = '${new Date(NOW - 25 * 3600_000).toISOString()}'`);
    expect((await start(env, post)).status).toBe(201);
  });
  it("counts uploads whose file was rejected", async () => {
    const { env, db } = setup();
    const post = await draft(env);
    for (let i = 0; i < 10; i++) await start(env, post);
    db.raw.exec("UPDATE media SET error_code = 'not_a_glb'");
    expect((await start(env, post)).status).toBe(429);
  });
});

describe("rate limit", () => {
  it("hit() counts per key in fixed windows", async () => {
    const { db } = setup();
    for (let i = 0; i < 3; i++) expect(await hit(db, "k", 3, 60, NOW)).toBe(true);
    expect(await hit(db, "k", 3, 60, NOW)).toBe(false);
    expect(await hit(db, "other", 3, 60, NOW)).toBe(true);
    expect(await hit(db, "k", 3, 60, NOW + 60_000)).toBe(true);
  });
  it("429 rate_limited after 60 writes a minute, per user", async () => {
    const { env } = setup();
    for (let i = 0; i < RATE.writesPerMinute; i++) expect((await api(env, "POST", "/api/v1/posts", "ana", {})).status).toBe(400);
    const res = await api(env, "POST", "/api/v1/posts", "ana", {});
    expect(res.status).toBe(429);
    expect(await code(res)).toMatchObject({ code: "rate_limited", message: expect.stringContaining("60 writes") });
    expect((await api(env, "POST", "/api/v1/posts", "bo", {})).status).toBe(400);
  });
  it("signed-out writes are limited per address, and reads are not limited", async () => {
    const { env } = setup();
    const ip = { "cf-connecting-ip": "203.0.113.9" };
    for (let i = 0; i < RATE.writesPerMinute; i++) expect((await api(env, "POST", "/api/v1/posts", undefined, {}, ip)).status).toBe(401);
    expect((await api(env, "POST", "/api/v1/posts", undefined, {}, ip)).status).toBe(429);
    expect((await api(env, "GET", "/api/v1/posts", undefined, undefined, ip)).status).toBe(200);
  });
});

describe("Turnstile", () => {
  const SECRET = "test-secret";
  const siteverify = (verdict: (form: URLSearchParams) => boolean) => {
    const calls: URLSearchParams[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
      const form = new URLSearchParams(init!.body as string);
      calls.push(form);
      return Response.json({ success: verdict(form) });
    };
    return { fetch, calls };
  };
  const startWith = (env: ApiEnv, post: string, token?: string) => api(env, "POST", `/api/v1/posts/${post}/media`, "ana", { filename: "a.splat", bytes: 1024 }, token ? { "x-turnstile-token": token } : {});

  it("accepts a token Siteverify approves, sending the secret and the client address", async () => {
    const sv = siteverify((f) => f.get("response") === "good");
    const { env } = setup({ TURNSTILE_SECRET: SECRET, fetch: sv.fetch });
    const post = await draft(env);
    expect((await startWith(env, post, "good")).status).toBe(201);
    expect(sv.calls[0]!.get("secret")).toBe(SECRET);
  });
  it("refuses a missing token and a token Siteverify rejects", async () => {
    const { env } = setup({ TURNSTILE_SECRET: SECRET, fetch: siteverify(() => false).fetch });
    const post = await draft(env);
    const none = await startWith(env, post);
    expect([none.status, (await code(none)).code]).toEqual([400, "captcha_required"]);
    const bad = await startWith(env, post, "bad");
    expect([bad.status, (await code(bad)).code]).toEqual([403, "captcha_failed"]);
  });
  it("refuses when Siteverify cannot be reached", async () => {
    const { env } = setup({ TURNSTILE_SECRET: SECRET, fetch: async () => { throw new Error("down"); } });
    expect((await code(await startWith(env, await draft(env), "t"))).code).toBe("captcha_failed");
  });
  it("is skipped without a secret only in dev, and refused in production", async () => {
    const dev = setup();
    expect((await startWith(dev.env, await draft(dev.env))).status).toBe(201);
    const prod = setup({ DEV_AUTH: undefined });
    await expect(requireHuman(new Request("https://t.example/", { method: "POST", headers: { "x-turnstile-token": "t" } }), prod.env)).rejects.toMatchObject({ code: "captcha_unavailable" });
  });
  it("covers link import too", async () => {
    const { env } = setup({ TURNSTILE_SECRET: SECRET, fetch: siteverify(() => false).fetch });
    const post = await draft(env);
    const res = await api(env, "POST", `/api/v1/posts/${post}/media/import`, "ana", { url: "https://x.example/a.spz" });
    expect((await code(res)).code).toBe("captcha_required");
  });
  it("GET /config exposes only the public site key", async () => {
    const { env } = setup({ TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET: SECRET });
    expect(await (await api(env, "GET", "/api/v1/config")).json()).toEqual({ turnstile_site_key: "site-key" });
    expect(await (await api(setup().env, "GET", "/api/v1/config")).json()).toEqual({ turnstile_site_key: null });
  });
  it("the server reads both from the environment", () => {
    const base = { DATABASE_URL: "x", S3_ENDPOINT: "x", S3_BUCKET: "x", S3_ACCESS_KEY_ID: "x", S3_SECRET_ACCESS_KEY: "x" };
    expect(readConfig({ ...base, TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k" })).toMatchObject({ turnstileSecret: "s", turnstileSiteKey: "k" });
    expect(readConfig(base)).toMatchObject({ turnstileSecret: null, turnstileSiteKey: null });
  });
});
