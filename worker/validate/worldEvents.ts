import { toWire } from "../../src/studio/model";
import { SCENE, WORLD_EVENTS } from "../limits";
import { overBudget, SceneError, validateScene, type Scene, type SceneInstance } from "./scene";

/**
 * Stateful worlds (TRI-111, ADR-0010 #4, docs/stateful-worlds.md): the pure part. An event is one studio edit; the current world is the base scene with the events
 * applied in `seq` order. The Worker validates each op against the folded state before it appends it, and the client folds the same events with the same code.
 * Nothing here throws out of `applyEvents`: an op that no longer fits is skipped and reported.
 */

type Nullable<T> = T | null;
/** The fields of one instance an event may change. `null` removes an override (the asset's own value applies again). Sound strings are flat here, as in the studio's own model. */
export interface InstancePatch {
  pos?: [number, number, number]; rotY?: number; scale?: number; colours?: Record<string, string>;
  name?: Nullable<string>; behavior?: Nullable<string>; tap?: Nullable<string>; ambient?: Nullable<string>; near?: Nullable<string>;
}
export const PATCH_KEYS = ["pos", "rotY", "scale", "colours", "name", "behavior", "tap", "ambient", "near"] as const;
const NULLABLE = new Set<string>(["name", "behavior", "tap", "ambient", "near"]);

export type WorldOp =
  /** `inst` is an instance as a scene document writes it (sound strings nested under `sound`). */
  | { t: "add"; inst: unknown }
  | { t: "remove"; id: string }
  | { t: "set"; id: string; patch: InstancePatch }
  /** `null` takes the sky or music away. */
  | { t: "world"; sky?: Nullable<Scene["sky"]>; music?: Nullable<Scene["music"]> }
  /** Cancels the event with this seq. Appended by the revert endpoint only. */
  | { t: "revert"; seq: number };

export interface WorldEvent { seq: number; actor?: string; op: WorldOp }
export type SkipReason = "missing_node" | "duplicate_id" | "scene_invalid" | "scene_over_budget" | "unknown_op";
export interface Skipped { seq: number; reason: SkipReason }
export interface FoldResult { scene: Scene; applied: number[]; skipped: Skipped[]; reverted: number[] }

/** The op can no longer be applied to the scene it was offered: its node is gone, or its id is taken. The server answers 409; the fold skips it. */
export class OpSkip extends Error {
  constructor(readonly reason: "missing_node" | "duplicate_id", message: string) { super(message); }
}

const bad = (path: string, message: string) => new SceneError("scene_invalid", `${path}: ${message}`, { path });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: object, k: string): unknown => (Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);
const ID = /^[a-z0-9]{1,12}$/;

/** Shape check of an op from a client. Returns it cut down to the known fields (values are normalised when the op is applied). Throws SceneError (`scene_invalid`, with the path). */
export function checkOp(raw: unknown): WorldOp {
  if (!isObj(raw)) throw bad("op", "must be an object");
  const size = new TextEncoder().encode(JSON.stringify(raw)).length;
  if (size > WORLD_EVENTS.maxOpBytes) throw overBudget("scene_bytes", size, WORLD_EVENTS.maxOpBytes, "Send one small change at a time.");
  const t = own(raw, "t");
  const id = () => {
    const v = own(raw, "id");
    if (typeof v !== "string" || !ID.test(v)) throw bad("op.id", "must be 1 to 12 characters of a-z and 0-9");
    return v;
  };
  if (t === "add") {
    const inst = own(raw, "inst");
    if (!isObj(inst)) throw bad("op.inst", "must be an instance object");
    return { t, inst };
  }
  if (t === "remove") return { t, id: id() };
  if (t === "set") {
    const p = own(raw, "patch");
    if (!isObj(p)) throw bad("op.patch", "must be an object");
    const patch: Record<string, unknown> = {};
    for (const k of PATCH_KEYS) {
      const v = own(p, k);
      if (v === undefined) continue;
      if (v === null && !NULLABLE.has(k)) throw bad(`op.patch.${k}`, "cannot be null");
      patch[k] = v;
    }
    if (Object.keys(patch).length === 0) throw bad("op.patch", `must change at least one of ${PATCH_KEYS.join(", ")}`);
    return { t, id: id(), patch: patch as InstancePatch };
  }
  if (t === "world") {
    const out: { t: "world"; sky?: Nullable<Scene["sky"]>; music?: Nullable<Scene["music"]> } = { t };
    for (const k of ["sky", "music"] as const) {
      const v = own(raw, k);
      if (v === undefined) continue;
      if (v !== null && !isObj(v)) throw bad(`op.${k}`, "must be an object or null");
      (out as Record<string, unknown>)[k] = v;
    }
    if (out.sky === undefined && out.music === undefined) throw bad("op", "a world op sets sky or music");
    return out;
  }
  if (t === "revert") {
    const s = own(raw, "seq");
    if (typeof s !== "number" || !Number.isInteger(s) || s < 1) throw bad("op.seq", "must be a whole number from 1");
    return { t, seq: s };
  }
  throw bad("op.t", "must be one of add, remove, set, world, revert");
}

