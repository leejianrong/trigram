// Pure helpers for the World panel (TRI-67): sky presets, validation of sky and music, the music seed. The lighting of the viewer is its environment map; the scene format has
// only `sky` (colours and fog), so the "light" presets are these sky presets (docs/studio.md).
import { MOODS, type Mood } from "../audio/declare";
import type { Scene } from "./model";

export type Sky = NonNullable<Scene["sky"]>;
export type Music = NonNullable<Scene["music"]>;
export interface SkyPreset { id: string; label: string; sky: Sky }

/** Data, not code: each is a valid `sky` of the scene document. */
export const SKY_PRESETS: readonly SkyPreset[] = [
  { id: "day", label: "Day", sky: { top: "#5b9df0", bottom: "#d9ecff", fog: 0.1 } },
  { id: "dusk", label: "Dusk", sky: { top: "#35296b", bottom: "#ff9a6b", fog: 0.25 } },
  { id: "night", label: "Night", sky: { top: "#04050f", bottom: "#1b2250", fog: 0.3 } },
  { id: "overcast", label: "Overcast", sky: { top: "#8a94a0", bottom: "#c8cdd3", fog: 0.5 } },
  { id: "candy", label: "Candy", sky: { top: "#ff8fd0", bottom: "#ffe3a3", fog: 0.15 } },
];
export const presetSky = (id: string): Sky | undefined => { const p = SKY_PRESETS.find((x) => x.id === id); return p && { ...p.sky }; };
/** The preset a sky equals (colours and fog), or null for a custom one. */
export const presetOf = (s: Sky | undefined): string | null => (s && SKY_PRESETS.find((p) => p.sky.top === s.top && p.sky.bottom === s.bottom && (p.sky.fog ?? 0) === (s.fog ?? 0))?.id) || null;

const HEX = /^#[0-9a-fA-F]{6}$/;
/** A sky the validator will take (colours #rrggbb, fog 0..1), or null. */
export function cleanSky(s: Sky): Sky | null {
  if (!HEX.test(s.top) || !HEX.test(s.bottom)) return null;
  const out: Sky = { top: s.top.toLowerCase(), bottom: s.bottom.toLowerCase() };
  if (s.fog !== undefined) { if (!Number.isFinite(s.fog)) return null; out.fog = Math.round(Math.min(1, Math.max(0, s.fog)) * 100) / 100; }
  return out;
}

export const MUSIC_MOODS = MOODS;
export const SEED_MAX = 65535;
/** A music block the validator will take: a known mood, volume 0..1, a whole seed 0..65535. Null for an unknown mood or a non-number. */
export function cleanMusic(m: Music): Music | null {
  if (!(MOODS as readonly string[]).includes(m.mood) || !Number.isFinite(m.volume) || !Number.isFinite(m.seed)) return null;
  return { mood: m.mood, volume: Math.round(Math.min(1, Math.max(0, m.volume)) * 100) / 100, seed: Math.trunc(Math.min(SEED_MAX, Math.max(0, m.seed))) };
}
/** A new seed from a random number in [0, 1), never the one it replaces. */
export function rerollSeed(current: number, rand: number): number {
  const next = Math.floor(Math.min(0.999999, Math.max(0, rand)) * (SEED_MAX + 1));
  return next === current ? (next + 1) % (SEED_MAX + 1) : next;
}
/** The string the viewer reads for the music of a world node (same as the compiler writes). */
export const musicText = (m: Music): string => `${m.mood} ${m.volume} ${m.seed}`;
export type { Mood };
