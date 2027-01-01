import { describe, expect, it } from "vitest";
import { SCENE, WORLD_EVENTS } from "../../worker/limits";
import { validateScene, type Scene } from "../../worker/validate/scene";
import { applyEvents, applyOp, checkOp, diffScenes, sceneHash, type WorldEvent, type WorldOp } from "../../worker/validate/worldEvents";

const base = (): Scene => validateScene({ v: 1, title: "Yard", bounds: { w: 40, d: 40, h: 20 }, instances: [{ id: "a1", asset: "a-hut", version: 1, pos: [0, 0, 0] }] });
const add = (id: string, extra: object = {}): WorldOp => ({ t: "add", inst: { id, asset: "a-tree", version: 1, pos: [1, 0, 1], ...extra } });
const ev = (seq: number, op: WorldOp): WorldEvent => ({ seq, actor: "u", op });
const revert = (seq: number, target: number) => ev(seq, { t: "revert", seq: target });

describe("applyEvents", () => {
  it("applies add, set, remove in seq order", () => {
    const r = applyEvents(base(), [ev(1, add("b1")), ev(2, { t: "set", id: "b1", patch: { pos: [3, 0, 3], rotY: 90 } }), ev(3, { t: "remove", id: "a1" })]);
    expect(r.scene.instances.map((i) => i.id)).toEqual(["b1"]);
    expect(r.scene.instances[0]).toMatchObject({ pos: [3, 0, 3], rotY: 90 });
    expect(r.applied).toEqual([1, 2, 3]);
    expect(r.skipped).toEqual([]);
  });
  it("does not touch the base", () => {
    const b = base();
    const copy = JSON.stringify(b);
    applyEvents(b, [ev(1, add("b1"))]);
    expect(JSON.stringify(b)).toBe(copy);
  });
  it("is deterministic whatever order the events arrive in", () => {
    const events = [ev(1, add("b1")), ev(2, { t: "set", id: "b1", patch: { scale: 2 } }), ev(3, { t: "set", id: "b1", patch: { scale: 3 } }), ev(4, revert(4, 2).op), ev(5, add("c1"))];
    const want = sceneHash(applyEvents(base(), events).scene);
    for (let n = 0; n < 20; n++) {
      const shuffled = [...events].sort(() => Math.random() - 0.5);
      expect(sceneHash(applyEvents(base(), shuffled).scene)).toBe(want);
    }
  });
  it("last writer wins per property, and other properties survive", () => {
    const r = applyEvents(base(), [ev(1, { t: "set", id: "a1", patch: { scale: 2, rotY: 10 } }), ev(2, { t: "set", id: "a1", patch: { scale: 5 } })]);
    expect(r.scene.instances[0]).toMatchObject({ scale: 5, rotY: 10 });
  });
  it("a revert cancels its target, later events still apply", () => {
    const r = applyEvents(base(), [ev(1, { t: "set", id: "a1", patch: { scale: 2 } }), ev(2, { t: "set", id: "a1", patch: { rotY: 45 } }), revert(3, 1)]);
    expect(r.scene.instances[0]).toMatchObject({ scale: 1, rotY: 45 });
    expect(r.reverted).toEqual([1]);
  });
  it("reverting an add makes later ops on it skip, without throwing", () => {
    const r = applyEvents(base(), [ev(1, add("b1")), ev(2, { t: "set", id: "b1", patch: { scale: 2 } }), revert(3, 1)]);
    expect(r.scene.instances.map((i) => i.id)).toEqual(["a1"]);
    expect(r.skipped).toEqual([{ seq: 2, reason: "missing_node" }]);
  });
  it("ignores a revert of a revert, of a missing seq and of a later seq", () => {
    const r = applyEvents(base(), [ev(1, add("b1")), revert(2, 1), revert(3, 2), revert(4, 99), revert(1.5 as number, 9)]);
    expect(r.scene.instances.map((i) => i.id)).toEqual(["a1"]);
    expect(r.reverted).toEqual([1]);
  });
  it("skips an op on a node that no longer exists, and a duplicate id", () => {
    const r = applyEvents(base(), [ev(1, { t: "remove", id: "a1" }), ev(2, { t: "set", id: "a1", patch: { scale: 2 } }), ev(3, { t: "remove", id: "a1" }), ev(4, add("b1")), ev(5, add("b1"))]);
    expect(r.skipped).toEqual([{ seq: 2, reason: "missing_node" }, { seq: 3, reason: "missing_node" }, { seq: 5, reason: "duplicate_id" }]);
    expect(r.scene.instances.map((i) => i.id)).toEqual(["b1"]);
  });
  it("skips an op over the scene budget and keeps folding", () => {
    const many = Array.from({ length: SCENE.maxInstances + 5 }, (_, n) => ev(n + 1, add(`n${n.toString(36)}`)));
    const r = applyEvents(base(), many);
    expect(r.scene.instances).toHaveLength(SCENE.maxInstances);
    expect(r.skipped).toHaveLength(6);
    expect(r.skipped.every((s) => s.reason === "scene_over_budget")).toBe(true);
  });
  it("skips garbage stored ops instead of throwing", () => {
    const r = applyEvents(base(), [{ seq: 1, op: { t: "bogus" } as never }, ev(2, add("b1", { pos: [9999, 0, 0] })), ev(3, add("c1"))]);
    expect(r.skipped.map((s) => s.seq)).toEqual([1, 2]);
    expect(r.scene.instances.map((i) => i.id)).toEqual(["a1", "c1"]);
  });
  it("sets and clears sound and behaviour overrides; null gives the asset's own value back", () => {
    const on = applyEvents(base(), [ev(1, { t: "set", id: "a1", patch: { behavior: "spin y 20", tap: "pulse", name: "door" } })]).scene.instances[0]!;
    expect(on).toMatchObject({ behavior: "spin y 20", name: "door" });
    expect(on.tap).toBeTruthy();
    const off = applyEvents(base(), [ev(1, { t: "set", id: "a1", patch: { behavior: "spin y 20", name: "door" } }), ev(2, { t: "set", id: "a1", patch: { behavior: null, name: null } })]).scene.instances[0]!;
    expect(off.behavior).toBeUndefined();
    expect(off.name).toBeUndefined();
  });
  it("sets and removes the sky and music", () => {
    const r = applyEvents(base(), [ev(1, { t: "world", sky: { top: "#112233", bottom: "#445566" } })]).scene;
    expect(r.sky).toEqual({ top: "#112233", bottom: "#445566" });
    expect(applyEvents(r, [ev(2, { t: "world", sky: null })]).scene.sky).toBeUndefined();
  });
  it("keeps the kept-node budget", () => {
    const events = Array.from({ length: SCENE.maxKeptNodes + 2 }, (_, n) => ev(n + 1, add(`k${n.toString(36)}`, { behavior: "spin y 20" })));
    const r = applyEvents(base(), events);
    expect(r.scene.instances.filter((i) => i.behavior)).toHaveLength(SCENE.maxKeptNodes);
    expect(r.skipped).toHaveLength(2);
  });
  it("the result always passes the scene validator", () => {
    const r = applyEvents(base(), [ev(1, add("b1")), ev(2, { t: "set", id: "b1", patch: { colours: { Roof: "#AA0000" }, scale: 99 } })]);
    expect(() => validateScene(JSON.parse(JSON.stringify((r.scene)))) ).not.toThrow();
    expect(r.scene.instances[1]!.scale).toBe(SCENE.scale[1]);
  });
});

