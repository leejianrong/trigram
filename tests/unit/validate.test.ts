import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { LIMITS, validateUpload } from "../../worker/validate";
import { imageSize } from "../../worker/validate/image";
import { makeGlb, makePly, meshJson, pngHeader } from "../helpers/glb";

const check = (name: string, data: Uint8Array, total = data.length, opts?: { early?: boolean }) => validateUpload(name, total, data, opts);
const rejected = async (p: Promise<unknown>) => { const v = (await p) as { ok: boolean; code?: string }; return v.ok ? "ok" : v.code; };
const fixture = (f: string) => new Uint8Array(fs.readFileSync(path.resolve(import.meta.dirname, "../fixtures", f)));

describe("hostile fixtures are each rejected with their own code", () => {
  it("huge triangle count", async () => expect(await rejected(check("a.glb", makeGlb(meshJson(LIMITS.maxTriangles + 1))))).toBe("too_many_triangles"));
  it("external URI (http, relative path, file)", async () => {
    for (const uri of ["https://evil.example/x.bin", "textures/a.png", "file:///etc/passwd", "//evil.example/a.png"]) {
      const glb = makeGlb(meshJson(10, { buffers: [{ byteLength: 10, uri }] }));
      expect(await rejected(check("a.glb", glb)), uri).toBe("external_uri");
    }
  });
  it("an external URI hidden deep in the document is still found", async () => expect(await rejected(check("a.glb", makeGlb(meshJson(10, { materials: [{ extensions: { x: { nested: [{ uri: "http://evil.example/a" }] } } }] }))))).toBe("external_uri"));
  it("unlisted extension, used or required", async () => {
    expect(await rejected(check("a.glb", makeGlb(meshJson(10, { extensionsUsed: ["KHR_draco_mesh_compression"] }))))).toBe("unsupported_extension");
    expect(await rejected(check("a.glb", makeGlb(meshJson(10, { extensionsRequired: ["VENDOR_whatever"] }))))).toBe("unsupported_extension");
  });
  it("truncated file", async () => {
    const glb = makeGlb(meshJson(10), new Uint8Array(100));
    expect(await rejected(check("a.glb", glb.subarray(0, glb.length - 40)))).toBe("truncated_file");
    expect(await rejected(check("a.ply", makePly(1000, { cut: 500 })))).toBe("truncated_file");
    expect(await rejected(check("a.splat", new Uint8Array(32 * 10 + 5)))).toBe("truncated_file");
  });
  it("a 500 MB file, without reading it", async () => expect(await rejected(check("a.glb", makeGlb(meshJson(10)), 500 * 1024 * 1024))).toBe("file_too_large"));
  it("a texture bomb (8192x8192 header in a small file)", async () => {
    const png = pngHeader(8192, 8192);
    const glb = makeGlb(meshJson(10, { images: [{ bufferView: 0 }], bufferViews: [{ buffer: 0, byteLength: png.length }], buffers: [{ byteLength: png.length }] }), png);
    expect(await rejected(check("a.glb", glb))).toBe("texture_too_large");
  });
  it("too many images, a wrong extension, not a glb, bad JSON", async () => {
    expect(await rejected(check("a.glb", makeGlb(meshJson(10, { images: Array.from({ length: LIMITS.maxTextures + 1 }, () => ({})) }))))).toBe("too_many_textures");
    expect(await rejected(check("virus.exe", new Uint8Array(10)))).toBe("unsupported_type");
    expect(await rejected(check("a.glb", new TextEncoder().encode("this is not a glb at all, just text")))).toBe("not_a_glb");
    const bad = makeGlb({ asset: {} });
    bad.set(new TextEncoder().encode("{nope"), 20);
    expect(await rejected(check("a.glb", bad))).toBe("invalid_gltf");
  });
  it("a mesh pointing at a missing accessor", async () => expect(await rejected(check("a.glb", makeGlb({ asset: {}, meshes: [{ primitives: [{ indices: 99 }] }] })))).toBe("invalid_gltf"));
  it("a binary chunk shorter than its buffer views", async () => {
    const glb = makeGlb(meshJson(1, { bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 5000 }], buffers: [{ byteLength: 5000 }] }), new Uint8Array(100));
    expect(await rejected(check("a.glb", glb))).toBe("truncated_file");
  });
});

