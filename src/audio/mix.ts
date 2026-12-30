// Mixer maths, no WebAudio: how loud a source is from where you stand, which sources get a voice, and the volume layers.
export const MAX_VOICES = 8;

/** Gain of a source `d` units away: full at the source, easing to silence at `radius`, and nothing beyond. */
export function distanceGain(d: number, radius: number, gain: number): number {
  if (!(d < radius)) return 0;
  const k = 1 - Math.max(0, d) / radius;
  return gain * k * k;
}

/** Indices of the loudest sources, at most `cap`, skipping the silent ones. */
export function pickVoices(gains: readonly number[], cap = MAX_VOICES): number[] {
  return gains.map((g, i) => [g, i] as const).filter(([g]) => g > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, cap).map(([, i]) => i);
}

/** Enter at `radius`, leave at 1.15x, so hovering on the edge does not retrigger. */
export function nearInside(inside: boolean, d: number, radius: number): boolean {
  return inside ? d < radius * 1.15 : d < radius;
}

export const clampVolume = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1);
