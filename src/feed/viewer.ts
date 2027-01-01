import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import { ViewGizmo } from "./gizmo";
import { upAxisQuaternion, type FeedItem } from "./manifest";
import { FrameStats, type FrameSummary } from "../debug/frameStats";
import { percentileBox, type Box } from "./bounds";
import { FlyState, enterZoom, flySpeed } from "./fly";
import { Animator } from "./animator";
import { Emitters } from "./emitters";
import { sound } from "./sound";
import { Soundscape } from "../audio/soundscape";
import { applySky, findSky } from "./sky";
import { musicLoop } from "../audio/music";
import { sampleBuffer } from "../audio/samples";
export { createTour, mountHud } from "../debug/hud";
export { Animator, Soundscape, applySky };
// What the studio chunk builds its scene from. The studio imports three.js only through here, so there is one copy, in this chunk (TRI-65).
export { Box3, BoxGeometry, BufferGeometry, CanvasTexture, Color, DirectionalLight, DoubleSide, EdgesGeometry, Float32BufferAttribute, Fog, GridHelper, Group, Line, LineBasicMaterial, LineSegments, Matrix4, MathUtils, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PerspectiveCamera, PlaneGeometry, Quaternion, Ray, Raycaster, RingGeometry, Scene, Vector2, Vector3 } from "three";
export type { Texture, Material } from "three";
import { FlyControls } from "./flyControls";
import type { XrHost } from "./xr";
import { cameraDirection, OrbitState } from "./orbit";

sound.synth = { musicLoop, sampleBuffer };

export interface ViewerStats {
  geometries: number;
  textures: number;
  drawCalls: number;
  triangles: number;
  activeId: string | null;
  splats: boolean;
  /** Splats Spark is actually drawing right now (0 when none). */
  displayedSplats: number;
  /** Sprite particles the current scene can have in flight (all emitters, after the caps). */
  particles: number;
}

/** The shared renderer lent to the studio (TRI-65): its own scene and camera, drawn only when `invalidate()` was called. `release()` hands the canvas back to the feed. */
export interface StudioLease {
  readonly canvas: HTMLCanvasElement;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly loader: GLTFLoader;
  /** Called just before each draw; set by the studio to place its camera. */
  beforeRender: (() => void) | null;
  /** While set, the studio draws every frame and calls this first with the time in seconds (preview). Null goes back to drawing on demand. */
  live: ((seconds: number) => void) | null;
  invalidate(): void;
  stats(): ViewerStats;
  release(): void;
}

/** One WebGL context for the whole feed. Attaches to the active item, frees GPU memory on detach. */
const HOLD_MS = 250;

