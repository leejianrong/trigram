import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runJob, type JobDeps } from "../../optimizer/job";
import { optimizeGlb, toSpz } from "../../optimizer/optimize";
import { Document, NodeIO } from "@gltf-transform/core";
import { validateUpload } from "../../worker/validate";
import { testDb } from "../helpers/d1";
import { makeGlb, meshJson } from "../helpers/glb";
import { fakeStore, inProcessPod, presign } from "../helpers/objectStore";

const fixture = (f: string) => new Uint8Array(fs.readFileSync(path.resolve(import.meta.dirname, "../fixtures", f)));

/** A 3D-Gaussian-splat PLY with `n` real-looking splats. */
function splatPly(n: number): Uint8Array {
  const names = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  const head = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n${names.map((p) => `property float ${p}`).join("\n")}\nend_header\n`);
  const out = new Uint8Array(head.length + n * names.length * 4);
  out.set(head);
  const v = new DataView(out.buffer);
  for (let i = 0; i < n; i++) {
    const o = head.length + i * names.length * 4;
    [Math.sin(i), Math.cos(i), i / n, 0.5, 0.3, 0.2, 1, -4, -4, -4, 1, 0, 0, 0].forEach((x, k) => v.setFloat32(o + k * 4, x, true));
  }
  return out;
}

async function setup(filename: string, original: Uint8Array) {
  const db = testDb();
  const { uploads, publicMedia, fetch } = fakeStore();
  db.raw.exec("INSERT INTO users (id, handle, display_name) VALUES ('u1', 'ana', 'Ana')");
  db.raw.exec("INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('p1', 'u1', 'asset', 'T', 'CC0-1.0')");
  const key = `uploads/p1/m1/original.${filename.split(".").pop()}`;
  await uploads.put(key, original);
  db.raw.prepare("INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at) VALUES ('m1', 'p1', ?, ?, ?, '2026-12-30T00:00:00Z')").run(key, filename, original.length);
  const deps: JobDeps = { db, optimize: inProcessPod(fetch), presign };
  const broken: JobDeps = { ...deps, optimize: inProcessPod(fetch, async () => { throw new Error("chromium died"); }) };
  return { db, uploads, publicMedia, deps, broken };
}
const media = (db: { raw: import("node:sqlite").DatabaseSync }) => db.raw.prepare("SELECT * FROM media WHERE id = 'm1'").get() as Record<string, unknown>;
const post = (db: { raw: import("node:sqlite").DatabaseSync }) => db.raw.prepare("SELECT status, media_id FROM posts WHERE id = 'p1'").get() as Record<string, unknown>;

describe("optimizeGlb", () => {
  it("keeps the triangles, uses meshopt, and does not grow a fixture", async () => {
    const src = fixture("sphere.glb");
    const out = await optimizeGlb(src);
    expect(out.format).toBe("glb");
    expect(out.triangles).toBeGreaterThan(0);
    expect(out.bytes.length).toBeLessThanOrEqual(src.length);
    const json = JSON.parse(new TextDecoder().decode(out.bytes.subarray(20, 20 + new DataView(out.bytes.buffer, out.bytes.byteOffset).getUint32(12, true))));
    expect(json.extensionsUsed ?? []).toContain("EXT_meshopt_compression");
  });
});

describe("optimizeGlb measures the footprint (ADR-0012)", () => {
  it("reports the extents of the delivered glb and, for assets, moves it to its anchor", async () => {
    const plain = await optimizeGlb(fixture("sphere.glb"));
    expect(plain.footprint!.w).toBeGreaterThan(0);
    expect(plain.animated).toBe(false);
    expect(plain.has_sound).toBe(false);
    const out = await optimizeGlb(fixture("sphere.glb"), { anchor: true });
    expect(out.footprint!.w).toBeCloseTo(plain.footprint!.w, 3);
    const { NodeIO } = await import("@gltf-transform/core");
    const { ALL_EXTENSIONS } = await import("@gltf-transform/extensions");
    const { getBounds } = await import("@gltf-transform/functions");
    const { MeshoptDecoder } = await import("meshoptimizer");
    await MeshoptDecoder.ready;
    const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder }).readBinary(out.bytes);
    const { min, max } = getBounds(doc.getRoot().listScenes()[0]!);
    expect(min[1]).toBeCloseTo(0, 3); // lowest point on y = 0
    expect((min[0] + max[0]) / 2).toBeCloseTo(0, 3); // centred on x and z
    expect((min[2] + max[2]) / 2).toBeCloseTo(0, 3);
  });
});

describe("optimizeGlb with emitters", () => {
  it("keeps an empty marker node that carries extras.emit (prune drops other empty nodes) and the validator accepts it", async () => {
    const io = new NodeIO();
    const doc = new Document();
    const buffer = doc.createBuffer();
    const position = doc.createAccessor().setType("VEC3").setBuffer(buffer).setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
    const prim = doc.createPrimitive().setAttribute("POSITION", position);
    const scene = doc.createScene();
    scene.addChild(doc.createNode("tri").setMesh(doc.createMesh().addPrimitive(prim)));
    scene.addChild(doc.createNode("snow").setScale([10, 5, 10]).setExtras({ emit: "flake 40 6 1 0.05 0.3" }));
    scene.addChild(doc.createNode("empty"));
    const src = await io.writeBinary(doc);
    expect(await validateUpload("w.glb", src.length, src)).toMatchObject({ ok: true });
    const bytes = (await optimizeGlb(src)).bytes;
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true))));
    const nodes: { name?: string; extras?: unknown }[] = json.nodes;
    expect(nodes.map((n) => n.name)).not.toContain("empty");
    expect(nodes.find((n) => n.name === "snow")?.extras).toEqual({ emit: "flake 40 6 1 0.05 0.3" });
  });
});

describe("toSpz", () => {
  it("turns a splat PLY into a smaller SPZ with the same count", async () => {
    const ply = splatPly(2000);
    const out = await toSpz(ply, "w.ply", 2000);
    expect(out.format).toBe("spz");
    expect(out.bytes.length).toBeLessThan(ply.length);
    expect(out.splats).toBe(2000);
  });
  it("passes an spz through unchanged", async () => {
    const spz = fixture("points.spz");
    expect((await toSpz(spz, "a.spz", 5)).bytes).toBe(spz);
  });
});

describe("runJob", () => {
  it("publishes a glb: public files, media row filled, post published", async () => {
    const { db, deps, publicMedia } = await setup("chair.glb", fixture("sphere.glb"));
    expect(await runJob(deps, "m1")).toMatchObject({ ok: true });
    expect(publicMedia.keys().sort()).toEqual(["media/p1/m1/model.glb", "media/p1/m1/poster.webp"]);
    expect(media(db)).toMatchObject({ optimized_key: "media/p1/m1/model.glb", poster_key: "media/p1/m1/poster.webp", format: "glb", error_code: null });
    expect(post(db)).toEqual({ status: "published", media_id: "m1" });
  });

  it("leaves a scheduled post a draft (TRI-70): the media is delivered, the scheduler publishes it later", async () => {
    const { db, deps } = await setup("chair.glb", fixture("sphere.glb"));
    db.raw.exec("UPDATE posts SET publish_at = '2027-03-05T08:00:00.000Z' WHERE id = 'p1'");
    expect(await runJob(deps, "m1")).toMatchObject({ ok: true });
    expect(post(db)).toEqual({ status: "draft", media_id: "m1" });
  });

  it("converts a PLY to a smaller SPZ and publishes it", async () => {
    const ply = splatPly(2000);
    const { db, deps, publicMedia } = await setup("world.ply", ply);
    expect(await runJob(deps, "m1")).toMatchObject({ ok: true });
    expect(media(db)).toMatchObject({ format: "spz", splats: 2000 });
    expect(Number(media(db).bytes_optimized)).toBeLessThan(ply.length);
    expect(publicMedia.keys()).toContain("media/p1/m1/model.spz");
  });

  it("a hostile file fails with its code, stays a draft and writes nothing public", async () => {
    const evil = makeGlb(meshJson(10, { buffers: [{ byteLength: 10, uri: "https://evil.example/x.bin" }] }));
    const { db, deps, publicMedia } = await setup("evil.glb", evil);
    expect(await runJob(deps, "m1")).toEqual({ ok: false, code: "external_uri" });
    expect(publicMedia.keys()).toEqual([]);
    expect(media(db)).toMatchObject({ error_code: "external_uri", optimized_key: null });
    expect(post(db)).toEqual({ status: "draft", media_id: null });
  });

  it("a crash in the poster step stores the error, stays a draft and writes nothing public; a rerun succeeds", async () => {
    const { db, deps, broken, publicMedia } = await setup("chair.glb", fixture("sphere.glb"));
    expect(await runJob(broken, "m1")).toEqual({ ok: false, code: "optimize_failed" });
    expect(publicMedia.keys()).toEqual([]);
    expect(post(db)).toEqual({ status: "draft", media_id: null });
    expect(await runJob(deps, "m1")).toMatchObject({ ok: true });
    expect(media(db).error_code).toBeNull();
  });

  it("refuses a media row whose bytes never arrived", async () => {
    const { db, deps } = await setup("chair.glb", fixture("sphere.glb"));
    db.raw.exec("UPDATE media SET uploaded_at = NULL");
    expect(await runJob(deps, "m1")).toEqual({ ok: false, code: "not_uploaded" });
  });
});

