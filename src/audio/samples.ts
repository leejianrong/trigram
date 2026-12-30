import type { SampleName } from "./declare";

const RATE = 22050, SECONDS = 2;

/** Fills one 2 s loop of a sample. Everything is whole cycles per loop or edge-faded, so the seam does not click. */
function fill(name: SampleName, out: Float32Array): void {
  const n = out.length;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    if (name === "hum") out[i] = 0.5 * Math.sin(2 * Math.PI * 110 * t) + 0.25 * Math.sin(2 * Math.PI * 165 * t);
    else if (name === "purr") out[i] = Math.sin(2 * Math.PI * 70 * t) * (0.55 + 0.45 * Math.sin(2 * Math.PI * 25 * t));
    else { lp += 0.04 * (Math.random() * 2 - 1 - lp); out[i] = lp * 5; }
  }
  if (name === "wind") {
    const f = Math.floor(RATE * 0.25);
    for (let i = 0; i < f; i++) out[i] = out[i]! * (i / f) + out[n - f + i]! * (1 - i / f);
  }
}

const cache = new WeakMap<BaseAudioContext, Map<SampleName, AudioBuffer>>();

/** The decoded loop for `name`, made once per audio context. This is the seam where recorded files can replace the synthesis. */
export function sampleBuffer(ctx: BaseAudioContext, name: SampleName): AudioBuffer {
  let m = cache.get(ctx);
  if (!m) cache.set(ctx, (m = new Map()));
  let b = m.get(name);
  if (!b) {
    b = ctx.createBuffer(1, RATE * SECONDS, RATE);
    fill(name, b.getChannelData(0));
    m.set(name, b);
  }
  return b;
}
