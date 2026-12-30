import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { MOODS, SAMPLES, parseAmbient, parseMusic, parseNear, type Music } from "../../src/audio/declare";
import { LENGTH, renderLoop } from "../../src/audio/samples";
import { MAX_VOICES, clampVolume, distanceGain, nearInside, pickVoices } from "../../src/audio/mix";
import { BARS, HIGH, LOW, RATE, composeMusic, musicLoop, renderMusic, type Song } from "../../src/audio/music";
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
  const log: string[] = [], gains: Record<string, number> = {}, music: (Music | null)[] = [];
  const p: Player & { enabled: boolean } = {
    enabled: true,
    setMusic: (m) => { music.push(m); },
    loop: (name) => { log.push(`start ${name}`); const l: Loop = { setGain: (g) => { gains[name] = g; }, stop: () => log.push(`stop ${name}`) }; return l; },
    play: (name) => log.push(`play ${name}`),
  };
  return { p, log, gains, music };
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

describe("declared music", () => {
  it("parses mood, volume and seed with defaults and clamps", () => {
    expect(parseMusic("lofi")).toEqual({ mood: "lofi", volume: 0.6, seed: 0 });
    expect(parseMusic("marimba 0.3 7")).toEqual({ mood: "marimba", volume: 0.3, seed: 7 });
    expect(parseMusic("piano 9 1e9")).toEqual({ mood: "piano", volume: 1, seed: 65535 });
    expect(parseMusic("piano -1 -5.7")).toEqual({ mood: "piano", volume: 0, seed: 0 });
  });
  it("drops unknown moods and URLs", () => {
    expect(parseMusic("https://evil.test/a.mp3")).toBeNull();
    expect(parseMusic("metal 1 1")).toBeNull();
    expect(parseMusic(3)).toBeNull();
  });
  it("hands the world's music to the player and drops it on clear", () => {
    const { p, music } = fakePlayer();
    const s = new Soundscape(p);
    const root = new THREE.Group();
    const marker = new THREE.Object3D();
    marker.userData.music = "piano 0.4 3";
    root.add(marker);
    s.attach(root);
    expect(music.at(-1)).toEqual({ mood: "piano", volume: 0.4, seed: 3 });
    s.clear();
    expect(music.at(-1)).toBeNull();
    s.attach(new THREE.Group());
    expect(music.at(-1)).toBeNull();
  });
});

const peak = (a: Float32Array) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe("generative music", () => {
  it("makes three moods", () => {
    expect(MOODS).toEqual(["lofi", "piano", "marimba"]);
    expect(new Set(MOODS.map((m) => composeMusic(m, 1).voice)).size).toBe(3);
  });
  it("gives the same notes for the same seed and different notes for another", () => {
    for (const m of MOODS) {
      expect(composeMusic(m, 5)).toEqual(composeMusic(m, 5));
      expect(composeMusic(m, 5).notes).not.toEqual(composeMusic(m, 6).notes);
    }
    expect(composeMusic("lofi", 5).notes).not.toEqual(composeMusic("piano", 5).notes);
  });
  it("keeps tempo 60-80, swing sane and every note inside the range, on the bars, in the key", () => {
    for (const m of MOODS) for (let seed = 0; seed < 40; seed++) {
      const song = composeMusic(m, seed);
      expect(song.tempo).toBeGreaterThanOrEqual(60);
      expect(song.tempo).toBeLessThanOrEqual(80);
      expect(song.swing).toBeGreaterThanOrEqual(0.5);
      expect(song.swing).toBeLessThan(0.7);
      expect(song.notes.length).toBeGreaterThan(BARS * 3);
      for (const n of song.notes) {
        expect(n.midi).toBeGreaterThanOrEqual(LOW);
        expect(n.midi).toBeLessThanOrEqual(HIGH);
        expect(n.beat).toBeGreaterThanOrEqual(0);
        expect(n.beat).toBeLessThan(BARS * 4);
        expect(n.vel).toBeGreaterThan(0);
        expect(n.vel).toBeLessThanOrEqual(1);
      }
    }
  });
  it("swings the off-beats for lofi and plays straight for piano", () => {
    const off = (s: Song) => s.notes.filter((n) => n.beats === 1 && n.beat % 1 !== 0).map((n) => n.beat % 1);
    expect(off(composeMusic("lofi", 2)).every((o) => o >= 0.58)).toBe(true);
    expect(off(composeMusic("piano", 2)).every((o) => o === 0.5)).toBe(true);
  });
  it("renders the same loop for the same seed, whole bars long, without clipping", () => {
    for (const m of MOODS) {
      const song = composeMusic(m, 11), a = renderMusic(song);
      expect(a).toEqual(renderMusic(composeMusic(m, 11)));
      expect(a.length).toBe(Math.round(((BARS * 4 * 60) / song.tempo) * RATE));
      expect(a.length / RATE).toBeGreaterThanOrEqual(24);
      expect(a.length / RATE).toBeLessThanOrEqual(32);
      expect(peak(a)).toBeLessThanOrEqual(0.75);
      expect(a.some((v) => v !== 0)).toBe(true);
      expect(a.every(Number.isFinite)).toBe(true);
    }
  });
  it("is gapless: a tail past the last beat wraps to the start, and the seam is no louder than the music", () => {
    const base = composeMusic("piano", 3);
    const tail: Song = { ...base, notes: [{ beat: BARS * 4 - 1, beats: 1, midi: 60, vel: 0.8 }] };
    const a = renderMusic(tail);
    expect(a.slice(0, 2000).some((v) => Math.abs(v) > 0.01)).toBe(true);
    for (const m of MOODS) {
      const x = renderMusic(composeMusic(m, 4));
      let step = 0;
      for (let i = 1; i < x.length; i++) step = Math.max(step, Math.abs(x[i]! - x[i - 1]!));
      expect(Math.abs(x[0]! - x.at(-1)!)).toBeLessThanOrEqual(step);
    }
  });
  it("adds vinyl noise only for lofi", () => {
    const silent = (m: "lofi" | "piano") => renderMusic({ ...composeMusic(m, 1), notes: [] });
    expect(peak(silent("lofi"))).toBeGreaterThan(0.01);
    expect(peak(silent("lofi"))).toBeLessThan(0.15);
    expect(peak(silent("piano"))).toBe(0);
  });
  it("caches the loop per mood and seed", async () => {
    const a = await musicLoop("marimba", 2);
    expect(await musicLoop("marimba", 2)).toBe(a);
    expect(a).toEqual(renderMusic(composeMusic("marimba", 2)));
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
