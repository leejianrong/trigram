import { describe, expect, it } from "vitest";
import { compileAssetDoc, AssetDocError } from "../../optimizer/compileAsset";
import { ASSET_DOC, DELIVERED } from "../../worker/limits";
import { countTriangles, parseAssetDocJson, splitParts, validateAssetDoc, type AssetDoc } from "../../worker/validate/assetDoc";
import { DEFAULT_SEGMENTS, PRIMS, primitiveGeometry, primitiveTriangles, sphereRings, type Prim } from "../../worker/validate/assetGeometry";
import { validateGlb } from "../../worker/validate/glb";
import { read } from "../helpers/sceneGlb";

const part = (o: Record<string, unknown> = {}) => ({ id: "p1", prim: "box", size: [1, 1, 1], pos: [0, 0, 0], rot: [0, 0, 0], colour: "#aa8844", ...o });
const doc = (o: Record<string, unknown> = {}) => ({ v: 1, name: "Windmill", parts: [part()], groups: [], ...o });
const errs = (d: unknown, o?: { maxTriangles?: number }) => {
  const r = validateAssetDoc(d, o);
  return r.ok ? [] : r.errors;
};
const paths = (d: unknown) => errs(d).map((e) => e.path);
const good = (d: unknown): AssetDoc => {
  const r = validateAssetDoc(d);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};

