import { describe, expect, it, vi } from "vitest";
import { compileScene } from "../../optimizer/compile";
import { SCENE } from "../../worker/limits";
import { parseSceneJson, SceneError, validateScene } from "../../worker/validate/scene";
import { asset, assetMap, read, scene } from "../helpers/sceneGlb";

const err = async (p: Promise<unknown>): Promise<SceneError> => {
  try {
    await p;
  } catch (e) {
    return e as SceneError;
  }
  throw new Error("expected a SceneError");
};
const meshesOf = (doc: Awaited<ReturnType<typeof read>>) => doc.getRoot().listNodes().filter((n) => n.getMesh());

describe("compileScene: merge by material", () => {
  it("joins static meshes that share a material into one draw call, across assets", async () => {
    const assets = await assetMap(asset("tree-aaa", [{ colour: [0, 1, 0, 1] }, { colour: [0.4, 0.2, 0, 1], at: [0, 1, 0] }]), asset("rock-bbb", [{ colour: [0.4, 0.2, 0, 1] }]));
    const s = scene([...Array.from({ length: 10 }, (_, i) => ({ asset: "tree-aaa", pos: [i, 0, 0] })), ...Array.from({ length: 10 }, (_, i) => ({ asset: "rock-bbb", pos: [i, 0, 5] }))]);
    const { glb, report } = await compileScene(s, assets);
    expect(report.draw_calls_before).toBe(30);
    expect(report.draw_calls_after).toBe(2); // green, and brown shared by both assets
    expect(report.materials).toBe(2);
    expect(report.triangles).toBe(60);
    const doc = await read(glb);
    expect(meshesOf(doc).filter((n) => n.getName().startsWith("static"))).toHaveLength(2);
    expect(doc.getRoot().listMaterials()).toHaveLength(2);
  });

  it("dedupes identical materials by value, not by name", async () => {
    const assets = await assetMap(asset("a-aaa", [{ colour: [1, 0, 0, 1], material: "red-one" }]), asset("b-bbb", [{ colour: [1, 0, 0, 1], material: "red-two" }]));
    const { report } = await compileScene(scene([{ asset: "a-aaa" }, { asset: "b-bbb" }]), assets);
    expect(report.materials).toBe(1);
    expect(report.draw_calls_after).toBe(1);
  });

  it("bakes position, rotation and scale into the vertices", async () => {
    const assets = await assetMap(asset("quad-aaa", [{}]));
    // The quad corner (1, 0, 0): scale 2 -> (2,0,0); rotY 90 -> (0,0,-2); pos (10, 3, 4) -> (10, 3, 2).
    const { glb } = await compileScene(scene([{ asset: "quad-aaa", pos: [10, 3, 4], rotY: 90, scale: 2 }]), assets);
    const p = (await read(glb)).getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute("POSITION")!;
    const v = [0, 0, 0];
    p.getElement(1, v);
    expect(v[0]).toBeCloseTo(10);
    expect(v[1]).toBeCloseTo(3);
    expect(v[2]).toBeCloseTo(2);
    const n = [0, 0, 0];
    (await read(glb)).getRoot().listMeshes()[0]!.listPrimitives()[0]!.getAttribute("NORMAL")!.getElement(0, n);
    expect([n[0], n[1], n[2]].map((x) => Math.round(x! * 100) / 100)).toEqual([1, 0, 0]); // +Z normal turned by 90 degrees about Y
  });

  it("is deterministic: two runs give the same bytes", async () => {
    const make = () => assetMap(asset("a-aaa", [{ colour: [1, 0, 0, 1] }, { colour: [0, 1, 0, 1], extras: { behavior: "spin y 20" } }]), asset("b-bbb", [{ colour: [0, 0, 1, 1] }]));
    const s = scene([{ asset: "b-bbb", pos: [1, 0, 0] }, { asset: "a-aaa", pos: [2, 0, 0] }, { asset: "b-bbb", pos: [3, 0, 0] }], { sky: { top: "#112233", bottom: "#445566" }, music: { mood: "lofi" } });
    const a = await compileScene(s, await make());
    const b = await compileScene(structuredClone(s), new Map([...(await make())].reverse()));
    expect(Buffer.from(a.glb).equals(Buffer.from(b.glb))).toBe(true);
    expect(a.report).toEqual(b.report);
  });
});

