// Pure VR input math (TRI-106 / 42b). No three, no XR types: unit-tested. UNVERIFIED on a device.
import type { Box } from "./bounds";
import { clamp } from "./orbit";
import { FlyState } from "./fly";

export const SNAP_RAD = Math.PI / 6;
const SNAP_FIRE = 0.7, SNAP_REARM = 0.3;

/** The stick of a gamepad: xr-standard puts the thumbstick on axes 2,3 (0,1 are the touchpad, unused); some devices report it on 0,1. */
export function stick(axes: ArrayLike<number>): [number, number] {
  const a = axes[2] ?? 0, b = axes[3] ?? 0;
  if (a !== 0 || b !== 0) return [a, b];
  return [axes[0] ?? 0, axes[1] ?? 0];
}

/** Radial deadzone with the rest rescaled to 0..1. Stick up (negative y) is forward. Non-finite axes count as 0. */
export function moveVector(axes: ArrayLike<number>, deadzone = 0.15): { forward: number; right: number } {
  const [x, y] = stick(axes).map((v) => (Number.isFinite(v) ? v : 0)) as [number, number];
  const m = Math.hypot(x, y);
  if (m <= deadzone) return { forward: 0, right: 0 };
  const k = Math.min(1, (m - deadzone) / (1 - deadzone)) / m;
  return { forward: -y * k, right: x * k };
}

/** One flick = one turn: fires past 0.7, and not again until the stick comes back under 0.3. Returns +1 (right), -1 (left) or 0. */
export function snapTurn(axisX: number, state: { armed: boolean }): -1 | 0 | 1 {
  if (!Number.isFinite(axisX)) return 0;
  if (Math.abs(axisX) < SNAP_REARM) { state.armed = true; return 0; }
  if (!state.armed || Math.abs(axisX) < SNAP_FIRE) return 0;
  state.armed = false;
  return axisX > 0 ? 1 : -1;
}

/** 0..MAX vignette strength from linear speed (0..1 of cruise) and angular speed (rad/s), eased: in quickly, out slowly. `prev` is last frame's value. */
export const VIGNETTE_MAX = 0.85;
export function comfortVignette(linear: number, angular: number, prev: number, dt: number): number {
  const target = clamp(0.6 * Math.abs(linear) + Math.abs(angular) / 3, 0, 1) * VIGNETTE_MAX;
  const rate = target > prev ? 10 : 3;
  return clamp(prev + (target - prev) * (1 - Math.exp(-rate * dt)), 0, VIGNETTE_MAX);
}

/** World yaw of the head from a camera's matrixWorld elements (FlyState convention: 0 looks down -Z, positive turns left). */
export const yawOfMatrix = (m: ArrayLike<number>): number => Math.atan2(m[8]!, m[10]!);

export interface Rig { x: number; z: number; yaw: number }

/**
 * Move the rig along the head's facing (not the rig's), at `speed` m/s, clamped to the world box on x and z. The floor stays put:
 * the rig has no y. Reuses FlyState's step so the feel matches flying. Returns the distance moved.
 */
export function applyHeadYaw(rig: Rig, move: { forward: number; right: number }, dt: number, headYaw: number, speed: number, bounds?: Box): number {
  const f = new FlyState();
  f.x = rig.x; f.z = rig.z; f.yaw = headYaw;
  f.step(dt, { forward: move.forward, right: move.right, up: 0 }, speed);
  let { x, z } = f;
  if (bounds && (bounds.max[0] > bounds.min[0] || bounds.max[2] > bounds.min[2])) {
    x = clamp(x, bounds.min[0], bounds.max[0]);
    z = clamp(z, bounds.min[2], bounds.max[2]);
  }
  const d = Math.hypot(x - rig.x, z - rig.z);
  rig.x = x; rig.z = z;
  return d;
}

/** Turn the rig by `dYaw` about the head's spot (px, pz), so the user stays where they stand and the world swings round them. */
export function turnAbout(rig: Rig, px: number, pz: number, dYaw: number): void {
  const dx = rig.x - px, dz = rig.z - pz, c = Math.cos(dYaw), s = Math.sin(dYaw);
  rig.x = px + c * dx + s * dz;
  rig.z = pz - s * dx + c * dz;
  rig.yaw += dYaw;
}