describe("validateAssetDoc", () => {
  it("accepts a minimal document and normalises it", () => {
    const d = good(doc({ name: "  Mill  ", parts: [part({ colour: "#AABBCC", extra: 1 })], junk: true }));
    expect(d).toEqual({ v: 1, name: "Mill", groups: [], parts: [{ id: "p1", prim: "box", size: [1, 1, 1], pos: [0, 0, 0], rot: [0, 0, 0], colour: "#aabbcc" }] });
  });
  it("drops a client's derivedFrom: only the server writes it", () => {
    expect(good(doc({ derivedFrom: { asset: "a-x", version: 1 } }))).not.toHaveProperty("derivedFrom");
  });
  it("needs an object, v 1, a name of 1..60 characters", () => {
    expect(paths(null)).toEqual(["$"]);
    expect(paths([])).toEqual(["$"]);
    expect(paths(doc({ v: 2 }))).toEqual(["v"]);
    expect(paths(doc({ name: "" }))).toEqual(["name"]);
    expect(paths(doc({ name: "x".repeat(61) }))).toEqual(["name"]);
    expect(paths(doc({ name: 5 }))).toEqual(["name"]);
    expect(errs(doc({ name: "x".repeat(60) }))).toEqual([]);
  });
  it("limits parts to 1..64, groups to 8", () => {
    expect(paths(doc({ parts: [] }))).toEqual(["parts"]);
    expect(paths(doc({ parts: "x" }))).toEqual(["parts"]);
    const many = (n: number) => Array.from({ length: n }, (_, i) => part({ id: `p${i}` }));
    expect(errs(doc({ parts: many(64) }))).toEqual([]);
    expect(paths(doc({ parts: many(65) }))).toEqual(["parts"]);
    const groups = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `g${i}`, pivot: [0, 0, 0] }));
    const ps = (n: number) => Array.from({ length: n }, (_, i) => part({ id: `p${i}`, group: `g${i}` }));
    expect(errs(doc({ groups: groups(8), parts: ps(8) }))).toEqual([]);
    expect(paths(doc({ groups: groups(9), parts: ps(9) }))[0]).toBe("groups");
    expect(paths(doc({ groups: {} }))).toEqual(["groups"]);
  });
  it("checks ids: pattern, length 1..32, unique among parts and among groups", () => {
    for (const id of ["", "A", "a_b", "x".repeat(33), 7, "a b"]) expect(paths(doc({ parts: [part({ id })] }))).toEqual(["parts[0].id"]);
    expect(errs(doc({ parts: [part({ id: "x".repeat(32) }), part({ id: "a-1" })] }))).toEqual([]);
    expect(errs(doc({ parts: [part(), part()] }))).toEqual([{ path: "parts[1].id", message: '"p1" is used twice' }]);
    const g = { id: "g", pivot: [0, 0, 0] };
    expect(paths(doc({ groups: [g, g], parts: [part({ group: "g" })] }))).toEqual(["groups[1].id"]);
    expect(paths(doc({ groups: [{ ...g, id: "G" }], parts: [part()] }))).toEqual(["groups[0].id"]);
  });
  it("rejects an unknown primitive and the wrong number of sizes", () => {
    expect(paths(doc({ parts: [part({ prim: "torus" })] }))).toEqual(["parts[0].prim"]);
    expect(paths(doc({ parts: [part({ prim: undefined })] }))).toEqual(["parts[0].prim"]);
    expect(paths(doc({ parts: [part({ prim: "box", size: [1, 1] })] }))).toEqual(["parts[0].size"]);
    expect(paths(doc({ parts: [part({ prim: "sphere", size: [1, 1] })] }))).toEqual(["parts[0].size"]);
    expect(paths(doc({ parts: [part({ prim: "cone", size: [1] })] }))).toEqual(["parts[0].size"]);
    expect(errs(doc({ parts: [part({ prim: "sphere", size: [1] }), part({ id: "p2", prim: "prism", size: [1, 2] })] }))).toEqual([]);
  });
  it("holds every dimension to 0.01..10 m, finite", () => {
    expect(errs(doc({ parts: [part({ size: [0.01, 10, 5] })] }))).toEqual([]);
    expect(paths(doc({ parts: [part({ size: [0.009, 1, 1] })] }))).toEqual(["parts[0].size[0]"]);
    expect(paths(doc({ parts: [part({ size: [1, 10.01, 1] })] }))).toEqual(["parts[0].size[1]"]);
    expect(paths(doc({ parts: [part({ size: [1, 1, 0] })] }))).toEqual(["parts[0].size[2]"]);
    expect(paths(doc({ parts: [part({ size: [1, -1, 1] })] }))).toEqual(["parts[0].size[1]"]);
    expect(paths(doc({ parts: [part({ size: [NaN, Infinity, "1"] })] }))).toEqual(["parts[0].size[0]", "parts[0].size[1]", "parts[0].size[2]"]);
  });
  it("segments: 3..32 whole numbers, none on a box", () => {
    const seg = (prim: string, size: number[], segments: unknown) => paths(doc({ parts: [part({ prim, size, segments })] }));
    for (const [prim, size] of [["cylinder", [1, 1]], ["cone", [1, 1]], ["sphere", [1]], ["prism", [1, 1]]] as [string, number[]][]) {
      expect(seg(prim, size, 3)).toEqual([]);
      expect(seg(prim, size, 32)).toEqual([]);
      for (const bad of [2, 33, 4.5, "8", NaN, Infinity, -4]) expect(seg(prim, size, bad)).toEqual(["parts[0].segments"]);
    }
    expect(seg("box", [1, 1, 1], 8)).toEqual(["parts[0].segments"]);
  });
  it("holds positions and pivots to +-20 m and rotations to +-360 degrees, finite", () => {
    expect(errs(doc({ parts: [part({ pos: [20, -20, 0], rot: [360, -360, 0] })] }))).toEqual([]);
    expect(paths(doc({ parts: [part({ pos: [20.1, 0, 0] })] }))).toEqual(["parts[0].pos[0]"]);
    expect(paths(doc({ parts: [part({ pos: [0, 0, -21] })] }))).toEqual(["parts[0].pos[2]"]);
    expect(paths(doc({ parts: [part({ pos: [0, 0] })] }))).toEqual(["parts[0].pos"]);
    expect(paths(doc({ parts: [part({ pos: [NaN, 0, 0] })] }))).toEqual(["parts[0].pos[0]"]);
    expect(paths(doc({ parts: [part({ rot: [0, 361, 0] })] }))).toEqual(["parts[0].rot[1]"]);
    expect(paths(doc({ parts: [part({ rot: [0, 0, Infinity] })] }))).toEqual(["parts[0].rot[2]"]);
    expect(paths(doc({ parts: [part({ pos: undefined })] }))).toEqual(["parts[0].pos"]);
    expect(paths(doc({ groups: [{ id: "g", pivot: [0, 21, 0] }], parts: [part({ group: "g" })] }))).toEqual(["groups[0].pivot[1]"]);
  });
  it("colours are #rrggbb", () => {
    for (const colour of ["red", "#fff", "#12345", "#1234567", "aa8844", "#gg0000", 0xaa8844, null]) expect(paths(doc({ parts: [part({ colour })] }))).toEqual(["parts[0].colour"]);
  });
  it("group references and behaviours go through the ADR-0010 grammar", () => {
    const g = (behavior: unknown) => doc({ groups: [{ id: "g", pivot: [0, 1, 0], behavior }], parts: [part({ group: "g" })] });
    expect(errs(g("spin y 22; bob y 0.3 6"))).toEqual([]);
    expect(good(g("  sway z 10 4 ")).groups[0]!.behavior).toBe("sway z 10 4");
    expect(paths(g("fly away"))).toEqual(["groups[0].behavior"]);
    expect(paths(g("spin q 3"))).toEqual(["groups[0].behavior"]);
    expect(paths(g(42))).toEqual(["groups[0].behavior"]);
    expect(paths(g("spin y 1;".repeat(60)))).toEqual(["groups[0].behavior"]);
    expect(good(g("")).groups[0]).toEqual({ id: "g", pivot: [0, 1, 0] }); // "" means none
    expect(paths(doc({ parts: [part({ group: "nope" })] }))).toEqual(["parts[0].group"]);
    expect(paths(doc({ parts: [part({ group: 5 })] }))).toEqual(["parts[0].group"]);
    expect(paths(doc({ groups: [{ id: "g", pivot: [0, 0, 0] }], parts: [part()] }))).toEqual(["groups[0]"]); // a group with no parts
  });
  it("caps triangles at the delivered asset budget, and a lower budget can be passed", () => {
    expect(DELIVERED.asset.maxTriangles).toBe(100_000);
    const d = doc({ parts: [part({ prim: "sphere", size: [1], segments: 32 })] });
    expect(errs(d)).toEqual([]);
    expect(errs(d, { maxTriangles: 959 }).map((e) => e.path)).toEqual(["parts"]);
    expect(errs(d, { maxTriangles: 960 })).toEqual([]);
  });
  it("the densest document the limits allow is inside the budget (64 spheres of 32 segments)", () => {
    const parts = Array.from({ length: ASSET_DOC.maxParts }, (_, i) => part({ id: `s${i}`, prim: "sphere", size: [1], segments: 32 }));
    expect(countTriangles({ parts: good(doc({ parts })).parts })).toBe(64 * 960);
    expect(64 * 960).toBeLessThan(DELIVERED.asset.maxTriangles);
  });
  it("reports several problems at once, with paths, and stops at the error cap", () => {
    expect(paths(doc({ name: "", parts: [part({ colour: "x" }), part({ id: "B" })] }))).toEqual(["name", "parts[0].colour", "parts[1].id"]);
    const many = Array.from({ length: 64 }, (_, i) => part({ id: `p${i}`, colour: "bad" }));
    expect(errs(doc({ parts: many }))).toHaveLength(ASSET_DOC.maxErrors);
  });
  it("ignores inherited properties", () => {
    const evil = Object.create({ v: 1, name: "x", parts: [part()] }) as object;
    expect(paths(evil)).toEqual(["v", "name", "parts"]);
    expect(paths(JSON.parse('{"v":1,"name":"x","__proto__":{"parts":[1]},"parts":[]}'))).toEqual(["parts"]);
  });
});

