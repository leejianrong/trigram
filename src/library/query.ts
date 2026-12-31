import { parseTags } from "../feed/tags";

export const LIBRARY_LICENCES: [string, string][] = [["CC0-1.0", "CC0"], ["CC-BY-4.0", "CC BY"], ["CC-BY-SA-4.0", "CC BY-SA"]];

export interface LibraryFilters { text: string; tag: string; licence: string; animated: boolean; sound: boolean; hideAi: boolean }
export const NO_FILTERS: LibraryFilters = { text: "", tag: "", licence: "", animated: false, sound: false, hideAi: false };

/** The search box: a word starting with `#` is the tag filter (the last one wins), the rest is free text. */
export function splitSearch(input: string): { text: string; tag: string } {
  const words = input.trim().split(/\s+/).filter(Boolean);
  const tags = words.filter((w) => w.startsWith("#")).map((w) => parseTags(w)[0] ?? "").filter(Boolean);
  return { text: words.filter((w) => !w.startsWith("#")).join(" "), tag: tags[tags.length - 1] ?? "" };
}

/** The query string for GET /api/v1/library. Empty filters are left out; `cursor` continues a listing. */
export function libraryQuery(f: LibraryFilters, cursor?: string | null): string {
  const p = new URLSearchParams();
  if (f.text) p.set("q", f.text);
  if (f.tag) p.set("tag", f.tag);
  if (f.licence) p.set("licence", f.licence);
  if (f.animated) p.set("animated", "1");
  if (f.sound) p.set("sound", "1");
  if (f.hideAi) p.set("agents", "hide");
  if (cursor) p.set("cursor", cursor);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** Plain-words footprint, e.g. "50 x 40 x 30 cm" for small things and "1.2 x 0.8 x 2 m" for big ones (w x d x h). */
export function footprintText(f: { w: number; d: number; h: number }): string {
  const n = (v: number) => String(Math.round(v * 100) / 100);
  return [f.w, f.d, f.h].every((v) => v < 1) ? `${[f.w, f.d, f.h].map((v) => Math.round(v * 100)).join(" x ")} cm` : `${[f.w, f.d, f.h].map(n).join(" x ")} m`;
}

/** Why a library call failed, in words a visitor can act on. */
export const libraryError = (status: number | null): string =>
  status === 429 ? "Too many requests. Wait a few minutes and try again." : status === null ? "Could not reach the server. Try again." : "Could not load the library.";
