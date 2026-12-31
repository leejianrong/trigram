import { describe, expect, it } from "vitest";
import { Editor } from "../../src/studio/editor";
import { emptyScene, exportJson, importJson, toWire, type AssetInfo } from "../../src/studio/model";
import { instanceBox, overlapsXZ } from "../../src/studio/place";
import { clampPos, DEFAULT_SNAP, snapPos, snapRot, snapScale, wrapDeg } from "../../src/studio/snap";
import { validateScene } from "../../worker/validate/scene";
import { SCENE } from "../../worker/limits";

const mug: AssetInfo = { id: "a-mug", version: 1, title: "Mug", footprint: { w: 1, d: 1, h: 1 } };
const table: AssetInfo = { id: "a-table", version: 2, title: "Table", footprint: { w: 2, d: 1, h: 0.8 } };
let t = 0;
const ed = () => new Editor(emptyScene(), () => (t += 10));
const added = (e: Editor, a: AssetInfo, x = 0, z = 0) => { const r = e.addInstance(a, { x, z }); if (!r.ok) throw new Error(r.message); return r.id; };

describe("snapping", () => {
  it("rounds positions to the grid, rotation to 15 degrees, scale to 0.25, and leaves values alone when off", () => {
    expect(snapPos(0.37, DEFAULT_SNAP)).toBe(0.25);
    expect(snapPos(0.38, DEFAULT_SNAP)).toBe(0.5);
    expect(snapPos(0.37, { ...DEFAULT_SNAP, on: false })).toBe(0.37);
    expect(snapRot(52, DEFAULT_SNAP)).toBe(45);
    expect(snapRot(53, DEFAULT_SNAP)).toBe(60);
    expect(snapRot(190, DEFAULT_SNAP)).toBe(-165);
    expect(snapScale(1.1, DEFAULT_SNAP, SCENE.scale)).toBe(1);
    expect(snapScale(0.01, DEFAULT_SNAP, SCENE.scale)).toBe(0.1);
    expect(snapScale(99, DEFAULT_SNAP, SCENE.scale)).toBe(10);
  });
  it("wraps degrees into (-180, 180]", () => {
    expect(wrapDeg(180)).toBe(180);
    expect(wrapDeg(-180)).toBe(180);
    expect(wrapDeg(270)).toBe(-90);
    expect(wrapDeg(-450)).toBe(-90);
  });
  it("clamps to the bounds: x within w/2, z within d/2, y within 0..h", () => {
    expect(clampPos([99, -3, -99], { w: 10, d: 6, h: 4 })).toEqual([5, 0, -3]);
    expect(clampPos([1, 9, 1], { w: 10, d: 6, h: 4 })).toEqual([1, 4, 1]);
  });
});

describe("footprints and stacking", () => {
  it("turns the footprint box with rotY and scales it", () => {
    const b = instanceBox([0, 0, 0], 90, 2, { w: 2, d: 1, h: 0.5 });
    expect(b.maxX).toBeCloseTo(1); // d/2 * 2
    expect(b.maxZ).toBeCloseTo(2); // w/2 * 2
    expect(b.top).toBeCloseTo(1);
  });
  it("overlap needs real penetration: touching side by side is not stacking", () => {
    const a = instanceBox([0, 0, 0], 0, 1, mug.footprint);
    expect(overlapsXZ(a, instanceBox([1, 0, 0], 0, 1, mug.footprint))).toBe(false);
    expect(overlapsXZ(a, instanceBox([0.5, 0, 0], 0, 1, mug.footprint))).toBe(true);
  });
  it("drops on the ground, or on top of what is under the drop point", () => {
    const e = ed();
    e.learn(table);
    const tid = added(e, table, 0, 0);
    expect(e.instance(tid)!.pos).toEqual([0, 0, 0]);
    const m = added(e, mug, 0.25, 0);
    expect(e.instance(m)!.pos[1]).toBeCloseTo(0.8);
    const far = added(e, mug, 5, 5);
    expect(e.instance(far)!.pos).toEqual([5, 0, 5]);
  });
  it("moving an object onto another stacks it, and off again puts it back on the ground", () => {
    const e = ed();
    const tid = added(e, table, 0, 0);
    const m = added(e, mug, 8, 8);
    e.moveTo(m, 0, 0);
    expect(e.instance(m)!.pos).toEqual([0, 0.8, 0]);
    e.moveTo(m, 8, 8);
    expect(e.instance(m)!.pos).toEqual([8, 0, 8]);
    expect(e.instance(tid)!.pos[1]).toBe(0); // the one being stood on never moves
  });
  it("snaps the drop to the grid and keeps it inside the bounds", () => {
    const e = ed();
    expect(e.instance(added(e, mug, 0.37, 0.37))!.pos).toEqual([0.25, 0, 0.25]);
    expect(e.instance(added(e, mug, 500, -500))!.pos).toEqual([20, 0, -20]);
  });
});