/** One instance through the scene validator on its own, so an op costs one instance of validation, not the whole scene. */
function instanceOf(wire: unknown, bounds: Scene["bounds"]): SceneInstance {
  return validateScene({ v: 1, title: "", ...(bounds ? { bounds } : {}), instances: [wire] }).instances[0]!;
}

/** An instance as a scene document writes it (sound strings nested). */
const wireOf = (i: SceneInstance): unknown => (toWire({ v: 1, title: "", instances: [i] }) as { instances: unknown[] }).instances[0];
const keptNodes = (s: Scene) => s.instances.reduce((n, i) => n + (i.behavior || i.tap || i.ambient || i.near ? 1 : 0), 0);
/** The scene budgets that grow with an op. Draw calls need the asset files and are checked when the owner compiles a scene version, not here (docs/stateful-worlds.md). */
function caps(s: Scene, id: string): void {
  if (s.instances.length > SCENE.maxInstances) throw overBudget("objects", s.instances.length, SCENE.maxInstances, "Remove objects first.", { instance: id });
  const assets = new Set(s.instances.map((i) => `${i.asset}@${i.version}`)).size;
  if (assets > SCENE.maxAssets) throw overBudget("assets", assets, SCENE.maxAssets, "Use fewer distinct assets.", { instance: id });
  const kept = keptNodes(s);
  if (kept > SCENE.maxKeptNodes) throw overBudget("kept_nodes", kept, SCENE.maxKeptNodes, "Give fewer objects their own behaviour or sound.", { instance: id });
}

