// Pure helpers for the Properties panel (TRI-67): the forms behind behaviour, tap, ambient and near strings, colour overrides, and what an asset already declares.
// The strings are the ADR-0010 grammars; every serialiser here is checked against the existing parsers (parseBehaviors, parseTap, parseAmbient, parseNear) in tests.
import { SAMPLES, parseAmbient, parseNear, type SampleName } from "../audio/declare";
import { parseBehaviors, type Axis } from "../feed/behaviors";
import { EFFECTS, SOUNDS, parseTap, type Effect, type SoundName } from "../feed/tap";
import { SCENE } from "../../worker/limits";

export { SAMPLES, SOUNDS, EFFECTS };
export type PropKey = "behavior" | "tap" | "ambient" | "near";
export const AXES: readonly Axis[] = ["x", "y", "z"];
export const KINDS = ["spin", "bob", "sway"] as const;
export type BehaviorKind = (typeof KINDS)[number];
/** Most behaviours one object can carry from the form. Each is one more thing moved every frame. */
export const MAX_BEHAVIORS = 3;

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo);
const r3 = (v: number) => String(Math.round(v * 1000) / 1000);

export interface Range { min: number; max: number; step: number; label: string; unit: string }
/** What the viewer's grammar accepts (src/feed/behaviors.ts, src/audio/declare.ts), as limits a form can show. The period has no upper limit in the grammar; the form stops at 60 s. */
export const RANGES = {
  spin: { min: -360, max: 360, step: 1, label: "Speed", unit: "degrees per second" },
  bob: { min: -100, max: 100, step: 0.05, label: "Distance", unit: "metres" },
  sway: { min: -90, max: 90, step: 1, label: "Angle", unit: "degrees" },
  period: { min: 0.5, max: 60, step: 0.5, label: "Period", unit: "seconds" },
  gain: { min: 0, max: 1, step: 0.05, label: "Volume", unit: "0 to 1" },
  radius: { min: 0.5, max: 200, step: 0.5, label: "Radius", unit: "metres" },
  nearRadius: { min: 0.5, max: 100, step: 0.5, label: "Radius", unit: "metres" },
} as const satisfies Record<string, Range>;

export interface BehaviorForm { kind: BehaviorKind; axis: Axis; value: number; period: number }
export const newBehavior = (kind: BehaviorKind = "spin"): BehaviorForm => ({ kind, axis: "y", value: kind === "spin" ? 30 : kind === "bob" ? 0.2 : 10, period: 4 });
const behaviorRange = (k: BehaviorKind): Range => RANGES[k];

/** One part of a behaviour string, e.g. "bob z 0.3 6". Values are clamped to the grammar's limits first. */
export function serialiseBehavior(f: BehaviorForm): string {
  const r = behaviorRange(f.kind);
  const v = r3(clamp(f.value, r.min, r.max));
  const axis = (AXES as readonly string[]).includes(f.axis) ? f.axis : "y";
  return f.kind === "spin" ? `spin ${axis} ${v}` : `${f.kind} ${axis} ${v} ${r3(clamp(f.period, RANGES.period.min, RANGES.period.max))}`;
}
/** The whole string, at most MAX_BEHAVIORS parts; undefined when there are none (the override is removed). */
export function serialiseBehaviors(list: readonly BehaviorForm[]): string | undefined {
  const s = list.slice(0, MAX_BEHAVIORS).map(serialiseBehavior).join("; ");
  return s || undefined;
}
/** The form rows for a stored override string (what parseBehaviors makes of it). */
export function behaviorForms(text: string | undefined): BehaviorForm[] {
  return parseBehaviors(text).map((b) => (b.kind === "spin" ? { kind: b.kind, axis: b.axis, value: b.dps, period: 4 } : b.kind === "bob" ? { kind: b.kind, axis: b.axis, value: b.amp, period: b.period } : { kind: b.kind, axis: b.axis, value: b.deg, period: b.period }));
}

export interface TapForm { sound?: SoundName; effect?: Effect; hold?: SampleName }
/** "sound bell; hop; hold purr". Undefined when empty. */
export function serialiseTap(f: TapForm): string | undefined {
  const parts: string[] = [];
  if (f.sound && (SOUNDS as readonly string[]).includes(f.sound)) parts.push(`sound ${f.sound}`);
  if (f.effect && (EFFECTS as readonly string[]).includes(f.effect)) parts.push(f.effect);
  if (f.hold && (SAMPLES as readonly string[]).includes(f.hold)) parts.push(`hold ${f.hold}`);
  return parts.length ? parts.join("; ") : undefined;
}
export const tapForm = (text: string | undefined): TapForm => parseTap(text) ?? {};

