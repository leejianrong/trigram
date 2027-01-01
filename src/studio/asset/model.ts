// The asset editor's document model (TRI-103): pure, no DOM, no three.js. It edits an AssetDoc (worker/validate/assetDoc.ts) with undoable commands and says, in numbers,
// how close the document is to the limits. Every value the UI can produce is clamped here to the validator's limits, so an edit never makes a document invalid by itself;
// only things the person has to decide (an empty name, no parts, the triangle budget) reach validateAssetDoc as errors.
import { ASSET_DOC, DELIVERED, SCENE } from "../../../worker/limits";
import { parseBehaviors } from "../../feed/behaviors";
import { countTriangles, splitParts, validateAssetDoc, type AssetDoc, type AssetDocIssue, type AssetGroup, type AssetPart } from "../../../worker/validate/assetDoc";
import { DEFAULT_SEGMENTS, PRIMS, SIZE_LENGTH, primitiveGeometry, primitiveTriangles, rotation, type Prim } from "../../../worker/validate/assetGeometry";
import { createHistory, type History } from "./history";

export { PRIMS, type Prim, type AssetDoc, type AssetPart, type AssetGroup };
export const SWATCHES: readonly [string, string][] = [
  ["#e8e8ee", "White"], ["#8a8fa3", "Grey"], ["#2b2d3a", "Charcoal"], ["#d94b4b", "Red"],
  ["#f0a63c", "Orange"], ["#e9d44f", "Yellow"], ["#4caf6a", "Green"], ["#4f7cf0", "Blue"],
];
export const DEFAULT_COLOUR = SWATCHES[3]![0];
export const PRIM_LABEL: Record<Prim, string> = { box: "Box", cylinder: "Cylinder", sphere: "Sphere", cone: "Cone", prism: "Prism" };
/** What each size number means, per primitive (validator: box [w, h, d]; cylinder, cone, prism [radius, height or length]; sphere [radius]). */
export const SIZE_NAMES: Record<Prim, string[]> = { box: ["Width", "Height", "Depth"], cylinder: ["Radius", "Height"], sphere: ["Radius"], cone: ["Radius", "Height"], prism: ["Radius", "Length"] };
const DEFAULT_SIZE: Record<Prim, number[]> = { box: [1, 1, 1], cylinder: [0.5, 1], sphere: [0.5], cone: [0.5, 1], prism: [0.5, 1] };
export const AXES = ["X", "Y", "Z"] as const;
export const WARN_AT = 0.8;

const round = (n: number) => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const HEX = /^#[0-9a-fA-F]{6}$/;
/** `#rrggbb` (any case) or `rrggbb`, lowercased; null for anything else. Three-digit shorthand is not accepted: the document grammar has one form. */
export function normaliseHex(raw: string): string | null {
  const t = raw.trim();
  const h = t.startsWith("#") ? t : `#${t}`;
  return HEX.test(h) ? h.toLowerCase() : null;
}

export interface Meter { triangles: number; maxTriangles: number; parts: number; maxParts: number; drawCalls: number; maxDrawCalls: number; state: "ok" | "warn" | "over" }
/** Meshes the compiler makes (optimizer/compileAsset.ts): one per group with a behaviour, plus one merged mesh when any part is left over. Same split (splitParts), so the numbers agree. */
export const drawCalls = (doc: Pick<AssetDoc, "parts"> & { groups?: AssetDoc["groups"] }): number => { const s = splitParts({ ...doc, groups: doc.groups ?? [] } as AssetDoc); return s.moving.length + (s.rest.length ? 1 : 0); };
/** Budget numbers straight from countTriangles (the validator's own count), with a warning from 80% of either limit. */
export function meter(doc: Pick<AssetDoc, "parts"> & { groups?: AssetDoc["groups"] }, maxTriangles: number = DELIVERED.asset.maxTriangles): Meter {
  const triangles = countTriangles(doc), parts = doc.parts.length, maxParts = ASSET_DOC.maxParts;
  const state = triangles > maxTriangles || parts > maxParts ? "over" : triangles >= maxTriangles * WARN_AT || parts >= maxParts * WARN_AT ? "warn" : "ok";
  return { triangles, maxTriangles, parts, maxParts, drawCalls: drawCalls(doc), maxDrawCalls: SCENE.maxDrawCalls, state };
}
/** Triangles one part adds, for the row and the segments hint. */
export const partTriangles = (p: Pick<AssetPart, "prim" | "segments">): number => primitiveTriangles(p.prim, p.segments ?? DEFAULT_SEGMENTS[p.prim]);

