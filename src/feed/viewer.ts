import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import type { FeedItem } from "./manifest";

export interface ViewerStats {
  geometries: number;
  textures: number;
  drawCalls: number;
  triangles: number;
  activeId: string | null;
  splats: boolean;
}

/** One WebGL context for the whole feed. Attaches to the active item, frees GPU memory on detach. */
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
  private azimuth = 0.6;
  private elevation = 0.25;
  private zoom = 1;
  private autoRotate = true;
  private drag: { x: number; y: number; id: number } | null = null;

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
    if (this.canvas.parentElement !== host) host.append(this.canvas);
    this.resize();
  }

  async show(item: FeedItem, signal: AbortSignal): Promise<void> {
    const obj = await this.load(item, signal);
    if (signal.aborted) {
      dispose(obj);
      throw new DOMException("aborted", "AbortError");
    }
    this.clear();
    if (item.format === "spz") obj.quaternion.set(item.upAxis === "-y" ? 1 : 0, 0, 0, item.upAxis === "-y" ? 0 : 1);
    this.scene.add(obj);
    this.current = obj;
    this.currentId = item.id;
    this.frameObject(obj, item);
    this.autoRotate = true;
  }

  clear(): void {
    if (this.current) {
      this.scene.remove(this.current);
      dispose(this.current);
      this.current = null;
      this.currentId = null;
    }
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
    const box = obj instanceof SplatMesh
      ? obj.getBoundingBox(true).clone().applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(obj.quaternion))
      : new THREE.Box3().setFromObject(obj);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.target.copy(sphere.center);
    this.radius = sphere.radius || 1;
    this.zoom = item.kind === "world" ? 0.8 : 1;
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
  }

  private frame(): void {
    if (!this.current) return;
    if (this.autoRotate) this.azimuth += 0.004;
    const vf = THREE.MathUtils.degToRad(this.camera.fov);
    const hf = 2 * Math.atan(Math.tan(vf / 2) * this.camera.aspect);
    const dist = (this.radius / Math.sin(Math.min(vf, hf) / 2)) * 1.1 * this.zoom;
    const e = this.elevation, a = this.azimuth;
    this.camera.position.set(
      this.target.x + dist * Math.cos(e) * Math.sin(a),
      this.target.y + dist * Math.sin(e),
      this.target.z + dist * Math.cos(e) * Math.cos(a),
    );
    this.camera.lookAt(this.target);
    this.renderer.render(this.scene, this.camera);
  }

  // Horizontal drag orbits. Vertical pans stay with the browser so the feed can scroll (touch-action: pan-y).
  private bindControls(): void {
    const c = this.canvas;
    c.addEventListener("pointerdown", (e) => {
      this.drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      this.autoRotate = false;
    });
    c.addEventListener("pointermove", (e) => {
      if (!this.drag || e.pointerId !== this.drag.id) return;
      this.azimuth -= (e.clientX - this.drag.x) * 0.008;
      if (e.pointerType === "mouse") this.elevation = THREE.MathUtils.clamp(this.elevation + (e.clientY - this.drag.y) * 0.006, -1.2, 1.2);
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
    });
    const end = () => { this.drag = null; };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.zoom = THREE.MathUtils.clamp(this.zoom * Math.exp(e.deltaY * 0.001), 0.2, 3);
    }, { passive: false });
  }
}

function dispose(obj: THREE.Object3D): void {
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