describe("parseAssetDocJson (hostile text)", () => {
  it("refuses a document over 16 KB from its length, before parsing", () => {
    const r = parseAssetDocJson(" ".repeat(ASSET_DOC.maxBytes + 1));
    expect(r).toMatchObject({ ok: false, errors: [{ path: "$", code: "too_large" }] });
    expect(parseAssetDocJson(JSON.stringify(doc({ pad: "x".repeat(ASSET_DOC.maxBytes - 200) })))).toMatchObject({ ok: true });
  });
  it("counts bytes, not characters", () => {
    expect(parseAssetDocJson(JSON.stringify(doc({ name: "é", pad: "é".repeat(ASSET_DOC.maxBytes / 2) })))).toMatchObject({ ok: false, errors: [{ code: "too_large" }] });
  });
  it("refuses a bracket bomb before JSON.parse sees it, and bad JSON", () => {
    expect(parseAssetDocJson("[".repeat(5000))).toMatchObject({ ok: false, errors: [{ path: "$", message: expect.stringContaining("nested") }] });
    expect(parseAssetDocJson("{nope")).toMatchObject({ ok: false, errors: [{ path: "$", message: "not valid JSON" }] });
  });
  it("a small document that declares a huge list is rejected from its length, and huge sizes from the numbers, with nothing built", () => {
    const sizes = parseAssetDocJson(JSON.stringify(doc({ parts: [part({ size: [1e308, 1e308, 1e308], segments: 4_000_000_000 })] })));
    expect(sizes).toMatchObject({ ok: false, errors: [{ path: "parts[0].size[0]" }, { path: "parts[0].size[1]" }, { path: "parts[0].size[2]" }, { path: "parts[0].segments" }] });
    const long = parseAssetDocJson(`{"v":1,"name":"x","parts":[${"0,".repeat(7000)}0]}`);
    expect(long).toMatchObject({ ok: false, errors: [{ path: "parts" }] });
  });
});

