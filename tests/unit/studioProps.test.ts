import { describe, expect, it } from "vitest";
import { parseAmbient, parseNear, SAMPLES } from "../../src/audio/declare";
import { parseBehaviors } from "../../src/feed/behaviors";
import { EFFECTS, parseTap, SOUNDS } from "../../src/feed/tap";
import { Editor } from "../../src/studio/editor";
import { emptyScene, exportJson, importJson, toWire, type AssetInfo } from "../../src/studio/model";
import {
  accepts, ambientForm, AXES, behaviorForms, declaredBy, KINDS, materialNames, MAX_BEHAVIORS, nearForm, newBehavior, normaliseHex, RANGES, serialiseAmbient, serialiseBehavior, serialiseBehaviors,
  serialiseNear, serialiseTap, tapForm, SWATCHES, validSlot,
} from "../../src/studio/props";
import { cleanMusic, cleanSky, presetOf, presetSky, rerollSeed, SEED_MAX, SKY_PRESETS } from "../../src/studio/world";
import { validateScene } from "../../worker/validate/scene";

const mug: AssetInfo = { id: "a-mug", version: 1, title: "Mug", footprint: { w: 1, d: 1, h: 1 } };
let t = 0;
const ed = () => new Editor(emptyScene(), () => (t += 10));
const place = (e: Editor) => { const r = e.addInstance(mug); if (!r.ok) throw new Error(r.message); return r.id; };

describe("serialisers round-trip through the viewer's own parsers", () => {
  it("behaviours: every kind and axis", () => {
    for (const kind of KINDS) for (const axis of AXES) {
      const f = { kind, axis, value: kind === "spin" ? 22 : kind === "bob" ? 0.3 : 15, period: 6 };
      const [b] = parseBehaviors(serialiseBehavior(f));
      expect(b).toMatchObject({ kind, axis });
      if (b!.kind === "spin") expect(b!.dps).toBe(22);
      else if (b!.kind === "bob") expect([b!.amp, b!.period]).toEqual([0.3, 6]);
      else expect([b!.deg, b!.period]).toEqual([15, 6]);
    }
  });
  it("clamps to the grammar's limits and never emits what the parser would clamp or drop", () => {
    expect(serialiseBehavior({ kind: "spin", axis: "y", value: 9999, period: 1 })).toBe("spin y 360");
    expect(serialiseBehavior({ kind: "spin", axis: "y", value: -9999, period: 1 })).toBe("spin y -360");
    expect(serialiseBehavior({ kind: "bob", axis: "z", value: 1000, period: 0.01 })).toBe("bob z 100 0.5");
    expect(serialiseBehavior({ kind: "sway", axis: "x", value: 500, period: 1e6 })).toBe("sway x 90 60");
    expect(serialiseBehavior({ kind: "spin", axis: "q" as "x", value: NaN, period: 1 })).toBe("spin y -360");
    for (const k of KINDS) { const r = RANGES[k]; expect(parseBehaviors(serialiseBehavior({ kind: k, axis: "y", value: r.max, period: 4 }))).toHaveLength(1); }
  });
  it("a list is joined, capped, and empty means no override", () => {
    const s = serialiseBehaviors([newBehavior("spin"), newBehavior("bob"), newBehavior("sway"), newBehavior("spin")])!;
    expect(s.split(";")).toHaveLength(MAX_BEHAVIORS);
    expect(parseBehaviors(s)).toHaveLength(MAX_BEHAVIORS);
    expect(serialiseBehaviors([])).toBeUndefined();
    expect(behaviorForms(s).map((f) => f.kind)).toEqual(["spin", "bob", "sway"]);
    expect(serialiseBehaviors(behaviorForms(s))).toBe(s);
  });
  it("tap: all sounds, effects and holds", () => {
    for (const sound of SOUNDS) expect(parseTap(serialiseTap({ sound }))).toEqual({ sound });
    for (const effect of EFFECTS) expect(parseTap(serialiseTap({ effect }))).toEqual({ effect });
    for (const hold of SAMPLES) expect(parseTap(serialiseTap({ hold }))).toEqual({ hold });
    expect(serialiseTap({ sound: "bell", effect: "hop", hold: "purr" })).toBe("sound bell; hop; hold purr");
    expect(tapForm("sound bell; hop; hold purr")).toEqual({ sound: "bell", effect: "hop", hold: "purr" });
    expect(serialiseTap({})).toBeUndefined();
    expect(serialiseTap({ sound: "nope" as "bell" })).toBeUndefined();
  });
  it("ambient and near: every name, with clamped numbers", () => {
    for (const sample of SAMPLES) expect(parseAmbient(serialiseAmbient({ sample, gain: 0.5, radius: 10 }))).toEqual({ sample, gain: 0.5, radius: 10 });
    expect(serialiseAmbient({ sample: "wind", gain: 7, radius: 0 })).toBe("wind 1 0.5");
    expect(serialiseAmbient({ sample: "wind", gain: -1, radius: 9999 })).toBe("wind 0 200");
    expect(ambientForm("creak 0.4 8")).toEqual({ sample: "creak", gain: 0.4, radius: 8 });
    for (const sound of SOUNDS) expect(parseNear(serialiseNear({ sound, radius: 4 }))).toEqual({ sound, radius: 4 });
    expect(serialiseNear({ sound: "bell", radius: 1000 })).toBe("bell 100");
    expect(nearForm("bell 4")).toEqual({ sound: "bell", radius: 4 });
    expect(nearForm("nonsense")).toBeNull();
  });
  it("accepts() is the validator's test", () => {
    expect(accepts("behavior", "spin y 20")).toBe(true);
    expect(accepts("behavior", "dance")).toBe(false);
    expect(accepts("tap", "sound bell")).toBe(true);
    expect(accepts("tap", "sound gong")).toBe(false);
    expect(accepts("ambient", "wind 0.5 10")).toBe(true);
    expect(accepts("near", "wind 1")).toBe(false);
    expect(accepts("behavior", "spin y 1;".repeat(100))).toBe(false);
  });
});

