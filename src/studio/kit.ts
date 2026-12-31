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