/** Closed-form triangles, counted from the real geometry. */
describe("primitive triangle counts", () => {
  const size: Record<Prim, number[]> = { box: [1, 2, 3], cylinder: [1, 2], sphere: [1], cone: [1, 2], prism: [1, 2] };
  it("box is 12 whatever the size", () => expect(primitiveTriangles("box", 0)).toBe(12));
  it.each([3, 4, 8, 12, 32])("cylinder and prism with %i segments: 4n", (n) => {
    expect(primitiveTriangles("cylinder", n)).toBe(4 * n);
    expect(primitiveTriangles("prism", n)).toBe(4 * n);
  });
  it.each([3, 4, 8, 12, 32])("cone with %i segments: 2n", (n) => expect(primitiveTriangles("cone", n)).toBe(2 * n));
  it.each([
    [3, 6], [4, 8], [5, 10], [6, 24], [8, 48], [12, 120], [32, 960],
  ])("sphere with %i segments: %i", (n, t) => expect(primitiveTriangles("sphere", n)).toBe(t));
  it("sphere rings are floor(n/2), at least 2", () => [3, 4, 5, 32].forEach((n, i) => expect(sphereRings(n)).toBe([2, 2, 2, 16][i])));
  it("the geometry has exactly that many triangles, for every primitive and segment count", () => {
    for (const prim of PRIMS) for (const n of prim === "box" ? [0] : [3, 4, 5, 7, 12, 31, 32]) {
      const g = primitiveGeometry(prim, size[prim], n);
      expect(g.indices.length / 3, `${prim} ${n}`).toBe(primitiveTriangles(prim, n));
      expect(g.positions.length).toBe(g.indices.length * 3);
      expect(g.normals.length).toBe(g.positions.length);
    }
  });
  it("countTriangles sums the parts, using each primitive's default segments", () => {
    const d = good(doc({ parts: [part({ id: "a" }), part({ id: "b", prim: "cylinder", size: [1, 1] }), part({ id: "c", prim: "prism", size: [1, 1], segments: 6 }), part({ id: "d", prim: "sphere", size: [1] })] }));
    expect(countTriangles(d)).toBe(12 + 4 * DEFAULT_SEGMENTS.cylinder + 24 + primitiveTriangles("sphere", DEFAULT_SEGMENTS.sphere));
  });
});

