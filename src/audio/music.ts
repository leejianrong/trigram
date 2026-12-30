// Generative music, no samples: `composeMusic` writes a note list from (mood, seed), `renderMusic` plays it through
// synth voices into one loop buffer. Both are pure and deterministic; nothing here touches WebAudio.
import type { Mood } from "./declare";

export const RATE = 22050;
export const BARS = 8;
export interface Note { beat: number; beats: number; midi: number; vel: number }
export type Voice = "epiano" | "piano" | "marimba";
export interface Song { mood: Mood; seed: number; key: number; tempo: number; swing: number; bars: number; voice: Voice; vinyl: boolean; notes: Note[] }

export const LOW = 36, HIGH = 88;
const MAJOR = [0, 2, 4, 5, 7, 9, 11], MINOR = [0, 2, 3, 5, 7, 8, 10];
/** Four-chord loops as scale degrees (0 = I). */
const PROGRESSIONS = {
  major: [[1, 4, 0, 5], [0, 5, 1, 4], [0, 3, 1, 4], [5, 3, 0, 4]],
  minor: [[0, 3, 6, 2], [0, 5, 2, 6], [0, 3, 4, 0], [5, 6, 0, 0]],
};
interface Style { voice: Voice; mode: "major" | "minor"; tempo: [number, number]; swing: [number, number]; density: number; vinyl: boolean; sustain: boolean }
const STYLES: Record<Mood, Style> = {
  lofi: { voice: "epiano", mode: "minor", tempo: [60, 74], swing: [0.58, 0.66], density: 0.55, vinyl: true, sustain: true },
  piano: { voice: "piano", mode: "major", tempo: [60, 72], swing: [0.5, 0.5], density: 0.4, vinyl: false, sustain: true },
  marimba: { voice: "marimba", mode: "major", tempo: [68, 80], swing: [0.52, 0.56], density: 0.7, vinyl: false, sustain: false },
};

function rng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const MOOD_SALT: Record<Mood, number> = { lofi: 0x10f1, piano: 0x9a40, marimba: 0x3a41 };

/** Scale degree `d` (may exceed 6, then it is in the next octave) as a MIDI note above `root`, folded down into LOW..HIGH. */
function degree(scale: number[], root: number, d: number): number {
  let m = root + scale[d % 7]! + 12 * Math.floor(d / 7);
  while (m > HIGH) m -= 12;
  return m;
}

/** Eight bars: a four-chord loop twice (the last bar turns round on the V chord), a bass note and chord per bar, and swung arpeggios on top. */
export function composeMusic(mood: Mood, seed: number): Song {
  const st = STYLES[mood], r = rng((seed ^ MOOD_SALT[mood]) | 0);
  const scale = st.mode === "major" ? MAJOR : MINOR;
  const key = Math.floor(r() * 12);
  const tempo = Math.round(st.tempo[0] + r() * (st.tempo[1] - st.tempo[0]));
  const swing = st.swing[0] + r() * (st.swing[1] - st.swing[0]);
  const progs = PROGRESSIONS[st.mode], prog = progs[Math.floor(r() * progs.length)]!;
  const notes: Note[] = [];
  for (let bar = 0; bar < BARS; bar++) {
    const d = bar === BARS - 1 ? 4 : prog[bar % 4]!, at = bar * 4;
    notes.push({ beat: at, beats: st.sustain ? 3.5 : 1.5, midi: degree(scale, 36 + key, d), vel: 0.7 });
    if (st.sustain) [2, 4, 6].forEach((k, i) => notes.push({ beat: at + 0.02 * i, beats: 3.4, midi: degree(scale, 48 + key, d + k), vel: 0.35 }));
    for (let s = 0; s < 8; s++) {
      if (r() > st.density) continue;
      const tone = [0, 1, 2, 3, 4, 6][Math.floor(r() * 6)]!;
      notes.push({ beat: at + (s >> 1) + (s & 1 ? swing : 0), beats: 1, midi: degree(scale, 60 + key, d + tone), vel: 0.3 + r() * 0.25 });
    }
  }
  return { mood, seed, key, tempo, swing, bars: BARS, voice: st.voice, vinyl: st.vinyl, notes };
}

