import { describe, expect, it } from "vitest";
import { Group, Mesh, Object3D } from "three";
import { ASSET_DOC } from "../../worker/limits";
import { validateAssetDoc } from "../../worker/validate/assetDoc";
import { PRIMS } from "../../worker/validate/assetGeometry";
import { compileAssetDoc } from "../../optimizer/compileAsset";
import { parseBehaviors } from "../../src/feed/behaviors";
import { Animator } from "../../src/feed/animator";
import { AssetModel, addPart, createGroup, deleteGroup, drawCalls, emptyDoc, meter, partBounds, pivotToGroupCentre, pivotToPartBase, removePart, renameGroup, setBehavior, setGroup, setNumber, setPivot, type AssetDoc } from "../../src/studio/asset/model";
import { MotionPreview, type Motion } from "../../src/studio/asset/preview";
import { copyState } from "../../src/studio/assetCopy";
import { behaviorForms, serialiseBehaviors, newBehavior, KINDS } from "../../src/studio/props";

const ok = (e: { ok: boolean }): AssetDoc => { if (!e.ok) throw new Error(JSON.stringify(e)); return (e as unknown as { doc: AssetDoc }).doc; };
const valid = (d: AssetDoc) => { const r = validateAssetDoc(d, { maxTriangles: Infinity }); expect(r.ok, JSON.stringify(r)).toBe(true); };
/** n boxes p1..pn */
const boxes = (n: number): AssetDoc => { let d = emptyDoc("T"); for (let i = 0; i < n; i++) d = ok(addPart(d, "box")); return d; };

