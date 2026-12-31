import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../../worker/validate";
import { processJob, type PodJob } from "../../optimizer/process";
import { makeGlb, meshJson, pngHeader } from "../helpers/glb";
import { fakeStore, inProcessPod, STORE, url } from "../helpers/objectStore";

// TRI-50: what the pod does with a hostile original. The pod's network policy is proven on a live cluster; this proves the process
// itself asks for nothing but the three presigned URLs, refuses bad files with a code, and stays inside a time and memory budget.

const job = (filename: string): PodJob => ({ filename, kind: "asset", originalUrl: url("uploads", `o/${filename}`), modelUrl: url("media", "m/model.glb"), posterUrl: url("media", "m/poster.webp") });
const bomb = (w: number, h: number) => {
  const png = pngHeader(w, h);
  return makeGlb(meshJson(10, { images: [{ bufferView: 0 }], bufferViews: [{ buffer: 0, byteLength: png.length }], buffers: [{ byteLength: png.length }] }), png);
};
/** A few bytes of header that claim `n` splats: the hostile part is the claim, never the allocation. */
const plyDeclaring = (n: number) => new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex ${n}\nproperty float x\nproperty float opacity\nproperty float scale_0\nend_header\n`);
const withBuffer = (uri: string) => makeGlb(meshJson(10, { buffers: [{ byteLength: 10, uri }] }));
const withImage = (uri: string) => makeGlb(meshJson(10, { images: [{ uri }] }));

const cases: [string, string, Uint8Array, string][] = [
  ["buffer at 127.0.0.1", "a.glb", withBuffer("http://127.0.0.1:5432/x.bin"), "external_uri"],
  ["buffer at the cloud metadata address", "b.glb", withBuffer("http://169.254.169.254/latest/meta-data/"), "external_uri"],
  ["image at file:///etc/passwd", "c.glb", withImage("file:///etc/passwd"), "external_uri"],
  ["image at a LAN host", "d.glb", withImage("http://192.168.1.1/admin.png"), "external_uri"],
  ["texture bomb (60000 x 60000 in a tiny file)", "e.glb", bomb(60000, 60000), "texture_too_large"],
  ["oversized texture", "f.glb", bomb(8192, 8192), "texture_too_large"],
  ["huge triangle count", "g.glb", makeGlb(meshJson(LIMITS.maxTriangles * 50)), "too_many_triangles"],
  ["splat claiming 4 billion points", "h.ply", plyDeclaring(4_000_000_000), "too_many_splats"],
  ["not a model at all", "i.glb", new Uint8Array(4096).fill(7), "not_a_glb"],
];

afterEach(() => vi.restoreAllMocks());

describe("hostile originals", () => {
  it.each(cases)("%s fails with a code, publishes nothing, and reaches only the presigned URLs", async (_name, filename, bytes, code) => {
    const store = fakeStore();
    await store.uploads.put(`o/${filename}`, bytes);
    const sockets = vi.spyOn(net.Socket.prototype, "connect");
    const rss = process.memoryUsage().rss;
    const t = Date.now();

    expect(await inProcessPod(store.fetch)(job(filename))).toEqual({ ok: false, code });

    expect(Date.now() - t).toBeLessThan(5000);
    expect(process.memoryUsage().rss - rss).toBeLessThan(400 * 1024 * 1024);
    expect(sockets).not.toHaveBeenCalled();
    expect(store.requests).toEqual([{ method: "GET", url: job(filename).originalUrl }]);
    expect(store.publicMedia.keys()).toEqual([]);
  });

  it("a job whose URLs point anywhere but the object store is refused before any request", async () => {
    const store = fakeStore();
    for (const evil of ["http://127.0.0.1:5432/x", "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd", "http://garage.test.evil.example/uploads/x", `${STORE}.evil.example/uploads/x`]) {
      for (const field of ["originalUrl", "modelUrl", "posterUrl"] as const) {
        expect(await inProcessPod(store.fetch)({ ...job("a.glb"), [field]: evil })).toEqual({ ok: false, code: "url_not_allowed" });
      }
    }
    expect(store.requests).toEqual([]);
  });

  it("an original declared far over the limit is refused without reading its body", async () => {
    const read = vi.fn();
    const huge = (async () => new Response(new ReadableStream({ pull: (c) => (read(), c.enqueue(new Uint8Array(1)), void 0) }, { highWaterMark: 0 }), { headers: { "content-length": String(LIMITS.maxOriginalBytes + 1) } })) as unknown as typeof fetch;
    expect(await processJob({ fetch: huge, poster: async () => new Uint8Array(), allowedOrigin: STORE }, job("a.glb"))).toEqual({ ok: false, code: "file_too_large" });
    expect(read).not.toHaveBeenCalled();
  });

  it("a body that lies about its length is cut off at the cap", async () => {
    const chunk = new Uint8Array(32 * 1024 * 1024);
    let sent = 0;
    const endless = (async () => new Response(new ReadableStream({ pull: (c) => (sent++, c.enqueue(chunk)) }))) as unknown as typeof fetch;
    expect(await processJob({ fetch: endless, poster: async () => new Uint8Array(), allowedOrigin: STORE }, job("a.glb"))).toEqual({ ok: false, code: "file_too_large" });
    expect(sent).toBeLessThan(6);
  });

  it("does not follow a redirect from the object store", async () => {
    const seen: RequestInit[] = [];
    const f = (async (_u: string, init: RequestInit) => (seen.push(init), new Response(null, { status: 404 }))) as unknown as typeof fetch;
    await processJob({ fetch: f, poster: async () => new Uint8Array(), allowedOrigin: STORE }, job("a.glb"));
    expect(seen[0]?.redirect).toBe("error");
  });
});