describe("colours", () => {
  it("normalises hex and rejects the rest", () => {
    expect(normaliseHex("#AABBCC")).toBe("#aabbcc");
    expect(normaliseHex(" abc ")).toBe("#aabbcc");
    expect(normaliseHex("#12345")).toBeNull();
    expect(normaliseHex("#gggggg")).toBeNull();
    expect(normaliseHex("")).toBeNull();
    expect(normaliseHex("red")).toBeNull();
  });
  it("has eight valid swatches and checks slot names like the validator", () => {
    expect(SWATCHES).toHaveLength(8);
    for (const s of SWATCHES) expect(normaliseHex(s)).toBe(s);
    expect(validSlot("Body paint.2")).toBe(true);
    expect(validSlot("")).toBe(false);
    expect(validSlot("__proto__")).toBe(false);
    expect(validSlot("a".repeat(41))).toBe(false);
  });
});

describe("what an asset declares", () => {
  const windmill = {
    name: "root", children: [
      { name: "tower", material: { name: "stone" } },
      { name: "blades", userData: { behavior: "spin z 22", ambient: "creak 0.4 8", tap: "sound bell; spin" }, material: [{ name: "wood" }, { name: "stone" }, { name: "" }] },
      { name: "door", userData: { near: "bell 3", behavior: "garbage" } },
    ],
  };
  it("lists each node's movement and sounds in words, from the same parsers", () => {
    const d = declaredBy(windmill);
    expect(d.behavior).toEqual(["blades: turns around z at 22 degrees per second"]);
    expect(d.ambient).toEqual(["blades: creak loop, volume 0.4, heard within 8 m"]);
    expect(d.tap).toEqual(["blades: plays bell, does a spin"]);
    expect(d.near).toEqual(["door: bell when you come within 3 m"]);
  });
  it("finds nothing on an asset that declares nothing", () => {
    expect(declaredBy({ name: "x", children: [{ name: "y", userData: {} }] })).toEqual({ behavior: [], tap: [], ambient: [], near: [] });
  });
  it("lists named, valid material names once each", () => {
    expect(materialNames(windmill)).toEqual(["stone", "wood"]);
    expect(materialNames({ children: [{ material: { name: "__proto__" } }] })).toEqual([]);
  });
});

describe("world data", () => {
  it("every sky preset is a valid scene sky and is recognised again", () => {
    expect(SKY_PRESETS.map((p) => p.id)).toEqual(["day", "dusk", "night", "overcast", "candy"]);
    for (const p of SKY_PRESETS) {
      const s = validateScene({ v: 1, title: "x", sky: p.sky, instances: [] });
      expect(s.sky).toEqual(p.sky);
      expect(presetOf(presetSky(p.id))).toBe(p.id);
    }
    expect(presetOf({ top: "#000000", bottom: "#ffffff" })).toBeNull();
  });
  it("cleans sky and music like the validator", () => {
    expect(cleanSky({ top: "#ABCDEF", bottom: "#000000", fog: 4 })).toEqual({ top: "#abcdef", bottom: "#000000", fog: 1 });
    expect(cleanSky({ top: "abcdef", bottom: "#000000" })).toBeNull();
    expect(cleanMusic({ mood: "lofi", volume: 3, seed: 99999.7 })).toEqual({ mood: "lofi", volume: 1, seed: SEED_MAX });
    expect(cleanMusic({ mood: "metal", volume: 0.5, seed: 1 })).toBeNull();
    expect(cleanMusic({ mood: "piano", volume: NaN, seed: 1 })).toBeNull();
  });
  it("re-rolls to a different whole number in range", () => {
    expect(rerollSeed(5, 0.5)).toBe(32768);
    expect(rerollSeed(0, 0)).toBe(1);
    expect(rerollSeed(1, 0.9999999)).toBe(SEED_MAX);
    for (const r of [0, 0.3, 1, 2, -1]) { const s = rerollSeed(7, r); expect(Number.isInteger(s) && s >= 0 && s <= SEED_MAX && s !== 7).toBe(true); }
  });
});

