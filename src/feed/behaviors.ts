// Declared behaviours: a node's glTF extras carry a short string such as "spin y 22; bob z 0.3 6". The viewer moves the node.
// A fixed vocabulary, no scripts: anything an upload can say is a number in one of three shapes (ADR-0010).
export type Axis = "x" | "y" | "z";
export type Behavior =
  | { kind: "spin"; axis: Axis; dps: number }
  | { kind: "bob"; axis: Axis; amp: number; period: number }
  | { kind: "sway"; axis: Axis; deg: number; period: number };

const AXES = new Set(["x", "y", "z"]);
const LIMIT = { dps: 360, amp: 100, deg: 90, minPeriod: 0.5 };
const num = (s: string | undefined): number | null => (s !== undefined && s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : null);
const cap = (v: number, max: number) => Math.max(-max, Math.min(max, v));

/** Parses "spin y 20; bob z 0.3 5". Unknown or malformed parts are dropped, numbers are clamped. */
export function parseBehaviors(text: unknown): Behavior[] {
  if (typeof text !== "string" || text.length > 400) return [];
  const out: Behavior[] = [];
  for (const part of text.split(";")) {
    const [kind, axis, a, b] = part.trim().split(/\s+/);
    if (!axis || !AXES.has(axis)) continue;
    const ax = axis as Axis, n1 = num(a), n2 = num(b);
    if (kind === "spin" && n1 !== null) out.push({ kind, axis: ax, dps: cap(n1, LIMIT.dps) });
    else if (kind === "bob" && n1 !== null && n2 !== null) out.push({ kind, axis: ax, amp: cap(n1, LIMIT.amp), period: Math.max(LIMIT.minPeriod, n2) });
    else if (kind === "sway" && n1 !== null && n2 !== null) out.push({ kind, axis: ax, deg: cap(n1, LIMIT.deg), period: Math.max(LIMIT.minPeriod, n2) });
  }
  return out;
}

/** How far a behaviour has moved a node at time `t` seconds. Translation in units, rotation in radians. `phase` (0..1) offsets repeating motion so copies do not move in step. */
export function evaluate(b: Behavior, t: number, phase = 0): { translate: number; rotate: number } {
  const wave = (period: number) => Math.sin(2 * Math.PI * (t / period + phase));
  if (b.kind === "spin") return { translate: 0, rotate: ((b.dps * Math.PI) / 180) * t };
  if (b.kind === "bob") return { translate: b.amp * wave(b.period), rotate: 0 };
  return { translate: 0, rotate: ((b.deg * Math.PI) / 180) * wave(b.period) };
}

/** A stable 0..1 phase from a node name, so every load looks the same. */
export function phaseOf(name: string): number {
  let h = 2166136261; // FNV-1a, so near-identical names (cloud-1, cloud-2) still land far apart
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}
