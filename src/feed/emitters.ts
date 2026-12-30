import * as THREE from "three";
import { BURST, capWorld, LIMITS, parseBurst, parseEmit, PROFILES, plan, seedsFor, type Box, type BurstKind, type Kind } from "./particles";
import { phaseOf } from "./behaviors";

// One Points object per emitter: a single draw call, and every particle's position is computed in the vertex shader from its seed and the time (no per-particle CPU work).
// The formula is `particleAt` in particles.ts, written out in GLSL.
const VERT = `
attribute vec4 seed;
uniform float uTime, uStart, uCycle, uSpeed, uSize, uSpread, uPx, uDir, uGravity, uGrow, uShrink, uFadeIn, uFadeOut, uBurst;
uniform vec3 uBox;
varying float vAlpha;
varying float vHue;
void main() {
  float u = uBurst > 0.5 ? (uTime - uStart) / uCycle : fract((uTime - uStart) / uCycle + seed.w);
  float age = u * uCycle;
  vec3 p;
  if (uBurst > 0.5) {
    vec3 d = vec3(seed.x - 0.5, seed.y, seed.z - 0.5);
    d /= max(length(d), 1e-4);
    p = vec3(0.0, uBox.y * 0.5 - 0.5 * uGravity * age * age, 0.0) + d * uSpeed * age;
  } else {
    float a = 6.2831853 * (seed.z + 1.3 * u);
    p = vec3((seed.x - 0.5) * uBox.x + uSpread * sin(a), (uDir > 0.0 ? 0.0 : uBox.y) + uDir * uSpeed * age - 0.5 * uGravity * age * age, (seed.y - 0.5) * uBox.z + uSpread * cos(a));
  }
  float live = (u >= 0.0 && u <= 1.0) ? 1.0 : 0.0;
  vAlpha = live * smoothstep(0.0, uFadeIn, u) * (1.0 - smoothstep(1.0 - uFadeOut, 1.0, u));
  vHue = seed.x + seed.z;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = min(64.0, uSize * (1.0 + (uGrow - 1.0) * u) * (1.0 - uShrink * u) * uPx / max(-mv.z, 0.01));
}`;
const FRAG = `
uniform vec3 uColor;
uniform float uRainbow;
varying float vAlpha;
varying float vHue;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (vAlpha <= 0.0 || d > 0.5) discard;
  vec3 hue = 0.5 + 0.5 * cos(6.2831853 * (vHue + vec3(0.0, 0.33, 0.67)));
  gl_FragColor = vec4(uRainbow > 0.5 ? hue : uColor, vAlpha * smoothstep(0.5, 0.25, d));
}`;

interface Stream { points: THREE.Points; material: THREE.ShaderMaterial; box: THREE.Box3; burst: boolean; count: number }
const unit = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
const hit = new THREE.Vector3();

/** The sprite emitters of the current scene. Holds nothing (and draws nothing) when a scene has none. */
export class Emitters {
  private streams: Stream[] = [];
  private t0 = 0;

  /** Reads the markers: an (invisible) node whose box, the unit cube moved by the node's transform, is the area. Parent `into` is where the particles are drawn (the scene, not the model, so framing ignores them). */
  attach(root: THREE.Object3D, into: THREE.Object3D, now: number): void {
    this.clear();
    this.t0 = now;
    root.updateWorldMatrix(true, true);
    const found: { box: THREE.Box3; name: string; emit: ReturnType<typeof parseEmit>; burst: ReturnType<typeof parseBurst> }[] = [];
    root.traverse((node) => {
      const emit = parseEmit(node.userData?.emit), burst = parseBurst(node.userData?.burst);
      if ((emit || burst) && found.length < LIMITS.emitters) found.push({ box: unit.clone().applyMatrix4(node.matrixWorld), name: node.name, emit, burst });
    });
    const sizes = found.map((f) => {
      const size = f.box.getSize(new THREE.Vector3());
      return { w: size.x, h: size.y, d: size.z };
    });
    const planned = found.flatMap((f, i) => [f.emit ? plan(f.emit, sizes[i]!).count : 0, f.burst?.count ?? 0]);
    const counts = capWorld(planned);
    found.forEach((f, i) => {
      if (f.emit && counts[2 * i]) this.add(into, f.box, sizes[i]!, f.name, f.emit.kind, false, counts[2 * i]!, plan(f.emit, sizes[i]!).cycle, f.emit);
      if (f.burst && counts[2 * i + 1]) this.add(into, f.box, sizes[i]!, f.name, f.burst.kind, true, counts[2 * i + 1]!, BURST.cycle, { ...BURST, spread: 0 });
    });
  }

