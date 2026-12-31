import type { SoundName } from "./tap";
import type { Music, SampleName } from "../audio/declare";
import type { musicLoop } from "../audio/music";
import type { sampleBuffer } from "../audio/samples";
import { clampVolume } from "../audio/mix";
import type { Loop } from "../audio/soundscape";

/** Each sound is a short synthesised blip: no files to download, nothing to license. */
export interface Voice { type: OscillatorType; from: number; to: number; seconds: number; gain: number;
  /** Pitch rises to this at a third of the way, then falls to `to` (a meow). */ peak?: number;
  /** Band-pass sweep in Hz over the sound: the mouth shaping the vowel ("miaow"). */ formant?: [number, number] }
export const VOICES: Record<SoundName, Voice> = {
  bell: { type: "sine", from: 880, to: 880, seconds: 1.4, gain: 0.35 },
  pop: { type: "sine", from: 520, to: 120, seconds: 0.18, gain: 0.5 },
  chime: { type: "triangle", from: 1320, to: 1760, seconds: 0.9, gain: 0.25 },
  thud: { type: "sine", from: 130, to: 50, seconds: 0.35, gain: 0.7 },
  whoosh: { type: "sawtooth", from: 200, to: 900, seconds: 0.5, gain: 0.12 },
  bloop: { type: "sine", from: 300, to: 700, seconds: 0.25, gain: 0.4 },
  meow: { type: "sawtooth", from: 420, to: 330, peak: 620, formant: [800, 2400], seconds: 0.7, gain: 0.3 },
};

/** The generators, supplied by the viewer chunk so the app shell does not carry them (they matter only once a world is open). */
export interface Synth { musicLoop: typeof musicLoop; sampleBuffer: typeof sampleBuffer }

const KEY = "trigram.sound";
export type Layer = "music" | "effects";

/** Sound is off until the user turns it on with the speaker button (that tap also unlocks audio on phones). */
export class SoundPlayer {
  private ctx: AudioContext | null = null;
  private on = false;
  private buses: Record<Layer, GainNode> | null = null;
  private volumes: Record<Layer, number> = { music: 1, effects: 1 };
  private held: Loop | null = null;
  private wanted: Music | null = null;
  private playing: AudioBufferSourceNode | null = null;
  private musicToken = 0;
  synth: Synth | null = null;

  constructor(private readonly store: Pick<Storage, "getItem" | "setItem"> | null = safeStorage()) {
    this.on = store?.getItem(KEY) === "1";
    // A hidden tab goes quiet: the context stops, loops included, and carries on when the tab returns.
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) void this.ctx?.suspend();
        else if (this.on) void this.ctx?.resume();
      });
    }
  }

  get enabled(): boolean {
    return this.on;
  }

  /** Call from a user gesture. Turning sound on creates the audio context there. */
  set(on: boolean): void {
    this.on = on;
    this.store?.setItem(KEY, on ? "1" : "0");
    if (on) void this.context()?.resume();
    else this.release();
    void this.syncMusic();
  }

  /** The music the current world declares (null for none). It plays only while sound is on, and is not even rendered before that. */
  setMusic(music: Music | null): void {
    this.wanted = music;
    void this.syncMusic();
  }

  private async syncMusic(): Promise<void> {
    const token = ++this.musicToken;
    this.playing?.stop();
    this.playing = null;
    const want = this.on ? this.wanted : null, ctx = want ? this.context() : null;
    if (!want || !ctx || !this.buses || !this.synth) return;
    const data = await this.synth.musicLoop(want.mood, want.seed);
    if (token !== this.musicToken) return;
    const buffer = ctx.createBuffer(1, data.length, 22050), amp = ctx.createGain();
    buffer.copyToChannel(data, 0);
    amp.gain.value = want.volume;
    this.playing = ctx.createBufferSource();
    this.playing.buffer = buffer;
    this.playing.loop = true;
    this.playing.connect(amp).connect(this.buses.music);
    this.playing.start();
  }

  /** Volume of a layer, 0..1. Music is the generated soundtrack; effects cover taps, holds and ambience. */
  setVolume(layer: Layer, v: number): void {
    this.volumes[layer] = clampVolume(v);
    if (this.buses) this.buses[layer].gain.value = this.volumes[layer];
  }

  /** A looping sample on the effects layer; null while sound is off. */
  loop(name: SampleName): Loop | null {
    const ctx = this.on ? this.context() : null;
    if (!ctx || !this.buses || !this.synth) return null;
    const src = ctx.createBufferSource(), amp = ctx.createGain();
    src.buffer = this.synth.sampleBuffer(ctx, name);
    src.loop = true;
    amp.gain.value = 0;
    src.connect(amp).connect(this.buses.effects);
    src.start();
    return {
      setGain: (g) => amp.gain.setTargetAtTime(g, ctx.currentTime, 0.1),
      stop: () => { amp.gain.setTargetAtTime(0, ctx.currentTime, 0.05); src.stop(ctx.currentTime + 0.3); },
    };
  }

  /** Plays a sample for as long as `release` is not called (the purr while petting). */
  hold(name: SampleName): void {
    this.release();
    this.held = this.loop(name);
    this.held?.setGain(0.8);
  }

  release(): void {
    this.held?.stop();
    this.held = null;
  }

  play(name: SoundName): void {
    const ctx = this.on ? this.context() : null;
    if (!ctx) return;
    const v = VOICES[name];
    const t = ctx.currentTime;
    const osc = ctx.createOscillator(), amp = ctx.createGain();
    osc.type = v.type;
    osc.frequency.setValueAtTime(v.from, t);
    if (v.peak) osc.frequency.exponentialRampToValueAtTime(v.peak, t + v.seconds / 3);
    if (v.to !== v.from) osc.frequency.exponentialRampToValueAtTime(v.to, t + v.seconds);
    amp.gain.setValueAtTime(v.gain, t);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + v.seconds);
    let out: AudioNode = osc;
    if (v.formant) {
      const band = ctx.createBiquadFilter();
      band.type = "bandpass";
      band.Q.value = 4;
      band.frequency.setValueAtTime(v.formant[0], t);
      band.frequency.exponentialRampToValueAtTime(v.formant[1], t + v.seconds / 3);
      band.frequency.exponentialRampToValueAtTime(v.formant[0], t + v.seconds);
      out = out.connect(band);
    }
    out.connect(amp).connect(this.buses!.effects);
    osc.start(t);
    osc.stop(t + v.seconds + 0.05);
  }

  private context(): AudioContext | null {
    if (!this.ctx && typeof AudioContext !== "undefined") {
      this.ctx = new AudioContext();
      const bus = (layer: Layer) => { const g = this.ctx!.createGain(); g.gain.value = this.volumes[layer]; g.connect(this.ctx!.destination); return g; };
      this.buses = { music: bus("music"), effects: bus("effects") };
    }
    return this.ctx;
  }
}

function safeStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export const sound = new SoundPlayer();