export const emptyDoc = (name = "Untitled asset"): AssetDoc => ({ v: 1, name, parts: [], groups: [] });

export function newPartId(doc: Pick<AssetDoc, "parts">): string {
  const used = new Set(doc.parts.map((p) => p.id));
  for (let n = doc.parts.length + 1; ; n++) if (!used.has(`p${n}`)) return `p${n}`;
}
/** A new part at rest on the ground at the origin, in the colour last chosen or red. */
export function defaultPart(doc: Pick<AssetDoc, "parts">, prim: Prim, colour = DEFAULT_COLOUR): AssetPart {
  const size = [...DEFAULT_SIZE[prim]];
  const h = prim === "box" ? size[1]! : prim === "sphere" ? size[0]! * 2 : size[1]!;
  return { id: newPartId(doc), prim, size, pos: [0, round(h / 2), 0], rot: [0, 0, 0], colour };
}

/** Everything a field can be set to: the validator's range, a step for the spinner, and a line for the hint. */
export interface FieldRange { min: number; max: number; step: number; unit: string; integer?: boolean }
export const sizeRange = (): FieldRange => ({ min: ASSET_DOC.size[0], max: ASSET_DOC.size[1], step: 0.05, unit: "m" });
export const posRange = (): FieldRange => ({ min: -ASSET_DOC.pos, max: ASSET_DOC.pos, step: 0.05, unit: "m" });
export const rotRange = (): FieldRange => ({ min: -ASSET_DOC.rot, max: ASSET_DOC.rot, step: 1, unit: "degrees" });
export const segRange = (): FieldRange => ({ min: ASSET_DOC.segments[0], max: ASSET_DOC.segments[1], step: 1, unit: "sides", integer: true });
export const hintOf = (r: FieldRange): string => `${r.min} to ${r.max} ${r.unit}`;

export type Parsed = { value: number; message?: string } | { value: null; message: string };
/** Typed text to a number inside the range. Garbage gives no value; out of range is clamped with a message; a whole-number field rounds. */
export function parseNumber(raw: string, r: FieldRange, label: string): Parsed {
  const text = raw.trim();
  const n = text === "" ? NaN : Number(text);
  if (!Number.isFinite(n)) return { value: null, message: `${label}: enter a number (${hintOf(r)}).` };
  const w = r.integer ? Math.round(n) : n;
  const v = round(clamp(w, r.min, r.max));
  return v === w ? { value: v } : { value: v, message: `${label} must be ${hintOf(r)}; set to ${v}.` };
}

export type Vec3 = [number, number, number];
export type Edit = { ok: true; doc: AssetDoc; id?: string; group?: string; message?: string } | { ok: false; message: string };
const put = (doc: AssetDoc, id: string, f: (p: AssetPart) => AssetPart): AssetDoc => ({ ...doc, parts: doc.parts.map((p) => (p.id === id ? f(p) : p)) });
const has = (doc: AssetDoc, id: string) => doc.parts.some((p) => p.id === id);
const missing = (): Edit => ({ ok: false, message: "Select a part first." });
const tooMany = (): Edit => ({ ok: false, message: `An asset has at most ${ASSET_DOC.maxParts} parts. Delete one first.` });