describe("compileScene: moving parts stay separate", () => {
  it("keeps behaviour, tap, sound and emitter nodes with their extras, and merges the rest", async () => {
    const assets = await assetMap(
      asset("mill-aaa", [
        { name: "base", colour: [0.6, 0.6, 0.6, 1] },
        { name: "blades", colour: [1, 1, 1, 1], at: [0, 2, 0], extras: { behavior: "spin z 40", pivot: [0, 2, 0], evil: "x" } },
        { name: "chime", colour: [1, 1, 0, 1], extras: { tap: "sound bell; hop", ambient: "wind 0.5 10", near: "bell 4", emit: "flake 40 8 0.6 0.05 0.3" } },
      ]),
      asset("rock-bbb", [{ colour: [0.6, 0.6, 0.6, 1] }]),
    );
    const { glb, report } = await compileScene(scene([{ asset: "mill-aaa", pos: [5, 0, 0] }, { asset: "rock-bbb" }]), assets);
    const doc = await read(glb);
    const named = (n: string) => doc.getRoot().listNodes().find((x) => x.getName() === n)!;
    expect(named("blades").getExtras()).toEqual({ behavior: "spin z 40", pivot: [0, 2, 0] }); // unknown extras dropped
    expect(named("blades").getMesh()).not.toBeNull();
    expect(named("chime").getExtras()).toMatchObject({ tap: "sound bell; hop", ambient: "wind 0.5 10", near: "bell 4", emit: "flake 40 8 0.6 0.05 0.3" });
    expect(report.kept_nodes).toBe(2);
    // base of the mill and the rock share grey: one static mesh with both; kept parts keep their own draw calls
    const statics = meshesOf(doc).filter((n) => n.getName().startsWith("static"));
    expect(statics).toHaveLength(1);
    expect(statics[0]!.getMesh()!.listPrimitives()[0]!.getIndices()!.getCount()).toBe(12);
    expect(report.draw_calls_after).toBe(3);
  });

  it("an instance override keeps the instance root as its own node with the extras", async () => {
    const assets = await assetMap(asset("lamp-aaa", [{ colour: [1, 1, 0, 1] }]));
    const { glb, report } = await compileScene(scene([{ asset: "lamp-aaa", name: "lamp", pos: [1, 2, 3], scale: 2, behavior: "bob y 0.3 4", sound: { ambient: "hum 0.4 8" } }]), assets);
    const lamp = (await read(glb)).getRoot().listNodes().find((n) => n.getName() === "lamp")!;
    expect(lamp.getExtras()).toEqual({ behavior: "bob y 0.3 4", ambient: "hum 0.4 8" });
    expect(lamp.getTranslation()).toEqual([1, 2, 3]);
    expect(lamp.getScale()).toEqual([2, 2, 2]);
    expect(lamp.getMesh()).not.toBeNull();
    expect(report.kept_nodes).toBe(1);
  });

  it("copies the animation of a moving part onto the copy of its node", async () => {
    const assets = await assetMap(asset("fan-aaa", [{ name: "hub", spin: true }]));
    const { glb } = await compileScene(scene([{ asset: "fan-aaa" }, { asset: "fan-aaa", pos: [3, 0, 0] }]), assets);
    const doc = await read(glb);
    expect(doc.getRoot().listAnimations()).toHaveLength(2);
    const targets = doc.getRoot().listAnimations().map((a) => a.listChannels()[0]!.getTargetNode()!.getName());
    expect(targets).toEqual(["hub", "hub"]);
  });

  it("writes sky and music (ADR-0010 string) and compiledFrom on a root node", async () => {
    const assets = await assetMap(asset("a-aaa", [{}]));
    const { glb } = await compileScene(scene([{ asset: "a-aaa" }], { sky: { top: "#102030", bottom: "#a0b0c0", fog: 0.2 }, music: { mood: "piano", volume: 0.4, seed: 7 } }), assets);
    const w = (await read(glb)).getRoot().listNodes().find((n) => n.getName() === "world")!;
    expect(w.getExtras()).toEqual({ compiledFrom: ["a-aaa@1"], sky: { top: "#102030", bottom: "#a0b0c0", fog: 0.2 }, music: "piano 0.4 7" });
  });

  it("recolours a named material slot on one instance only", async () => {
    const assets = await assetMap(asset("mug-aaa", [{ material: "body", colour: [1, 1, 1, 1] }]));
    const { report } = await compileScene(scene([{ asset: "mug-aaa", colours: { body: "#ff0000" } }, { asset: "mug-aaa" }]), assets);
    expect(report.materials).toBe(2);
    expect((await err(compileScene(scene([{ asset: "mug-aaa", colours: { nope: "#ff0000" } }]), assets))).code).toBe("unknown_colour_slot");
  });
});

