// The library bottom sheet: search, tag chips, poster tiles, More. A tile fetches no file; the studio does that when it is placed (ADR-0014 #6).
import { getAiPref } from "../ui/aiPref";
import { aiBadge } from "../ui/badge";
import { libraryError, libraryQuery, NO_FILTERS, splitSearch, type LibraryFilters } from "../library/query";
import { ApiError, type Card, type StudioApi } from "./api";
import { ico } from "./icons";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface LibrarySheet { el: HTMLElement; close(): void }

/** Opens the sheet inside `host`. `onPick` places the asset. Not modal: the stage above stays visible and usable. */
export function openLibrarySheet(host: HTMLElement, api: StudioApi, onPick: (card: Card, byKeyboard: boolean) => void, onClose: () => void): LibrarySheet {
  const el = document.createElement("section");
  el.className = "sheet library";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Library");
  el.innerHTML = `<header><h2>Library</h2><button type="button" class="btn ghost close" aria-label="Close library">${ico("close")}</button></header>
    <label class="search"><input type="search" placeholder="Search, or #tag" aria-label="Search the library" autocomplete="off" enterkeyhint="search" /></label>
    <div class="chips lib-tags" role="group" aria-label="Tags"></div>
    <div class="grid lib-grid"></div>
    <p class="status" role="status"></p>
    <button type="button" class="btn secondary more" hidden>More</button>`;
  const input = el.querySelector<HTMLInputElement>("input")!;
  const grid = el.querySelector<HTMLElement>(".lib-grid")!;
  const tagBox = el.querySelector<HTMLElement>(".lib-tags")!;
  const status = el.querySelector<HTMLElement>(".status")!;
  const more = el.querySelector<HTMLButtonElement>(".more")!;
  let f: LibraryFilters = { ...NO_FILTERS, hideAi: getAiPref() === "hide" };
  let next: string | null = null;
  let run = 0;
  const cards = new Map<string, Card>();
  const seenTags = new Map<string, number>();

  const drawTags = () => {
    const top = [...seenTags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t);
    if (f.tag && !top.includes(f.tag)) top.unshift(f.tag);
    tagBox.innerHTML = top.map((t) => `<button type="button" class="chip" data-tag="${esc(t)}" aria-pressed="${f.tag === t}">#${esc(t)}</button>`).join("");
  };
  const tile = (c: Card) => `<button type="button" class="tile" data-key="${esc(`${c.id}@${c.version}`)}" aria-label="${esc(c.credit_line ?? c.title)}">
      ${c.poster_url ? `<img src="${esc(c.poster_url)}" alt="" loading="lazy" decoding="async" />` : ""}
      <span class="cap">${esc(c.title)} ${aiBadge(c.author?.kind ?? "")}</span></button>`;
  const load = async (append: boolean) => {
    const mine = ++run;
    status.innerHTML = "Loading\u2026";
    more.hidden = true;
    try {
      const r = await api.library(libraryQuery(f, append ? next : null));
      if (mine !== run) return;
      for (const c of r.assets) { cards.set(`${c.id}@${c.version}`, c); for (const t of c.tags ?? []) seenTags.set(t, (seenTags.get(t) ?? 0) + 1); }
      grid.insertAdjacentHTML("beforeend", r.assets.map(tile).join(""));
      next = r.next;
      more.hidden = !next;
      status.textContent = grid.children.length ? "" : f.text || f.tag ? "No assets match" : "Nothing in the library yet";
      drawTags();
    } catch (e) {
      if (mine !== run) return;
      status.textContent = e instanceof ApiError ? libraryError(e.status) : "Could not load the library.";
    }
  };
  const search = () => { grid.innerHTML = ""; next = null; drawTags(); void load(false); };

  let timer = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => { const s = splitSearch(input.value); f = { ...f, text: s.text, tag: s.tag }; search(); }, 250);
  });
  tagBox.addEventListener("click", (e) => {
    const t = (e.target as Element).closest<HTMLElement>("[data-tag]")?.dataset.tag;
    if (!t) return;
    f = { ...f, tag: f.tag === t ? "" : t };
    input.value = f.tag ? `#${f.tag}` : splitSearch(input.value).text;
    search();
  });
  more.addEventListener("click", () => void load(true));
  grid.addEventListener("click", (e) => {
    const c = cards.get((e.target as Element).closest<HTMLElement>(".tile")?.dataset.key ?? "");
    if (c) onPick(c, (e as MouseEvent).detail === 0); // Enter or Space on a focused tile has no click count
  });
  const close = () => { clearTimeout(timer); el.remove(); onClose(); };
  el.querySelector(".close")!.addEventListener("click", close);
  el.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } });
  host.append(el);
  search();
  return { el, close };
}