  private add(into: THREE.Object3D, box: THREE.Box3, size: Box, name: string, kind: Kind | BurstKind, burst: boolean, count: number, cycle: number, e: { speed: number; size: number; spread: number }): void {
    const p = PROFILES[kind];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute("seed", new THREE.BufferAttribute(seedsFor(Math.round(phaseOf(name) * 1000) + (burst ? 1 : 0), count), 4));
    // written to the canvas as is (no tone mapping, no colour-space step in the shader), so keep the authored sRGB numbers
    const color = new THREE.Color().setHex(p.color ?? 0xffffff, THREE.LinearSRGBColorSpace);
    const num = (value: number) => ({ value });
    const material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false,
      uniforms: {
        uTime: num(0), uStart: num(burst ? 1e9 : 0), uCycle: num(cycle), uSpeed: num(e.speed), uSize: num(e.size), uSpread: num(e.spread), uPx: num(1),
        uDir: num(p.dir), uGravity: num(p.gravity), uGrow: num(p.grow), uShrink: num(p.shrink), uFadeIn: num(p.fadeIn), uFadeOut: num(p.fadeOut), uBurst: num(burst ? 1 : 0),
        uBox: { value: new THREE.Vector3(size.w, size.h, size.d) }, uColor: { value: color }, uRainbow: num(p.color === null ? 1 : 0),
      },
    });
    const points = new THREE.Points(geometry, material);
    points.position.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2);
    points.frustumCulled = false; // positions are computed on the GPU, the geometry has no real bounds
    into.add(points);
    this.streams.push({ points, material, box, burst, count });
  }

  /** Free the GPU buffers and take the particles out of the scene. */
  clear(): void {
    for (const s of this.streams) {
      s.points.removeFromParent();
      s.points.geometry.dispose();
      s.material.dispose();
    }
    this.streams = [];
  }

  /** Particles in flight at most (streams plus burst pieces), for the HUD. */
  get particles(): number {
    return this.streams.reduce((a, s) => a + s.count, 0);
  }

  get count(): number {
    return this.streams.length;
  }

  /** Advance to `now` (seconds). `pxPerUnit` is drawing-buffer pixels per world unit at distance 1, so a sprite keeps its size in the world. */
  update(now: number, pxPerUnit: number): void {
    for (const s of this.streams) {
      s.material.uniforms.uTime!.value = now - this.t0;
      s.material.uniforms.uPx!.value = pxPerUnit;
    }
  }

  /** Draw once from the frozen first moment (reduced motion: a still scene, like behaviours). */
  still(pxPerUnit: number): void {
    this.update(this.t0, pxPerUnit);
  }

  /** A tap that hits the box of a marker with a burst sets it off. Returns whether one did. */
  burst(ray: THREE.Ray, now: number): boolean {
    let best: Stream | null = null, bestD = Infinity;
    for (const s of this.streams) {
      if (!s.burst) continue;
      const padded = s.box.clone().expandByScalar(0.12);
      const at = ray.intersectBox(padded, hit);
      if (at && ray.origin.distanceTo(at) < bestD) [best, bestD] = [s, ray.origin.distanceTo(at)];
    }
    if (best) best.material.uniforms.uStart!.value = now - this.t0;
    return best !== null;
  }
}