describe("commands and history", () => {
  it("add, remove and duplicate are undoable and redoable, restoring order and selection", () => {
    const e = ed();
    const a = added(e, mug, 0, 0);
    const b = added(e, table, 5, 5);
    expect(e.selected).toBe(b);
    e.remove(a);
    expect(e.count).toBe(1);
    e.undo();
    expect(e.scene.instances.map((i) => i.id)).toEqual([a, b]);
    e.redo();
    expect(e.scene.instances.map((i) => i.id)).toEqual([b]);
    e.undo();
    const d = e.duplicate(a);
    expect(d.ok).toBe(true);
    expect(e.count).toBe(3);
    expect(e.scene.instances.map((i) => i.id)[1]).toBe(d.ok ? d.id : "");
    expect(e.instance(e.selected)!.asset).toBe("a-mug");
    e.undo();
    expect(e.count).toBe(2);
  });
  it("a new command clears the redo stack", () => {
    const e = ed();
    added(e, mug);
    e.undo();
    expect(e.canRedo).toBe(true);
    added(e, mug);
    expect(e.canRedo).toBe(false);
  });
  it("a duplicate gets a fresh id and its own position, never the original's", () => {
    const e = ed();
    const a = added(e, mug, 1, 1);
    const d = e.duplicate(a);
    const c = e.instance(d.ok ? d.id : null)!;
    expect(c.id).not.toBe(a);
    expect(c.pos[0]).toBeGreaterThan(1);
    expect(c.pos[2]).toBe(1);
  });
  it("a whole drag is one undo step", () => {
    const e = ed();
    const a = added(e, mug, 0, 0);
    e.beginGesture();
    for (const x of [1, 2, 3, 4]) e.moveTo(a, x, 0);
    e.endGesture();
    expect(e.instance(a)!.pos[0]).toBe(4);
    e.undo();
    expect(e.instance(a)!.pos[0]).toBe(0);
    e.undo();
    expect(e.count).toBe(0);
    e.redo(); e.redo();
    expect(e.instance(a)!.pos[0]).toBe(4);
  });
  it("two drags are two steps", () => {
    const e = ed();
    const a = added(e, mug, 0, 0);
    e.beginGesture(); e.moveTo(a, 1, 0); e.endGesture();
    e.beginGesture(); e.moveTo(a, 2, 0); e.endGesture();
    e.undo();
    expect(e.instance(a)!.pos[0]).toBe(1);
  });
  it("typed changes with the same key inside the window merge; after it they do not", () => {
    let now = 1000;
    const e = new Editor(emptyScene(), () => now, 800);
    const a = added(e, mug);
    e.setTransform(a, { rotY: 10 }, { raw: true, coalesce: "form" });
    now += 100;
    e.setTransform(a, { rotY: 20 }, { raw: true, coalesce: "form" });
    now += 5000;
    e.setTransform(a, { rotY: 30 }, { raw: true, coalesce: "form" });
    e.undo();
    expect(e.instance(a)!.rotY).toBe(20);
    e.undo();
    expect(e.instance(a)!.rotY).toBe(0);
  });
  it("rotation and scale go through snap and range; raw skips snap but not the range", () => {
    const e = ed();
    const a = added(e, mug);
    e.setTransform(a, { rotY: 52, scale: 1.4 });
    expect(e.instance(a)).toMatchObject({ rotY: 45, scale: 1.5 });
    e.setTransform(a, { rotY: 52.5, scale: 99 }, { raw: true });
    expect(e.instance(a)).toMatchObject({ rotY: 52.5, scale: 10 });
    expect(e.setTransform(a, { scale: 10 })).toBe(false);
  });
  it("nudge adds to position and rotation and multiplies scale", () => {
    const e = ed();
    const a = added(e, mug, 1, 1);
    e.nudge(a, { dx: 0.5, dRot: 15, scaleBy: 2 });
    expect(e.instance(a)).toMatchObject({ pos: [1.5, 0, 1], rotY: 15, scale: 2 });
  });
  it("rename validates the node-name charset, empty clears, and undoes", () => {
    const e = ed();
    const a = added(e, mug);
    expect(e.rename(a, "Big Kettle!").ok).toBe(false);
    expect(e.rename(a, "kettle").ok).toBe(true);
    expect(e.instance(a)!.name).toBe("kettle");
    e.rename(a, "");
    expect("name" in e.instance(a)!).toBe(false);
    e.undo();
    expect(e.instance(a)!.name).toBe("kettle");
  });
  it("selecting an unknown id clears the selection; notifies listeners on change only", () => {
    const e = ed();
    let n = 0;
    e.on(() => n++);
    const a = added(e, mug);
    const before = n;
    e.select(a);
    expect(n).toBe(before);
    e.select("nope");
    expect(e.selected).toBeNull();
    expect(n).toBe(before + 1);
  });
});

