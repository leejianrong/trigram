// Sound extras, declared like behaviours (ADR-0010 addendum): `music` on a node, `ambient` and `near` on a node, `hold` inside `tap`. Names from fixed lists, numbers clamped.
import { SOUNDS, type SoundName } from "../feed/tap";

/** Looping sounds the engine can make (src/audio/samples.ts). A world names one; it never supplies audio. */
export const SAMPLES = ["waterfall", "river", "wind", "fire", "rain", "waves", "bubbles", "creak", "hum", "purr"] as const;
export type SampleName = (typeof SAMPLES)[number];
/** Moods of the generative music (src/audio/music.ts). A world names one; it never supplies audio. */
export const MOODS = ["lofi", "piano", "marimba"] as const;
export type Mood = (typeof MOODS)[number];
export interface Music { mood: Mood; volume: number; seed: number }
export interface Ambient { sample: SampleName; gain: number; radius: number }
export interface Near { sound: SoundName; radius: number }

const num = (s: string | undefined): number | null => (s !== undefined && s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : null);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const words = (text: unknown): string[] | null => (typeof text === "string" && text.length <= 100 ? text.trim().split(/\s+/) : null);

/** Parses "wind 0.6 12": a looping sample, its loudness at the source (0..1) and the radius it can be heard in (0.5..200 units). */
export function parseAmbient(text: unknown): Ambient | null {
  const [name, g, r] = words(text) ?? [];
  const gain = num(g), radius = num(r);
  if (!(SAMPLES as readonly string[]).includes(name ?? "") || gain === null || radius === null) return null;
  return { sample: name as SampleName, gain: clamp(gain, 0, 1), radius: clamp(radius, 0.5, 200) };
}

/** Parses "bell 4": a one-shot sound played when you fly within 4 units (0.5..100). */
export function parseNear(text: unknown): Near | null {
  const [name, r] = words(text) ?? [];
  const radius = num(r);
  if (!(SOUNDS as readonly string[]).includes(name ?? "") || radius === null) return null;
  return { sound: name as SoundName, radius: clamp(radius, 0.5, 100) };
}

/** Parses "lofi 0.5 7": a mood, its loudness (0..1, default 0.6) and a seed (integer 0..65535, default 0) so two worlds with one mood can differ. */
export function parseMusic(text: unknown): Music | null {
  const [name, v, s] = words(text) ?? [];
  if (!(MOODS as readonly string[]).includes(name ?? "")) return null;
  const volume = num(v), seed = num(s);
  return { mood: name as Mood, volume: clamp(volume ?? 0.6, 0, 1), seed: Math.trunc(clamp(seed ?? 0, 0, 65535)) };
}
