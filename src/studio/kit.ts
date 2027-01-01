import { AXES, KINDS, RANGES, newBehavior, type BehaviorForm, type BehaviorKind, type Range } from "./props";

// Small DOM helpers shared by the Properties and World panels. Both panels rebuild their markup only when the data behind it changed, and never while the person is typing in one of their fields.
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const options = (list: readonly string[], selected: string, none?: string): string =>
  `${none !== undefined ? `<option value=""${selected === "" ? " selected" : ""}>${esc(none)}</option>` : ""}${list.map((v) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(v)}</option>`).join("")}`;

/** True while a text, number or slider field inside `el` has focus: the panel must not be rebuilt under the cursor. */
export const typingIn = (el: HTMLElement): boolean => {
  const a = document.activeElement;
  return !!a && el.contains(a) && a instanceof HTMLInputElement && a.type !== "checkbox" && a.type !== "button";
};

/** Rebuilds with `build`, giving focus back to the control that had it (found by its data-testid). */
export function rebuild(el: HTMLElement, build: () => void): void {
  const a = document.activeElement as HTMLElement | null;
  const id = a && el.contains(a) ? a.dataset.testid : undefined;
  build();
  if (id) el.querySelector<HTMLElement>(`[data-testid="${CSS.escape(id)}"]`)?.focus();
}

export const fold = (id: string, label: string, testid: string, open: boolean) => `<button type="button" class="fold" data-testid="${testid}" aria-expanded="${open}" aria-controls="${id}">${esc(label)}</button>`;

// The movement form rows, shared by the world studio's Properties panel and the asset editor's Groups panel (one serialiser: props.ts serialiseBehaviors).
export const num = (id: string, label: string, r: Range, v: number, extra = "") => `<label class="f">${esc(label)} (${esc(r.unit)})<input type="number" inputmode="decimal" min="${r.min}" max="${r.max}" step="${r.step}" value="${v}" ${extra} data-testid="${id}" /></label>`;
export const sel = (id: string, label: string, list: readonly string[], v: string, none?: string, extra = "") => `<label class="f">${esc(label)}<select ${extra} data-testid="${id}">${options(list, v, none)}</select></label>`;
/** One movement row: kind, axis, value, period (not for spin) and Remove. `prefix` makes the test ids (`prop-behavior` in the world studio). */
export const behaviorRow = (b: BehaviorForm, i: number, prefix: string): string => `<div class="row" data-row="${i}">
      ${sel(`${prefix}-kind-${i}`, "Movement", KINDS, b.kind, undefined, `aria-label="Movement ${i + 1}: kind" data-f="kind"`)}
      ${sel(`${prefix}-axis-${i}`, "Axis", AXES, b.axis, undefined, `aria-label="Movement ${i + 1}: axis" data-f="axis"`)}
      ${num(`${prefix}-value-${i}`, RANGES[b.kind].label, RANGES[b.kind], b.value, `aria-label="Movement ${i + 1}: ${RANGES[b.kind].label.toLowerCase()}" data-f="value"`)}
      ${b.kind === "spin" ? "" : num(`${prefix}-period-${i}`, RANGES.period.label, RANGES.period, b.period, `aria-label="Movement ${i + 1}: period" data-f="period"`)}
      <button type="button" class="btn secondary" data-act="b-del" data-i="${i}" aria-label="Remove movement ${i + 1}" data-testid="${prefix}-del-${i}">Remove</button></div>`;
/** The rows of a movement group back into forms. Unreadable numbers fall back to the kind's default. */
export const readBehaviors = (g: HTMLElement): BehaviorForm[] => [...g.querySelectorAll<HTMLElement>("[data-row]")].map((r) => {
  const f = (k: string) => r.querySelector<HTMLInputElement>(`[data-f="${k}"]`)?.value ?? "";
  const kind = (KINDS as readonly string[]).includes(f("kind")) ? (f("kind") as BehaviorKind) : "spin";
  const n = (k: string, d: number) => (f(k).trim() !== "" && Number.isFinite(Number(f(k))) ? Number(f(k)) : d);
  return { kind, axis: (AXES as readonly string[]).includes(f("axis")) ? (f("axis") as "x") : "y", value: n("value", newBehavior(kind).value), period: n("period", 4) };
});
/** Changing the kind starts from that kind's own default value: a spin's 30 degrees is not a bob's 30 metres. */
export function resetValueOnKind(t: HTMLSelectElement): void {
  const row = t.closest<HTMLElement>("[data-row]")!;
  row.querySelector<HTMLInputElement>('[data-f="value"]')!.value = String(newBehavior(t.value as BehaviorKind).value);
}