describe("applyOp", () => {
  it("throws for an invalid op (never appended by the server)", () => {
    expect(() => applyOp(base(), add("b1", { pos: [1, 2] }))).toThrow(/pos/);
    expect(() => applyOp(base(), add("B1"))).toThrow(/id/);
    expect(() => applyOp(base(), { t: "set", id: "a1", patch: { behavior: "nonsense words" } })).toThrow(/grammar/);
  });
});

describe("checkOp", () => {
  it("accepts each shape and cuts unknown fields", () => {
    expect(checkOp({ t: "remove", id: "a1", extra: 1 })).toEqual({ t: "remove", id: "a1" });
    expect(checkOp({ t: "set", id: "a1", patch: { scale: 2, evil: 1 } })).toEqual({ t: "set", id: "a1", patch: { scale: 2 } });
  });
  it("rejects bad shapes with a path", () => {
    for (const bad of [null, [], { t: "nope" }, { t: "remove" }, { t: "remove", id: "A!" }, { t: "set", id: "a1", patch: {} }, { t: "set", id: "a1", patch: { scale: null } }, { t: "add", inst: 3 }, { t: "world" }, { t: "revert", seq: 0 }]) {
      expect(() => checkOp(bad)).toThrow();
    }
  });
  it("rejects an op over the size cap", () => {
    expect(() => checkOp({ t: "add", inst: { id: "a", name: "x".repeat(WORLD_EVENTS.maxOpBytes) } })).toThrow(/budget/);
  });
  it("ignores inherited properties", () => {
    const o = Object.create({ t: "remove", id: "a1" });
    expect(() => checkOp(o)).toThrow();
  });
});

describe("diffScenes", () => {
  it("turns an edit into ops that reproduce it", () => {
    const a = base();
    let b = applyEvents(a, [ev(1, add("b1")), ev(2, { t: "set", id: "a1", patch: { rotY: 30, behavior: "spin y 10" } }), ev(3, { t: "world", sky: { top: "#000000", bottom: "#ffffff" } })]).scene;
    b = { ...b, instances: b.instances.filter((i) => i.id !== "zz") };
    const ops = diffScenes(a, b);
    expect(ops.map((o) => o.t)).toEqual(["add", "set", "world"]);
    expect(sceneHash(applyEvents(a, ops.map((op, n) => ev(n + 1, op))).scene)).toBe(sceneHash(b));
    expect(diffScenes(b, b)).toEqual([]);
  });
  it("removes, and clears an override with null", () => {
    const a = applyEvents(base(), [ev(1, { t: "set", id: "a1", patch: { name: "x" } })]).scene;
    const b = { ...a, instances: [{ ...a.instances[0]!, name: undefined }] };
    delete b.instances[0]!.name;
    expect(diffScenes(a, b)).toEqual([{ t: "set", id: "a1", patch: { name: null } }]);
    expect(diffScenes(a, { ...a, instances: [] })).toEqual([{ t: "remove", id: "a1" }]);
  });
});