export const addPart = (doc: AssetDoc, prim: Prim, colour?: string): Edit => {
  if (doc.parts.length >= ASSET_DOC.maxParts) return tooMany();
  const p = defaultPart(doc, prim, colour);
  return { ok: true, doc: { ...doc, parts: [...doc.parts, p] }, id: p.id };
};
export const removePart = (doc: AssetDoc, id: string): Edit => {
  if (!has(doc, id)) return missing();
  const parts = doc.parts.filter((p) => p.id !== id);
  const groups = doc.groups.filter((g) => parts.some((p) => p.group === g.id));
  return { ok: true, doc: { ...doc, parts, groups }, ...emptied(doc, groups) };
};
/** A copy half a metre to the right (clamped), inserted after the original. */
export const duplicatePart = (doc: AssetDoc, id: string): Edit => {
  const src = doc.parts.find((p) => p.id === id);
  if (!src) return missing();
  if (doc.parts.length >= ASSET_DOC.maxParts) return tooMany();
  const copy: AssetPart = { ...src, id: newPartId(doc), size: [...src.size], rot: [...src.rot], pos: [clamp(round(src.pos[0] + 0.5), -ASSET_DOC.pos, ASSET_DOC.pos), src.pos[1], src.pos[2]] };
  const at = doc.parts.indexOf(src) + 1;
  return { ok: true, doc: { ...doc, parts: [...doc.parts.slice(0, at), copy, ...doc.parts.slice(at)] }, id: copy.id };
};
/** A mirror image across the YZ plane: x flips, and so do the rotations about Y and Z (a turn about X looks the same in a mirror). The copy keeps the original. */
export const mirrorX = (doc: AssetDoc, id: string): Edit => {
  const src = doc.parts.find((p) => p.id === id);
  if (!src) return missing();
  if (doc.parts.length >= ASSET_DOC.maxParts) return tooMany();
  const copy: AssetPart = { ...src, id: newPartId(doc), size: [...src.size], pos: [round(-src.pos[0]), src.pos[1], src.pos[2]], rot: [src.rot[0], round(-src.rot[1]), round(-src.rot[2])] };
  const at = doc.parts.indexOf(src) + 1;
  return { ok: true, doc: { ...doc, parts: [...doc.parts.slice(0, at), copy, ...doc.parts.slice(at)] }, id: copy.id };
};
export const renameAsset = (doc: AssetDoc, name: string): AssetDoc => ({ ...doc, name: name.slice(0, ASSET_DOC.maxName) });

