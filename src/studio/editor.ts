// The editor core: the scene document, the selection, and every change as an undoable command. No DOM, no three.js.
import { assetKey, CAPS, emptyScene, SCALE, type AssetInfo, type Scene, type SceneInstance } from "./model";
import { clampPos, DEFAULT_SNAP, snapPos, snapRot, snapScale, type Bounds, type SnapSettings } from "./snap";
import { instanceBox, lookupIn, restHeight } from "./place";
import { accepts, MAX_COLOUR_SLOTS, normaliseHex, validSlot, type PropKey } from "./props";
import { cleanMusic, cleanSky, type Music, type Sky } from "./world";

export type Transform = Partial<Pick<SceneInstance, "pos" | "rotY" | "scale">>;
type Patch = Partial<Pick<SceneInstance, "pos" | "rotY" | "scale" | "name" | "colours" | PropKey>>;
type WorldPatch = { sky?: Scene["sky"]; music?: Scene["music"] };

/** One undo step. `before`/`after` hold only the fields that changed, so a command is small and replays in either direction. */
type Command =
  | { kind: "add"; inst: SceneInstance; index: number; label: string }
  | { kind: "remove"; inst: SceneInstance; index: number; label: string }
  | { kind: "set"; id: string; before: Patch; after: Patch; label: string; key?: string; t: number }
  | { kind: "world"; before: WorldPatch; after: WorldPatch; label: string; key?: string; t: number };

export type Refusal = { ok: false; reason: "instances" | "assets" | "missing"; message: string };
export type Added = { ok: true; id: string } | Refusal;

export class Editor {
  scene: Scene;
  selected: string | null = null;
  snap: SnapSettings = { ...DEFAULT_SNAP };
  /** Everything the editor has seen of the library, by `id@version`: footprints for snapping and stacking. */
  readonly assets = new Map<string, AssetInfo>();
  private undos: Command[] = [];
  private redos: Command[] = [];
  private listeners = new Set<() => void>();
  private gesture: string | null = null;
  private gestureN = 0;
  /** Replaced by tests; the numeric form (TRI-66) coalesces typing into one step within this window. */
  constructor(scene: Scene = emptyScene(), private now: () => number = Date.now, private coalesceMs = 800) {
    this.scene = scene;
  }

