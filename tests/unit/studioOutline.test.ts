import { describe, expect, it } from "vitest";
import { Editor } from "../../src/studio/editor";
import { fieldSpecs, fmt, outlineRows, parseField, rotDisplay, said, SHORTCUTS } from "../../src/studio/fields";
import { emptyScene, type AssetInfo } from "../../src/studio/model";

const mug: AssetInfo = { id: "a-mug", version: 1, title: "Mug", footprint: { w: 1, d: 1, h: 1 } };
const lamp: AssetInfo = { id: "a-lamp", version: 1, title: "Lamp", footprint: { w: 1, d: 1, h: 1 } };
let t = 0;
const ed = () => new Editor(emptyScene(), () => (t += 10));
const add = (e: Editor, a: AssetInfo, x = 0, z = 0) => { const r = e.addInstance(a, { x, z }); if (!r.ok) throw new Error(r.message); return r.id; };
const spec = (k: string) => fieldSpecs({ w: 40, d: 20, h: 10 }).find((s) => s.key === k)!;

describe("numeric input", () => {
  it("accepts in-range numbers exactly, with no snapping", () => {
    expect(parseField("1.37", spec("x"))).toEqual({ value: 1.37 });
    expect(parseField(" -2 ", spec("z"))).toEqual({ value: -2 });
  });
  it("refuses garbage with a message and no value", () => {
    for (const raw of ["", "  ", "abc", "1e999", "NaN"]) { const p = parseField(raw, spec("x")); expect(p.value).toBeNull(); expect(p.message).toMatch(/Position X/); }
  });
  it("clamps out-of-range values and says so, per field limits", () => {
    expect(parseField("99", spec("x"))).toMatchObject({ value: 20, message: expect.stringContaining("-20 to 20") });
    expect(parseField("99", spec("z"))).toMatchObject({ value: 10 }); // d = 20
    expect(parseField("-1", spec("y"))).toMatchObject({ value: 0 });
    expect(parseField("0", spec("scale"))).toMatchObject({ value: 0.1 });
    expect(parseField("50", spec("scale"))).toMatchObject({ value: 10 });
  });
  it("wraps rotation to 0..360 and accepts negatives, with no message", () => {
    expect(parseField("450", spec("rot"))).toEqual({ value: 90 });
    expect(parseField("-90", spec("rot"))).toEqual({ value: 270 });
    expect(rotDisplay(-165)).toBe(195);
    expect(fmt(0.1 + 0.2)).toBe("0.3");
  });
});

describe("outline", () => {
  it("lists in document order and numbers default names per asset", () => {
    const e = ed();
    e.learn(mug); e.learn(lamp);
    const a = add(e, mug), b = add(e, lamp, 2), c = add(e, mug, 4);
    const rows = outlineRows(e.scene.instances, (i) => (i.asset === "a-mug" ? "Mug" : "Lamp"), b);
    expect(rows.map((r) => [r.id, r.name, r.selected])).toEqual([[a, "Mug 1", false], [b, "Lamp 1", true], [c, "Mug 2", false]]);
  });
  it("shows a set name instead of the default", () => {
    const e = ed();
    const a = add(e, mug);
    e.rename(a, "my-mug");
    expect(outlineRows(e.scene.instances, () => "Mug", null)[0]!.name).toBe("my-mug");
  });
});

describe("rename validation (editor)", () => {
  it("accepts node names, refuses spaces and long names, undoes", () => {
    const e = ed();
    const a = add(e, mug);
    expect(e.rename(a, "Mug-2")).toEqual({ ok: true });
    expect(e.instance(a)!.name).toBe("mug-2");
    expect(e.rename(a, "has space").ok).toBe(false);
    expect(e.rename(a, "x".repeat(33)).ok).toBe(false);
    e.undo();
    expect(e.instance(a)!.name).toBeUndefined();
  });
});

describe("typed edits through the editor", () => {
  it("coalesce into one undo step per field, exact values, one step back", () => {
    const e = ed();
    const a = add(e, mug);
    const before = e.instance(a)!.pos;
    const o = { raw: true, coalesce: "form-x" };
    e.setTransform(a, { pos: [1, 0, 0] }, o);
    e.setTransform(a, { pos: [1.3, 0, 0] }, o);
    e.setTransform(a, { pos: [1.37, 0, 0] }, o);
    expect(e.instance(a)!.pos[0]).toBe(1.37);
    e.setTransform(a, { rotY: 33 }, { raw: true, coalesce: "form-rot" });
    expect(e.instance(a)!.rotY).toBe(33);
    e.undo();
    expect(e.instance(a)!.rotY).toBe(0);
    expect(e.instance(a)!.pos[0]).toBe(1.37);
    e.undo();
    expect(e.instance(a)!.pos).toEqual(before);
    e.redo();
    expect(e.instance(a)!.pos[0]).toBe(1.37);
  });
  it("clamps to the bounds instead of corrupting the document", () => {
    const e = ed();
    const a = add(e, mug);
    e.setTransform(a, { pos: [999, -5, -999], scale: 99 }, { raw: true });
    expect(e.instance(a)!.pos).toEqual([20, 0, -20]);
    expect(e.instance(a)!.scale).toBe(10);
  });
  it("outline delete then undo restores the object and its selection", () => {
    const e = ed();
    const a = add(e, mug), b = add(e, lamp, 2);
    e.select(a);
    e.remove(b);
    expect(e.selected).toBe(a);
    e.undo();
    expect(e.scene.instances.map((i) => i.id)).toEqual([a, b]);
    expect(e.selected).toBe(b);
    e.remove(a);
    expect(e.selected).toBe(b);
    e.undo();
    expect(e.selected).toBe(a);
    expect(e.scene.instances.map((i) => i.id)).toEqual([a, b]);
  });
});

describe("announcements", () => {
  it("says what happened in plain words", () => {
    expect(said.added("Mug 1")).toBe("Added Mug 1");
    expect(said.deleted("Mug 1")).toBe("Deleted Mug 1");
    expect(said.moved(1.5, -2)).toBe("Moved to 1.5, -2");
    expect(said.rotated(-90)).toBe("Rotated to 270 degrees");
    expect(said.undone("Move")).toBe("Undone: Move");
    expect(said.undone()).toBe("Nothing to undo");
    expect(SHORTCUTS.some(([k]) => k === "?")).toBe(true);
  });
});
