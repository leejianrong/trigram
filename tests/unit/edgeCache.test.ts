import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../worker/app";
import { MANIFEST_CACHE_CONTROL, MEDIA_CACHE_CONTROL } from "../../worker/cache";
import { staticAssets } from "../../server/static";
import { fakeStore, inProcessPod, url } from "../helpers/objectStore";

// TRI-52: what the origin tells Cloudflare and browsers. Media lives on Garage (its own hostname), so the rules the app controls are the
// publish headers, the built app, and the API.
describe("media cache headers", () => {
  it("are one year and immutable; the manifest is short because it is mutable", () => {
    expect(MEDIA_CACHE_CONTROL).toBe("public, max-age=31536000, immutable");
    expect(MANIFEST_CACHE_CONTROL).toBe("public, max-age=60, stale-while-revalidate=300");
  });
  it("the optimizer publishes the model and poster with the immutable header", async () => {
    const { fetch, uploads } = fakeStore();
    await uploads.put("uploads/p/m/original.glb", new Uint8Array(fs.readFileSync(path.resolve(import.meta.dirname, "../fixtures/sphere.glb"))));
    const puts: Record<string, string>[] = [];
    const spy = ((u: string, init: RequestInit = {}) => (init.method === "PUT" && puts.push(init.headers as Record<string, string>), fetch(u, init))) as typeof fetch;
    const res = await inProcessPod(spy)({ filename: "a.glb", kind: "asset", originalUrl: url("uploads", "uploads/p/m/original.glb"), modelUrl: url("media", "media/p/m/model.glb"), posterUrl: url("media", "media/p/m/poster.webp") });
    expect(res.ok).toBe(true);
    expect(puts.map((h) => h["cache-control"])).toEqual([MEDIA_CACHE_CONTROL, MEDIA_CACHE_CONTROL]);
  });
});

describe("static assets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "index.html"), "<html/>");
  fs.writeFileSync(path.join(dir, "sw.js"), "sw");
  fs.writeFileSync(path.join(dir, "favicon.svg"), "<svg/>");
  fs.writeFileSync(path.join(dir, "assets", "app-abc.js"), "1");
  const a = staticAssets(dir);
  const get = (p: string, headers: Record<string, string> = {}) => a.fetch(new Request(`https://t.example${p}`, { headers }));
  it("caches the rules per path", async () => {
    expect((await get("/assets/app-abc.js")).headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect((await get("/")).headers.get("cache-control")).toBe("no-cache");
    expect((await get("/sw.js")).headers.get("cache-control")).toBe("no-cache");
  });
  it("revalidates with an ETag: the same tag answers 304 without a body", async () => {
    for (const p of ["/", "/sw.js", "/favicon.svg"]) {
      const first = await get(p);
      const tag = first.headers.get("etag");
      expect(tag, p).toMatch(/^W\/"[^"]+"$/);
      const again = await get(p, { "if-none-match": tag! });
      expect([again.status, again.body], p).toEqual([304, null]);
      expect(again.headers.get("cache-control"), p).toBe(first.headers.get("cache-control"));
      expect((await get(p, { "if-none-match": 'W/"other"' })).status, p).toBe(200);
    }
  });
});

describe("API responses", () => {
  const env = { ASSETS: { fetch: async () => new Response("app") } } as never;
  it("are private and never stored, including a miss", async () => {
    for (const p of ["/api/nope", "/api/v1/nope"]) {
      const res = await handleRequest(new Request(`https://t.example${p}`), env);
      expect(res.headers.get("cache-control"), p).toBe("private, no-store");
    }
  });
});