describe("compileScene: budgets", () => {
  it("fails over the triangle cap with the numbers and a suggestion, before loading", async () => {
    const loader = vi.fn(async () => new Uint8Array());
    const assets = new Map([["a-aaa@1", { meta: { id: "a-aaa", version: 1, title: "t", author: "a", licence: "CC0-1.0", credit_line: "x", triangles: 50_000 }, glb: loader }]]);
    const e = await err(compileScene(scene(Array.from({ length: 7 }, () => ({ asset: "a-aaa" }))), assets));
    expect(e.toJSON()).toMatchObject({ code: "scene_over_budget", budget: "triangles", value: 350_000, limit: 300_000 });
    expect(e.message).toMatch(/Remove instances/);
    expect(loader).not.toHaveBeenCalled();
  });
  it("stops when the running triangle total passes the cap even without a declared count", async () => {
    const assets = await assetMap(asset("a-aaa", [{}]));
    const e = await err(compileScene(scene(Array.from({ length: 5 }, () => ({ asset: "a-aaa" }))), assets, { limits: { maxTriangles: 7 } }));
    expect(e.toJSON()).toMatchObject({ budget: "triangles", limit: 7 });
  });
  it("fails over the byte cap on the finished file", async () => {
    const assets = await assetMap(asset("a-aaa", [{}]));
    const e = await err(compileScene(scene([{ asset: "a-aaa" }]), assets, { limits: { maxBytes: 100 } }));
    expect(e.toJSON()).toMatchObject({ code: "scene_over_budget", budget: "bytes", limit: 100 });
    expect((e.toJSON().value as number) > 100).toBe(true);
  });
  it("fails over the instance and asset caps", async () => {
    const tooMany = scene(Array.from({ length: SCENE.maxInstances + 1 }, () => ({ asset: "a-aaa" })));
    tooMany.instances.forEach((i, n) => (i.id = `x${n}`));
    expect((await err(compileScene(tooMany, new Map()))).toJSON()).toMatchObject({ budget: "objects", value: SCENE.maxInstances + 1, limit: SCENE.maxInstances });
    const distinct = scene(Array.from({ length: SCENE.maxAssets + 1 }, (_, n) => ({ asset: `asset-${n}` })));
    expect((await err(compileScene(distinct, new Map()))).toJSON()).toMatchObject({ budget: "assets", limit: SCENE.maxAssets });
  });
  it("fails over the kept-node and draw-call caps", async () => {
    const assets = await assetMap(asset("a-aaa", [{ extras: { behavior: "spin y 10" } }]));
    expect((await err(compileScene(scene([{ asset: "a-aaa" }, { asset: "a-aaa" }]), assets, { limits: { maxKeptNodes: 1 } }))).toJSON()).toMatchObject({ budget: "kept_nodes", value: 2, limit: 1 });
    const mats = await assetMap(asset("m-aaa", [{ colour: [1, 0, 0, 1] }, { colour: [0, 1, 0, 1] }]));
    expect((await err(compileScene(scene([{ asset: "m-aaa" }]), mats, { limits: { maxDrawCalls: 1 } }))).toJSON()).toMatchObject({ budget: "draw_calls", value: 2 });
  });
  it("checks asset sizes from the declared numbers without loading or allocating", async () => {
    const loader = vi.fn(async () => new Uint8Array());
    const big = (n: number) => ({ meta: { id: "a-aaa", version: 1, title: "t", author: "a", licence: "CC0-1.0", credit_line: "x" }, declaredBytes: n, glb: loader });
    const e = await err(compileScene(scene([{ asset: "a-aaa" }]), new Map([["a-aaa@1", big(4_000_000_000)]])));
    expect(e.toJSON()).toMatchObject({ budget: "asset_bytes", value: 4_000_000_000, limit: SCENE.maxAssetBytes, asset: "a-aaa@1" });
    const many = new Map(Array.from({ length: 20 }, (_, n) => [`asset-${n}@1`, { ...big(9_000_000), meta: { id: `asset-${n}`, version: 1, title: "t", author: "a", licence: "CC0-1.0", credit_line: "x" } }]));
    const e2 = await err(compileScene(scene(Array.from({ length: 20 }, (_, n) => ({ asset: `asset-${n}` }))), many));
    expect(e2.toJSON()).toMatchObject({ budget: "asset_bytes", limit: SCENE.maxTotalAssetBytes });
    expect(loader).not.toHaveBeenCalled();
  });
  it("a missing asset names the instance; an unreadable glb is asset_invalid", async () => {
    expect((await err(compileScene(scene([{ asset: "gone-aaa" }]), new Map()))).toJSON()).toMatchObject({ code: "asset_missing", instance: "i0" });
    const bad = new Map([["a-aaa@1", { meta: { id: "a-aaa", version: 1, title: "t", author: "a", licence: "CC0-1.0", credit_line: "x" }, glb: new Uint8Array([1, 2, 3]) }]]);
    expect((await err(compileScene(scene([{ asset: "a-aaa" }]), bad))).code).toBe("asset_invalid");
  });
});

