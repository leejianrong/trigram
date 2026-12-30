import { cameraDirection, clamp } from "./orbit";

export const MAX_PITCH = 1.5;

export interface FlyInput {
  /** -1..1: forward is positive. */
  forward: number;
  /** -1..1: right is positive. */
  right: number;
  /** -1..1: up is positive (world Y). */
  up: number;
}

/** Orbit zoom to start a flight from. Zoomed far out the flyer would crawl across empty space; zoomed far in they would start inside the scene. */
export function enterZoom(zoom: number): number {
  return clamp(zoom, 0.3, 0.7);
}

/** Cruise speed in world units per second for a scene of the given bounding radius. Clamped, no acceleration. */
export function flySpeed(radius: number): number {
  return clamp(radius * 0.35, 0.2, 40);
}

/** First-person free camera: yaw 0 looks down -Z, positive yaw turns left, positive pitch looks up. No physics. */
export class FlyState {
  x = 0;
  y = 0;
  z = 0;
  yaw = 0;
  pitch = 0;

  /** Start where the orbit camera is, looking at the same target. */
  static fromOrbit(position: [number, number, number], azimuth: number, elevation: number): FlyState {
    const f = new FlyState();
    [f.x, f.y, f.z] = position;
    const [dx, dy, dz] = cameraDirection(azimuth, elevation); // target -> camera
    f.yaw = Math.atan2(dx, dz);
    f.pitch = Math.asin(clamp(-dy, -1, 1));
    f.pitch = clamp(f.pitch, -MAX_PITCH, MAX_PITCH);
    return f;
  }

  look(dYaw: number, dPitch: number): void {
    this.yaw += dYaw;
    this.pitch = clamp(this.pitch + dPitch, -MAX_PITCH, MAX_PITCH);
  }

  forwardVector(): [number, number, number] {
    const cp = Math.cos(this.pitch);
    return [-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp];
  }

  step(dt: number, input: FlyInput, speed: number): void {
    let { forward: f, right: r, up: u } = input;
    const len = Math.hypot(f, r, u);
    if (len > 1) { f /= len; r /= len; u /= len; } // diagonals are not faster
    const [fx, fy, fz] = this.forwardVector();
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const d = speed * dt;
    this.x += (fx * f + rx * r) * d;
    this.y += (fy * f + u) * d;
    this.z += (fz * f + rz * r) * d;
  }
}
