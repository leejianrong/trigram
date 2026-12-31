import { describe, expect, it } from "vitest";
import { effectAt, parseTap, SOUNDS } from "../../src/feed/tap";
import { SoundPlayer, VOICES } from "../../src/feed/sound";

describe("parseTap", () => {
  it("reads a sound and an effect in either order", () => {
    expect(parseTap("sound bell; hop")).toEqual({ sound: "bell", effect: "hop" });
    expect(parseTap("spin;sound pop")).toEqual({ sound: "pop", effect: "spin" });
    expect(parseTap("pulse")).toEqual({ effect: "pulse" });
  });
  it("reads the cat: a meow on tap, a purr while held", () => {
    expect(parseTap("sound meow; hold purr")).toEqual({ sound: "meow", hold: "purr" });
  });
  it("drops what it does not know", () => {
    expect(parseTap("sound https://evil.example/a.mp3; explode")).toBeNull();
    expect(parseTap(undefined)).toBeNull();
    expect(parseTap("sound bell".repeat(100))).toBeNull();
  });
});

describe("effectAt", () => {
  it("starts and ends at rest", () => {
    for (const e of ["pulse", "hop", "spin"] as const) {
      const a = effectAt(e, 0), b = effectAt(e, 1);
      expect([a.scale, a.lift]).toEqual([1, 0]);
      expect(b.scale).toBeCloseTo(1);
      expect(b.lift).toBeCloseTo(0);
    }
    expect(effectAt("spin", 1).turn).toBeCloseTo(2 * Math.PI);
  });
  it("peaks in the middle", () => {
    expect(effectAt("pulse", 0.5).scale).toBeGreaterThan(1.2);
    expect(effectAt("hop", 0.5).lift).toBeGreaterThan(0.4);
  });
});

describe("sound", () => {
  it("has a voice for every sound name", () => {
    for (const s of SOUNDS) expect(VOICES[s].seconds).toBeGreaterThan(0);
  });
  it("is off by default, remembers the choice, and stays silent when off", () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const p = new SoundPlayer(store);
    expect(p.enabled).toBe(false);
    p.play("bell"); // no AudioContext in node and sound off: must not throw
    p.set(true);
    expect(new SoundPlayer(store).enabled).toBe(true);
    p.set(false);
    expect(new SoundPlayer(store).enabled).toBe(false);
  });
});