describe("compileScene: report", () => {
  it("lists distinct licences with credit lines and flags share-alike", async () => {
    const assets = await assetMap(asset("a-aaa", [{}], { licence: "CC0-1.0", credit_line: "A by Ana, CC0 1.0" }), asset("b-bbb", [{}], { licence: "CC-BY-SA-4.0", credit_line: "B by Bo, CC BY-SA 4.0" }), asset("c-ccc", [{}], { licence: "CC0-1.0", credit_line: "C by Cy, CC0 1.0" }));
    const { report } = await compileScene(scene([{ asset: "a-aaa" }, { asset: "a-aaa" }, { asset: "b-bbb" }, { asset: "c-ccc" }]), assets);
    expect(report.licences).toEqual([{ licence: "CC-BY-SA-4.0", credit_lines: ["B by Bo, CC BY-SA 4.0"] }, { licence: "CC0-1.0", credit_lines: ["A by Ana, CC0 1.0", "C by Cy, CC0 1.0"] }]);
    expect(report.credits.map((c) => c.asset_id)).toEqual(["a-aaa", "b-bbb", "c-ccc"]);
    expect(report.share_alike).toBe(true);
    expect(report.compiledFrom).toEqual(["a-aaa@1", "b-bbb@1", "c-ccc@1"]);
  });
  it("no share-alike without an SA asset", async () => {
    const { report } = await compileScene(scene([{ asset: "a-aaa" }]), await assetMap(asset("a-aaa", [{}])));
    expect(report.share_alike).toBe(false);
  });
});

