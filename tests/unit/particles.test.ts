import { describe, expect, it } from "vitest";
import { BURST, capWorld, LIMITS, parseBurst, parseEmit, particleAt, plan, seedsFor, type Motion } from "../../src/feed/particles";

const box = { w: 10, h: 4, d: 6 };
const snow: Motion = { kind: "flake", speed: 1, size: 0.05, spread: 0, cycle: 4, box, burst: false };

describe("parseEmit", () => {
  it("reads kind, rate, life, speed, size and spread", () => {
    expect(parseEmit("flake 40 8 0.6 0.05 0.3")).toEqual({ kind: "flake", rate: 40, life: 8, speed: 0.6, size: 0.05, spread: 0.3 });
  });
  it("spread is optional", () => expect(parseEmit("smoke 8 4 0.5 0.3")?.spread).toBe(0));
  it("clamps every number", () => {
    expect(parseEmit("rain 99999 9999 999 999 999")).toEqual({ kind: "rain", rate: LIMITS.rate, life: 30, speed: 20, size: 2, spread: 5 });
    expect(parseEmit("rain -5 0 -3 0 -1")).toEqual({ kind: "rain", rate: 0, life: 0.2, speed: 0, size: 0.005, spread: 0 });
  });
  it("drops unknown kinds, missing or non-numeric parts and oversized text", () => {
    for (const bad of ["lava 1 1 1 1", "flake 1 1 1", "flake a 1 1 1", "flake 1 1 1 1 x", "", 5, null, `flake 1 1 1 1 ${"0".repeat(200)}`]) expect(parseEmit(bad)).toBeNull();
  });
});

describe("parseBurst", () => {
  it("reads puff and confetti with a count, clamped to 1..64", () => {
    expect(parseBurst("puff 24")).toEqual({ kind: "puff", count: 24 });
    expect(parseBurst("confetti 5000")?.count).toBe(LIMITS.burst);
    expect(parseBurst("confetti 0")?.count).toBe(1);
  });
  it("drops anything else", () => {
    for (const bad of ["flake 3", "puff", "puff x", undefined]) expect(parseBurst(bad)).toBeNull();
  });
});

describe("plan and caps", () => {
  it("count is rate times the time a particle lives", () => {
    expect(plan({ kind: "smoke", rate: 10, life: 4, speed: 1, size: 1, spread: 0 }, box)).toEqual({ cycle: 4, count: 40 });
  });
  it("falling kinds recycle when they reach the ground", () => {
    expect(plan({ kind: "flake", rate: 10, life: 30, speed: 1, size: 1, spread: 0 }, box)).toEqual({ cycle: 4, count: 40 });
  });
  it("a still stream (speed 0) lives its full life, and rate 0 makes nothing", () => {
    expect(plan({ kind: "flake", rate: 10, life: 3, speed: 0, size: 1, spread: 0 }, box).cycle).toBe(3);
    expect(plan({ kind: "flake", rate: 0, life: 3, speed: 1, size: 1, spread: 0 }, box).count).toBe(0);
  });
  it("caps one emitter", () => {
    expect(plan({ kind: "smoke", rate: LIMITS.rate, life: 30, speed: 1, size: 1, spread: 0 }, box).count).toBe(LIMITS.perEmitter);
  });
  it("shrinks all emitters in proportion past the world cap, and leaves a small world alone", () => {
    expect(capWorld([100, 200])).toEqual([100, 200]);
    const out = capWorld([2000, 2000, 2000, 2000]);
    expect(out.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(LIMITS.perWorld);
    expect(new Set(out).size).toBe(1);
  });
});

describe("particleAt", () => {
  const seed = [0.5, 0.5, 0.25, 0] as const;
  it("a flake starts at the top of the box and falls at its speed, and is gone (invisible) by the ground", () => {
    const top = particleAt(snow, seed, 0);
    expect(top.y).toBeCloseTo(box.h);
    expect(particleAt(snow, seed, 2).y).toBeCloseTo(box.h - 2);
    expect(particleAt(snow, seed, 3.99).alpha).toBeLessThan(0.05);
    expect(particleAt(snow, seed, 2).alpha).toBe(1);
  });
  it("never leaves the box vertically before it reaches the ground", () => {
    for (let t = 0; t < 4; t += 0.1) expect(particleAt(snow, seed, t).y).toBeGreaterThanOrEqual(-1e-9);
  });
  it("loops, and the seed offsets the phase", () => {
    expect(particleAt(snow, seed, 1).y).toBeCloseTo(particleAt(snow, seed, 5).y);
    expect(particleAt(snow, [0.5, 0.5, 0.25, 0.5], 0).y).toBeCloseTo(box.h - 2);
  });
  it("smoke rises from the floor, grows and fades out", () => {
    const smoke: Motion = { ...snow, kind: "smoke", size: 1 };
    const a = particleAt(smoke, seed, 0.6), z = particleAt(smoke, seed, 3.8);
    expect(a.y).toBeGreaterThan(0);
    expect(z.y).toBeGreaterThan(a.y);
    expect(z.size).toBeGreaterThan(a.size * 2);
    expect(z.alpha).toBeLessThan(a.alpha);
  });
  it("sways sideways by at most the spread", () => {
    const swayer = { ...snow, spread: 0.5 };
    for (let t = 0; t < 4; t += 0.25) {
      const p = particleAt(swayer, [0.5, 0.5, 0.1, 0], t);
      expect(Math.abs(p.x)).toBeLessThanOrEqual(0.5 + 1e-9);
    }
  });
  it("a burst is invisible before the tap and after it ends, and flies out from the middle in between", () => {
    const b: Motion = { kind: "confetti", speed: BURST.speed, size: BURST.size, spread: 0, cycle: BURST.cycle, box, burst: true };
    const s = [0.9, 0.5, 0.5, 0] as const;
    expect(particleAt(b, s, -1).alpha).toBe(0);
    expect(particleAt(b, s, BURST.cycle + 0.1).alpha).toBe(0);
    const start = particleAt(b, s, 0), mid = particleAt(b, s, 0.5);
    expect([start.x, start.y, start.z]).toEqual([0, box.h / 2, 0]);
    expect(mid.x).toBeGreaterThan(0.3);
    expect(mid.alpha).toBe(1);
  });
});

describe("seedsFor", () => {
  it("is stable, in 0..1, four per particle, and differs by seed", () => {
    const a = seedsFor(7, 50);
    expect(a.length).toBe(200);
    expect([...a]).toEqual([...seedsFor(7, 50)]);
    expect([...a]).not.toEqual([...seedsFor(8, 50)]);
    expect(a.every((v) => v >= 0 && v < 1)).toBe(true);
  });
});
