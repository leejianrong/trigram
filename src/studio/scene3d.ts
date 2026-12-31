// The studio's three.js world on the shared renderer's lease: ground, instances (clones of cached glb scenes), selection box, picking. Not unit-tested (needs WebGL); the maths it relies on is.
import { Box3, BoxGeometry, Color, DirectionalLight, DoubleSide, EdgesGeometry, GridHelper, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, Object3D, PlaneGeometry, Raycaster, Vector2, dispose, type StudioLease } from "../feed/viewer";
import type { Editor } from "./editor";
import { assetKey, type AssetInfo } from "./model";
import { rayGround } from "./math";

interface Entry { group: Group; key: string; shown: "none" | "box" | "model" }
const UNIT = new BoxGeometry(1, 1, 1);
const OUTLINE = new EdgesGeometry(UNIT);

export class World3D {
  private entries = new Map<string, Entry>();
  private templates = new Map<string, Object3D>();
  private root = new Group();
  private ground = new Group();
  private outline = new LineSegments(OUTLINE, new LineBasicMaterial({ color: 0x7b93ff, depthTest: false }));
  private placeholder = new MeshBasicMaterial({ color: 0x7b93ff, transparent: true, opacity: 0.35, side: DoubleSide });
  private ray = new Raycaster();
  private boundsKey = "";

  constructor(private lease: StudioLease, private editor: Editor) {
    const light = new DirectionalLight(0xffffff, 1.2);
    light.position.set(6, 12, 8);
    lease.scene.add(light, this.ground, this.root, this.outline);
    this.outline.visible = false;
    this.outline.renderOrder = 10;
    lease.scene.background = new Color(0x14141c);
  }

  /** Bring the three.js scene in line with the editor's document. Cheap: touches only what changed. */
  sync(): void {
    const { scene, selected } = this.editor;
    this.drawGround();
    const seen = new Set<string>();
    for (const inst of scene.instances) {
      seen.add(inst.id);
      let e = this.entries.get(inst.id);
      const key = assetKey(inst);
      if (!e) { e = { group: new Group(), key, shown: "none" }; e.group.userData.id = inst.id; this.root.add(e.group); this.entries.set(inst.id, e); }
      this.fill(e);
      e.group.position.set(...inst.pos);
      e.group.rotation.y = (inst.rotY * Math.PI) / 180;
      e.group.scale.setScalar(inst.scale);
    }
    for (const [id, e] of this.entries) if (!seen.has(id)) { this.root.remove(e.group); this.entries.delete(id); this.release(e.key); }
    const sel = selected ? this.entries.get(selected) : undefined;
    const info = selected ? this.editor.assets.get(assetKey(this.editor.instance(selected)!)) : undefined;
    this.outline.visible = !!sel;
    if (sel) {
      const fp = info?.footprint ?? { w: 1, d: 1, h: 1 };
      const s = sel.group.scale.x;
      this.outline.position.set(sel.group.position.x, sel.group.position.y + (fp.h * s) / 2, sel.group.position.z);
      this.outline.rotation.y = sel.group.rotation.y;
      this.outline.scale.set(fp.w * s, fp.h * s, fp.d * s);
    }
    this.lease.invalidate();
  }

  /** The glb arrived (or the footprint did): swap the placeholder boxes of every instance of that asset for the model. */
  provide(info: AssetInfo, template: Object3D | null): void {
    const key = assetKey(info);
    if (template) this.templates.set(key, template);
    for (const inst of this.editor.scene.instances) if (assetKey(inst) === key) { const e = this.entries.get(inst.id); if (e && e.shown === "box") e.shown = "none"; }
    this.sync();
  }

  private fill(e: Entry): void {
    if (e.shown === "model") return;
    const tpl = this.templates.get(e.key);
    const info = this.editor.assets.get(e.key);
    if (e.shown === "box" && !tpl) return;
    if (!tpl && !info) return; // nothing to show yet
    e.group.clear(); // clones share geometry and materials with the cached template, which is freed in release()
    if (tpl) e.group.add(tpl.clone(true));
    else if (info) {
      const box = new Mesh(UNIT, this.placeholder);
      box.scale.set(info.footprint.w, info.footprint.h, info.footprint.d);
      box.position.y = info.footprint.h / 2;
      e.group.add(box);
    }
    e.shown = tpl ? "model" : "box";
  }

  /** GPU memory of an asset goes when its last instance does. The parsed scene stays in memory; three re-uploads it if the asset comes back (undo). */
  private release(key: string): void {
    if ([...this.entries.values()].some((e) => e.key === key)) return;
    const tpl = this.templates.get(key);
    if (tpl) dispose(tpl);
  }

  private drawGround(): void {
    const b = this.editor.bounds;
    const k = `${b.w}x${b.d}`;
    if (k === this.boundsKey) return;
    this.boundsKey = k;
    for (const c of [...this.ground.children]) { this.ground.remove(c); (c as Mesh).geometry?.dispose(); }
    const plane = new Mesh(new PlaneGeometry(b.w, b.d), new MeshBasicMaterial({ color: 0x1d1d28 }));
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = -0.01;
    const grid = new GridHelper(Math.max(b.w, b.d), Math.max(b.w, b.d), 0x3a3a4c, 0x2a2a38);
    this.ground.add(plane, grid);
  }

  private aim(x: number, y: number): void {
    const r = this.lease.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.lease.camera);
  }
  /** Id of the instance under a screen point, or null. */
  pick(x: number, y: number): string | null {
    this.aim(x, y);
    const hit = this.ray.intersectObjects(this.root.children, true)[0];
    let o: Object3D | null = hit?.object ?? null;
    while (o && o.userData.id === undefined) o = o.parent;
    return o?.userData.id ?? null;
  }
  /** The ground point (x, z) under a screen point. */
  groundAt(x: number, y: number, planeY = 0): [number, number] | null {
    this.aim(x, y);
    const { origin, direction } = this.ray.ray;
    return rayGround([origin.x, origin.y, origin.z], [direction.x, direction.y, direction.z], planeY);
  }
  /** Ground point under the middle of the canvas: where a library tap places things. */
  centre(): [number, number] {
    const r = this.lease.canvas.getBoundingClientRect();
    return this.groundAt(r.left + r.width / 2, r.top + r.height / 2) ?? [0, 0];
  }
  get box(): Box3 { return new Box3().setFromObject(this.root); }

  /** Free the GPU memory of everything (the studio is hidden or closed); the scene is rebuilt from the document on return. */
  suspend(): void {
    for (const tpl of this.templates.values()) dispose(tpl);
    this.placeholder.dispose();
  }
  destroy(): void {
    this.suspend();
    this.lease.scene.remove(this.root, this.ground, this.outline);
    for (const c of this.ground.children) (c as Mesh).geometry?.dispose();
    (this.outline.material as LineBasicMaterial).dispose();
  }
}