describe("hostile scene JSON", () => {
  it("drops unknown fields and never touches the prototype", () => {
    const s = parseSceneJson('{"v":1,"title":"t","__proto__":{"polluted":true},"constructor":{"x":1},"evil":1,"instances":[{"id":"a","asset":"abc","version":1,"pos":[0,0,0],"__proto__":{"polluted":true},"hack":"x"}]}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(s).sort()).toEqual(["instances", "title", "v"]);
    expect(Object.keys(s.instances[0]!).sort()).toEqual(["asset", "colours", "id", "pos", "rotY", "scale", "version"]);
  });
  it("drops a client-sent derivedFrom and lineage: only the server writes them (TRI-63)", () => {
    const s = parseSceneJson('{"v":1,"title":"t","derivedFrom":{"post":"p","scene":"s"},"lineage":3,"instances":[]}');
    expect(s).not.toHaveProperty("derivedFrom");
    expect(s).not.toHaveProperty("lineage");
  });
  it("refuses prototype keys as colour slots", () => {
    const text = '{"v":1,"instances":[{"id":"a","asset":"abc","version":1,"pos":[0,0,0],"colours":{"__proto__":"#ffffff"}}]}';
    expect(() => parseSceneJson(text)).toThrow(/valid material name/);
  });
  it("rejects NaN and Infinity, clamps the rest", () => {
    const inst = (extra: Record<string, unknown>) => ({ v: 1, instances: [{ id: "a", asset: "abc", version: 1, pos: [0, 0, 0], ...extra }] });
    expect(() => validateScene(inst({ scale: NaN }))).toThrow(/finite/);
    expect(() => validateScene(inst({ pos: [Infinity, 0, 0] }))).toThrow(/finite/);
    expect(() => parseSceneJson('{"v":1,"instances":[{"id":"a","asset":"abc","version":1,"pos":[1e999,0,0]}]}')).toThrow(/finite/);
    const c = validateScene(inst({ pos: [9999, -9999, 0], scale: 1000, rotY: 720 })).instances[0]!;
    expect(c).toMatchObject({ pos: [500, -500, 0], scale: SCENE.scale[1], rotY: 360 });
  });
  it("refuses a bracket bomb on the string, before parsing", () => {
    const bomb = "[".repeat(100_000);
    const parse = vi.spyOn(JSON, "parse");
    expect(() => parseSceneJson(bomb)).toThrow(/nested deeper/);
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });
  it("refuses a document over the byte cap before parsing it", () => {
    const parse = vi.spyOn(JSON, "parse");
    const e = (() => { try { parseSceneJson(" ".repeat(SCENE.maxDocBytes + 1)); } catch (x) { return x as SceneError; } })()!;
    expect(e.toJSON()).toMatchObject({ code: "scene_over_budget", budget: "scene_bytes" });
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });
  it("a declared-huge list is rejected from its length, without iterating", () => {
    const huge = new Array(10_000_000); // sparse: no allocation
    expect(() => validateScene({ v: 1, instances: huge })).toThrow(/objects budget/);
    expect(() => validateScene({ v: 1, instances: { length: 10_000_000 } })).toThrow(/must be a list/);
    expect(() => parseSceneJson('{"v":1,"instances":{"length":10000000}}')).toThrow(/must be a list/);
  });
  it("rejects duplicate ids, latest-style versions and unknown grammar", () => {
    const base = { id: "a", asset: "abc", version: 1, pos: [0, 0, 0] };
    expect(() => validateScene({ v: 1, instances: [base, base] })).toThrow(/used twice/);
    expect(() => validateScene({ v: 1, instances: [{ ...base, version: "latest" }] })).toThrow(/pins an exact version/);
    expect(() => validateScene({ v: 1, instances: [{ ...base, behavior: "explode y 1" }] })).toThrow(/grammar/);
    expect(validateScene({ v: 1, instances: [{ ...base, behavior: "" }] }).instances[0]!.behavior).toBe("");
    expect(() => validateScene({ v: 1, bounds: { w: 10, d: 10, h: 5 }, instances: [{ ...base, pos: [6, 0, 0] }] })).toThrow(/outside bounds/);
  });
});