describe("groups in the model", () => {
  it("create, rename, delete: parts follow, ids stay valid", () => {
    let d = boxes(2);
    d = ok(createGroup(d, "p1", "Blades Up"));
    expect(d.groups).toEqual([{ id: "blades-up", pivot: [0, 0, 0] }]);
    expect(d.parts[0]!.group).toBe("blades-up");
    expect(createGroup(d, "p2", "blades-up").ok).toBe(false); // taken
    expect(createGroup(d, "nope").ok).toBe(false); // a group needs a part
    expect(ok(createGroup(d, "p2")).groups.map((g) => g.id)).toEqual(["blades-up", "group-2"]);
    d = ok(renameGroup(d, "blades-up", "Rotor!"));
    expect(d.parts[0]!.group).toBe("rotor");
    expect(renameGroup(d, "rotor", "").ok).toBe(false);
    valid(d);
    d = ok(deleteGroup(d, "rotor"));
    expect(d.groups).toEqual([]);
    expect(d.parts.every((p) => p.group === undefined)).toBe(true);
    valid(d);
  });
  it("at most 8 groups; the ninth is refused in words", () => {
    let d = boxes(9);
    for (let i = 1; i <= 8; i++) d = ok(createGroup(d, `p${i}`));
    expect(d.groups).toHaveLength(ASSET_DOC.maxGroups);
    const e = createGroup(d, "p9");
    expect(!e.ok && e.message).toMatch(/at most 8 groups/);
    valid(d);
  });
  it("a group never stays empty: the last part leaving removes it, with a message", () => {
    let d = ok(createGroup(boxes(1), "p1", "a"));
    const e = setGroup(d, "p1", null);
    expect(e.ok && e.doc.groups).toEqual([]);
    expect(e.ok && e.message).toMatch(/had no parts/);
    const r = removePart(d, "p1");
    expect(r.ok && r.doc.groups).toEqual([]);
    d = ok(createGroup(boxes(2), "p1", "a"));
    d = ok(setGroup(d, "p2", "a"));
    expect(ok(setGroup(d, "p1", null)).groups).toHaveLength(1); // p2 still there
  });
  it("pivot numbers are clamped to +-20 m", () => {
    const d = ok(createGroup(boxes(1), "p1", "a"));
    const e = setPivot(d, "a", 0, 99);
    expect(e.ok && e.doc.groups[0]!.pivot).toEqual([20, 0, 0]);
    expect(e.ok && e.message).toMatch(/-20 to 20/);
    expect(ok(setPivot(d, "a", 2, -1.23456)).groups[0]!.pivot[2]).toBe(-1.2346);
    expect(setPivot(d, "a", 0, NaN).ok).toBe(false);
    expect(setPivot(d, "zz", 0, 1).ok).toBe(false);
  });
  it("pivot helpers compute from the parts' bounds, turned parts included", () => {
    let d = boxes(2); // p1 at (0,.5,0), p2 at (0,.5,0): move p2 to x=3 and make it 2 tall
    d = ok(setNumber(d, "p2", { kind: "pos", i: 0 }, 3));
    d = ok(setNumber(d, "p2", { kind: "size", i: 1 }, 2));
    d = ok(setNumber(d, "p2", { kind: "pos", i: 1 }, 2));
    d = ok(createGroup(d, "p1", "g"));
    d = ok(setGroup(d, "p2", "g"));
    expect(partBounds(d.parts[1]!)).toEqual({ min: [2.5, 1, -0.5], max: [3.5, 3, 0.5] });
    expect(ok(pivotToGroupCentre(d, "g")).groups[0]!.pivot).toEqual([1.5, 1.5, 0]);
    expect(ok(pivotToPartBase(d, "g", "p2")).groups[0]!.pivot).toEqual([3, 1, 0]);
    expect(pivotToPartBase(boxes(1), "g", "p1").ok).toBe(false);
    // a box turned 90 degrees about z swaps its width and height in the bounds
    let t = ok(addPart(emptyDoc("T"), "box"));
    t = ok(setNumber(t, "p1", { kind: "size", i: 0 }, 2));
    t = ok(setNumber(t, "p1", { kind: "rot", i: 2 }, 90));
    const b = partBounds(t.parts[0]!);
    expect([b.max[0] - b.min[0], b.max[1] - b.min[1]].map((x) => Math.round(x * 100) / 100)).toEqual([1, 2]);
  });
  it("behaviour: a string the viewer reads is kept, garbage is refused, undefined clears", () => {
    const d = ok(createGroup(boxes(1), "p1", "a"));
    const b = ok(setBehavior(d, "a", "spin y 22"));
    expect(b.groups[0]!.behavior).toBe("spin y 22");
    valid(b);
    expect(setBehavior(d, "a", "wobble").ok).toBe(false);
    expect(setBehavior(d, "a", "x".repeat(401)).ok).toBe(false);
    expect("behavior" in ok(setBehavior(b, "a", undefined)).groups[0]!).toBe(false);
    expect(setBehavior(d, "none", "spin y 1").ok).toBe(false);
  });
  it("behaviour forms round-trip through the existing serialiser and parseBehaviors", () => {
    for (const kind of KINDS) for (const axis of ["x", "y", "z"] as const) {
      const f = { ...newBehavior(kind), axis };
      const text = serialiseBehaviors([f, newBehavior("bob")])!;
      expect(parseBehaviors(text)).toHaveLength(2);
      expect(behaviorForms(text)[0]).toMatchObject({ kind, axis });
      const d = ok(setBehavior(ok(createGroup(boxes(1), "p1", "a")), "a", text));
      valid(d);
    }
    expect(serialiseBehaviors([])).toBeUndefined();
  });
  it("undo and redo: one step per edit, pivot typing coalesces, selection follows", () => {
    let t = 0;
    const m = new AssetModel(boxes(2), () => t, 800);
    m.select("p1");
    expect(m.createGroup("wheel").ok).toBe(true);
    expect(m.selectedGroup).toBe("wheel");
    t = 10_000; m.pivot(0, 1); t += 100; m.pivot(0, 1.5); t += 100; m.pivot(0, 2);
    expect(m.groupDoc!.pivot[0]).toBe(2);
    m.undo();
    expect(m.groupDoc!.pivot[0]).toBe(0); // one step for the typing
    m.undo();
    expect(m.doc.groups).toEqual([]);
    expect(m.selectedGroup).toBeNull();
    m.redo(); m.redo();
    expect(m.doc.groups[0]!.pivot[0]).toBe(2);
    m.selectGroup("wheel");
    m.behavior("spin y 30");
    expect(m.run(setBehavior(m.doc, "wheel", "spin y 30"), "x").ok).toBe(true); // no change: not a step
    m.undo();
    expect(m.groupDoc!.behavior).toBeUndefined();
  });
  it("every state validates: random walk over part and group edits", () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const m = new AssetModel(emptyDoc("Walk"));
    const behs = ["spin y 22", "bob y 0.3 6", "sway z 10 4", "spin x -30; bob y 0.1 2"];
    const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]!;
    for (let step = 0; step < 600; step++) {
      const k = Math.floor(rnd() * 16);
      if (k === 0) m.add(pick(PRIMS));
      else if (k === 1) m.duplicate();
      else if (k === 2 && rnd() < 0.5) m.remove();
      else if (k === 3) m.createGroup(rnd() < 0.5 ? "" : pick(["a", "b", "c", "Bad Name", "d"]));
      else if (k === 4) m.group(rnd() < 0.3 ? null : pick(m.doc.groups.map((g) => g.id).concat("zz")));
      else if (k === 5) m.deleteGroup();
      else if (k === 6) m.renameGroup(pick(["x", "y", "a", ""]));
      else if (k === 7) m.pivot(Math.floor(rnd() * 3), (rnd() - 0.5) * 100);
      else if (k === 8) m.pivotCentre();
      else if (k === 9) m.pivotBase();
      else if (k === 10) m.behavior(rnd() < 0.2 ? undefined : rnd() < 0.2 ? "junk" : pick(behs));
      else if (k === 11) m.undo();
      else if (k === 12) m.redo();
      else if (k === 13) m.select(pick(m.doc.parts.map((p) => p.id).concat(null as unknown as string)));
      else if (k === 14) m.selectGroup(pick(m.doc.groups.map((g) => g.id).concat(null as unknown as string)));
      else m.set({ kind: "pos", i: Math.floor(rnd() * 3) }, (rnd() - 0.5) * 100);
      if (m.doc.parts.length) valid(m.doc);
      expect(m.doc.groups.length).toBeLessThanOrEqual(ASSET_DOC.maxGroups);
      for (const g of m.doc.groups) expect(m.doc.parts.some((p) => p.group === g.id)).toBe(true);
    }
  });
});

