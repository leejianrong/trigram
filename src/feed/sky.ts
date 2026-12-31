// A world's sky (ADR-0012, docs/scenes.md): `sky {top, bottom, fog?}` in the extras of the compiled world node, set from the scene document by the studio.
// The viewer and the studio both draw it through `applySky`, so a world looks the same in the feed as it did while building.
import * as THREE from "three";

export interface Sky { top: string; bottom: string; fog: number }
export const DEFAULT_BACKGROUND = 0x0b0b10;

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A sky from untrusted extras: both colours must be #rrggbb, fog is clamped to 0..1 (default 0). Anything else gives null and the world keeps the default background. */
export function readSky(v: unknown): Sky | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const { top, bottom, fog } = v as Record<string, unknown>;
  if (typeof top !== "string" || typeof bottom !== "string" || !HEX.test(top) || !HEX.test(bottom)) return null;
  const f = typeof fog === "number" && Number.isFinite(fog) ? Math.min(1, Math.max(0, fog)) : 0;
  return { top: top.toLowerCase(), bottom: bottom.toLowerCase(), fog: f };
}

/** The first valid `sky` in a loaded glTF scene (the compiler writes it on the `world` node). Seed worlds have none. */
export function findSky(root: { traverse(cb: (n: { userData?: unknown }) => void): void }): Sky | null {
  let found: Sky | null = null;
  root.traverse((n) => {
    if (found) return;
    const u = n.userData;
    if (typeof u === "object" && u !== null && "sky" in u) found = readSky((u as { sky: unknown }).sky);
  });
  return found;
}

/** Fog distances for a world `extent` metres across. fog 0 is none; 1 hides everything past about half the extent. */
export function fogRange(fog: number, extent: number): { near: number; far: number } | null {
  if (!(fog > 0) || !(extent > 0)) return null;
  const far = extent * (3 - 2.5 * Math.min(1, fog));
  return { near: far * 0.15, far };
}

/** Puts `sky` on a three.js scene: a top to bottom gradient background and fog in the bottom colour. Null restores the plain `fallback` colour. Frees the previous gradient. */
export function applySky(scene: THREE.Scene, sky: Sky | null, extent: number, fallback: number = DEFAULT_BACKGROUND): void {
  if (scene.background instanceof THREE.Texture) scene.background.dispose();
  scene.fog = null;
  if (!sky) { scene.background = new THREE.Color(fallback); return; }
  const c = document.createElement("canvas");
  c.width = 2;
  c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 0, c.height);
  grad.addColorStop(0, sky.top);
  grad.addColorStop(1, sky.bottom);
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  scene.background = tex;
  const r = fogRange(sky.fog, extent);
  if (r) scene.fog = new THREE.Fog(new THREE.Color(sky.bottom), r.near, r.far);
}
