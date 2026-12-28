// Orbit camera state and the maths for the view gizmo. Pure, so it is unit-tested without a browser.
export const MAX_ELEVATION = Math.PI / 2 - 0.002; // stop just short of the poles so lookAt never flips

export type AxisId = "+x" | "-x" | "+y" | "-y" | "+z" | "-z";

export const AXES: { id: AxisId; vec: [number, number, number] }[] = [
  { id: "+x", vec: [1, 0, 0] }, { id: "-x", vec: [-1, 0, 0] },
  { id: "+y", vec: [0, 1, 0] }, { id: "-y", vec: [0, -1, 0] },
  { id: "+z", vec: [0, 0, 1] }, { id: "-z", vec: [0, 0, -1] },
];

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Smallest signed angle to add to `from` to reach `to`. */
export function shortestAngle(from: number, to: number): number {
  const d = (to - from) % (2 * Math.PI);
  return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
}

/** Camera sits on the +axis side looking at the model, so "+z" is the front view and "+y" looks straight down. */
export function viewForAxis(id: AxisId, currentAzimuth: number): { azimuth: number; elevation: number } {
  switch (id) {
    case "+y": return { azimuth: currentAzimuth, elevation: MAX_ELEVATION };
    case "-y": return { azimuth: currentAzimuth, elevation: -MAX_ELEVATION };
    case "+z": return { azimuth: 0, elevation: 0 };
    case "-z": return { azimuth: Math.PI, elevation: 0 };
    case "+x": return { azimuth: Math.PI / 2, elevation: 0 };
    case "-x": return { azimuth: -Math.PI / 2, elevation: 0 };
  }
}

/** Camera offset direction for an azimuth/elevation pair (unit vector). */
export function cameraDirection(azimuth: number, elevation: number): [number, number, number] {
  return [Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth)];
}

/**
 * Where each world axis lands on the gizmo: x/y in [-1,1] (screen right/down) and depth (>0 faces the viewer).
 * The camera looks along -dir with world +Y up, so its basis is derived from azimuth and elevation directly.
 */
export function projectAxes(azimuth: number, elevation: number): { id: AxisId; x: number; y: number; depth: number }[] {
  const [dx, dy, dz] = cameraDirection(azimuth, elevation);
  // right = up x dir (normalised), up' = dir x right
  let rx = dz, rz = -dx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl; rz /= rl;
  const ux = dy * rz, uy = dz * rx - dx * rz, uz = -dy * rx;
  return AXES.map(({ id, vec: [x, y, z] }) => ({
    id,
    x: x * rx + z * rz,
    y: -(x * ux + y * uy + z * uz),
    depth: x * dx + y * dy + z * dz,
  }));
}

export class OrbitState {
  azimuth = 0.6;
  elevation = 0.25;
  zoom = 1;
  autoRotate = true;
  private snap: { azimuth: number; elevation: number } | null = null;

  reset(zoom = 1): void {
    this.azimuth = 0.6;
    this.elevation = 0.25;
    this.zoom = zoom;
    this.autoRotate = true;
    this.snap = null;
  }

  /** Manual orbit input cancels auto-rotate and any snap in flight. */
  orbit(dAzimuth: number, dElevation: number): void {
    this.autoRotate = false;
    this.snap = null;
    this.azimuth += dAzimuth;
    this.elevation = clamp(this.elevation + dElevation, -MAX_ELEVATION, MAX_ELEVATION);
  }

  zoomBy(factor: number): void {
    this.autoRotate = false;
    this.zoom = clamp(this.zoom * factor, 0.2, 3);
  }

  snapToAxis(id: AxisId): void {
    this.autoRotate = false;
    this.snap = viewForAxis(id, this.azimuth);
  }

  /** Advance auto-rotate and snap animation by dt seconds. */
  update(dt: number): void {
    if (this.autoRotate) this.azimuth += 0.24 * dt;
    if (!this.snap) return;
    const k = 1 - Math.exp(-dt * 12);
    this.azimuth += shortestAngle(this.azimuth, this.snap.azimuth) * k;
    this.elevation += (this.snap.elevation - this.elevation) * k;
    if (Math.abs(shortestAngle(this.azimuth, this.snap.azimuth)) < 1e-3 && Math.abs(this.snap.elevation - this.elevation) < 1e-3) {
      this.azimuth = this.snap.azimuth;
      this.elevation = this.snap.elevation;
      this.snap = null;
    }
  }
}