describe("editor: properties", () => {
  it("sets, resets, undoes and redoes an override, and the document stays valid", () => {
    const e = ed(), id = place(e);
    expect(e.setProp(id, "behavior", "spin y 30")).toBe(true);
    expect(e.instance(id)!.behavior).toBe("spin y 30");
    expect(validateScene(JSON.parse(exportJson(e.scene)))).toEqual(e.scene);
    expect(e.setProp(id, "behavior", undefined)).toBe(true); // reset to the asset's own
    expect("behavior" in e.instance(id)!).toBe(false);
    expect(e.undoLabel).toBe("Change movement");
    e.undo();
    expect(e.instance(id)!.behavior).toBe("spin y 30");
    e.redo();
    expect(e.instance(id)!.behavior).toBeUndefined();
  });
  it("refuses what the grammar would refuse, and changes nothing", () => {
    const e = ed(), id = place(e);
    expect(e.setProp(id, "behavior", "dance")).toBe(false);
    expect(e.setProp(id, "ambient", "wind")).toBe(false);
    expect(e.setProp(id, "tap", "sound gong")).toBe(false);
    expect(e.setProp("nope", "near", "bell 3")).toBe(false);
    expect(e.canUndo).toBe(true); // only the add
    expect(e.instance(id)!.behavior).toBeUndefined();
  });
  it("merges typing into one undo step per field inside the window, not across fields", () => {
    const e = ed(), id = place(e);
    e.setProp(id, "ambient", "wind 0.2 10");
    e.setProp(id, "ambient", "wind 0.3 10");
    e.setProp(id, "ambient", "wind 0.4 10");
    e.setProp(id, "near", "bell 3");
    e.undo();
    expect(e.instance(id)!.near).toBeUndefined();
    expect(e.instance(id)!.ambient).toBe("wind 0.4 10");
    e.undo();
    expect(e.instance(id)!.ambient).toBeUndefined(); // all three ambient edits were one step
  });
  it("writes sound overrides in the wire form the API reads, and a duplicate keeps them", () => {
    const e = ed(), id = place(e);
    e.setProp(id, "tap", "sound bell; hop");
    e.setProp(id, "ambient", "creak 0.5 8");
    e.setProp(id, "near", "chime 4");
    expect((toWire(e.scene) as { instances: { sound: unknown }[] }).instances[0]!.sound).toEqual({ ambient: "creak 0.5 8", near: "chime 4", tap: "sound bell; hop" });
    expect(importJson(exportJson(e.scene))).toEqual(e.scene);
    const d = e.duplicate();
    expect(d.ok && e.instance(d.id)!.ambient).toBe("creak 0.5 8");
  });
  it("sets and resets a colour, validates it, and keeps keys sorted", () => {
    const e = ed(), id = place(e);
    expect(e.setColour(id, "wood", "#ABC")).toBe(true);
    expect(e.setColour(id, "stone", "#112233")).toBe(true);
    expect(Object.entries(e.instance(id)!.colours)).toEqual([["stone", "#112233"], ["wood", "#aabbcc"]]);
    expect(e.setColour(id, "wood", "blue")).toBe(false);
    expect(e.setColour(id, "__proto__", "#112233")).toBe(false);
    expect(validateScene(JSON.parse(exportJson(e.scene))).instances[0]!.colours).toEqual(e.instance(id)!.colours);
    expect(e.setColour(id, "wood", null)).toBe(true);
    expect(e.setColour(id, "wood", null)).toBe(false);
    e.undo();
    expect(e.instance(id)!.colours.wood).toBe("#aabbcc");
  });
  it("sets sky and music at the world level with undo, and the document stays valid", () => {
    const e = ed();
    place(e);
    const day = presetSky("day")!;
    expect(e.setSky(day)).toBe(true);
    expect(e.setSky(day)).toBe(false);
    expect(e.setSky({ top: "red", bottom: "#fff" })).toBe(false);
    expect(e.setMusic({ mood: "marimba", volume: 0.4, seed: 7 })).toBe(true);
    expect(e.setMusic({ mood: "metal", volume: 0.4, seed: 7 })).toBe(false);
    expect(validateScene(JSON.parse(exportJson(e.scene)))).toEqual(e.scene);
    expect(e.scene.sky).toEqual(day);
    e.undo();
    expect(e.scene.music).toBeUndefined();
    expect("music" in e.scene).toBe(false);
    e.undo();
    expect(e.scene.sky).toBeUndefined();
    e.redo();
    expect(e.scene.sky).toEqual(day);
    expect(e.setSky(undefined)).toBe(true);
    expect("sky" in e.scene).toBe(false);
  });
  it("merges slider drags of the volume into one step", () => {
    const e = ed();
    e.setMusic({ mood: "lofi", volume: 0.5, seed: 1 });
    e.setMusic({ mood: "lofi", volume: 0.6, seed: 1 }, { coalesce: "music" });
    e.setMusic({ mood: "lofi", volume: 0.7, seed: 1 }, { coalesce: "music" });
    e.setMusic({ mood: "lofi", volume: 0.8, seed: 1 }, { coalesce: "music" });
    e.undo();
    expect(e.scene.music!.volume).toBe(0.5);
  });
});
