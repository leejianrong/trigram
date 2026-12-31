// Where things go: footprints on the ground plane and stacking on top of each other. Pure.
import type { AssetInfo, Scene, SceneInstance } from "./model";
import { assetKey } from "./model";

export interface Box { minX: number; maxX: number; minZ: number; maxZ: number; top: number; bottom: number }

/** The axis-aligned box of an instance: the footprint (w by d) turned by rotY, scaled, standing on pos.y. */
export function instanceBox(pos: readonly [number, number, number], rotY: number, scale: number, fp: AssetInfo["footprint"]): Box {
  const r = (rotY * Math.PI) / 180;
  const c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  const hx = ((c * fp.w + s * fp.d) / 2) * scale;
  const hz = ((s * fp.w + c * fp.d) / 2) * scale;
  return { minX: pos[0] - hx, maxX: pos[0] + hx, minZ: pos[2] - hz, maxZ: pos[2] + hz, bottom: pos[1], top: pos[1] + fp.h * scale };
}

/** Overlap in x and z by more than `eps` metres, so objects that only touch side by side do not stack. */
export const overlapsXZ = (a: Box, b: Box, eps = 0.02): boolean => a.minX < b.maxX - eps && a.maxX > b.minX + eps && a.minZ < b.maxZ - eps && a.maxZ > b.minZ + eps;

type Lookup = (i: SceneInstance) => AssetInfo | undefined;
export const lookupIn = (assets: ReadonlyMap<string, AssetInfo>): Lookup => (i) => assets.get(assetKey(i));

/**
 * Resting height for something with this footprint at (x, z): the top of the highest instance it overlaps, or 0 (the ground).
 * `ignore` is the instance being moved. Instances whose asset is unknown do not take part.
 */
export function restHeight(scene: Scene, find: Lookup, probe: Box, ignore?: string): number {
  let y = 0;
  for (const o of scene.instances) {
    if (o.id === ignore) continue;
    const info = find(o);
    if (!info) continue;
    const b = instanceBox(o.pos, o.rotY, o.scale, info.footprint);
    if (overlapsXZ(probe, b) && b.top > y) y = b.top;
  }
  return y;
}
