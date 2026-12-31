// Starter scenes. A template is a scene document plus what a picker needs (title, description, required assets). See docs/studio.md to author one.
import { assetKey, emptyScene, type AssetInfo, type Scene, type SceneInstance } from "./model";

export interface Template {
  id: string;
  title: string;
  description: string;
  /** Every `asset@version` the scene places. The studio fetches these; pieces whose asset is not in the library are left out (and said so). */
  assets: { id: string; version: number }[];
  scene: Scene;
}

const at = (id: string, asset: string, x: number, z: number, rotY = 0, scale = 1): SceneInstance => ({ id, asset, version: 1, pos: [x, 0, z], rotY, scale, colours: {} });
const needs = (scene: Scene): Template["assets"] => [...new Map(scene.instances.map((i) => [assetKey(i), { id: i.asset, version: i.version }])).values()];

const islandScene: Scene = {
  v: 1, title: "Island", bounds: { w: 30, d: 30, h: 12 }, sky: { top: "#5aa9e6", bottom: "#d6f0ff", fog: 0.1 },
  instances: [at("i1", "a-seed-hut", 0, 0), at("i2", "a-seed-palm", -4, 2.5, 20), at("i3", "a-seed-palm", 4.5, -1.5, 200, 1.2), at("i4", "a-seed-palm", 1, 5, 90, 0.9), at("i5", "a-seed-rock", -3, -4, 45), at("i6", "a-seed-rock", 5, 4, 0, 0.7)],
};
const roomScene: Scene = {
  v: 1, title: "Room", bounds: { w: 10, d: 10, h: 4 }, sky: { top: "#2a2540", bottom: "#4b4068" },
  instances: [at("i1", "a-seed-rug", 0, 0), at("i2", "a-seed-table", 0, 0), at("i3", "a-seed-chair", -1.25, 0, 90), at("i4", "a-seed-chair", 1.25, 0, -90), at("i5", "a-seed-lamp", 3.5, -3), at("i6", "a-seed-plant", -3.5, -3)],
};

export const TEMPLATES: Template[] = [
  { id: "island", title: "Island", description: "A hut, palms and rocks in open air.", assets: needs(islandScene), scene: islandScene },
  { id: "room", title: "Room", description: "A table and chairs on a rug, with a lamp and a plant.", assets: needs(roomScene), scene: roomScene },
];

/**
 * The template as a scene, using only assets the library really has (`available`, from fetching `template.assets`). Pieces of any other asset are left out and listed in
 * `missing`, so a dev or empty library gives an empty ground-plane scene with the template's bounds and sky, never an invalid document. Stacked pieces keep their `pos`.
 */
export function applyTemplate(t: Template, available: ReadonlyMap<string, AssetInfo>): { scene: Scene; missing: string[] } {
  const have = (i: SceneInstance) => available.has(assetKey(i));
  const missing = t.assets.map(assetKey).filter((k) => !available.has(k));
  const base = emptyScene(t.scene.title);
  return { scene: { ...base, ...(t.scene.bounds ? { bounds: { ...t.scene.bounds } } : {}), ...(t.scene.sky ? { sky: { ...t.scene.sky } } : {}), instances: t.scene.instances.filter(have).map((i) => ({ ...i, pos: [...i.pos], colours: { ...i.colours } })) }, missing };
}
