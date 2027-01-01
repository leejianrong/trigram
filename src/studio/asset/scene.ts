// The asset editor's three.js view on the shared renderer's lease (TRI-103). Parts are drawn from the same primitiveGeometry the compiler uses, flat shaded, with one
// shared vertex-colour material (so the colour is in the mesh as it is in the compiled glb). Not unit-tested (needs WebGL); the model and the geometry are.
import { Animator, BufferGeometry, Color, DirectionalLight, EdgesGeometry, Float32BufferAttribute, GridHelper, Group, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, Object3D, Raycaster, Vector2, type StudioLease } from "../../feed/viewer";
import { DEFAULT_SEGMENTS, primitiveGeometry } from "../../../worker/validate/assetGeometry";
import { StudioCamera } from "../math";
import type { AssetDoc, AssetModel, AssetPart } from "./model";
import { MotionPreview } from "./preview";

interface Entry { mesh: Mesh; part: AssetPart; edges: LineSegments }
const geoKey = (p: AssetPart) => `${p.prim}|${p.size.join(",")}|${p.segments ?? DEFAULT_SEGMENTS[p.prim]}`;

function build(p: AssetPart, colour: Color): BufferGeometry {
  const g = primitiveGeometry(p.prim, p.size, p.segments ?? DEFAULT_SEGMENTS[p.prim]);
  const geo = new BufferGeometry();
  geo.setAttribute("position", new Float32BufferAttribute(g.positions, 3));
  geo.setAttribute("normal", new Float32BufferAttribute(g.normals, 3));
  const c = new Float32Array(g.positions.length);
  for (let i = 0; i < c.length; i += 3) { c[i] = colour.r; c[i + 1] = colour.g; c[i + 2] = colour.b; }
  geo.setAttribute("color", new Float32BufferAttribute(c, 3));
  geo.setIndex(Array.from(g.indices));
  return geo;
}