describe("draw-call meter", () => {
  it("matches the compiler's mesh count for several documents", async () => {
    let d = boxes(3);
    const cases: AssetDoc[] = [d];
    d = ok(createGroup(d, "p1", "a")); cases.push(d); // a label: still one merged mesh
    d = ok(setBehavior(d, "a", "spin y 22")); cases.push(d); // + one moving mesh
    d = ok(createGroup(d, "p2", "b")); d = ok(setBehavior(d, "b", "bob y 0.2 4")); cases.push(d);
    d = ok(setGroup(d, "p3", "a")); cases.push(d); // p3 now moves too; no part is left static
    for (const c of cases) {
      const out = await compileAssetDoc(c);
      expect(drawCalls(c)).toBe(out.meshes);
      expect(meter(c).drawCalls).toBe(out.drawCalls);
    }
    expect(drawCalls(cases[3]!)).toBe(3);
    expect(drawCalls(cases[4]!)).toBe(2);
    expect(meter(cases[0]!).maxDrawCalls).toBeGreaterThan(8);
  });
});

describe("motion preview", () => {
  const fakeMotion = () => { const calls: string[] = []; let attached: Object3D | null = null; const m: Motion = { attach: (r) => { attached = r; calls.push("attach"); }, update: (t) => calls.push(`u${t}`), clear: () => calls.push("clear"), get count() { return attached ? 1 : 0; } }; return { m, calls }; };
  const scene = (d: AssetDoc) => { const root = new Object3D(), meshes = new Map<string, Mesh>(); for (const p of d.parts) { const mesh = new Mesh(); mesh.position.set(...p.pos); root.add(mesh); meshes.set(p.id, mesh); } return { root, meshes }; };
  it("moves the group's meshes under a pivot node and puts them back exactly", () => {
    let d = boxes(3);
    d = ok(setNumber(d, "p2", { kind: "pos", i: 0 }, 2.5));
    d = ok(createGroup(d, "p2", "blades"));
    d = ok(setGroup(d, "p3", "blades"));
    d = ok(setPivot(d, "blades", 0, 2)); d = ok(setPivot(d, "blades", 1, 1));
    d = ok(setBehavior(d, "blades", "spin z 90"));
    const { root, meshes } = scene(d);
    const before = [...meshes.values()].map((m) => m.position.toArray());
    const { m, calls } = fakeMotion();
    const pv = new MotionPreview(root, (id) => meshes.get(id), m);
    expect(pv.start(d)).toBe(1);
    const node = root.children.find((c) => c.name === "blades") as Group;
    expect(node.position.toArray()).toEqual([2, 1, 0]);
    expect(node.userData).toEqual({ behavior: "spin z 90", pivot: [2, 1, 0] });
    expect(meshes.get("p2")!.parent).toBe(node);
    expect(meshes.get("p2")!.position.toArray()).toEqual([0.5, -0.5, 0]); // relative to the pivot
    expect(meshes.get("p1")!.parent).toBe(root);
    pv.frame(1.5);
    expect(calls).toContain("u1.5");
    pv.stop();
    expect(pv.running).toBe(false);
    expect([...meshes.values()].map((x) => x.position.toArray())).toEqual(before);
    expect([...meshes.values()].every((x) => x.parent === root)).toBe(true);
    expect(root.children.find((c) => c.name === "blades")).toBeUndefined();
    expect(calls.at(-1)).toBe("clear");
  });
  it("nothing moves without a behaviour; the real Animator turns the node about its pivot", () => {
    const d = ok(createGroup(boxes(1), "p1", "a"));
    const { root, meshes } = scene(d);
    const none = new MotionPreview(root, (id) => meshes.get(id), new Animator());
    expect(none.start(d)).toBe(0);
    const d2 = ok(setBehavior(ok(setPivot(d, "a", 0, 1)), "a", "spin y 90"));
    const pv = new MotionPreview(root, (id) => meshes.get(id), new Animator());
    expect(pv.start(d2)).toBe(1);
    pv.frame(1); // a quarter turn per second
    const node = root.children.find((c) => c.name === "a")!;
    expect(node.quaternion.y).toBeGreaterThan(0.1);
    pv.stop();
    expect(meshes.get("p1")!.position.toArray()).toEqual(d2.parts[0]!.pos);
  });
});

describe("Edit a copy", () => {
  it("is enabled only for an asset with a shared source document", () => {
    expect(copyState("a-abc", 200, "?x=1")).toEqual({ ok: true, href: "/studio/asset/abc?x=1" });
    expect(copyState("a-abc", 404)).toMatchObject({ ok: false, reason: expect.stringMatching(/uploaded as a file/) });
    expect(copyState("a-abc", 403)).toMatchObject({ ok: false, reason: expect.stringMatching(/licence/) });
    expect(copyState("a-abc", null)).toMatchObject({ ok: false });
    expect(copyState("seed-chair", 200)).toMatchObject({ ok: false });
    expect(copyState("a-", 200)).toMatchObject({ ok: false });
  });
});
