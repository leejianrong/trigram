import { describe, expect, it } from "vitest";
import { MAX_ELEVATION, OrbitState, projectAxes, shortestAngle, viewForAxis } from "../../src/feed/orbit";

const at = (az: number, el: number, id: string) => projectAxes(az, el).find((p) => p.id === id)!;

describe("view gizmo projection", () => {
  it("front view: +X right, +Y up, +Z toward the viewer", () => {
    expect(at(0, 0, "+x")).toMatchObject({ x: 1, depth: 0 });
    expect(at(0, 0, "+y").y).toBeCloseTo(-1); // screen y grows downward, so up is negative
    expect(at(0, 0, "+z").depth).toBeCloseTo(1);
    expect(at(0, 0, "-z").depth).toBeCloseTo(-1);
  });

  it("looking from the right (+X side), +Z points to screen left", () => {
    expect(at(Math.PI / 2, 0, "+x").depth).toBeCloseTo(1);
    expect(at(Math.PI / 2, 0, "+z").x).toBeCloseTo(-1);
  });

  it("top view: +Y faces the viewer and horizontal axes stay finite", () => {
    const top = projectAxes(0.3, MAX_ELEVATION);
    expect(top.find((p) => p.id === "+y")!.depth).toBeGreaterThan(0.99);
    for (const p of top) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });

  it("every view keeps all six axes inside the unit disc", () => {
    for (const az of [0, 1, 2.5, -3]) for (const el of [-MAX_ELEVATION, -0.5, 0, 0.7, MAX_ELEVATION])
      for (const p of projectAxes(az, el)) expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(1.0001);
  });
});

describe("orbit state", () => {
  it("shortestAngle takes the short way round", () => {
    expect(shortestAngle(3, -3)).toBeCloseTo(2 * Math.PI - 6);
    expect(shortestAngle(0, 0.5)).toBeCloseTo(0.5);
  });

  it("clamps elevation so the top and bottom views are reachable but never flip", () => {
    const o = new OrbitState();
    o.orbit(0, 100);
    expect(o.elevation).toBe(MAX_ELEVATION);
    o.orbit(0, -100);
    expect(o.elevation).toBe(-MAX_ELEVATION);
  });

  it("snaps to the top view and keeps the current azimuth", () => {
    const o = new OrbitState();
    o.azimuth = 1.2;
    o.snapToAxis("+y");
    for (let i = 0; i < 120; i++) o.update(1 / 60);
    expect(o.elevation).toBeCloseTo(MAX_ELEVATION, 3);
    expect(o.azimuth).toBeCloseTo(1.2, 3);
  });

  it("snaps to the back view by the short way", () => {
    const o = new OrbitState();
    o.azimuth = 3.0;
    o.snapToAxis("-z");
    for (let i = 0; i < 120; i++) o.update(1 / 60);
    expect(o.azimuth).toBeCloseTo(Math.PI, 3);
    expect(viewForAxis("-z", 0).azimuth).toBe(Math.PI);
  });

  it("manual input cancels auto-rotate and a snap in flight; zoom is clamped", () => {
    const o = new OrbitState();
    o.snapToAxis("+x");
    o.orbit(0.1, 0);
    const az = o.azimuth;
    o.update(0.5);
    expect(o.azimuth).toBe(az);
    o.zoomBy(1000);
    expect(o.zoom).toBe(3);
    o.zoomBy(1e-6);
    expect(o.zoom).toBe(0.2);
  });
});