describe("primitiveGeometry", () => {
  const size: Record<Prim, number[]> = { box: [1, 2, 3], cylinder: [1, 2], sphere: [1.5], cone: [1, 2], prism: [1, 2] };
  it("is deterministic: the same arguments give the same numbers", () => {
    for (const prim of PRIMS) expect(primitiveGeometry(prim, size[prim], 9)).toEqual(primitiveGeometry(prim, size[prim], 9));
  });
  it("faces are flat (each triangle has one unit normal), counter-clockwise from outside, and fill the declared size", () => {
    for (const prim of PRIMS) for (const n of [3, 8, 13]) {
      const g = primitiveGeometry(prim, size[prim], n);
      const inside = prim === "cone" ? [0, -size.cone![1]! / 4, 0] : [0, 0, 0]; // a point inside the solid
      for (let t = 0; t < g.indices.length; t += 3) {
        const p = (k: number) => [g.positions[(t + k) * 3]!, g.positions[(t + k) * 3 + 1]!, g.positions[(t + k) * 3 + 2]!];
        const nor = (k: number) => [g.normals[(t + k) * 3]!, g.normals[(t + k) * 3 + 1]!, g.normals[(t + k) * 3 + 2]!];
        expect(nor(0)).toEqual(nor(1));
        expect(nor(0)).toEqual(nor(2));
        expect(Math.hypot(...nor(0))).toBeCloseTo(1, 5);
        const [a, b, c] = [p(0), p(1), p(2)];
        const cx = (a[0]! + b[0]! + c[0]!) / 3 - inside[0]!, cy = (a[1]! + b[1]! + c[1]!) / 3 - inside[1]!, cz = (a[2]! + b[2]! + c[2]!) / 3 - inside[2]!;
        expect(nor(0)[0]! * cx + nor(0)[1]! * cy + nor(0)[2]! * cz, `${prim} ${n} tri ${t / 3} faces outward`).toBeGreaterThan(0);
      }
    }
  });
  it("extents: box w h d; cylinder 2r by h; cone and sphere; the prism lies along Z with a flat base for 3 segments", () => {
    const ext = (g: ReturnType<typeof primitiveGeometry>) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < g.positions.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, g.positions[i]!); hi[i % 3] = Math.max(hi[i % 3]!, g.positions[i]!); }
      return { lo, hi };
    };
    expect(ext(primitiveGeometry("box", [1, 2, 3]))).toEqual({ lo: [-0.5, -1, -1.5], hi: [0.5, 1, 1.5] });
    const cyl = ext(primitiveGeometry("cylinder", [2, 4], 4));
    expect(cyl.lo[1]).toBe(-2);
    expect(cyl.hi[1]).toBe(2);
    expect(cyl.hi[0]).toBeCloseTo(2, 5);
    const sph = ext(primitiveGeometry("sphere", [1.5], 12));
    expect(sph.hi[1]).toBeCloseTo(1.5, 5);
    expect(sph.lo[1]).toBeCloseTo(-1.5, 5);
    const cone = ext(primitiveGeometry("cone", [1, 2], 12));
    expect([cone.lo[1], cone.hi[1]]).toEqual([-1, 1]);
    const pr = ext(primitiveGeometry("prism", [1, 2], 3));
    expect([pr.lo[2], pr.hi[2]]).toEqual([-1, 1]); // length along Z
    expect(pr.hi[1]).toBeCloseTo(1, 5); // apex up
    expect(pr.lo[1]).toBeCloseTo(-0.5, 5); // flat base at -r/2
  });
});

const windmill = () =>
  doc({
    name: "Windmill",
    parts: [
      part({ id: "tower", prim: "cone", size: [1.2, 3], segments: 8, pos: [0, 1.5, 0], colour: "#d8c7a0" }),
      part({ id: "roof", prim: "prism", size: [1, 1.4], pos: [0, 3.4, 0], colour: "#aa3322" }),
      part({ id: "blade-a", size: [0.2, 2.4, 0.05], pos: [0, 3, 0.7], colour: "#ffffff", group: "sails" }),
      part({ id: "blade-b", size: [2.4, 0.2, 0.05], pos: [0, 3, 0.7], rot: [0, 0, 45], colour: "#ffffff", group: "sails" }),
    ],
    groups: [{ id: "sails", pivot: [0, 3, 0.7], behavior: "spin z 40" }],
  });