interface Partial { ratio: number; amp: number; tau: number }
/** Additive voices: frequency ratio, level and decay time (s) of each partial. */
const PARTIALS: Record<Voice, Partial[]> = {
  epiano: [{ ratio: 1, amp: 1, tau: 1.6 }, { ratio: 2, amp: 0.25, tau: 0.9 }, { ratio: 7, amp: 0.06, tau: 0.12 }],
  piano: [{ ratio: 1, amp: 1, tau: 2.2 }, { ratio: 2.003, amp: 0.45, tau: 1.2 }, { ratio: 3.008, amp: 0.18, tau: 0.7 }, { ratio: 4.016, amp: 0.07, tau: 0.4 }],
  marimba: [{ ratio: 1, amp: 1, tau: 0.55 }, { ratio: 3.96, amp: 0.35, tau: 0.09 }, { ratio: 9.9, amp: 0.08, tau: 0.03 }],
};
const RELEASE = 0.15, ATTACK = 0.005; // s

/** Renders one note into `out`, wrapping past the end so a tail lands at the start of the loop. */
function addNote(out: Float32Array, song: Song, note: Note, rate: number): void {
  const n = out.length, beat = 60 / song.tempo;
  const f = 440 * 2 ** ((note.midi - 69) / 12), start = Math.round(note.beat * beat * rate), hold = note.beats * beat;
  for (const p of PARTIALS[song.voice]) {
    const w = (2 * Math.PI * f * p.ratio) / rate;
    if (w >= Math.PI) continue;
    // Sine by rotation and envelope by multiplication: no Math.sin or Math.exp per sample, which keeps the render cheap on a phone.
    const rotC = Math.cos(w), rotS = Math.sin(w), decay = Math.exp(-1 / (p.tau * rate)), fade = Math.exp(-3 / (RELEASE * rate));
    const holdN = Math.round(hold * rate), attackN = Math.round(ATTACK * rate);
    const len = Math.min(n, holdN + Math.round((RELEASE + p.tau * 4) * rate)); // 4 time constants: -35 dB, then the loop wraps
    let c = 1, sn = 0, env = 1;
    for (let i = 0; i < len; i++) {
      out[(start + i) % n]! += note.vel * p.amp * env * sn * Math.min(1, i / attackN);
      const nc = c * rotC - sn * rotS;
      sn = sn * rotC + c * rotS;
      c = nc;
      env *= i < holdN ? decay : decay * fade;
    }
  }
}

/** Vinyl: a soft hiss and sparse pops, kept clear of the seam. */
function addVinyl(out: Float32Array, seed: number): void {
  const r = rng(seed ^ 0x71ca), n = out.length;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    lp += 0.3 * (r() * 2 - 1 - lp);
    out[i]! += lp * 0.02;
  }
  for (let k = 0; k < (n / RATE) * 1.2; k++) {
    const at = 200 + Math.floor(r() * (n - 400)), g = (r() < 0.5 ? -1 : 1) * (0.02 + r() * 0.05);
    for (let i = 0; i < 60; i++) out[at + i]! += g * Math.exp(-i / 12);
  }
}

/** Steps of the render, one per note, so a caller can spread the work over frames. Returns the finished loop. */
export function* renderSteps(song: Song, rate = RATE): Generator<void, Float32Array<ArrayBuffer>> {
  const out = new Float32Array(Math.round(((song.bars * 4 * 60) / song.tempo) * rate));
  for (const note of song.notes) {
    addNote(out, song, note, rate);
    yield;
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const k = peak > 0 ? 0.65 / peak : 0;
  for (let i = 0; i < out.length; i++) out[i]! *= k;
  if (song.vinyl) addVinyl(out, song.seed); // after the level is set: the crackle stays quiet
  return out;
}

export function renderMusic(song: Song, rate = RATE): Float32Array<ArrayBuffer> {
  const it = renderSteps(song, rate);
  let s = it.next();
  while (!s.done) s = it.next();
  return s.value;
}

const cache = new Map<string, Float32Array<ArrayBuffer>>();

/** The loop for (mood, seed), rendered in slices of about 8 ms between frames, once, and kept (the last three). */
export async function musicLoop(mood: Mood, seed: number): Promise<Float32Array<ArrayBuffer>> {
  const key = `${mood}:${seed}`, hit = cache.get(key);
  if (hit) return hit;
  const it = renderSteps(composeMusic(mood, seed));
  let s = it.next(), slice = performance.now();
  while (!s.done) {
    if (performance.now() - slice > 8) {
      await new Promise((res) => setTimeout(res, 0));
      slice = performance.now();
    }
    s = it.next();
  }
  if (cache.size >= 3) cache.delete(cache.keys().next().value!);
  cache.set(key, s.value);
  return s.value;
}
