// Hearing a sound while building (TRI-67): one-shot, a short loop, or the world's music, through the same player the feed uses. Sound is off by default in the app, so the first
// Preview tap (a user gesture, which also unlocks audio on phones) turns it on and `release()` puts the setting back when the studio is left.
import { sound } from "../feed/sound";
import type { Mood, SampleName } from "../audio/declare";
import type { SoundName } from "../feed/tap";
import type { Music } from "./world";

let prior: boolean | null = null;
let loopTimer = 0;
let loop: { stop(): void } | null = null;

/** Call from a click or tap handler. */
export function engage(): void {
  if (prior === null) prior = sound.enabled;
  if (!sound.enabled) sound.set(true);
}
const stopLoop = () => { clearTimeout(loopTimer); loop?.stop(); loop = null; };

export const audition = {
  /** False where there is no Web Audio (the buttons say so instead of doing nothing). */
  get available(): boolean { return typeof AudioContext !== "undefined"; },
  effect(name: SoundName): void { if (!this.available) return; engage(); sound.play(name); },
  /** A looping sample for a couple of seconds at `gain`. */
  loop(name: SampleName, gain: number, ms = 2500): void {
    if (!this.available) return;
    engage();
    stopLoop();
    loop = sound.loop(name);
    (loop as ReturnType<typeof sound.loop>)?.setGain(gain);
    loopTimer = window.setTimeout(stopLoop, ms);
  },
  /** The world's music until `stop()`. */
  music(m: Music): void { if (!this.available) return; engage(); sound.setMusic({ ...m, mood: m.mood as Mood }); },
  stop(): void { stopLoop(); sound.setMusic(null); },
  /** Stops everything and restores the user's sound setting. */
  release(): void {
    this.stop();
    if (prior !== null) { if (sound.enabled !== prior) sound.set(prior); prior = null; }
  },
};