/** Applies one op. Returns a new scene (the input is not touched). Throws OpSkip for a missing node or taken id, SceneError for an invalid op or one over a budget. */
export function applyOp(scene: Scene, op: WorldOp): Scene {
  if (op.t === "revert") return scene;
  if (op.t === "add") {
    const inst = instanceOf(op.inst, scene.bounds);
    if (scene.instances.some((i) => i.id === inst.id)) throw new OpSkip("duplicate_id", `"${inst.id}" is already in the world`);
    const next = { ...scene, instances: [...scene.instances, inst] };
    caps(next, inst.id);
    return next;
  }
  if (op.t === "remove") {
    if (!scene.instances.some((i) => i.id === op.id)) throw new OpSkip("missing_node", `"${op.id}" is not in the world`);
    return { ...scene, instances: scene.instances.filter((i) => i.id !== op.id) };
  }
  if (op.t === "set") {
    const at = scene.instances.findIndex((i) => i.id === op.id);
    if (at < 0) throw new OpSkip("missing_node", `"${op.id}" is not in the world`);
    const merged: Record<string, unknown> = { ...scene.instances[at]! };
    for (const [k, v] of Object.entries(op.patch)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    const inst = instanceOf(wireOf(merged as unknown as SceneInstance), scene.bounds);
    const next = { ...scene, instances: scene.instances.map((i, n) => (n === at ? inst : i)) };
    if (Object.keys(op.patch).some((k) => k !== "pos" && k !== "rotY" && k !== "scale" && k !== "colours")) caps(next, inst.id);
    return next;
  }
  if (op.t === "world") {
    const probe = validateScene({ v: 1, title: "", ...(op.sky ? { sky: op.sky } : {}), ...(op.music ? { music: op.music } : {}), instances: [] });
    const next = { ...scene };
    if (op.sky !== undefined) { if (op.sky === null) delete next.sky; else next.sky = probe.sky; }
    if (op.music !== undefined) { if (op.music === null) delete next.music; else next.music = probe.music; }
    return next;
  }
  throw bad("op.t", "unknown op");
}

/**
 * The world now: `base` with `events` applied in seq order (whatever order they arrive in). A revert cancels its target, which is then left out of the replay; a revert of a
 * revert, of a later or missing seq, is ignored (the API refuses to append one). An op that cannot apply (node gone, id taken, over a budget) is skipped and listed, never thrown.
 * Last writer wins per property because each op is applied to what earlier ones left.
 */
export function applyEvents(base: Scene, events: readonly WorldEvent[]): FoldResult {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const bySeq = new Map(sorted.map((e) => [e.seq, e]));
  const cancelled = new Set<number>();
  for (const e of sorted) {
    if (e.op.t !== "revert") continue;
    const target = bySeq.get(e.op.seq);
    if (target && target.seq < e.seq && target.op.t !== "revert") cancelled.add(target.seq);
  }
  let scene = base;
  const out: FoldResult = { scene, applied: [], skipped: [], reverted: [] };
  for (const e of sorted) {
    if (e.op.t === "revert") continue;
    if (cancelled.has(e.seq)) { out.reverted.push(e.seq); continue; }
    try {
      scene = applyOp(scene, e.op);
      out.applied.push(e.seq);
    } catch (err) {
      out.skipped.push({ seq: e.seq, reason: err instanceof OpSkip ? err.reason : err instanceof SceneError && (err.code === "scene_invalid" || err.code === "scene_over_budget") ? err.code : "unknown_op" });
    }
  }
  out.scene = scene;
  return out;
}

const stable = (v: unknown): string => (Array.isArray(v) ? `[${v.map(stable).join(",")}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v) ?? "null");
/** A short hash of a scene's content (keys sorted), so a client can tell that its fold equals the server's. Not a security hash. */
export function sceneHash(scene: Scene): string {
  const s = stable(scene);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/** The ops that turn `from` into `to` (what the studio sends while contributing): removes, then adds, then per-instance changes, then sky and music. Title and bounds are not events. */
export function diffScenes(from: Scene, to: Scene): WorldOp[] {
  const ops: WorldOp[] = [];
  const old = new Map(from.instances.map((i) => [i.id, i]));
  const now = new Map(to.instances.map((i) => [i.id, i]));
  for (const id of old.keys()) if (!now.has(id)) ops.push({ t: "remove", id });
  for (const i of to.instances) if (!old.has(i.id)) ops.push({ t: "add", inst: wireOf(i) });
  for (const i of to.instances) {
    const was = old.get(i.id);
    if (!was) continue;
    const patch: Record<string, unknown> = {};
    for (const k of PATCH_KEYS) {
      const a = (was as unknown as Record<string, unknown>)[k], b = (i as unknown as Record<string, unknown>)[k];
      if (stable(a) === stable(b)) continue;
      patch[k] = b === undefined ? null : b;
    }
    if (Object.keys(patch).length) ops.push({ t: "set", id: i.id, patch: patch as InstancePatch });
  }
  const world: { t: "world"; sky?: Nullable<Scene["sky"]>; music?: Nullable<Scene["music"]> } = { t: "world" };
  if (stable(from.sky) !== stable(to.sky)) world.sky = to.sky ?? null;
  if (stable(from.music) !== stable(to.music)) world.music = to.music ?? null;
  if (world.sky !== undefined || world.music !== undefined) ops.push(world);
  return ops;
}
