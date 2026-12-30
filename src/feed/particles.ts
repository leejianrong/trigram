// Sprite emitters, declared like behaviours (ADR-0010 addendum): a marker node's extras.emit is "flake 40 8 0.6 0.05 0.3" and extras.burst is "puff 24".
// A fixed list of kinds, clamped numbers, nothing else read. The maths here is what the vertex shader in emitters.ts computes (keep the two in step).
export const KINDS = ["flake", "smoke", "bubble", "spark", "leaf", "rain", "dust"] as const;
export const BURSTS = ["puff", "confetti"] as const;
export type Kind = (typeof KINDS)[number];
export type BurstKind = (typeof BURSTS)[number];
export interface Emit { kind: Kind; rate: number; life: number; speed: number; size: number; spread: number }
export interface Burst { kind: BurstKind; count: number }
export interface Box { w: number; h: number; d: number }

export const LIMITS = { perEmitter: 2000, perWorld: 6000, emitters: 16, burst: 64, rate: 500, life: [0.2, 30], speed: [0, 20], size: [0.005, 2], spread: [0, 5] } as const;

/** A tap's burst: lives 1.2 s, pieces fly out at 1.5 units/s and are 0.08 units across. Fixed, so a world cannot ask for more. */
export const BURST = { cycle: 1.2, speed: 1.5, size: 0.08 } as const;

/** What a kind looks like. Engine-owned: a world picks a name, never a colour or a shader. `dir` 1 rises from the bottom of the box, -1 falls from the top and fades out at the ground. */
export interface Profile { dir: 1 | -1; gravity: number; grow: number; shrink: number; fadeIn: number; fadeOut: number; color: number | null }
export const PROFILES: Record<Kind | BurstKind, Profile> = {
  flake: { dir: -1, gravity: 0, grow: 1, shrink: 0, fadeIn: 0.05, fadeOut: 0.15, color: 0xffffff },
  rain: { dir: -1, gravity: 0, grow: 1, shrink: 0, fadeIn: 0.02, fadeOut: 0.1, color: 0x9ec5e8 },
  leaf: { dir: -1, gravity: 0, grow: 1, shrink: 0, fadeIn: 0.05, fadeOut: 0.15, color: 0xc9742a },
  smoke: { dir: 1, gravity: 0, grow: 3.5, shrink: 0, fadeIn: 0.15, fadeOut: 0.7, color: 0xa8a8a8 },
  bubble: { dir: 1, gravity: 0, grow: 1.3, shrink: 0, fadeIn: 0.1, fadeOut: 0.1, color: 0xbfeaff },
  spark: { dir: 1, gravity: 6, grow: 1, shrink: 0.8, fadeIn: 0.02, fadeOut: 0.5, color: 0xffb040 },
  dust: { dir: 1, gravity: 0, grow: 1, shrink: 0, fadeIn: 0.3, fadeOut: 0.3, color: 0xd8c9a8 },
  puff: { dir: 1, gravity: 0, grow: 3, shrink: 0, fadeIn: 0.02, fadeOut: 0.7, color: 0xd0d0d0 },
  confetti: { dir: 1, gravity: 6, grow: 1, shrink: 0, fadeIn: 0.02, fadeOut: 0.25, color: null },
};

const num = (s: string | undefined): number | null => (s !== undefined && s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : null);
const clamp = (v: number, [lo, hi]: readonly [number, number] | readonly number[]) => Math.max(lo!, Math.min(hi!, v));
const words = (text: unknown): string[] | null => (typeof text === "string" && text.length <= 100 ? text.trim().split(/\s+/) : null);

/** Parses "flake 40 8 0.6 0.05 0.3": kind, particles per second, life (s), speed (units/s), size (units), sideways sway (units, optional). Null when unusable. */
export function parseEmit(text: unknown): Emit | null {
  const [kind, r, l, v, z, s] = words(text) ?? [];
  const rate = num(r), life = num(l), speed = num(v), size = num(z), spread = s === undefined ? 0 : num(s);
  if (!(KINDS as readonly string[]).includes(kind ?? "") || rate === null || life === null || speed === null || size === null || spread === null) return null;
  return { kind: kind as Kind, rate: Math.max(0, Math.min(LIMITS.rate, rate)), life: clamp(life, LIMITS.life), speed: clamp(speed, LIMITS.speed), size: clamp(size, LIMITS.size), spread: clamp(spread, LIMITS.spread) };
}