/** Change one number of a part. The value is clamped to the validator's range; `message` says when that happened. */
export type NumField = { kind: "size"; i: number } | { kind: "pos"; i: number } | { kind: "rot"; i: number } | { kind: "segments" };
export const rangeOf = (f: NumField): FieldRange => (f.kind === "size" ? sizeRange() : f.kind === "pos" ? posRange() : f.kind === "rot" ? rotRange() : segRange());
export function setNumber(doc: AssetDoc, id: string, f: NumField, value: number): Edit {
  const p = doc.parts.find((x) => x.id === id);
  if (!p) return missing();
  const r = rangeOf(f), v = round(clamp(r.integer ? Math.round(value) : value, r.min, r.max));
  if (!Number.isFinite(value)) return { ok: false, message: "Enter a number." };
  if (f.kind === "size" && f.i >= SIZE_LENGTH[p.prim]) return { ok: false, message: `A ${p.prim} has ${SIZE_LENGTH[p.prim]} size number${SIZE_LENGTH[p.prim] === 1 ? "" : "s"}.` };
  if (f.kind === "segments" && p.prim === "box") return { ok: false, message: "A box has no segments." };
  const next = put(doc, id, (q) => {
    if (f.kind === "size") return { ...q, size: q.size.map((s, k) => (k === f.i ? v : s)) };
    if (f.kind === "segments") return { ...q, segments: v };
    const a = [...(f.kind === "pos" ? q.pos : q.rot)] as Vec3;
    a[f.i] = v;
    return f.kind === "pos" ? { ...q, pos: a } : { ...q, rot: a };
  });
  return { ok: true, doc: next, ...(v !== value ? { message: `Set to ${v} (${hintOf(r)}).` } : {}) };
}
export function setColour(doc: AssetDoc, id: string, hex: string): Edit {
  if (!has(doc, id)) return missing();
  const c = normaliseHex(hex);
  if (!c) return { ok: false, message: "Colour must look like #aa8844." };
  return { ok: true, doc: put(doc, id, (p) => ({ ...p, colour: c })) };
}
/** What to say when groups vanished because their last part left: a group with no parts is not a thing the validator accepts, so the editor never keeps one. */
const emptied = (before: AssetDoc, after: AssetGroup[]): { message?: string } => {
  const gone = before.groups.filter((g) => !after.some((x) => x.id === g.id)).map((g) => g.id);
  return gone.length ? { message: `Group ${gone.join(", ")} had no parts left, so it was removed.` } : {};
};
export const GROUP_ID = /^[a-z0-9-]{1,32}$/;
/** Free text to a group id: lowercase, spaces and underscores to hyphens, anything else dropped, 32 characters at most. Empty when nothing is left. */
export const slugGroup = (raw: string): string => raw.trim().toLowerCase().replace(/[\s_]+/g, "-").replace(/[^a-z0-9-]/g, "").replace(/^-+|-+$/g, "").slice(0, 32);
const newGroupId = (doc: Pick<AssetDoc, "groups">): string => { for (let n = doc.groups.length + 1; ; n++) if (!doc.groups.some((g) => g.id === `group-${n}`)) return `group-${n}`; };
const noGroup = (): Edit => ({ ok: false, message: "Select a group first." });
const tooManyGroups = (): Edit => ({ ok: false, message: `An asset has at most ${ASSET_DOC.maxGroups} groups.` });
const putGroup = (doc: AssetDoc, id: string, f: (g: AssetGroup) => AssetGroup): AssetDoc => ({ ...doc, groups: doc.groups.map((g) => (g.id === id ? f(g) : g)) });
const hasGroup = (doc: AssetDoc, id: string) => doc.groups.some((g) => g.id === id);
const withGroup = (p: AssetPart, g: string | null): AssetPart => { const rest: AssetPart = { ...p }; delete rest.group; return g === null ? rest : { ...rest, group: g }; };