export interface AmbientForm { sample: SampleName; gain: number; radius: number }
export const newAmbient = (sample: SampleName = "wind"): AmbientForm => ({ sample, gain: 0.6, radius: 12 });
export function serialiseAmbient(f: AmbientForm): string {
  return `${f.sample} ${r3(clamp(f.gain, RANGES.gain.min, RANGES.gain.max))} ${r3(clamp(f.radius, RANGES.radius.min, RANGES.radius.max))}`;
}
export const ambientForm = (text: string | undefined): AmbientForm | null => { const a = parseAmbient(text); return a && { sample: a.sample, gain: a.gain, radius: a.radius }; };

export interface NearForm { sound: SoundName; radius: number }
export const newNear = (sound: SoundName = "bell"): NearForm => ({ sound, radius: 4 });
export const serialiseNear = (f: NearForm): string => `${f.sound} ${r3(clamp(f.radius, RANGES.nearRadius.min, RANGES.nearRadius.max))}`;
export const nearForm = (text: string | undefined): NearForm | null => { const n = parseNear(text); return n && { sound: n.sound, radius: n.radius }; };

/** Whether a string would be accepted for a field: the validator's own test (worker/validate/scene.ts), so the editor never stores what the API would refuse. */
export function accepts(key: PropKey, text: string): boolean {
  if (text.length > 400) return false;
  return key === "behavior" ? parseBehaviors(text).length > 0 : key === "tap" ? parseTap(text) !== null : key === "ambient" ? parseAmbient(text) !== null : parseNear(text) !== null;
}

// ---- colours
/** Eight starting colours: warm to cool, then white and dark. */
export const SWATCHES = ["#e5484d", "#f5a524", "#f5d90a", "#30a46c", "#12a594", "#3e63dd", "#8e4ec6", "#f2f2f2"] as const;
/** "#AABBCC", "aabbcc", "#abc" or "abc" to "#aabbcc"; anything else null. */
export function normaliseHex(text: string): string | null {
  const m = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text.trim());
  if (!m) return null;
  const h = m[1]!.toLowerCase();
  return `#${h.length === 3 ? [...h].map((c) => c + c).join("") : h}`;
}
/** A material name the compiler accepts as a colour slot (worker/validate/scene.ts). */
export const validSlot = (name: string): boolean => /^[\w .-]{1,40}$/.test(name) && !["__proto__", "constructor", "prototype"].includes(name);
export const MAX_COLOUR_SLOTS = SCENE.colourSlots;

// ---- what an asset already declares
/** The part of a three.js node this needs, so tests can use plain objects. */
export interface NodeLike { name?: string; userData?: Record<string, unknown>; children?: readonly NodeLike[]; material?: { name?: string } | readonly { name?: string }[] }
const walk = (n: NodeLike, f: (n: NodeLike) => void) => { f(n); for (const c of n.children ?? []) walk(c, f); };

const fix = (n: number) => r3(n);
export const words = {
  behavior(text: string): string[] {
    return parseBehaviors(text).map((b) => (b.kind === "spin" ? `turns around ${b.axis} at ${fix(b.dps)} degrees per second` : b.kind === "bob" ? `moves along ${b.axis} by ${fix(b.amp)} m every ${fix(b.period)} s` : `swings ${fix(b.deg)} degrees about ${b.axis} every ${fix(b.period)} s`));
  },
  tap(text: string): string {
    const t = parseTap(text);
    if (!t) return "";
    return [t.sound && `plays ${t.sound}`, t.effect && `does a ${t.effect}`, t.hold && `loops ${t.hold} while held`].filter(Boolean).join(", ");
  },
  ambient(text: string): string { const a = parseAmbient(text); return a ? `${a.sample} loop, volume ${fix(a.gain)}, heard within ${fix(a.radius)} m` : ""; },
  near(text: string): string { const n = parseNear(text); return n ? `${n.sound} when you come within ${fix(n.radius)} m` : ""; },
};

export interface Declared { behavior: string[]; tap: string[]; ambient: string[]; near: string[] }
/** What the asset's own nodes say (their glTF extras), in words and per node, using the same parsers the viewer runs. A windmill: "blades: turns around z at 22 degrees per second". */
export function declaredBy(root: NodeLike): Declared {
  const out: Declared = { behavior: [], tap: [], ambient: [], near: [] };
  walk(root, (n) => {
    const u = n.userData;
    if (!u) return;
    const at = n.name ? `${n.name}: ` : "";
    for (const w of words.behavior(String(u.behavior ?? ""))) out.behavior.push(at + w);
    for (const k of ["tap", "ambient", "near"] as const) { const w = words[k](String(u[k] ?? "")); if (w) out[k].push(at + w); }
  });
  return out;
}

/** Material names of the model that can be recoloured: named, valid as a slot, each once, in the order met, at most MAX_COLOUR_SLOTS. */
export function materialNames(root: NodeLike): string[] {
  const seen = new Set<string>();
  walk(root, (n) => {
    const m = n.material;
    for (const x of Array.isArray(m) ? m : m ? [m as { name?: string }] : []) if (x.name && validSlot(x.name)) seen.add(x.name);
  });
  return [...seen].slice(0, MAX_COLOUR_SLOTS);
}