describe("compileAssetDoc", () => {
  it("writes a valid glb that the upload validator accepts", async () => {
    const { glb } = await compileAssetDoc(windmill());
    expect(validateGlb(glb, glb.length)).toMatchObject({ ok: true });
    const parsed = await read(glb);
    expect(parsed.getRoot().listScenes()).toHaveLength(1);
  });
  it("one mesh per moving group and ONE merged mesh for everything else, one shared material, one draw call each", async () => {
    const out = await compileAssetDoc(windmill());
    const d = await read(out.glb);
    const root = d.getRoot();
    expect(root.listMeshes().map((m) => m.getName()).sort()).toEqual(["sails-mesh", "static-mesh"]);
    expect(root.listMaterials()).toHaveLength(1);
    for (const m of root.listMeshes()) expect(m.listPrimitives()).toHaveLength(1);
    expect(out).toMatchObject({ meshes: 2, drawCalls: 2 });
    const statics = root.listNodes().find((n) => n.getName() === "static")!;
    expect(statics.getMesh()!.listPrimitives()[0]!.getAttribute("POSITION")!.getCount()).toBe((4 * 8 * 0 + 2 * 8 + 4 * 3 /* roof */) * 3);
  });
  it("the moving group sits at its pivot with extras.pivot and extras.behavior; its geometry is relative to the pivot", async () => {
    const d = await read((await compileAssetDoc(windmill())).glb);
    const sails = d.getRoot().listNodes().find((n) => n.getName() === "sails")!;
    expect(sails.getTranslation()).toEqual([0, 3, 0.7]);
    expect(sails.getExtras()).toEqual({ behavior: "spin z 40", pivot: [0, 3, 0.7] });
    const pos = sails.getMesh()!.listPrimitives()[0]!.getAttribute("POSITION")!;
    expect(pos.getMin([0, 0, 0])[2]).toBeCloseTo(-0.025, 5); // the blades are centred on the pivot in z
    expect(pos.getMax([0, 0, 0])[1]).toBeCloseTo(1.2, 5);
    const statics = d.getRoot().listNodes().find((n) => n.getName() === "static")!;
    expect(statics.getExtras()).toEqual({});
  });
  it("colours are vertex colours (linear), not materials; same colour, same value", async () => {
    const d = await read((await compileAssetDoc(windmill())).glb);
    const mat = d.getRoot().listMaterials()[0]!;
    expect(mat.getBaseColorFactor()).toEqual([1, 1, 1, 1]);
    expect(mat.getBaseColorTexture()).toBeNull();
    const col = d.getRoot().listNodes().find((n) => n.getName() === "sails")!.getMesh()!.listPrimitives()[0]!.getAttribute("COLOR_0")!;
    expect(col.getElement(0, [0, 0, 0])).toEqual([1, 1, 1]);
    const red = d.getRoot().listNodes().find((n) => n.getName() === "static")!.getMesh()!.listPrimitives()[0]!.getAttribute("COLOR_0")!;
    const seen = new Set<string>();
    for (let i = 0; i < red.getCount(); i++) seen.add(red.getElement(i, [0, 0, 0]).map((v) => v.toFixed(3)).join());
    expect(seen.size).toBe(2);
    expect(seen.has("0.402,0.033,0.016")).toBe(true); // #aa3322 in linear light
  });
  it("flat normals: no vertex is shared, every triangle has its own", async () => {
    const d = await read((await compileAssetDoc(windmill())).glb);
    for (const m of d.getRoot().listMeshes()) {
      const p = m.listPrimitives()[0]!;
      expect(p.getAttribute("NORMAL")!.getCount()).toBe(p.getAttribute("POSITION")!.getCount());
      expect(p.getAttribute("POSITION")!.getCount()).toBe(p.getIndices()!.getCount());
    }
  });
  it("without groups (or without a behaviour) there is exactly one mesh; a group with no behaviour is only a label", async () => {
    const one = await compileAssetDoc(doc({ parts: [part(), part({ id: "p2", pos: [2, 0, 0] })] }));
    expect(one.meshes).toBe(1);
    const label = await compileAssetDoc(doc({ groups: [{ id: "g", pivot: [0, 0, 0] }], parts: [part({ group: "g" }), part({ id: "p2" })] }));
    expect(label.meshes).toBe(1);
    const all = await compileAssetDoc(doc({ groups: [{ id: "g", pivot: [0, 0, 0], behavior: "spin y 10" }], parts: [part({ group: "g" })] }));
    expect(all.meshes).toBe(1); // nothing static: no empty mesh
    expect((await read(all.glb)).getRoot().listNodes().map((n) => n.getName()).sort()).toEqual(["asset", "g"]);
  });
  it("triangle counts equal the analytic count, whatever the parts", async () => {
    const d = windmill();
    const out = await compileAssetDoc(d);
    expect(out.triangles).toBe(countTriangles(good(d)));
  });
  it("rotation is three.js XYZ about the part's centre (90 degrees about Z turns +x into +y)", async () => {
    const d = await read((await compileAssetDoc(doc({ parts: [part({ size: [2, 1, 1], rot: [0, 0, 90] })] }))).glb);
    const p = d.getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute("POSITION")!;
    expect(p.getMax([0, 0, 0]).map((v) => Math.round(v * 1000) / 1000)).toEqual([0.5, 1, 0.5]);
  });
  it("the root node carries the name and the credits the server supplied", async () => {
    const d = await read((await compileAssetDoc(windmill(), { credits: ["Mill by Ana, CC BY 4.0"] })).glb);
    expect(d.getRoot().listNodes().find((n) => n.getName() === "asset")!.getExtras()).toEqual({ name: "Windmill", credits: ["Mill by Ana, CC BY 4.0"] });
    const none = await read((await compileAssetDoc(windmill())).glb);
    expect(none.getRoot().listNodes().find((n) => n.getName() === "asset")!.getExtras()).toEqual({ name: "Windmill" });
  });
  it("is deterministic: the same document gives the same bytes, a changed colour does not", async () => {
    const a = (await compileAssetDoc(windmill())).glb;
    const b = (await compileAssetDoc(JSON.parse(JSON.stringify(windmill())))).glb;
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const c = (await compileAssetDoc(doc({ parts: [part({ colour: "#000001" })] }))).glb;
    const d = (await compileAssetDoc(doc({ parts: [part({ colour: "#000002" })] }))).glb;
    expect(Buffer.from(c).equals(Buffer.from(d))).toBe(false);
  });
  it("re-validates: an invalid document throws with every path", async () => {
    await expect(compileAssetDoc(doc({ parts: [part({ colour: "x", size: [0, 1, 1] })] }))).rejects.toBeInstanceOf(AssetDocError);
    await expect(compileAssetDoc(doc({ parts: [part({ colour: "x", size: [0, 1, 1] })] }))).rejects.toMatchObject({ errors: [{ path: "parts[0].size[0]" }, { path: "parts[0].colour" }] });
  });
  it("splitParts is the split the compile uses", () => {
    const s = splitParts(good(windmill()));
    expect(s.moving.map((m) => [m.group.id, m.parts.map((p) => p.id)])).toEqual([["sails", ["blade-a", "blade-b"]]]);
    expect(s.rest.map((p) => p.id)).toEqual(["tower", "roof"]);
  });
  it("the densest document compiles inside the delivered asset budget", async () => {
    const parts = Array.from({ length: 64 }, (_, i) => part({ id: `s${i}`, prim: "sphere", size: [1], segments: 32, pos: [i % 8, 0, Math.floor(i / 8)], colour: `#0000${(i % 16).toString(16)}0` }));
    const out = await compileAssetDoc(doc({ parts }));
    expect(out.triangles).toBe(64 * 960);
    expect(out.glb.length).toBeLessThan(DELIVERED.asset.maxBytes);
  });
});