/** Put a part in an existing group, or take it out with null. The group it leaves is removed when that was its last part (and the message says so). Naming a group that does not exist creates it at the origin. */
export function setGroup(doc: AssetDoc, id: string, group: string | null): Edit {
  if (!has(doc, id)) return missing();
  const g = group?.trim().toLowerCase() || null;
  if (g !== null && !GROUP_ID.test(g)) return { ok: false, message: "Group names use a-z, 0-9 and hyphens, up to 32 characters." };
  if (g !== null && !hasGroup(doc, g) && doc.groups.length >= ASSET_DOC.maxGroups) return tooManyGroups();
  const parts = doc.parts.map((p) => (p.id === id ? withGroup(p, g) : p));
  const groups: AssetGroup[] = g !== null && !hasGroup(doc, g) ? [...doc.groups, { id: g, pivot: [0, 0, 0] }] : doc.groups;
  const kept = groups.filter((x) => parts.some((p) => p.group === x.id));
  return { ok: true, doc: { ...doc, parts, groups: kept }, ...(g !== null ? { group: g } : {}), ...emptied({ ...doc, groups }, kept) };
}
/** A new group holding `partId` (a group always starts with a part), named from `name` or group-N. It becomes the selected group. */
export function createGroup(doc: AssetDoc, partId: string, name = ""): Edit {
  if (!has(doc, partId)) return { ok: false, message: "Select a part first: a group needs at least one part." };
  const id = slugGroup(name) || newGroupId(doc);
  if (hasGroup(doc, id)) return { ok: false, message: `There is already a group called ${id}.` };
  return setGroup(doc, partId, id);
}
export function renameGroup(doc: AssetDoc, id: string, name: string): Edit {
  if (!hasGroup(doc, id)) return noGroup();
  const to = slugGroup(name);
  if (!to) return { ok: false, message: "Group names use a-z, 0-9 and hyphens, up to 32 characters." };
  if (to === id) return { ok: true, doc };
  if (hasGroup(doc, to)) return { ok: false, message: `There is already a group called ${to}.` };
  return { ok: true, doc: { ...doc, groups: doc.groups.map((g) => (g.id === id ? { ...g, id: to } : g)), parts: doc.parts.map((p) => (p.group === id ? { ...p, group: to } : p)) }, group: to };
}
/** Remove a group; its parts stay, ungrouped. */
export function deleteGroup(doc: AssetDoc, id: string): Edit {
  if (!hasGroup(doc, id)) return noGroup();
  return { ok: true, doc: { ...doc, groups: doc.groups.filter((g) => g.id !== id), parts: doc.parts.map((p) => (p.group === id ? withGroup(p, null) : p)) } };
}
/** One axis of a group's pivot, clamped to +-ASSET_DOC.pos metres. */
export function setPivot(doc: AssetDoc, id: string, i: number, value: number): Edit {
  const g = doc.groups.find((x) => x.id === id);
  if (!g) return noGroup();
  if (!Number.isFinite(value) || ![0, 1, 2].includes(i)) return { ok: false, message: "Enter a number." };
  const r = posRange(), v = round(clamp(value, r.min, r.max));
  const pivot = g.pivot.map((c, k) => (k === i ? v : c)) as Vec3;
  return { ok: true, doc: putGroup(doc, id, (x) => ({ ...x, pivot })), ...(v !== value ? { message: `Set to ${v} (${hintOf(r)}).` } : {}) };
}
export interface Bounds { min: Vec3; max: Vec3 }
/** The box around a part in the asset's frame: its own geometry turned by `rot` (the compiler's rotation) and moved by `pos`. */
export function partBounds(p: AssetPart): Bounds {
  const g = primitiveGeometry(p.prim, p.size, p.segments ?? DEFAULT_SEGMENTS[p.prim]), m = rotation(p.rot);
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.positions.length; i += 3) {
    const x = g.positions[i]!, y = g.positions[i + 1]!, z = g.positions[i + 2]!;
    for (let k = 0; k < 3; k++) { const v = m[k * 3]! * x + m[k * 3 + 1]! * y + m[k * 3 + 2]! * z + p.pos[k]!; if (v < min[k]!) min[k] = v; if (v > max[k]!) max[k] = v; }
  }
  return { min: min.map(round) as Vec3, max: max.map(round) as Vec3 };
}
const unite = (bs: Bounds[]): Bounds => ({ min: [0, 1, 2].map((k) => Math.min(...bs.map((b) => b.min[k]!))) as Vec3, max: [0, 1, 2].map((k) => Math.max(...bs.map((b) => b.max[k]!))) as Vec3 });
const mid = (b: Bounds): Vec3 => [0, 1, 2].map((k) => round((b.min[k]! + b.max[k]!) / 2)) as Vec3;
/** Pivot at the middle of the box around all the group's parts. */
export function pivotToGroupCentre(doc: AssetDoc, id: string): Edit {
  const parts = doc.parts.filter((p) => p.group === id);
  if (!hasGroup(doc, id)) return noGroup();
  if (!parts.length) return { ok: false, message: "This group has no parts." };
  return setPivotVec(doc, id, mid(unite(parts.map(partBounds))));
}
/** Pivot at the middle of the bottom of one part's box (a hinge or a foot). The part must be in the group. */
export function pivotToPartBase(doc: AssetDoc, id: string, partId: string): Edit {
  const p = doc.parts.find((x) => x.id === partId);
  if (!hasGroup(doc, id)) return noGroup();
  if (!p || p.group !== id) return { ok: false, message: "Select a part of this group first." };
  const b = partBounds(p), c = mid(b);
  return setPivotVec(doc, id, [c[0], b.min[1], c[2]]);
}
function setPivotVec(doc: AssetDoc, id: string, v: Vec3): Edit {
  let d = doc;
  for (let i = 0; i < 3; i++) { const e = setPivot(d, id, i, v[i]!); if (!e.ok) return e; d = e.doc; }
  return { ok: true, doc: d };
}
/** The behaviour text of a group, or undefined to clear it. Text the viewer's grammar does not read as at least one behaviour is refused (the validator would). */
export function setBehavior(doc: AssetDoc, id: string, text: string | undefined): Edit {
  if (!hasGroup(doc, id)) return noGroup();
  const t = text?.trim();
  if (t && (t.length > ASSET_DOC.maxBehaviorChars || parseBehaviors(t).length === 0)) return { ok: false, message: "That movement is not one the viewer understands, for example spin y 22." };
  return { ok: true, doc: putGroup(doc, id, (g) => { const n: AssetGroup = { ...g }; delete n.behavior; return t ? { ...n, behavior: t } : n; }) };
}

