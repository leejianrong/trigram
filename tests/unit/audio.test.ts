import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { SAMPLES, parseAmbient, parseNear } from "../../src/audio/declare";
import { LENGTH, renderLoop } from "../../src/audio/samples";
import { MAX_VOICES, clampVolume, distanceGain, nearInside, pickVoices } from "../../src/audio/mix";
import { Soundscape, type Loop, type Player } from "../../src/audio/soundscape";
import { parseTap } from "../../src/feed/tap";

describe("mixer maths", () => {
  it("is full at the source, falls off smoothly and is silent at and past the radius", () => {
    expect(distanceGain(0, 10, 0.8)).toBe(0.8);
    expect(distanceGain(5, 10, 1)).toBeCloseTo(0.25);
    expect(distanceGain(10, 10, 1)).toBe(0);
    expect(distanceGain(99, 10, 1)).toBe(0);
  });
  it("gives voices to the loudest sources only, up to the cap", () => {
    expect(pickVoices([0.1, 0, 0.9, 0.5], 2)).toEqual([2, 3]);
    expect(pickVoices(Array.from({ length: 20 }, (_, i) => 1 + i))).toHaveLength(MAX_VOICES);
    expect(pickVoices([0, 0])).toEqual([]);
  });
  it("does not retrigger on the edge of a radius", () => {
    expect(nearInside(false, 4.1, 4)).toBe(false);
    expect(nearInside(false, 3.9, 4)).toBe(true);
    expect(nearInside(true, 4.3, 4)).toBe(true);
    expect(nearInside(true, 4.7, 4)).toBe(false);
  });
  it("keeps volumes in 0..1", () => {
    expect([clampVolume(-1), clampVolume(0.4), clampVolume(7), clampVolume(NaN)]).toEqual([0, 0.4, 1, 1]);
  });
});

describe("declared sound extras", () => {
  it("parses ambient and clamps its numbers", () => {
    expect(parseAmbient("wind 0.6 12")).toEqual({ sample: "wind", gain: 0.6, radius: 12 });
    expect(parseAmbient("hum 9 1e9")).toEqual({ sample: "hum", gain: 1, radius: 200 });
  });
  it("drops unknown samples, missing numbers and URLs", () => {
    expect(parseAmbient("https://evil.test/a.mp3 1 5")).toBeNull();
    expect(parseAmbient("wind 1")).toBeNull();
    expect(parseAmbient(42)).toBeNull();
  });
  it("parses near and hold", () => {
    expect(parseNear("bell 4")).toEqual({ sound: "bell", radius: 4 });
    expect(parseNear("nope 4")).toBeNull();
    expect(parseTap("sound pop; hold purr")).toEqual({ sound: "pop", hold: "purr" });
    expect(parseTap("hold evil")).toBeNull();
  });
});

const fakePlayer = () => {
  const log: string[] = [], gains: Record<string, number> = {};
  const p: Player & { enabled: boolean } = {
    enabled: true,
    loop: (name) => { log.push(`start ${name}`); const l: Loop = { setGain: (g) => { gains[name] = g; }, stop: () => log.push(`stop ${name}`) }; return l; },
    play: (name) => log.push(`play ${name}`),
  };
  return { p, log, gains };
};
const world = () => {
  const root = new THREE.Group();
  const wind = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
  wind.position.set(10, 0, 0);
  wind.userData.ambient = "wind 1 10";
  const bell = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
  bell.userData.near = "bell 2";
  root.add(wind, bell, new THREE.Object3D());
  return root;
};

describe("Soundscape", () => {
  it("holds nothing for a scene without sources", () => {
    const { p, log } = fakePlayer();
    const s = new Soundscape(p);
    s.attach(new THREE.Group());
    s.update(new THREE.Vector3());
    expect(s.count).toBe(0);
    expect(log).toEqual([]);
  });
  it("starts a loop in range, fades it with distance, stops it out of range", () => {
    const { p, log, gains } = fakePlayer();
    const s = new Soundscape(p);
    s.attach(world());
    s.update(new THREE.Vector3(0, 0, 0));
    expect(log).toContain("play bell");
    expect(log.filter((l) => l.startsWith("start"))).toEqual([]);
    s.update(new THREE.Vector3(5, 0, 0));
    expect(log.filter((l) => l === "start wind")).toHaveLength(1);
    expect(gains.wind).toBeCloseTo(0.25);
    s.update(new THREE.Vector3(5, 0, 0));
    expect(log.filter((l) => l === "start wind")).toHaveLength(1);
    s.update(new THREE.Vector3(-30, 0, 0));
    expect(log).toContain("stop wind");
  });
  it("plays a near sound once per approach", () => {
    const { p, log } = fakePlayer();
    const s = new Soundscape(p);
    s.attach(world());
    s.update(new THREE.Vector3(1, 0, 0));
    s.update(new THREE.Vector3(1.2, 0, 0));
    expect(log.filter((l) => l === "play bell")).toHaveLength(1);
    s.update(new THREE.Vector3(8, 0, 0));
    s.update(new THREE.Vector3(1, 0, 0));
    expect(log.filter((l) => l === "play bell")).toHaveLength(2);
  });
  it("is silent while sound is off", () => {
    const { p, log } = fakePlayer();
    p.enabled = false;
    const s = new Soundscape(p);
    s.attach(world());
    s.update(new THREE.Vector3(10, 0, 0));
    expect(log).toEqual([]);
  });
});

describe("procedural loops", () => {
  it.each(SAMPLES)("%s is seamless, bounded, deterministic and cheap", (name) => {
    const t0 = performance.now();
    const a = renderLoop(name, 7);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(500);
    expect(a.length).toBe(LENGTH);
    expect(a.every((v) => Number.isFinite(v) && Math.abs(v) <= 0.9 + 1e-6)).toBe(true);
    const rms = Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
    expect(rms).toBeGreaterThan(0.05);
    expect(rms).toBeLessThan(0.25);
    let d = 0;
    for (let i = 1; i < a.length; i++) d += (a[i]! - a[i - 1]!) ** 2;
    expect(Math.abs(a[0]! - a[a.length - 1]!)).toBeLessThan(5 * Math.sqrt(d / a.length) + 1e-3);
    expect(renderLoop(name, 7)).toEqual(a);
  });
});
