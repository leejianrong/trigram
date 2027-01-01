// A minimal snapshot history for the asset editor (TRI-103). The studio's Editor keeps command patches with gesture state that is tied to instances; a parts document is
// small (16 KB at most) and immutable, so whole snapshots are simpler. Same rules as the studio: one step per edit, typing in one field within the window is one step.
export interface History<T> {
  readonly value: T;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | undefined;
  readonly redoLabel: string | undefined;
  /** Record `next` as a new step. The same `key` within `windowMs` of the last step with that key merges into it. Returns false when nothing changed (by identity). */
  push(next: T, label: string, key?: string): boolean;
  undo(): boolean;
  redo(): boolean;
  /** Replace the value and forget the steps (open a draft). */
  reset(value: T): void;
}

interface Step<T> { before: T; after: T; label: string; key?: string; t: number }

export function createHistory<T>(initial: T, now: () => number = Date.now, windowMs = 800, limit = 200): History<T> {
  let value = initial;
  let undos: Step<T>[] = [];
  let redos: Step<T>[] = [];
  return {
    get value() { return value; },
    get canUndo() { return undos.length > 0; },
    get canRedo() { return redos.length > 0; },
    get undoLabel() { return undos.at(-1)?.label; },
    get redoLabel() { return redos.at(-1)?.label; },
    push(next, label, key) {
      if (Object.is(next, value)) return false;
      const t = now(), top = undos.at(-1);
      if (key && top?.key === key && t - top.t <= windowMs) { top.after = next; top.t = t; } // the first `before` stays: one undo goes back to where typing began
      else { undos.push({ before: value, after: next, label, key, t }); if (undos.length > limit) undos.shift(); }
      redos = [];
      value = next;
      return true;
    },
    undo() { const s = undos.pop(); if (!s) return false; value = s.before; redos.push(s); return true; },
    redo() { const s = redos.pop(); if (!s) return false; value = s.after; undos.push(s); return true; },
    reset(v) { value = v; undos = []; redos = []; },
  };
}