/** Validator problems as the UI shows them: a line per problem, the part and field when the path names one. */
export interface Problem { message: string; partId?: string; field?: string }
export function problems(doc: AssetDoc, errors: readonly AssetDocIssue[]): Problem[] {
  return errors.map((e) => {
    const m = /^parts\[(\d+)\](?:\.(\w+))?/.exec(e.path);
    const part = m ? doc.parts[Number(m[1])] : undefined;
    const field = m?.[2] ?? (e.path === "name" ? "name" : undefined);
    const where = part ? `${part.id}${field ? ` ${field}` : ""}: ` : e.path === "name" ? "Name: " : "";
    return { message: `${where}${e.message}`, ...(part ? { partId: part.id } : {}), ...(field ? { field } : {}) };
  });
}
/** Validate with the shared validator. `ok` means Save may go; the document it returns is what the server will store. */
export function check(doc: AssetDoc): { ok: true; doc: AssetDoc; triangles: number } | { ok: false; problems: Problem[] } {
  const r = validateAssetDoc(doc);
  return r.ok ? r : { ok: false, problems: problems(doc, r.errors) };
}

export type Listener = () => void;
/** The editor: document, selection and history in one place. Selection is not undoable. */
export class AssetModel {
  private h: History<AssetDoc>;
  selected: string | null = null;
  /** The group whose pivot marker is shown and whose form is open. Like the part selection, not undoable. */
  selectedGroup: string | null = null;
  private listeners = new Set<Listener>();
  constructor(doc: AssetDoc = emptyDoc(), now?: () => number, windowMs?: number) { this.h = createHistory(doc, now, windowMs); }
  get doc(): AssetDoc { return this.h.value; }
  get canUndo() { return this.h.canUndo; }
  get canRedo() { return this.h.canRedo; }
  get undoLabel() { return this.h.undoLabel; }
  get redoLabel() { return this.h.redoLabel; }
  get meter(): Meter { return meter(this.doc); }
  get part(): AssetPart | undefined { return this.doc.parts.find((p) => p.id === this.selected); }
  get groupDoc(): AssetGroup | undefined { return this.doc.groups.find((g) => g.id === this.selectedGroup); }
  on(fn: Listener): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit() { for (const f of this.listeners) f(); }
  private fix() { if (this.selected && !has(this.doc, this.selected)) this.selected = null; if (this.selectedGroup && !hasGroup(this.doc, this.selectedGroup)) this.selectedGroup = null; }

  select(id: string | null) { const n = id && has(this.doc, id) ? id : null; if (n !== this.selected) { this.selected = n; this.emit(); } }
  selectGroup(id: string | null) { const n = id && hasGroup(this.doc, id) ? id : null; if (n !== this.selectedGroup) { this.selectedGroup = n; this.emit(); } }
  /** Replace the document and forget the history (open a draft or a saved asset). */
  load(doc: AssetDoc) { this.h.reset(doc); this.selected = null; this.selectedGroup = null; this.emit(); }