  // --- reading
  get bounds(): Bounds { return this.scene.bounds ?? { w: 40, d: 40, h: 20 }; }
  get count(): number { return this.scene.instances.length; }
  get canUndo(): boolean { return this.undos.length > 0; }
  get canRedo(): boolean { return this.redos.length > 0; }
  get undoLabel(): string | undefined { return this.undos.at(-1)?.label; }
  get redoLabel(): string | undefined { return this.redos.at(-1)?.label; }
  instance(id: string | null): SceneInstance | undefined { return id ? this.scene.instances.find((i) => i.id === id) : undefined; }
  distinctAssets(): number { return new Set(this.scene.instances.map(assetKey)).size; }
  on(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit() { for (const f of this.listeners) f(); }

  // --- selection (not undoable)
  select(id: string | null): void {
    const next = id && this.instance(id) ? id : null;
    if (next === this.selected) return;
    this.selected = next;
    this.emit();
  }
  setSnap(patch: Partial<SnapSettings>): void { this.snap = { ...this.snap, ...patch }; this.emit(); }
  setTitle(title: string): void { this.scene = { ...this.scene, title: title.slice(0, 120) }; this.emit(); }

  /** Replace the whole document (open a draft, apply a template, import). Clears the history: undoing past a load would be confusing. */
  load(scene: Scene): void {
    this.scene = scene;
    this.undos = [];
    this.redos = [];
    this.gesture = null;
    this.selected = null;
    this.emit();
  }
  learn(a: AssetInfo): void { this.assets.set(assetKey(a), a); }

  // --- commands
  private newId(): string {
    const used = new Set(this.scene.instances.map((i) => i.id));
    for (let n = this.scene.instances.length + 1; ; n++) {
      const id = `i${n.toString(36)}`;
      if (!used.has(id)) return id;
    }
  }
  private push(c: Command) { this.undos.push(c); this.redos = []; if (this.undos.length > 200) this.undos.shift(); }

  /** The refusal for a new instance of `a`, or null. Said in words: nothing is dropped silently. */
  private refuse(a: AssetInfo): Refusal | null {
    if (this.count >= CAPS.instances) return { ok: false, reason: "instances", message: `A world holds at most ${CAPS.instances} objects. Remove some, or use a larger asset in place of a group.` };
    if (this.distinctAssets() >= CAPS.assets && !this.scene.instances.some((i) => assetKey(i) === assetKey(a))) return { ok: false, reason: "assets", message: `A world uses at most ${CAPS.assets} different assets. Reuse one you already placed.` };
    return null;
  }

  /** Where `info` would stand if dropped at (x, z): snapped, inside the bounds, on the ground or on top of what is under it. */
  dropPoint(info: AssetInfo, x: number, z: number, rotY = 0, scale = 1, ignore?: string): [number, number, number] {
    const [px, , pz] = clampPos([snapPos(x, this.snap), 0, snapPos(z, this.snap)], this.bounds);
    const probe = instanceBox([px, 0, pz], rotY, scale, info.footprint);
    const y = restHeight(this.scene, lookupIn(this.assets), probe, ignore);
    return clampPos([px, y, pz], this.bounds);
  }

  addInstance(info: AssetInfo, at: { x: number; z: number } = { x: 0, z: 0 }): Added {
    this.learn(info);
    const no = this.refuse(info);
    if (no) return no;
    const inst: SceneInstance = { id: this.newId(), asset: info.id, version: info.version, pos: this.dropPoint(info, at.x, at.z), rotY: 0, scale: 1, colours: {} };
    return this.insert(inst, this.count, `Add ${info.title}`);
  }
  private insert(inst: SceneInstance, index: number, label: string): Added {
    this.scene = { ...this.scene, instances: [...this.scene.instances.slice(0, index), inst, ...this.scene.instances.slice(index)] };
    this.push({ kind: "add", inst, index, label });
    this.selected = inst.id;
    this.emit();
    return { ok: true, id: inst.id };
  }

  remove(id: string | null = this.selected): boolean {
    const index = this.scene.instances.findIndex((i) => i.id === id);
    if (index < 0) return false;
    const inst = this.scene.instances[index]!;
    this.scene = { ...this.scene, instances: this.scene.instances.filter((i) => i.id !== id) };
    this.push({ kind: "remove", inst, index, label: `Delete ${this.titleOf(inst)}` });
    if (this.selected === id) this.selected = null;
    this.emit();
    return true;
  }

  /** A copy beside the original (half its width to the right, same height), selected. Refused at the caps like any add. */
  duplicate(id: string | null = this.selected): Added {
    const src = this.instance(id);
    if (!src) return { ok: false, reason: "missing", message: "Select something to duplicate." };
    const info = this.assets.get(assetKey(src));
    const no = info && this.refuse(info);
    if (no) return no;
    if (!info && this.count >= CAPS.instances) return this.refuse({ id: src.asset, version: src.version, title: "", footprint: { w: 1, d: 1, h: 1 } })!;
    const step = Math.max(this.snap.on ? this.snap.pos : 0.25, 0.25);
    const dx = info ? Math.max(step, snapPos((info.footprint.w * src.scale) / 2 + step, { ...this.snap, on: true })) : 0.5;
    const pos = clampPos([src.pos[0] + dx, src.pos[1], src.pos[2]], this.bounds);
    const copy: SceneInstance = { ...src, id: this.newId(), pos, colours: { ...src.colours } };
    return this.insert(copy, this.scene.instances.indexOf(src) + 1, `Duplicate ${this.titleOf(src)}`);
  }

  /** Start a drag or pinch: every `setTransform` until `endGesture` is one undo step. */
  beginGesture(): void { this.gesture = `g${++this.gestureN}`; }
  endGesture(): void { this.gesture = null; }

  /**
   * Set position, rotation and/or scale of an instance (absolute values). Values are snapped (when snap is on) and clamped to the bounds and scale range.
   * `raw: true` skips snapping, for typed numbers (TRI-66). Within a gesture, or with the same `coalesce` key inside the time window, steps merge into one.
   * Returns false when nothing changed.
   */
  setTransform(id: string | null, t: Transform, o: { raw?: boolean; coalesce?: string } = {}): boolean {
    const cur = this.instance(id);
    if (!cur) return false;
    const snap = o.raw ? { ...this.snap, on: false } : this.snap;
    const after: Patch = {};
    if (t.pos) {
      const p = clampPos([snapPos(t.pos[0], snap), snapPos(t.pos[1], snap), snapPos(t.pos[2], snap)], this.bounds);
      if (p.some((v, k) => v !== cur.pos[k])) after.pos = p;
    }
    if (t.rotY !== undefined) { const r = snapRot(t.rotY, snap); if (r !== cur.rotY) after.rotY = r; }
    if (t.scale !== undefined) { const s = snapScale(t.scale, snap, SCALE); if (s !== cur.scale) after.scale = s; }
    if (!Object.keys(after).length) return false;
    return this.patch(cur.id, after, "pos" in after ? "Move" : "rotY" in after ? "Rotate" : "Scale", o.coalesce);
  }
  /** Relative change (nudge buttons, arrow keys, a twist's delta). Position and rotation add to the current value; scale multiplies. */
  nudge(id: string | null, d: { dx?: number; dy?: number; dz?: number; dRot?: number; scaleBy?: number }, o: { raw?: boolean; coalesce?: string } = {}): boolean {
    const cur = this.instance(id);
    if (!cur) return false;
    return this.setTransform(cur.id, {
      ...(d.dx || d.dy || d.dz ? { pos: [cur.pos[0] + (d.dx ?? 0), cur.pos[1] + (d.dy ?? 0), cur.pos[2] + (d.dz ?? 0)] as [number, number, number] } : {}),
      ...(d.dRot ? { rotY: cur.rotY + d.dRot } : {}),
      ...(d.scaleBy ? { scale: cur.scale * d.scaleBy } : {}),
    }, o);
  }
  /** Move on the ground plane to (x, z): re-stacks onto whatever is beneath at the new place. */
  moveTo(id: string | null, x: number, z: number): boolean {
    const cur = this.instance(id);
    const info = cur && this.assets.get(assetKey(cur));
    if (!cur) return false;
    const pos = info ? this.dropPoint(info, x, z, cur.rotY, cur.scale, cur.id) : clampPos([snapPos(x, this.snap), cur.pos[1], snapPos(z, this.snap)], this.bounds);
    return this.setTransform(cur.id, { pos }, { raw: true, coalesce: this.gesture ?? undefined });
  }

  /** `name` is the node name in the compiled glb: a-z, 0-9, hyphen, 1 to 32 characters. An empty string clears it. */
  rename(id: string | null, name: string): { ok: true } | { ok: false; message: string } {
    const cur = this.instance(id);
    if (!cur) return { ok: false, message: "Select something to rename." };
    const n = name.trim().toLowerCase();
    if (n && !/^[a-z0-9-]{1,32}$/.test(n)) return { ok: false, message: "Names use a-z, 0-9 and hyphens, up to 32 characters." };
    if ((n || undefined) === cur.name) return { ok: true };
    this.patch(cur.id, { name: n || undefined }, "Rename");
    return { ok: true };
  }

  /**
   * Set or remove one declared override of an instance (TRI-67): `behavior`, `tap`, `ambient` or `near`, as a string in the viewer's grammar. `undefined` removes it, so the asset's own
   * value applies again. A string the validator would refuse is refused here (false). Typing the same key within the window merges into one undo step.
   */
  setProp(id: string | null, key: PropKey, value: string | undefined, o: { coalesce?: string } = {}): boolean {
    const cur = this.instance(id);
    if (!cur) return false;
    const v = value === undefined ? undefined : value.trim();
    if (v !== undefined && (v === "" || !accepts(key, v))) return v === "" ? this.setProp(id, key, undefined, o) : false;
    if (cur[key] === v) return false;
    return this.patch(cur.id, { [key]: v }, `Change ${key === "behavior" ? "movement" : key === "tap" ? "tap action" : key === "near" ? "nearby sound" : "ambient sound"}`, o.coalesce ?? (v === undefined ? undefined : `prop-${key}`)); // a reset is always its own step
  }
  /** Recolour one material of an instance (`#rrggbb`, also `#abc`); null puts the asset's colour back. False for a bad colour or name, or past the slot limit. */
  setColour(id: string | null, slot: string, hex: string | null): boolean {
    const cur = this.instance(id);
    if (!cur || !validSlot(slot)) return false;
    const colours = { ...cur.colours };
    if (hex === null) delete colours[slot];
    else {
      const h = normaliseHex(hex);
      if (!h) return false;
      if (!(slot in colours) && Object.keys(colours).length >= MAX_COLOUR_SLOTS) return false;
      colours[slot] = h;
    }
    if (JSON.stringify(colours) === JSON.stringify(cur.colours)) return false;
    return this.patch(cur.id, { colours: Object.fromEntries(Object.entries(colours).sort(([a], [b]) => (a < b ? -1 : 1))) }, "Change colour", `colour-${slot}`);
  }
  /** The world's sky (colours and fog); undefined removes it. False for colours that are not `#rrggbb`. */
  setSky(sky: Sky | undefined, o: { coalesce?: string } = {}): boolean {
    const v = sky && cleanSky(sky);
    if (sky && !v) return false;
    return this.patchWorld({ sky: v ?? undefined }, "Change sky", o.coalesce);
  }
  /** The world's music (mood, volume 0..1, seed); undefined removes it. False for an unknown mood. */
  setMusic(music: Music | undefined, o: { coalesce?: string } = {}): boolean {
    const v = music && cleanMusic(music);
    if (music && !v) return false;
    return this.patchWorld({ music: v ?? undefined }, "Change music", o.coalesce);
  }
  private patchWorld(after: WorldPatch, label: string, coalesce?: string): boolean {
    const before: WorldPatch = {};
    for (const k of Object.keys(after) as (keyof WorldPatch)[]) {
      if (JSON.stringify(this.scene[k]) === JSON.stringify(after[k])) return false;
      (before as Record<string, unknown>)[k] = this.scene[k];
    }
    const top = this.undos.at(-1), t = this.now();
    if (coalesce && top?.kind === "world" && top.key === coalesce && t - top.t <= this.coalesceMs) { top.after = { ...top.after, ...after }; top.t = t; this.redos = []; }
    else this.push({ kind: "world", before, after, label, key: coalesce, t });
    this.applyWorld(after);
    this.emit();
    return true;
  }
  private applyWorld(p: WorldPatch) {
    const next = { ...this.scene, ...p } as Scene;
    for (const k of Object.keys(p) as (keyof WorldPatch)[]) if (p[k] === undefined) delete next[k];
    this.scene = next;
  }

  private patch(id: string, after: Patch, label: string, coalesce?: string): boolean {
    const cur = this.instance(id)!;
    const before: Patch = {};
    for (const k of Object.keys(after) as (keyof Patch)[]) (before as Record<string, unknown>)[k] = cur[k];
    const key = this.gesture ?? coalesce;
    const top = this.undos.at(-1);
    const t = this.now();
    if (key && top?.kind === "set" && top.id === id && top.key === key && t - top.t <= (this.gesture ? Infinity : this.coalesceMs)) {
      top.after = { ...top.after, ...after }; // the first `before` stays: one undo goes back to where the gesture began
      top.t = t;
      for (const k of Object.keys(after)) if (!(k in top.before)) (top.before as Record<string, unknown>)[k] = (before as Record<string, unknown>)[k];
      this.redos = [];
    } else this.push({ kind: "set", id, before, after, label, key, t });
    this.apply(id, after);
    this.emit();
    return true;
  }
  private apply(id: string, p: Patch) {
    this.scene = { ...this.scene, instances: this.scene.instances.map((i) => (i.id === id ? this.merge(i, p) : i)) };
  }
  private merge(i: SceneInstance, p: Patch): SceneInstance {
    const out: SceneInstance = { ...i, ...p };
    for (const k of Object.keys(p) as (keyof Patch)[]) if (p[k] === undefined) delete out[k]; // undefined means "no override"
    return out;
  }

  // --- history
  undo(): boolean {
    const c = this.undos.pop();
    if (!c) return false;
    this.endGesture();
    this.run(c, "undo");
    this.redos.push(c);
    this.emit();
    return true;
  }
  redo(): boolean {
    const c = this.redos.pop();
    if (!c) return false;
    this.run(c, "redo");
    this.undos.push(c);
    this.emit();
    return true;
  }
  private run(c: Command, dir: "undo" | "redo") {
    if (c.kind === "set") { this.apply(c.id, dir === "undo" ? c.before : c.after); return; }
    if (c.kind === "world") { this.applyWorld(dir === "undo" ? c.before : c.after); return; }
    const adding = (c.kind === "add") === (dir === "redo");
    if (adding) this.scene = { ...this.scene, instances: [...this.scene.instances.slice(0, c.index), c.inst, ...this.scene.instances.slice(c.index)] };
    else {
      this.scene = { ...this.scene, instances: this.scene.instances.filter((i) => i.id !== c.inst.id) };
      if (this.selected === c.inst.id) this.selected = null;
    }
    if (adding) this.selected = c.inst.id;
  }
  private titleOf(i: SceneInstance): string { return this.assets.get(assetKey(i))?.title ?? i.asset; }
}
