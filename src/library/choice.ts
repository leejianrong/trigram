import { LIBRARY_LICENCES } from "./query";

export type Where = "both" | "library";
export interface LibraryChoice { add: boolean; feed?: boolean }

/** ADR-0014 #1: only assets with one of these licences can enter the library. Mirrors `LIBRARY.licences` in worker/limits.ts; the server decides. */
export const canJoinLibrary = (kind: string, licence: string): boolean => kind === "asset" && LIBRARY_LICENCES.some(([v]) => v === licence);

/** The `library` field of a create or edit body, or undefined when the post cannot join (the server then keeps it out). */
export function libraryBody(kind: string, licence: string, add: boolean, where: Where): LibraryChoice | undefined {
  if (!canJoinLibrary(kind, licence)) return undefined;
  return add ? { add: true, feed: where === "both" } : { add: false };
}

/** The "Add to library" block for the licence section of the upload page and the editor. DRAFT terms: not legal advice, pending review (ADR-0014 is Proposed). */
export const libraryFieldset = (): string => `<fieldset class="lib" hidden>
  <label class="check"><input type="checkbox" name="lib_add" checked /> Add to library</label>
  <label class="lib-where">Show in<select name="lib_where"><option value="both">Feed and library</option><option value="library">Library only</option></select></label>
  <p class="hint">Others can use this in their worlds. They must credit you. <a href="/library-terms" target="_blank" rel="noopener">Library terms (draft)</a>. Anyone who can view a model in their browser can save the file; there is no copy protection.</p>
</fieldset>`;

/** Keeps the block in step with the kind and licence: hidden when the post cannot join, the "Show in" choice only while the box is ticked. Returns a reader for the current choice. */
export function wireLibrary(form: HTMLFormElement, kind: () => string, licence: () => string, initial?: { add: boolean; in_feed: boolean }): () => LibraryChoice | undefined {
  const box = form.querySelector<HTMLFieldSetElement>(".lib")!;
  const add = form.elements.namedItem("lib_add") as HTMLInputElement;
  const where = form.elements.namedItem("lib_where") as HTMLSelectElement;
  if (initial) { add.checked = initial.add; where.value = initial.in_feed ? "both" : "library"; }
  const sync = () => { box.hidden = !canJoinLibrary(kind(), licence()); (where.closest("label") as HTMLElement).hidden = !add.checked; };
  for (const el of [add, form.elements.namedItem("license") as HTMLElement]) el.addEventListener("change", sync);
  sync();
  return () => libraryBody(kind(), licence(), add.checked, where.value as Where);
}
