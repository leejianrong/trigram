// Pure helpers for the outline and the numeric transform form (TRI-66). No DOM: tested directly.
import { assetKey, SCALE, type SceneInstance } from "./model";
import type { Bounds } from "./snap";

export type FieldKey = "x" | "y" | "z" | "rot" | "scale";
export interface FieldSpec { key: FieldKey; label: string; unit: string; step: number; min: number | null; max: number | null }

/** Position limits follow the bounds (x within w/2, z within d/2, y 0..h). Rotation wraps instead of clamping, so it has no limits. */
export function fieldSpecs(b: Bounds): FieldSpec[] {
  return [
    { key: "x", label: "Position X", unit: "m", step: 0.05, min: -b.w / 2, max: b.w / 2 },
    { key: "y", label: "Position Y", unit: "m", step: 0.05, min: 0, max: b.h },
    { key: "z", label: "Position Z", unit: "m", step: 0.05, min: -b.d / 2, max: b.d / 2 },
    { key: "rot", label: "Rotation Y", unit: "degrees", step: 1, min: null, max: null },
    { key: "scale", label: "Scale", unit: "x", step: 0.05, min: SCALE[0], max: SCALE[1] },
  ];
}
export const hint = (s: FieldSpec): string => (s.min === null ? "Any angle; it wraps at 360" : `${fmt(s.min)} to ${fmt(s.max!)} ${s.unit}`);

/** At most 4 decimals, no trailing zeros. */
export const fmt = (n: number): string => String(Math.round(n * 1e4) / 1e4);
/** Rotation as 0..360 for display; the document keeps (-180, 180]. */
export const rotDisplay = (deg: number): number => Math.round((((deg % 360) + 360) % 360) * 1e4) / 1e4;

export type Parsed = { value: number; message?: string } | { value: null; message: string };
/** Reads typed text. Garbage gives no value; out of range is clamped with a message. Numeric entry is exact: nothing here snaps. */
export function parseField(raw: string, s: FieldSpec): Parsed {
  const text = raw.trim();
  const n = text === "" ? NaN : Number(text);
  if (!Number.isFinite(n)) return { value: null, message: `${s.label}: enter a number (${hint(s)}).` };
  if (s.min === null) return { value: rotDisplay(n) };
  const v = Math.min(s.max!, Math.max(s.min, n));
  return v === n ? { value: n } : { value: v, message: `${s.label} must be ${hint(s)}; set to ${fmt(v)}.` };
}

export interface Row { id: string; name: string; title: string; selected: boolean }
/** Rows in document order. The default name is the asset title and its place among instances of the same asset ("Mug 2"); a set name wins. */
export function outlineRows(instances: readonly SceneInstance[], titleOf: (i: SceneInstance) => string, selected: string | null): Row[] {
  const seen = new Map<string, number>();
  return instances.map((i) => {
    const k = assetKey(i);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    const title = titleOf(i);
    return { id: i.id, name: i.name ?? `${title} ${n}`, title, selected: i.id === selected };
  });
}

/** What the live region says. */
export const said = {
  added: (name: string) => `Added ${name}`,
  duplicated: (name: string) => `Duplicated ${name}`,
  deleted: (name: string) => `Deleted ${name}`,
  moved: (x: number, z: number) => `Moved to ${fmt(x)}, ${fmt(z)}`,
  raised: (y: number) => `Height ${fmt(y)} metres`,
  rotated: (deg: number) => `Rotated to ${fmt(rotDisplay(deg))} degrees`,
  scaled: (s: number) => `Scaled to ${fmt(s)}`,
  renamed: (name: string) => `Renamed to ${name}`,
  undone: (label?: string) => (label ? `Undone: ${label}` : "Nothing to undo"),
  redone: (label?: string) => (label ? `Redone: ${label}` : "Nothing to redo"),
};

/** The shortcuts table of the help sheet (also in docs/studio.md). */
export const SHORTCUTS: [string, string][] = [
  ["?", "Show or hide this list"],
  ["Ctrl/Cmd+Z, Ctrl+Shift+Z or Ctrl+Y", "Undo, redo"],
  ["D", "Duplicate the selected object"],
  ["Delete or Backspace", "Delete the selected object (undo brings it back)"],
  ["Arrow keys", "Move the selected object one grid step (when focus is not in the Objects list or a field)"],
  ["[ and ]", "Turn the selected object 15 degrees"],
  ["Esc", "Deselect; close a sheet"],
  ["Up, Down, Home, End (Objects list)", "Move between objects"],
  ["Enter or Space (Objects list)", "Select the focused object; Enter again renames it"],
  ["F2 (Objects list)", "Rename the focused object"],
  ["Delete (Objects list)", "Delete the focused object"],
  ["Tab", "Next control. The number fields give exact values: type, then Tab or Enter"],
];