  /** Run an edit: applied and recorded on success (and the new part selected), its message returned either way. */
  run(e: Edit, label: string, key?: string): Edit {
    if (e.ok && JSON.stringify(e.doc) === JSON.stringify(this.doc)) return e; // nothing changed: not a step
    if (e.ok) { if (this.h.push(e.doc, label, key)) { if (e.id) this.selected = e.id; if (e.group) this.selectedGroup = e.group; this.fix(); this.emit(); } }
    return e;
  }
  add(prim: Prim, colour?: string) { return this.run(addPart(this.doc, prim, colour), `Add ${prim}`); }
  remove(id = this.selected) { return id ? this.run(removePart(this.doc, id), "Delete part") : missing(); }
  duplicate(id = this.selected) { return id ? this.run(duplicatePart(this.doc, id), "Duplicate part") : missing(); }
  mirror(id = this.selected) { return id ? this.run(mirrorX(this.doc, id), "Mirror part") : missing(); }
  set(f: NumField, value: number, id = this.selected) { return id ? this.run(setNumber(this.doc, id, f, value), "Change part", `n-${id}-${f.kind}-${"i" in f ? f.i : ""}`) : missing(); }
  prim(prim: Prim, id = this.selected) { return id ? this.run(setPrim(this.doc, id, prim), "Change shape") : missing(); }
  colour(hex: string, id = this.selected) { return id ? this.run(setColour(this.doc, id, hex), "Change colour", `c-${id}`) : missing(); }
  group(g: string | null, id = this.selected) { return id ? this.run(setGroup(this.doc, id, g), "Change group", `g-${id}`) : missing(); }
  createGroup(name = "", id = this.selected) { return id ? this.run(createGroup(this.doc, id, name), "Create group") : createGroup(this.doc, "", name); }
  renameGroup(name: string, id = this.selectedGroup) { return id ? this.run(renameGroup(this.doc, id, name), "Rename group", `gn-${id}`) : noGroup(); }
  deleteGroup(id = this.selectedGroup) { return id ? this.run(deleteGroup(this.doc, id), "Delete group") : noGroup(); }
  pivot(i: number, value: number, id = this.selectedGroup) { return id ? this.run(setPivot(this.doc, id, i, value), "Move pivot", `pv-${id}-${i}`) : noGroup(); }
  pivotCentre(id = this.selectedGroup) { return id ? this.run(pivotToGroupCentre(this.doc, id), "Pivot to group centre") : noGroup(); }
  pivotBase(id = this.selectedGroup, part = this.selected) { return id && part ? this.run(pivotToPartBase(this.doc, id, part), "Pivot to part base") : noGroup(); }
  behavior(text: string | undefined, id = this.selectedGroup, coalesce = false) { return id ? this.run(setBehavior(this.doc, id, text), "Change movement", coalesce ? `bh-${id}` : undefined) : noGroup(); }
  rename(name: string) { if (this.h.push(renameAsset(this.doc, name), "Rename", "name")) this.emit(); }
  undo() { const l = this.undoLabel; if (!this.h.undo()) return undefined; this.fix(); this.emit(); return l; }
  redo() { const l = this.redoLabel; if (!this.h.redo()) return undefined; this.fix(); this.emit(); return l; }
}

/** Change a part's primitive: keeps the size numbers that still make sense, and drops segments a box cannot have. */
export function setPrim(doc: AssetDoc, id: string, prim: Prim): Edit {
  const p = doc.parts.find((x) => x.id === id);
  if (!p) return missing();
  if (p.prim === prim) return { ok: true, doc };
  const def = DEFAULT_SIZE[prim];
  const size = def.map((d, k) => p.size[k] ?? d);
  return { ok: true, doc: put(doc, id, () => { const q: AssetPart = { ...p, prim, size }; if (prim === "box") delete q.segments; return q; }) };
}
