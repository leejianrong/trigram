import { describe, expect, it } from "vitest";
import { angleDelta, centroid, pinchRatio, rayGround, StudioCamera, twistAngle, twistToRotY } from "../../src/studio/math";

const P = (x: number, y: number) => ({ x, y });
describe("gesture maths", () => {
  it("measures the twist of two fingers, clockwise positive, across the +-180 seam", () => {
    expect(twistAngle([P(0, 0), P(10, 0)], [P(0, 0), P(0, 10)])).toBeCloseTo(Math.PI / 2);
    expect(twistAngle([P(0, 0), P(10, 0)], [P(0, 0), P(10, 0)])).toBe(0);
    expect(twistAngle([P(0, 0), P(-10, 1)], [P(0, 0), P(-10, -1)])).toBeCloseTo(0.2 * Math.sign(0.2), 1);
    expect(angleDelta(3.1, -3.1)).toBeCloseTo(2 * Math.PI - 6.2);
  });
  it("a clockwise twist turns the object clockwise seen from above (rotY falls)", () => {
    expect(twistToRotY(10, Math.PI / 2)).toBeCloseTo(-80);
  });
  it("pinch ratio is the change in finger distance, and 1 for fingers that start together", () => {
    expect(pinchRatio([P(0, 0), P(100, 0)], [P(0, 0), P(150, 0)])).toBe(1.5);
    expect(pinchRatio([P(0, 0), P(2, 0)], [P(0, 0), P(100, 0)])).toBe(1);
    expect(centroid(P(0, 0), P(10, 20))).toEqual(P(5, 10));
  });
  it("finds where a ray meets the ground, and null when it cannot", () => {
    expect(rayGround([0, 10, 0], [1, -1, 0])).toEqual([10, 0]);
    expect(rayGround([2, 4, 3], [0, -1, 0])).toEqual([2, 3]);
    expect(rayGround([0, 10, 0], [1, 0, 0])).toBeNull();
    expect(rayGround([0, 10, 0], [0, 1, 0])).toBeNull();
    expect(rayGround([0, 1, 0], [0, -1, 0], 3)).toBeNull();
  });
});
describe("studio camera", () => {
  it("orbit keeps the camera above ground and zoom stays in range", () => {
    const c = new StudioCamera();
    c.orbit(0, 9);
    expect(c.elevation).toBeLessThan(1.6);
    c.orbit(0, -9);
    expect(c.elevation).toBeGreaterThan(0);
    c.zoom(1000);
    expect(c.distance).toBe(120);
    c.zoom(1e-9);
    expect(c.distance).toBe(1.5);
  });
  it("sits at its distance from the target", () => {
    const c = new StudioCamera();
    c.distance = 10;
    c.target = [3, 0, 4];
    const p = c.position();
    expect(Math.hypot(p[0] - 3, p[1], p[2] - 4)).toBeCloseTo(10);
  });
  it("pan moves the target along the screen axes on the ground, and keeps it on y = 0", () => {
    const c = new StudioCamera();
    c.azimuth = 0;
    c.distance = 10;
    c.pan(100, 0, 800); // finger right: the world follows, so the target goes left (-x)
    expect(c.target[0]).toBeLessThan(0);
    expect(c.target[2]).toBeCloseTo(0);
    const t0 = c.target[2];
    c.pan(0, -100, 800); // finger up: the world goes away from the camera, target moves toward the camera (+z at azimuth 0)
    expect(c.target[2]).toBeGreaterThan(t0);
    expect(c.target[1]).toBe(0);
  });
});
