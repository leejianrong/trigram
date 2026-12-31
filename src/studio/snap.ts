// Snapping and clamping. Pure.
export interface SnapSettings { on: boolean; pos: number; rot: number; scale: number }
export const DEFAULT_SNAP: SnapSettings = { on: true, pos: 0.25, rot: 15, scale: 0.25 };

const round = (v: number, step: number) => Math.round(v / step) * step;
/** Float noise from `round` (0.1 + 0.2) would leak into saved documents. */
const tidy = (v: number) => Math.round(v * 1e4) / 1e4;

export const snapPos = (v: number, s: SnapSettings): number => (s.on ? tidy(round(v, s.pos)) : tidy(v));
export const snapScale = (v: number, s: SnapSettings, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, s.on ? tidy(round(v, s.scale)) : tidy(v)));

/** Degrees wrapped to (-180, 180]; the document allows -360..360 but one canonical range keeps snapping and comparisons simple. */
export function wrapDeg(d: number): number {
  const w = ((((d + 180) % 360) + 360) % 360) - 180;
  return w === -180 ? 180 : w;
}
export const snapRot = (deg: number, s: SnapSettings): number => wrapDeg(tidy(s.on ? round(deg, s.rot) : deg));

export interface Bounds { w: number; d: number; h: number }
/** x within w/2, z within d/2, y from 0 to h: the rule the validator enforces on `pos`. */
export function clampPos(p: readonly [number, number, number], b: Bounds): [number, number, number] {
  const c = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  return [c(p[0], -b.w / 2, b.w / 2), c(p[1], 0, b.h), c(p[2], -b.d / 2, b.d / 2)];
}