export class AssetScene {
  readonly camera = new StudioCamera(0.5, 60);
  private root = new Group();
  private entries = new Map<string, Entry>();
  private material = new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, metalness: 0 });
  private edgeMaterial = new LineBasicMaterial({ color: 0x7b93ff, depthTest: false });
  private grid = new GridHelper(20, 20, 0x3a3a4c, 0x2a2a38);
  private ray = new Raycaster();
  private marker = new LineSegments(new BufferGeometry().setAttribute("position", new Float32BufferAttribute([-0.3, 0, 0, 0.3, 0, 0, 0, -0.3, 0, 0, 0.3, 0, 0, 0, -0.3, 0, 0, 0.3], 3)), new LineBasicMaterial({ color: 0xf0a63c, depthTest: false }));
  private motion: MotionPreview | null = null;
  private motionDoc: AssetDoc | null = null;
  private unbind: () => void;

  constructor(private lease: StudioLease, private model: AssetModel) {
    const light = new DirectionalLight(0xffffff, 1.4);
    light.position.set(5, 10, 7);
    this.marker.visible = false;
    this.marker.renderOrder = 11;
    lease.scene.add(light, this.grid, this.root, this.marker);
    lease.scene.background = new Color(0x14141c);
    this.camera.distance = 5;
    this.camera.target = [0, 0.5, 0];
    lease.beforeRender = () => this.placeCamera();
    this.unbind = this.bind();
    this.sync();
  }

  private placeCamera() {
    const [x, y, z] = this.camera.position();
    this.lease.camera.position.set(x, y, z);
    this.lease.camera.lookAt(...this.camera.target);
    this.lease.camera.updateMatrixWorld(true);
  }

  /** Bring the meshes in line with the model. Only parts whose object changed are touched; the geometry is rebuilt only when its shape or colour changed. */
  sync(): void {
    if (this.motionDoc && this.motionDoc !== this.model.doc) this.stopMotion(); // the document changed under a running preview: back to the rest pose before the meshes are touched
    const seen = new Set<string>();
    for (const p of this.model.doc.parts) {
      seen.add(p.id);
      let e = this.entries.get(p.id);
      if (e && e.part === p) { this.mark(e, p.id); continue; }
      const colour = new Color(p.colour);
      if (!e || geoKey(e.part) !== geoKey(p) || e.part.colour !== p.colour) {
        const geo = build(p, colour);
        if (e) { e.mesh.geometry.dispose(); e.edges.geometry.dispose(); e.mesh.geometry = geo; e.edges.geometry = new EdgesGeometry(geo, 1); }
        else {
          const mesh = new Mesh(geo, this.material);
          mesh.userData.id = p.id;
          const edges = new LineSegments(new EdgesGeometry(geo, 1), this.edgeMaterial);
          edges.renderOrder = 10;
          mesh.add(edges);
          this.root.add(mesh);
          e = { mesh, part: p, edges };
          this.entries.set(p.id, e);
        }
      }
      e.part = p;
      e.mesh.position.set(...p.pos);
      e.mesh.rotation.set((p.rot[0] * Math.PI) / 180, (p.rot[1] * Math.PI) / 180, (p.rot[2] * Math.PI) / 180, "XYZ");
      this.mark(e, p.id);
    }
    for (const [id, e] of this.entries) if (!seen.has(id)) { this.root.remove(e.mesh); e.mesh.geometry.dispose(); e.edges.geometry.dispose(); this.entries.delete(id); }
    const g = this.model.groupDoc;
    this.marker.visible = !!g && !this.motionDoc;
    if (g) this.marker.position.set(...g.pivot);
    this.lease.invalidate();
  }
  private mark(e: Entry, id: string) { e.edges.visible = id === this.model.selected || (e.part.group !== undefined && e.part.group === this.model.selectedGroup); }

  get previewing(): boolean { return this.motionDoc !== null; }
  /** Run the groups' behaviours on the meshes with the feed's Animator. Returns how many nodes move (0: nothing started). Frames run only while this is on; reduced motion shows the rest pose. */
  startMotion(): number {
    this.motion ??= new MotionPreview(this.root, (id) => this.entries.get(id)?.mesh, new Animator());
    const n = this.motion.start(this.model.doc);
    if (!n) { this.motion.stop(); return 0; }
    this.motionDoc = this.model.doc;
    this.marker.visible = false;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.lease.live = (t) => { if (!still) this.motion!.frame(t); };
    this.lease.invalidate();
    return n;
  }
  stopMotion(): void {
    if (!this.motionDoc) return;
    this.motion?.stop();
    this.motionDoc = null;
    this.lease.live = null;
    this.sync();
  }

  /** The part under a screen point, or null. */
  pick(x: number, y: number): string | null {
    const r = this.lease.canvas.getBoundingClientRect();
    this.placeCamera();
    this.ray.setFromCamera(new Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.lease.camera);
    let o: Object3D | null = this.ray.intersectObjects(this.root.children, false)[0]?.object ?? null;
    while (o && o.userData.id === undefined) o = o.parent;
    return o?.userData.id ?? null;
  }

  /** One finger orbits, two pinch to zoom, the wheel zooms, a short still tap selects. Everything here is also possible from the parts list and the number fields. */
  private bind(): () => void {
    const c = this.lease.canvas, pts = new Map<number, { x: number; y: number }>();
    let down: { x: number; y: number; t: number; moved: boolean } | null = null, pinch = 0;
    const span = () => { const [a, b] = [...pts.values()]; return Math.hypot(a!.x - b!.x, a!.y - b!.y); };
    const onDown = (e: PointerEvent) => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      c.setPointerCapture?.(e.pointerId);
      if (pts.size === 1) down = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
      else { down = null; pinch = span(); }
    };
    const onMove = (e: PointerEvent) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 2) { const s = span(); if (pinch > 8) this.camera.zoom(pinch / s); pinch = s; }
      else { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) down.moved = true; this.camera.orbit(-dx * 0.008, dy * 0.006); }
      this.lease.invalidate();
    };
    const onUp = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      if (down && !down.moved && pts.size === 1 && performance.now() - down.t < 400) this.model.select(this.pick(e.clientX, e.clientY));
      pts.delete(e.pointerId);
      if (pts.size === 0) down = null;
    };
    const onWheel = (e: WheelEvent) => { e.preventDefault(); this.camera.zoom(Math.exp(e.deltaY * 0.001)); this.lease.invalidate(); };
    c.addEventListener("pointerdown", onDown);
    c.addEventListener("pointermove", onMove);
    c.addEventListener("pointerup", onUp);
    c.addEventListener("pointercancel", onUp);
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => { c.removeEventListener("pointerdown", onDown); c.removeEventListener("pointermove", onMove); c.removeEventListener("pointerup", onUp); c.removeEventListener("pointercancel", onUp); c.removeEventListener("wheel", onWheel); };
  }

  destroy(): void {
    this.stopMotion();
    this.unbind();
    this.lease.beforeRender = null;
    for (const e of this.entries.values()) { e.mesh.geometry.dispose(); e.edges.geometry.dispose(); }
    this.entries.clear();
    this.material.dispose();
    this.edgeMaterial.dispose();
    this.grid.geometry.dispose();
    this.marker.geometry.dispose();
    (this.marker.material as LineBasicMaterial).dispose();
    this.lease.scene.remove(this.root, this.grid, this.marker);
  }
}
