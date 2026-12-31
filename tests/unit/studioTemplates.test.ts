import { describe, expect, it } from "vitest";
import { applyTemplate, TEMPLATES } from "../../src/studio/templates";
import { assetKey, toWire, type AssetInfo } from "../../src/studio/model";
import { validateScene } from "../../worker/validate/scene";

const info = (id: string, version = 1): AssetInfo => ({ id, version, title: id, footprint: { w: 1, d: 1, h: 1 } });
describe("templates", () => {
  it("are valid documents for the shared validator and name every asset they place", () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(["island", "room"]);
    for (const t of TEMPLATES) {
      const s = validateScene(toWire(t.scene));
      expect(s).toEqual(t.scene);
      expect(t.assets.map(assetKey).sort()).toEqual([...new Set(t.scene.instances.map(assetKey))].sort());
      expect(t.title && t.description).toBeTruthy();
    }
  });
  it("with an empty library give an empty ground-plane scene that still validates, and list what is missing", () => {
    for (const t of TEMPLATES) {
      const { scene, missing } = applyTemplate(t, new Map());
      expect(scene.instances).toEqual([]);
      expect(scene.bounds).toEqual(t.scene.bounds);
      expect(missing).toHaveLength(t.assets.length);
      expect(validateScene(toWire(scene))).toEqual(scene);
    }
  });
  it("keep the pieces whose assets exist and drop the rest", () => {
    const t = TEMPLATES[0]!;
    const have = new Map([[assetKey({ id: "a-seed-palm", version: 1 }), info("a-seed-palm")]]);
    const { scene, missing } = applyTemplate(t, have);
    expect(scene.instances.length).toBeGreaterThan(0);
    expect(scene.instances.every((i) => i.asset === "a-seed-palm")).toBe(true);
    expect(missing).toContain("a-seed-hut@1");
    expect(applyTemplate(t, have).scene.instances[0]!.pos).not.toBe(t.scene.instances[1]!.pos); // a copy: editing it never edits the template
  });
});
