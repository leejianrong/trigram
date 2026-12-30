import type { SampleName } from "./declare";

export const RATE = 22050, SECONDS = 3, LENGTH = RATE * SECONDS;
const TAU = 2 * Math.PI;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One-pole low-pass run round the loop twice, so the filter state at the seam is the state at the end: no click. */
function lowpass(x: Float32Array, a: number): Float32Array {
  const y = new Float32Array(x.length);
  let s = 0;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < x.length; i++) y[i] = s += a * (x[i]! - s);
  return y;
}

/** Whole cycles per loop, so any LFO or tone is periodic over it. */
const cyc = (i: number, cycles: number, phase = 0) => Math.sin((TAU * cycles * i) / LENGTH + phase);

/** Short decaying blips at random times, kept clear of both ends so none is cut by the seam. */
function blips(out: Float32Array, rand: () => number, count: number, len: number, blip: (k: number, n: number, r: number) => number): void {
  for (let c = 0; c < count; c++) {
    const at = Math.floor(RATE * 0.05 + rand() * (LENGTH - RATE * 0.1 - len)), r = rand();
    for (let k = 0; k < len; k++) out[at + k]! += blip(k, len, r);
  }
}

/** The samples of one loop of `name`: mono, deterministic for a seed, and seamless (the last sample runs into the first). Rescaled to a fixed loudness. */
export function renderLoop(name: SampleName, seed = 1): Float32Array {
  const rand = rng(seed);
  const noise = () => Float32Array.from({ length: LENGTH }, () => rand() * 2 - 1);
  const out = new Float32Array(LENGTH);
  const each = (f: (i: number) => number) => out.forEach((_, i) => (out[i] = f(i)));
  if (name === "hum") each((i) => 0.5 * cyc(i, 330) + 0.25 * cyc(i, 495));
  else if (name === "purr") each((i) => cyc(i, 210) * (0.55 + 0.45 * cyc(i, 75)));
  else if (name === "creak") each((i) => (cyc(i, 540, 3 * cyc(i, 4)) + 0.5 * cyc(i, 1080, 6 * cyc(i, 4)) + 0.3 * cyc(i, 1620)) * Math.max(0, 0.2 + cyc(i, 2)));
  else if (name === "wind") { const n = lowpass(noise(), 0.04); each((i) => n[i]! * (1 + 0.5 * cyc(i, 1))); }
  else if (name === "waves") { const n = lowpass(noise(), 0.1); each((i) => n[i]! * (0.15 + 0.85 * (0.5 - 0.5 * cyc(i, 1, Math.PI / 2)) ** 2)); }
  else if (name === "waterfall") { const n = lowpass(noise(), 0.6); each((i) => n[i]! * (1 + 0.15 * cyc(i, 9))); }
  else if (name === "river") { const n = noise(), a = lowpass(n, 0.2), b = lowpass(n, 0.02); each((i) => (a[i]! - b[i]!) * (1 + 0.4 * cyc(i, 7) * cyc(i, 13))); }
  else if (name === "rain") { const n = noise(), l = lowpass(n, 0.3); each((i) => n[i]! - l[i]!); }
  else if (name === "fire") {
    const n = lowpass(noise(), 0.03);
    each((i) => n[i]! * 2);
    blips(out, rand, 60, 200, (k, len, r) => (rand() * 2 - 1) * (0.3 + r) * Math.exp((-6 * k) / len));
  } else {
    blips(out, rand, 14, 1800, (k, len, r) => Math.sin(TAU * ((500 + 900 * r) * (k / RATE) + 4000 * (k / RATE) ** 2)) * Math.sin((Math.PI * k) / len));
  }
  let sq = 0, peak = 0;
  for (const v of out) { sq += v * v; peak = Math.max(peak, Math.abs(v)); }
  const g = Math.min(0.2 / (Math.sqrt(sq / LENGTH) || 1), 0.9 / (peak || 1));
  return out.map((v) => v * g);
}

const cache = new WeakMap<BaseAudioContext, Map<SampleName, AudioBuffer>>();

/** The decoded loop for `name`, made once per audio context. This is the seam where recorded files can replace the synthesis. */
export function sampleBuffer(ctx: BaseAudioContext, name: SampleName): AudioBuffer {
  let m = cache.get(ctx);
  if (!m) cache.set(ctx, (m = new Map()));
  let b = m.get(name);
  if (!b) {
    b = ctx.createBuffer(1, LENGTH, RATE);
    b.getChannelData(0).set(renderLoop(name));
    m.set(name, b);
  }
  return b;
}