describe("limits at their edges", () => {
  it("accepts exactly the triangle cap and rejects one more", async () => {
    expect(await rejected(check("a.glb", makeGlb(meshJson(LIMITS.maxTriangles))))).toBe("ok");
    expect(await rejected(check("a.glb", makeGlb(meshJson(LIMITS.maxTriangles + 1))))).toBe("too_many_triangles");
  });
  it("counts triangle strips and fans, and several primitives together", async () => {
    const strip = { asset: {}, accessors: [{ count: LIMITS.maxTriangles + 2 }], meshes: [{ primitives: [{ mode: 5, indices: 0 }] }] };
    expect(await rejected(check("a.glb", makeGlb(strip)))).toBe("ok");
    const two = { asset: {}, accessors: [{ count: LIMITS.maxTriangles * 3 * 0.6 }], meshes: [{ primitives: [{ indices: 0 }, { indices: 0 }] }] };
    expect(await rejected(check("a.glb", makeGlb(two)))).toBe("too_many_triangles");
  });
  it("accepts a 4096 texture and rejects 4097", async () => {
    const mk = (n: number) => { const png = pngHeader(n, 64); return makeGlb(meshJson(10, { images: [{ bufferView: 0 }], bufferViews: [{ buffer: 0, byteLength: png.length }], buffers: [{ byteLength: png.length }] }), png); };
    expect(await rejected(check("a.glb", mk(4096)))).toBe("ok");
    expect(await rejected(check("a.glb", mk(4097)))).toBe("texture_too_large");
  });
  it("accepts a 100 MB file by size and rejects one byte more", async () => {
    expect(await rejected(check("a.splat", new Uint8Array(0), LIMITS.maxOriginalBytes - (LIMITS.maxOriginalBytes % 32)))).toBe("ok"); // 3.2M splats, under the splat cap
    expect(await rejected(check("a.splat", new Uint8Array(0), LIMITS.maxOriginalBytes + 1))).toBe("file_too_large");
  });
  it("early mode defers a very large JSON chunk instead of parsing it in the Worker", async () => {
    const big = makeGlb(meshJson(10, { extras: { pad: "x".repeat(LIMITS.earlyJsonBytes + 10) } }));
    expect(await check("a.glb", big, big.length, { early: true })).toMatchObject({ ok: true, info: { deferred: true } });
    expect(await check("a.glb", big)).toMatchObject({ ok: true });
  });
});

describe("accepted files", () => {
  it("the real fixture glb passes and reports its triangles", async () => expect(await check("sphere.glb", fixture("sphere.glb"))).toMatchObject({ ok: true, info: { format: "glb", triangles: expect.any(Number) } }));
  it("the real fixture spz passes and reports its splat count", async () => expect(await check("points.spz", fixture("points.spz"))).toMatchObject({ ok: true, info: { format: "spz", splats: expect.any(Number) } }));
  it("a valid splat .ply passes", async () => expect(await check("w.ply", makePly(100))).toMatchObject({ ok: true, info: { format: "ply", splats: 100 } }));
  it("early mode checks the header only and still passes a good glb", async () => expect(await check("sphere.glb", fixture("sphere.glb").subarray(0, 4000), fixture("sphere.glb").length, { early: true })).toMatchObject({ ok: true }));
});

describe("splat formats", () => {
  it("rejects a plain point cloud, ascii, an unknown type and too many splats", async () => {
    expect(await rejected(check("a.ply", makePly(10, { props: "property float x\nproperty float y\nproperty float z\n" })))).toBe("not_a_splat");
    expect(await rejected(check("a.ply", makePly(10, { ascii: true })))).toBe("unsupported_format");
    expect(await rejected(check("a.ply", makePly(10, { props: "property float opacity\nproperty bigint x\n" })))).toBe("unsupported_format");
    expect(await rejected(check("a.ply", makePly(LIMITS.maxSplats + 1), 1e9))).toBe("file_too_large");
    expect(await rejected(check("a.ply", makePly(LIMITS.maxSplats + 1), 99_000_000))).toBe("too_many_splats");
  });
  it("rejects bad spz: not gzip, wrong magic, empty, damaged", async () => {
    expect(await rejected(check("a.spz", new Uint8Array(40)))).toBe("not_a_splat");
    expect(await rejected(check("a.spz", new Uint8Array(gzipSync(new Uint8Array(32)))))).toBe("not_a_splat");
    const hdr = new Uint8Array(16);
    new DataView(hdr.buffer).setUint32(0, 0x5053474e, true);
    expect(await rejected(check("a.spz", new Uint8Array(gzipSync(hdr))))).toBe("not_a_splat"); // zero points
    expect(await rejected(check("a.spz", new Uint8Array([0x1f, 0x8b, ...new Array(30).fill(7)])))).toBe("not_a_splat");
  });
});

describe("image header reader", () => {
  it("reads PNG sizes and returns null for unknown data", () => {
    expect(imageSize(pngHeader(512, 256))).toEqual({ w: 512, h: 256 });
    expect(imageSize(new Uint8Array(40))).toBeNull();
  });
});
