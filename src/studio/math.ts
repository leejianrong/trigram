// Gesture and camera maths, pure so they are unit-tested without a browser.
import { cameraDirection, clamp } from "../feed/orbit";

export interface Pt { x: number; y: number }

/** Smallest signed angle (radians) between two angles. */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  else if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}
const vec = (a: Pt, b: Pt) => Math.atan2(b.y - a.y, b.x - a.x);
const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

/** Twist of a two-finger gesture in screen space, in radians, clockwise positive (screen y runs down). */
export const twistAngle = (prev: [Pt, Pt], cur: [Pt, Pt]): number => angleDelta(vec(...prev), vec(...cur));
/** Pinch ratio: above 1 when the fingers spread. 1 when the previous distance is too small to trust. */
export function pinchRatio(prev: [Pt, Pt], cur: [Pt, Pt]): number {
  const p = dist(...prev);
  return p < 8 ? 1 : dist(...cur) / p;
}
export const centroid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * Where a ray meets the horizontal plane y = `planeY`: [x, z], or null when it points level or away from it.
 * A ray from above the plane through a point below hits; one that rises from the plane misses.
 */
export function rayGround(origin: readonly [number, number, number], dir: readonly [number, number, number], planeY = 0): [number, number] | null {
  if (Math.abs(dir[1]) < 1e-6) return null;
  const t = (planeY - origin[1]) / dir[1];
  if (t <= 0) return null;
  return [origin[0] + dir[0] * t, origin[2] + dir[2] * t];
}

/** Rotation of the selected object in degrees, from the twist of the fingers. The screen turns clockwise while the world turns about +Y counter-clockwise seen from above, so it flips. */
export const twistToRotY = (startDeg: number, twistRad: number): number => startDeg - (twistRad * 180) / Math.PI;

/** Orbit camera around a ground target. Distance in metres, azimuth/elevation in radians (same conventions as the feed's orbit). */
export class StudioCamera {
  target: [number, number, number] = [0, 0, 0];
  azimuth = 0.7;
  elevation = 0.6;
  distance = 18;
  constructor(readonly minDist = 1.5, readonly maxDist = 120) {}
  orbit(dAz: number, dEl: number) {
    this.azimuth += dAz;
    this.elevation = clamp(this.elevation + dEl, 0.05, 1.5);
  }
  zoom(factor: number) { this.distance = clamp(this.distance * factor, this.minDist, this.maxDist); }
  /** Pan along the ground by screen pixels: right and forward follow the camera heading, scaled so the world follows the finger. */
  pan(dxPx: number, dyPx: number, viewHeightPx: number, fovDeg = 40) {
    const perPx = (2 * this.distance * Math.tan((fovDeg * Math.PI) / 360)) / Math.max(1, viewHeightPx);
    const rx = Math.cos(this.azimuth), rz = -Math.sin(this.azimuth); // screen right on the ground
    const fx = -Math.sin(this.azimuth), fz = -Math.cos(this.azimuth); // screen up on the ground
    this.target = [this.target[0] - dxPx * perPx * rx + dyPx * perPx * fx, 0, this.target[2] - dxPx * perPx * rz + dyPx * perPx * fz];
  }
  position(): [number, number, number] {
    const [dx, dy, dz] = cameraDirection(this.azimuth, this.elevation);
    return [this.target[0] + dx * this.distance, this.target[1] + dy * this.distance, this.target[2] + dz * this.distance];
  }
  /** Frame a square ground area of the given side. */
  frame(side: number) { this.distance = clamp(side * 1.1, this.minDist, this.maxDist); this.target = [0, 0, 0]; }
}
