// The extension points of the studio UI. TRI-66 (outline, numeric transform) and TRI-67 (sound, animation, tap, sky, music) add panels and tools here; nothing else in the studio changes.
import type { Editor } from "./editor";
import type { StudioIcon } from "./icons";
import type { NodeLike } from "./props";

/** What a panel or tool may use. `note` shows a message above the stage; `openSheet` is for panels that want the bottom sheet. */
export interface StudioContext {
  editor: Editor;
  note(message: string, tone?: "info" | "warn"): void;
  /** Say something through the polite live region (screen readers). */
  say(message: string): void;
  /** Re-run the document/selection dependent parts of the UI after a change made outside the editor. */
  refresh(): void;
  /** The loaded model of an asset (`id@version`), for what it declares and its material names; null while it is only a box. */
  model(assetKey: string): NodeLike | null;
  /** True in preview: editing is off. */
  previewing(): boolean;
}

/** A panel is a block in the strip above the dock. It is rendered into `el` on every editor change while `visible` is true, so keep `render` cheap and idempotent. */
export interface Panel {
  id: string;
  /** Lower first. */
  order: number;
  visible(ctx: StudioContext): boolean;
  render(el: HTMLElement, ctx: StudioContext): void;
}

/** A dock button. `pressed` makes it a toggle. */
export interface Tool {
  id: string;
  label: string;
  icon: StudioIcon;
  order: number;
  primary?: boolean;
  run(ctx: StudioContext): void;
  pressed?(ctx: StudioContext): boolean;
  disabled?(ctx: StudioContext): boolean;
  /** Shown when pressed (a toggle that changes its own label, e.g. the camera/object switch). */
  labelNow?(ctx: StudioContext): string;
}

export class Registry<T extends { id: string; order: number }> {
  private items = new Map<string, T>();
  /** Registering an id again replaces it, so a panel can be overridden. Returns an unregister function. */
  register(item: T): () => void {
    this.items.set(item.id, item);
    return () => this.items.delete(item.id);
  }
  list(): T[] { return [...this.items.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)); }
}
export const panels = new Registry<Panel>();
export const tools = new Registry<Tool>();
