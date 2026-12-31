import { SCENE } from "../../worker/limits";
import { parseSceneJson, validateScene, type Scene, type SceneInstance } from "../../worker/validate/scene";

export type { Scene, SceneInstance };

/** What the editor knows about a library asset: enough to size, snap and stack it without fetching its file. */
export interface AssetInfo {
  id: string;
  version: number;
  title: string;
  /** Metres, measured by the server (ADR-0012 #1). Origin is the centre of the base on y = 0. */
  footprint: { w: number; d: number; h: number };
  credit?: string;
  kind?: string;
}
export const assetKey = (a: { id: string; version: number } | { asset: string; version: number }): string => `${"asset" in a ? a.asset : a.id}@${a.version}`;

export const DEFAULT_BOUNDS = { w: 40, d: 40, h: 20 } as const;
export const emptyScene = (title = "Untitled world"): Scene => ({ v: 1, title, bounds: { ...DEFAULT_BOUNDS }, instances: [] });

/**
 * The document as the API takes it. The validator returns asset overrides flat (`tap`, `ambient`, `near`) but reads them nested under `sound`,
 * so the wire form is rebuilt here; `validateScene(toWire(s))` equals `s` (tested).
 */
export function toWire(scene: Scene): object {
  return {
    ...scene,
    instances: scene.instances.map(({ tap, ambient, near, ...rest }) => ({
      ...rest,
      ...(tap !== undefined || ambient !== undefined || near !== undefined ? { sound: { ...(ambient !== undefined ? { ambient } : {}), ...(near !== undefined ? { near } : {}), ...(tap !== undefined ? { tap } : {}) } } : {}),
    })),
  };
}
export const exportJson = (scene: Scene): string => JSON.stringify(toWire(scene));

/** Parses and validates text with the same validator the API runs. Throws SceneError (code, path, message). */
export const importJson = (text: string): Scene => parseSceneJson(text);
export const normalise = (raw: unknown): Scene => validateScene(raw);

export const CAPS = { instances: SCENE.maxInstances, assets: SCENE.maxAssets } as const;
export const SCALE = SCENE.scale;
