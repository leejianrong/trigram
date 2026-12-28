// One feed item is a poster until it is the active item and its 3D file has loaded (ADR-0006).
export type ItemState = "poster" | "loading" | "live" | "error";

export interface Item {
  state: ItemState;
  /** Bumped on every activation so a slow load for an item we already left cannot go live. */
  generation: number;
}

export const initial = (): Item => ({ state: "poster", generation: 0 });

export function activate(i: Item): Item {
  return { state: "loading", generation: i.generation + 1 };
}

export function deactivate(i: Item): Item {
  return { state: "poster", generation: i.generation };
}

export function loaded(i: Item, generation: number): Item {
  return i.state === "loading" && i.generation === generation ? { ...i, state: "live" } : i;
}

export function failed(i: Item, generation: number): Item {
  return i.state === "loading" && i.generation === generation ? { ...i, state: "error" } : i;
}