export class SharedViewer {
  readonly canvas = document.createElement("canvas");
  private renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: "high-performance" });
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.01, 2000);
  private spark = new SparkRenderer({ renderer: this.renderer });
  private loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  private current: THREE.Object3D | null = null;
  private currentId: string | null = null;
  private target = new THREE.Vector3();
  private radius = 1;
  private bounds: Box = { min: [0, 0, 0], max: [0, 0, 0] };
  private orbit = new OrbitState();
  private gizmo = new ViewGizmo(this.orbit);
  readonly frames = new FrameStats();
  private baseZoom = 1;
  private last = performance.now();
  private pointers = new Map<number, { x: number; y: number }>();
  private downs = new Map<number, { x: number; y: number; t: number }>();
  private raycaster = new THREE.Raycaster();
  private pinchDist = 0;
  private fly: FlyState | null = null;
  private flight: { t: number; ms: number; stats: FrameStats; done: (r: FrameSummary) => void } | null = null;
  private flyControls = new FlyControls();

  constructor() {
    this.canvas.className = "viewer";
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.scene.background = new THREE.Color(0x0b0b10);
    this.scene.environment = new THREE.PMREMGenerator(this.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.add(this.spark);
    this.bindControls();
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    this.renderer.setAnimationLoop(() => this.frame());
  }

  /** Move the canvas into `host` (the active feed slot). */
  attach(host: HTMLElement): void {
    if (this.lent) { this.lent.home = host; return; } // the studio has the canvas; it goes to `host` on release
    if (this.canvas.parentElement !== host) host.append(this.canvas, this.gizmo.el, this.flyControls.el);
    this.resize();
  }

  async show(item: FeedItem, signal: AbortSignal): Promise<void> {
    const obj = await this.load(item, signal);
    if (signal.aborted) {
      dispose(obj);
      throw new DOMException("aborted", "AbortError");
    }
    this.clear();
    if (item.format === "spz") obj.quaternion.set(...upAxisQuaternion(item.upAxis));
    // Spark keeps drawing its last accumulated splats until the next update, which it skips when no SplatMesh is in the scene.
    this.spark.visible = obj instanceof SplatMesh;
    this.scene.add(obj);
    this.current = obj;
    this.currentId = item.id;
    this.animator.attach(obj);
    this.soundscape.attach(obj);
    this.frameObject(obj, item);
    if (!(obj instanceof SplatMesh)) applySky(this.scene, findSky(obj), this.radius * 2);
    this.emitters.attach(obj, this.scene, performance.now() / 1000); // after framing: the particles must not count towards the scene box
    this.orbit.reset(this.baseZoom);
    this.setPixelRatio(obj instanceof SplatMesh);
    // Spark keeps drawing the previous splat until its first pass over the new one finishes (seen on a phone: the houseplant
    // stayed on screen over a 2.7M-splat world). Keep the canvas hidden, so the poster shows, until the new splat is displayed.
    this.canvas.classList.toggle("pending", obj instanceof SplatMesh);
    if (obj instanceof SplatMesh) void this.whenDisplayed(obj, signal).then(() => this.canvas.classList.remove("pending"));
  }

  /** Resolves once Spark's display includes the mesh; gives up (and shows the canvas anyway) after `timeoutMs`, never on abort. */
  private async whenDisplayed(mesh: SplatMesh, signal: AbortSignal, timeoutMs = 120_000): Promise<void> {
    const t0 = performance.now();
    while (!this.spark.display?.mapping.some((m) => m.node === mesh)) {
      if (signal.aborted || this.current !== mesh) return new Promise<void>(() => {}); // superseded: leave the flag to the next show()
      if (performance.now() - t0 > timeoutMs) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Splat cost is fill-rate bound, so worlds can render at a lower resolution than assets. `?splatpr=1` overrides it for A/B runs. */
  private setPixelRatio(splat: boolean): void {
    const override = this.splatRatio ?? Number(new URLSearchParams(location.search).get("splatpr"));
    const ratio = splat && override > 0 ? override : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, ratio));
    this.resize();
  }

  private splatRatio: number | null = null;
  private readonly animator = new Animator();
  private readonly emitters = new Emitters();
  private readonly soundscape = new Soundscape(sound);
  private holdTimer = 0;
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Runtime override of the splat pixel ratio (null goes back to the URL / default). Used by the benchmark button. */
  setSplatPixelRatio(ratio: number | null): void {
    this.splatRatio = ratio;
    this.setPixelRatio(this.current instanceof SplatMesh);
  }

  /** Effective renderer pixel ratio right now. */
  pixelRatio(): number {
    return this.renderer.getPixelRatio();
  }

  /** Entering a world switches to free flight from where the orbit camera was; leaving goes back to orbit. */
  setEntered(on: boolean): void {
    this.canvas.classList.toggle("entered", on);
    this.flyControls.setActive(on);
    if (!on) {
      this.fly = null;
      return;
    }
    const { azimuth, elevation } = this.orbit;
    this.orbit.zoom = enterZoom(this.orbit.zoom);
    this.fly = FlyState.fromOrbit(this.placeOrbitCamera(), azimuth, elevation);
  }

  /**
   * Scripted flight for perf runs: out and back along a slowly swinging heading, 20 s per leg. Needs fly mode (entered).
   * Resolves with the frame-time summary of the whole flight.
   */
  flyThrough(ms: number): Promise<FrameSummary> {
    if (!this.fly) return Promise.reject(new Error("enter a world first"));
    return new Promise((done) => {
      this.flight = { t: 0, ms, stats: new FrameStats(1_000_000), done };
    });
  }

  /** The renderer for a WebXR session (TRI-105); null unless a mesh world is shown and the studio has not borrowed the canvas. */
  xrHost(): XrHost | null {
    if (!this.current || this.current instanceof SplatMesh || this.lent) return null;
    return {
      renderer: this.renderer, scene: this.scene, camera: this.camera, rig: new THREE.Group(),
      radius: this.radius, bounds: this.bounds,
      tick: (ms) => { if (this.animator.count && !this.reducedMotion) this.animator.update(ms / 1000); },
      tap: (ray) => this.tapRay(ray), press: (ray) => this.press(ray), release: () => this.stopHold(),
      audio: () => { if (sound.enabled) sound.set(true); },
      restore: () => { this.renderer.setAnimationLoop(() => this.frame()); this.setPixelRatio(false); },
    };
  }

  /** Free-flight camera pose, or null while orbiting. */
  flyPose(): { x: number; y: number; z: number; yaw: number; pitch: number } | null {
    const f = this.fly;
    return f && { x: f.x, y: f.y, z: f.z, yaw: f.yaw, pitch: f.pitch };
  }

  private lent: { lease: StudioLease; dirty: boolean; home: HTMLElement | null; before: { parent: Node | null; next: Node | null }; last: number } | null = null;

  /**
   * Lend the renderer to the studio: the canvas moves into `host`, the feed's scene stays untouched (and undrawn), and frames are drawn on demand.
   * One lease at a time; `release()` puts the canvas back where the feed had it.
   */
  lend(host: HTMLElement): StudioLease {
    if (this.lent) throw new Error("the viewer is already lent out");
    this.setEntered(false);
    const scene = new THREE.Scene();
    scene.environment = this.scene.environment; // shared, never disposed by the studio
    const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 500);
    const before = { parent: this.canvas.parentNode, next: this.canvas.nextSibling };
    host.prepend(this.canvas); // under the studio's overlays
    this.canvas.classList.add("studio-canvas");
    const lease: StudioLease = {
      canvas: this.canvas, scene, camera, loader: this.loader, beforeRender: null, live: null,
      invalidate: () => { if (this.lent) this.lent.dirty = true; },
      stats: () => this.stats(),
      release: () => {
        if (this.lent?.lease !== lease) return;
        const { home, before: b } = this.lent;
        this.lent = null;
        this.canvas.classList.remove("studio-canvas");
        if (home) this.attach(home);
        else if (b.parent) b.parent.insertBefore(this.canvas, b.next);
        this.setPixelRatio(this.current instanceof SplatMesh);
      },
    };
    this.lent = { lease, dirty: true, home: null, before, last: 0 };
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.resize();
    return lease;
  }

  clear(): void {
    if (this.current) {
      this.scene.remove(this.current);
      dispose(this.current);
      this.current = null;
      this.currentId = null;
      applySky(this.scene, null, 0);
      this.animator.clear();
      this.emitters.clear();
      this.soundscape.clear();
    }
  }

  view(): { azimuth: number; elevation: number; zoom: number } {
    const { azimuth, elevation, zoom } = this.orbit;
    return { azimuth, elevation, zoom };
  }

  stats(): ViewerStats {
    const { memory, render } = this.renderer.info;
    return {
      geometries: memory.geometries,
      textures: memory.textures,
      drawCalls: render.calls,
      triangles: render.triangles,
      activeId: this.currentId,
      splats: this.current instanceof SplatMesh,
      displayedSplats: this.spark.display?.numSplats ?? 0,
      particles: this.emitters.particles,
    };
  }

  private async load(item: FeedItem, signal: AbortSignal): Promise<THREE.Object3D> {
    if (item.format === "spz") {
      const splat = new SplatMesh({ url: item.url });
      try {
        await splat.initialized;
      } catch (e) {
        splat.dispose();
        throw e;
      }
      return splat;
    }
    const buf = await (await fetch(item.url, { signal })).arrayBuffer();
    const gltf = await this.loader.parseAsync(buf, "");
    return gltf.scene;
  }

  private frameObject(obj: THREE.Object3D, item: FeedItem): void {
    const box = obj instanceof SplatMesh ? splatBox(obj) : new THREE.Box3().setFromObject(obj);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.target.copy(sphere.center);
    this.radius = sphere.radius || 1;
    this.bounds = { min: box.min.toArray(), max: box.max.toArray() };
    this.baseZoom = item.kind === "world" ? 0.8 : 1;
    this.camera.near = this.radius / 100;
    this.camera.far = this.radius * 100;
    this.camera.updateProjectionMatrix();
  }

  private resize(): void {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.lent) {
      this.lent.lease.camera.aspect = w / h;
      this.lent.lease.camera.updateProjectionMatrix();
      this.lent.dirty = true;
    }
  }

  private paused = false;

  /** Stop drawing (and burning battery) while a non-feed page covers the feed. */
  setPaused(on: boolean): void {
    this.paused = on;
  }

  /** The studio's frame: draw only when something asked for it. Gaps over 250 ms (idle) do not count towards the HUD's frame time. */
  private frameLent(l: NonNullable<SharedViewer["lent"]>): void {
    if (l.lease.live) { l.dirty = true; l.lease.live(performance.now() / 1000); }
    if (!l.dirty) return;
    l.dirty = false;
    const now = performance.now();
    if (l.last && now - l.last < 250) this.frames.push(now - l.last);
    l.last = now;
    l.lease.beforeRender?.();
    this.renderer.render(l.lease.scene, l.lease.camera);
  }

  private frame(): void {
    if (this.lent) return this.frameLent(this.lent);
    if (this.paused) return;
    const now = performance.now();
    const elapsed = now - this.last;
    const dt = Math.min(elapsed / 1000, 0.1);
    this.last = now;
    if (!this.current) return;
    this.frames.push(elapsed);
    if (this.animator.count && !this.reducedMotion) this.animator.update(now / 1000);
    if (this.emitters.count) {
      const px = this.canvas.height / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
      if (this.reducedMotion) this.emitters.still(px);
      else this.emitters.update(now / 1000, px);
    }
    if (this.fly) {
      const input = this.flyControls.read();
      const fl = this.flight;
      if (fl) {
        fl.t += dt;
        fl.stats.push(elapsed);
        input.forward = Math.cos((2 * Math.PI * fl.t) / 20);
        this.fly.look(0.5 * Math.sin((2 * Math.PI * fl.t) / 7) * dt, 0);
        if (fl.t * 1000 >= fl.ms) {
          this.flight = null;
          fl.done(fl.stats.summary());
        }
      }
      this.fly.step(dt, input, flySpeed(this.radius));
      this.camera.position.set(this.fly.x, this.fly.y, this.fly.z);
      this.camera.rotation.set(this.fly.pitch, this.fly.yaw, 0, "YXZ");
      if (this.soundscape.count) this.soundscape.update(this.camera.position);
      this.renderer.render(this.scene, this.camera);
      return;
    }
    if (this.soundscape.count) this.soundscape.silence();
    this.orbit.update(dt);
    this.gizmo.update();
    this.placeOrbitCamera();
    this.renderer.render(this.scene, this.camera);
  }

  /** Put the camera on its orbit (distance from the framed radius and zoom) looking at the target; returns its position. */
  private placeOrbitCamera(): [number, number, number] {
    const vf = THREE.MathUtils.degToRad(this.camera.fov);
    const hf = 2 * Math.atan(Math.tan(vf / 2) * this.camera.aspect);
    const dist = (this.radius / Math.sin(Math.min(vf, hf) / 2)) * 1.1 * this.orbit.zoom;
    const [dx, dy, dz] = cameraDirection(this.orbit.azimuth, this.orbit.elevation);
    this.camera.position.set(this.target.x + dist * dx, this.target.y + dist * dy, this.target.z + dist * dz);
    this.camera.lookAt(this.target);
    return this.camera.position.toArray();
  }

  // One finger: horizontal drag orbits (vertical pans stay with the browser so the feed scrolls, touch-action: pan-y).
  // Two fingers: pinch zooms. Full orbit comes from the view gizmo, which owns its own touches.
  private bindControls(): void {
    const c = this.canvas;
    c.addEventListener("pointerdown", (e) => {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.downs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
      if (this.fly) return this.startHold(e.clientX, e.clientY);
      if (this.pointers.size === 2) this.pinchDist = this.pointerDistance();
    });
    c.addEventListener("pointermove", (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (this.fly) {
        this.fly.look(-dx * 0.005, -dy * 0.005);
      } else if (this.pointers.size === 2) {
        const d = this.pointerDistance();
        if (this.pinchDist > 0 && d > 0) this.orbit.zoomBy(this.pinchDist / d);
        this.pinchDist = d;
      } else if (this.pointers.size === 1) {
        this.orbit.orbit(-dx * 0.008, e.pointerType === "mouse" ? dy * 0.006 : 0);
      }
    });
    const end = (e: PointerEvent) => {
      this.stopHold();
      this.pointers.delete(e.pointerId);
      this.downs.delete(e.pointerId);
      this.pinchDist = 0;
    };
    c.addEventListener("pointerup", (e) => {
      const d = this.downs.get(e.pointerId);
      // A tap: short and nearly still, with one finger, inside a world.
      if (d && this.fly && this.pointers.size === 1 && performance.now() - d.t < 400 && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8) this.tapAt(e.clientX, e.clientY);
      end(e);
    });
    c.addEventListener("pointercancel", end);
    c.addEventListener("dblclick", () => this.orbit.reset(this.baseZoom));
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.orbit.zoomBy(Math.exp(e.deltaY * 0.001));
    }, { passive: false });
  }

  private rayAt(x: number, y: number): THREE.Ray {
    const r = this.canvas.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.camera);
    return this.raycaster.ray;
  }

  private tapAt(x: number, y: number): void {
    this.tapRay(this.rayAt(x, y));
  }

  /** A tap along a ray: the one path for a finger (DOM) and a controller, pinch or gaze (WebXR). */
  private tapRay(ray: THREE.Ray): void {
    const tap = this.animator.pick(ray);
    if (tap?.sound) sound.play(tap.sound);
    else if (!tap && !this.reducedMotion) this.emitters.burst(ray, performance.now() / 1000);
  }

  /** Pressing a node that declares a hold, and not letting go for a moment, loops its sample (a purr) until release. */
  private startHold(x: number, y: number): void {
    this.press(this.rayAt(x, y));
  }

  private press(ray: THREE.Ray): void {
    const hold = this.animator.peek(ray)?.hold;
    if (hold) this.holdTimer = window.setTimeout(() => sound.hold(hold), HOLD_MS);
  }

  private stopHold(): void {
    clearTimeout(this.holdTimer);
    sound.release();
  }

  /** How many things in the current world answer to a tap. */
  get tappable(): number {
    return this.animator.tappable;
  }

  private pointerDistance(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }
}

/** Framing box for a splat: the middle 98% of centres (stray floaters would otherwise shrink the scene to a dot), rotated upright. */
function splatBox(obj: SplatMesh): THREE.Box3 {
  const total = obj.packedSplats?.numSplats ?? 0;
  const stride = Math.max(1, Math.ceil(total / 200_000));
  const pts = new Float32Array(Math.ceil(total / stride) * 3);
  let n = 0;
  obj.forEachSplat((i, c) => {
    if (i % stride) return;
    pts[n * 3] = c.x; pts[n * 3 + 1] = c.y; pts[n * 3 + 2] = c.z;
    n++;
  });
  const { min, max } = percentileBox(pts.subarray(0, n * 3));
  return new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max)).applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(obj.quaternion));
}

export function dispose(obj: THREE.Object3D): void {
  if (obj instanceof SplatMesh) {
    obj.dispose();
    return;
  }
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
      m.dispose();
    }
  });
}