describe("caps", () => {
  it("refuses the 201st instance with a message, and keeps the 200", () => {
    const e = ed();
    for (let i = 0; i < SCENE.maxInstances; i++) added(e, mug, (i % 20) - 10, Math.floor(i / 20) - 5);
    const r = e.addInstance(mug);
    expect(r).toMatchObject({ ok: false, reason: "instances" });
    expect(!r.ok && r.message).toContain("200");
    expect(e.count).toBe(SCENE.maxInstances);
    expect(e.duplicate(e.scene.instances[0]!.id)).toMatchObject({ ok: false, reason: "instances" });
    expect(validateScene(toWire(e.scene)).instances).toHaveLength(SCENE.maxInstances);
  });
  it("refuses a 51st distinct asset but still allows more of one already used", () => {
    const e = ed();
    for (let i = 0; i < SCENE.maxAssets; i++) added(e, { id: `a-x${i}`, version: 1, title: `X${i}`, footprint: { w: 0.1, d: 0.1, h: 0.1 } }, i - 25, 0);
    expect(e.addInstance({ id: "a-extra", version: 1, title: "Extra", footprint: { w: 1, d: 1, h: 1 } })).toMatchObject({ ok: false, reason: "assets" });
    expect(e.addInstance({ id: "a-x3", version: 1, title: "X3", footprint: { w: 0.1, d: 0.1, h: 0.1 } }).ok).toBe(true);
  });
});

describe("json import and export", () => {
  it("round-trips through the shared validator, and the editor's scene is what the validator returns", () => {
    const e = ed();
    added(e, mug, 1, 2);
    e.nudge(e.selected, { dRot: 30, scaleBy: 2 });
    e.rename(e.selected, "cup");
    const back = importJson(exportJson(e.scene));
    expect(back).toEqual(e.scene);
    expect(validateScene(toWire(back))).toEqual(back);
  });
  it("keeps sound and behaviour overrides across the wire form", () => {
    const s = validateScene({ v: 1, title: "t", instances: [{ id: "i1", asset: "a-mug", version: 1, pos: [0, 0, 0], behavior: "bob y 0.1 4", sound: { tap: "sound bell; hop" } }] });
    expect(s.instances[0]!.tap).toBe("sound bell; hop");
    expect(validateScene(toWire(s))).toEqual(s);
  });
  it("refuses a document outside the bounds or with a bad id, naming the path", () => {
    expect(() => importJson(JSON.stringify({ v: 1, title: "t", bounds: { w: 2, d: 2, h: 2 }, instances: [{ id: "i1", asset: "a-mug", version: 1, pos: [9, 0, 0] }] }))).toThrow(/instances\[0\]\.pos/);
    expect(() => importJson("{")).toThrow(/not valid JSON/);
  });
  it("load replaces the document and clears the history", () => {
    const e = ed();
    added(e, mug);
    e.load(emptyScene("Other"));
    expect(e.count).toBe(0);
    expect(e.canUndo).toBe(false);
    expect(e.scene.title).toBe("Other");
  });
});