/** Parses "puff 24": what a tap on the marker throws out, and how many pieces (1..64). */
export function parseBurst(text: unknown): Burst | null {
  const [kind, n] = words(text) ?? [];
  const count = num(n);
  if (!(BURSTS as readonly string[]).includes(kind ?? "") || count === null) return null;
  return { kind: kind as BurstKind, count: Math.max(1, Math.min(LIMITS.burst, Math.round(count))) };
}

/** Seconds one particle lives and how many are in flight. Falling kinds are recycled on reaching the ground (end of the box), so a deep box does not leave them waiting. */
export function plan(e: Emit, box: Box): { cycle: number; count: number } {
  const fall = PROFILES[e.kind].dir < 0 && e.speed > 0 ? box.h / e.speed : Infinity;
  const cycle = Math.max(LIMITS.life[0], Math.min(e.life, fall));
  return { cycle, count: e.rate > 0 ? Math.min(LIMITS.perEmitter, Math.max(1, Math.round(e.rate * cycle))) : 0 };
}

/** Shrinks every count proportionally when together they exceed the per-world cap, so a world cannot ask for more than the phone can draw. */
export function capWorld(counts: number[]): number[] {
  const sum = counts.reduce((a, b) => a + b, 0);
  return sum <= LIMITS.perWorld ? counts : counts.map((c) => Math.floor((c * LIMITS.perWorld) / sum));
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface Particle { x: number; y: number; z: number; alpha: number; size: number }
export interface Motion { kind: Kind | BurstKind; speed: number; size: number; spread: number; cycle: number; box: Box; burst: boolean }

/**
 * Where one particle is `t` seconds in, in box coordinates (x, z centred, y from the floor of the box up). `seed` is four random numbers in 0..1 fixed per particle.
 * A stream loops forever (the seed offsets each particle in time); a burst runs once from t = 0 and is invisible after `cycle`.
 */
export function particleAt(m: Motion, seed: readonly [number, number, number, number], t: number): Particle {
  const p = PROFILES[m.kind];
  const u = m.burst ? t / m.cycle : (((t / m.cycle + seed[3]) % 1) + 1) % 1;
  const age = u * m.cycle;
  const live = u >= 0 && u <= 1;
  let x: number, y: number, z: number;
  if (m.burst) {
    // random directions in the upper half-ball, flying out from the middle of the box
    const dx = seed[0] - 0.5, dy = seed[1], dz = seed[2] - 0.5;
    const len = Math.hypot(dx, dy, dz) || 1;
    x = (dx / len) * m.speed * age;
    y = m.box.h / 2 + (dy / len) * m.speed * age - 0.5 * p.gravity * age * age;
    z = (dz / len) * m.speed * age;
  } else {
    const sway = m.spread * Math.sin(2 * Math.PI * (seed[2] + 1.3 * u));
    x = (seed[0] - 0.5) * m.box.w + sway;
    z = (seed[1] - 0.5) * m.box.d + m.spread * Math.cos(2 * Math.PI * (seed[2] + 1.3 * u));
    y = (p.dir > 0 ? 0 : m.box.h) + p.dir * m.speed * age - 0.5 * p.gravity * age * age;
  }
  const alpha = live ? smooth(0, p.fadeIn, u) * (1 - smooth(1 - p.fadeOut, 1, u)) : 0;
  return { x, y, z, alpha, size: m.size * (1 + (p.grow - 1) * u) * (1 - p.shrink * u) };
}

/** Stable per-particle random numbers (4 each) from a small integer seed, so every load looks the same. */
export function seedsFor(seed: number, count: number): Float32Array {
  let a = (seed + 1) * 2654435761;
  const out = new Float32Array(count * 4);
  for (let i = 0; i < out.length; i++) {
    a = (a + 0x6d2b79f5) | 0; // mulberry32
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return out;
}
