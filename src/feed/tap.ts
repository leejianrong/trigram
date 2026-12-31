import { SAMPLES, type SampleName } from "../audio/declare";
// Tap actions, declared like behaviours: a node's extras.tap is "sound bell; hop". A sound name and one effect, nothing else (ADR-0010).
export const SOUNDS = ["bell", "pop", "chime", "thud", "whoosh", "bloop", "meow"] as const;
export const EFFECTS = ["pulse", "hop", "spin"] as const;
export type SoundName = (typeof SOUNDS)[number];
export type Effect = (typeof EFFECTS)[number];
export interface Tap { sound?: SoundName; effect?: Effect; hold?: SampleName }

export const TAP_SECONDS = 0.7;

/** Parses "sound bell; hop; hold purr" (hold loops while the node is pressed). Unknown words are dropped. Returns null when nothing usable is left. */
export function parseTap(text: unknown): Tap | null {
  if (typeof text !== "string" || text.length > 200) return null;
  const tap: Tap = {};
  for (const part of text.split(";")) {
    const [a, b] = part.trim().split(/\s+/);
    if (a === "sound" && (SOUNDS as readonly string[]).includes(b ?? "")) tap.sound = b as SoundName;
    else if (a === "hold" && (SAMPLES as readonly string[]).includes(b ?? "")) tap.hold = b as SampleName;
    else if ((EFFECTS as readonly string[]).includes(a ?? "")) tap.effect = a as Effect;
  }
  return tap.sound || tap.effect || tap.hold ? tap : null;
}

/** Pose change of a tap effect `u` (0..1) of the way through. `scale` multiplies, `lift` is added to height, `turn` is radians about the up axis. */
export function effectAt(effect: Effect, u: number): { scale: number; lift: number; turn: number } {
  const x = Math.min(1, Math.max(0, u));
  const arc = Math.sin(Math.PI * x);
  if (effect === "pulse") return { scale: 1 + 0.3 * arc, lift: 0, turn: 0 };
  if (effect === "hop") return { scale: 1, lift: 0.5 * arc, turn: 0 };
  return { scale: 1, lift: 0, turn: 2 * Math.PI * (x * x * (3 - 2 * x)) };
}
