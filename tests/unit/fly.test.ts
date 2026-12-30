import { describe, expect, it } from "vitest";
import { FlyState, flySpeed, MAX_PITCH, enterZoom} from "../../src/feed/fly";
import { cameraDirection } from "../../src/feed/orbit";

const none = { forward: 0, right: 0, up: 0 };

describe("fly camera", () => {
  it("starts looking down -Z and moves along the view direction", () => {
    const f = new FlyState();
    f.step(1, { ...none, forward: 1 }, 2);
    expect([f.x, f.y, f.z].map((n) => +n.toFixed(6))).toEqual([0, 0, -2]);
  });

  it("strafes to the right of where it looks, whatever the yaw", () => {
    const f = new FlyState();
    f.look(Math.PI / 2, 0); // turn left: now looking down -X, so right is -Z
    f.step(1, { ...none, right: 1 }, 1);
    expect(f.x).toBeCloseTo(0);
    expect(f.z).toBeCloseTo(-1);
    const fwd = f.forwardVector();
    expect(fwd[0]).toBeCloseTo(-1);
  });

  it("looking up and moving forward climbs; vertical input ignores pitch", () => {
    const f = new FlyState();
    f.look(0, 0.5);
    f.step(1, { ...none, forward: 1 }, 1);
    expect(f.y).toBeGreaterThan(0.4);
    const g = new FlyState();
    g.look(0, 0.5);
    g.step(1, { ...none, up: 1 }, 1);
    expect([g.x, g.y, g.z].map((n) => +n.toFixed(6))).toEqual([0, 1, 0]);
  });

  it("diagonal movement is not faster than straight", () => {
    const f = new FlyState();
    f.step(1, { forward: 1, right: 1, up: 1 }, 3);
    expect(Math.hypot(f.x, f.y, f.z)).toBeCloseTo(3);
  });

  it("pitch is clamped so the view never flips", () => {
    const f = new FlyState();
    f.look(0, 10);
    expect(f.pitch).toBe(MAX_PITCH);
    f.look(0, -20);
    expect(f.pitch).toBe(-MAX_PITCH);
  });

  it("speed scales with the scene and is clamped", () => {
    expect(flySpeed(0.001)).toBe(0.2);
    expect(flySpeed(1e6)).toBe(40);
    expect(flySpeed(10)).toBeCloseTo(3.5);
  });

  it("fromOrbit looks at the orbit target", () => {
    for (const [az, el] of [[0, 0], [1.2, 0.4], [-2, -0.7]] as const) {
      const dir = cameraDirection(az, el);
      const f = FlyState.fromOrbit([dir[0] * 5, dir[1] * 5, dir[2] * 5], az, el);
      const v = f.forwardVector();
      expect(v[0]).toBeCloseTo(-dir[0]);
      expect(v[1]).toBeCloseTo(-dir[1]);
      expect(v[2]).toBeCloseTo(-dir[2]);
    }
  });
});

describe("enterZoom", () => {
  it("pulls a far-out camera in so the flyer starts near the world", () => {
    expect(enterZoom(3)).toBe(0.7);
    expect(enterZoom(1)).toBe(0.7);
  });
  it("keeps a close-up from starting inside the scene", () => {
    expect(enterZoom(0.2)).toBe(0.3);
  });
  it("leaves a sensible zoom alone", () => {
    expect(enterZoom(0.5)).toBe(0.5);
  });
});
