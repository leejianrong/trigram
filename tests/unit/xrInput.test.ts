import { describe, expect, it } from "vitest";
import { applyHeadYaw, comfortVignette, moveVector, snapTurn, stick, turnAbout, VIGNETTE_MAX, yawOfMatrix } from "../../src/feed/xrInput";

describe("moveVector", () => {
  it("is zero inside the deadzone and for junk", () => {
    expect(moveVector([0, 0, 0.1, -0.1])).toEqual({ forward: 0, right: 0 });
    expect(moveVector([NaN, 0, NaN, NaN])).toEqual({ forward: 0, right: 0 });
    expect(moveVector([])).toEqual({ forward: 0, right: 0 });
  });
  it("reads the xr-standard thumbstick on axes 2,3: up is forward", () => {
    const v = moveVector([0, 0, 0, -1]);
    expect(v.forward).toBeCloseTo(1);
    expect(v.right).toBeCloseTo(0);
  });
  it("falls back to axes 0,1 when 2,3 are silent", () => {
    const v = moveVector([1, 0]);
    expect(v.right).toBeCloseTo(1);
    expect(stick([0.5, 0.2])).toEqual([0.5, 0.2]);
  });
  it("rescales past the deadzone and never exceeds 1", () => {
    const half = moveVector([0, 0, 0, -0.575], 0.15);
    expect(half.forward).toBeCloseTo(0.5);
    expect(Math.hypot(...Object.values(moveVector([0, 0, 1, 1])))).toBeLessThanOrEqual(1.0001);
  });
});

describe("snapTurn", () => {
  it("one flick is one turn, re-armed only after the stick returns", () => {
    const st = { armed: true };
    expect(snapTurn(0.5, st)).toBe(0); // not far enough
    expect(snapTurn(0.9, st)).toBe(1);
    expect(snapTurn(1, st)).toBe(0);
    expect(snapTurn(0.5, st)).toBe(0); // not back yet
    expect(snapTurn(0.1, st)).toBe(0); // re-armed
    expect(snapTurn(-0.9, st)).toBe(-1);
    expect(snapTurn(NaN, st)).toBe(0);
  });
});

describe("comfortVignette", () => {
  it("stays within 0..max and is zero at rest", () => {
    expect(comfortVignette(0, 0, 0, 0.016)).toBe(0);
    let v = 0;
    for (let i = 0; i < 200; i++) v = comfortVignette(5, 50, v, 0.016);
    expect(v).toBeLessThanOrEqual(VIGNETTE_MAX);
    expect(v).toBeGreaterThan(0.8);
  });
  it("eases in quickly and out slowly", () => {
    const up = comfortVignette(1, 0, 0, 0.1);
    const down = VIGNETTE_MAX * 0.6 - comfortVignette(0, 0, VIGNETTE_MAX * 0.6, 0.1);
    expect(up).toBeGreaterThan(0);
    expect(up).toBeLessThan(0.6 * VIGNETTE_MAX); // smoothed, not a jump
    expect(down).toBeLessThan(VIGNETTE_MAX * 0.6 * 0.3);
  });
});

describe("applyHeadYaw", () => {
  it("moves along the head's facing, not the rig's", () => {
    const rig = { x: 0, z: 0, yaw: 1.2 };
    applyHeadYaw(rig, { forward: 1, right: 0 }, 1, 0, 2); // head faces -Z
    expect(rig.x).toBeCloseTo(0);
    expect(rig.z).toBeCloseTo(-2);
    const r2 = { x: 0, z: 0, yaw: 0 };
    applyHeadYaw(r2, { forward: 1, right: 0 }, 1, Math.PI / 2, 1); // head turned left: faces -X
    expect(r2.x).toBeCloseTo(-1);
    expect(r2.z).toBeCloseTo(0, 5);
  });
  it("strafes right of the head and does not speed up on diagonals", () => {
    const r = { x: 0, z: 0, yaw: 0 };
    const d = applyHeadYaw(r, { forward: 1, right: 1 }, 1, 0, 1);
    expect(r.x).toBeGreaterThan(0);
    expect(d).toBeCloseTo(1);
  });
  it("clamps to the world box", () => {
    const r = { x: 0, z: 0, yaw: 0 };
    applyHeadYaw(r, { forward: 1, right: 0 }, 10, 0, 5, { min: [-2, 0, -3], max: [2, 4, 3] });
    expect(r.z).toBe(-3);
    expect(r.x).toBeCloseTo(0);
  });
  it("has no vertical motion at all: the rig has no y", () => {
    const r = { x: 0, z: 0, yaw: 0 } as Record<string, number>;
    applyHeadYaw(r as never, { forward: 1, right: 0 }, 1, 0.3, 1);
    expect(Object.keys(r).sort()).toEqual(["x", "yaw", "z"]);
  });
});

describe("turnAbout and yawOfMatrix", () => {
  it("keeps the pivot in place", () => {
    const rig = { x: 3, z: 1, yaw: 0 };
    turnAbout(rig, 3, 1, 0.5);
    expect(rig).toMatchObject({ x: 3, z: 1 });
    expect(rig.yaw).toBeCloseTo(0.5);
    const r = { x: 0, z: 0, yaw: 0 };
    turnAbout(r, 1, 0, Math.PI / 2); // quarter turn about (1,0): three's +y rotation
    expect(r.x).toBeCloseTo(1);
    expect(r.z).toBeCloseTo(1);
  });
  it("reads yaw from a camera matrix", () => {
    const m = new Array(16).fill(0);
    m[8] = Math.sin(0.7); m[10] = Math.cos(0.7);
    expect(yawOfMatrix(m)).toBeCloseTo(0.7);
  });
});
