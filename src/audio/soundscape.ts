import * as THREE from "three";
import { parseAmbient, parseMusic, parseNear, type Ambient, type Music, type Near, type SampleName } from "./declare";
import { nodeBox } from "../feed/bounds";
import { distanceGain, nearInside, pickVoices } from "./mix";
import type { SoundName } from "../feed/tap";

export interface Loop { setGain(g: number): void; stop(): void }
/** What the soundscape needs from the player (src/feed/sound.ts). */
export interface Player { readonly enabled: boolean; loop(name: SampleName): Loop | null; play(name: SoundName): void; setMusic(music: Music | null): void }

interface Source { at: THREE.Vector3; ambient: Ambient | null; near: Near | null; inside: boolean; voice: Loop | null }
const box = new THREE.Box3();

/** The positional sounds of the current scene: looping ambience that fades with distance and one-shots on coming near. Holds nothing when a scene has none. */
export class Soundscape {
  private sources: Source[] = [];

  constructor(private readonly player: Player) {}

  attach(root: THREE.Object3D): void {
    this.clear();
    root.updateWorldMatrix(true, true);
    let music: Music | null = null;
    root.traverse((node) => {
      music ??= parseMusic(node.userData?.music);
      const ambient = parseAmbient(node.userData?.ambient), near = parseNear(node.userData?.near);
      if (!ambient && !near) return;
      // the box centre, not the node origin: the optimizer moves origins
      this.sources.push({ at: nodeBox(node, box).getCenter(new THREE.Vector3()), ambient, near, inside: false, voice: null });
    });
    this.player.setMusic(music);
  }

  clear(): void {
    this.silence();
    this.sources = [];
    this.player.setMusic(null);
  }

  get count(): number {
    return this.sources.length;
  }

  /** Mix for a listener at `at`. Call every frame while the scene has sources. */
  update(at: THREE.Vector3): void {
    if (!this.player.enabled) return this.silence();
    const gains = this.sources.map((s) => (s.ambient ? distanceGain(s.at.distanceTo(at), s.ambient.radius, s.ambient.gain) : 0));
    const live = new Set(pickVoices(gains));
    this.sources.forEach((s, i) => {
      if (live.has(i)) {
        s.voice ??= this.player.loop(s.ambient!.sample);
        s.voice?.setGain(gains[i]!);
      } else if (s.voice) {
        s.voice.stop();
        s.voice = null;
      }
      if (s.near) {
        const inside = nearInside(s.inside, s.at.distanceTo(at), s.near.radius);
        if (inside && !s.inside) this.player.play(s.near.sound);
        s.inside = inside;
      }
    });
  }

  /** Stops every voice (leaving the world, or sound turned off). */
  silence(): void {
    for (const s of this.sources) {
      s.voice?.stop();
      s.voice = null;
      s.inside = false;
    }
  }
}
