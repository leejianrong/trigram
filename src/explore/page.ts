import type { FeedItem } from "../feed/manifest";
import "../styles/pages.css";
import { icon } from "../ui/icons";
import { searchItems, type Filter } from "./search";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "asset", label: "Assets" },
  { id: "world", label: "Worlds" },
];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Explore: a search box, an All/Assets/Worlds filter and a grid of posters. Tapping a tile opens that post in the feed. */
export function mountExplore(host: HTMLElement, items: FeedItem[], open: (id: string) => void): (query: string) => void {
  host.classList.add("explore");
  host.innerHTML = `
    <div class="explore-inner">
      <label class="search">${icon("explore")}<input type="search" placeholder="Search" aria-label="Search posts" autocomplete="off" enterkeyhint="search" /></label>
      <div class="chips" role="group" aria-label="Filter">${FILTERS.map((f) => `<button type="button" class="chip" data-filter="${f.id}" aria-pressed="${f.id === "all"}">${f.label}</button>`).join("")}</div>
      <p class="lib-link"><a href="/library">Browse the asset library</a></p>
      <div class="grid"></div>
      <div class="none" hidden><p></p><button type="button" class="btn secondary">Clear search</button></div>
    </div>`;
  const input = host.querySelector<HTMLInputElement>("input")!;
  const grid = host.querySelector<HTMLElement>(".grid")!;
  const none = host.querySelector<HTMLElement>(".none")!;
  const chips = [...host.querySelectorAll<HTMLButtonElement>(".chip")];
  let filter: Filter = "all";

  const render = () => {
    const found = searchItems(items, input.value, filter);
    grid.innerHTML = found
      .map(
        (i) => `<button type="button" class="tile" data-id="${esc(i.id)}" aria-label="${esc(i.title)} by ${esc(i.credit?.by ?? i.author)}">
          <img src="${esc(i.posterUrl)}" alt="" loading="lazy" decoding="async" />
          <span class="kind">${icon(i.kind)}</span>
          <span class="cap">${esc(i.title)}</span>
        </button>`,
      )
      .join("");
    grid.hidden = found.length === 0;
    none.hidden = found.length > 0;
    if (!found.length) none.querySelector("p")!.textContent = input.value.trim() ? `No matches for “${input.value.trim()}”` : "Nothing here yet";
  };

  input.addEventListener("input", render);
  chips.forEach((c) =>
    c.addEventListener("click", () => {
      filter = c.dataset.filter as Filter;
      chips.forEach((o) => o.setAttribute("aria-pressed", String(o === c)));
      render();
    }),
  );
  none.querySelector("button")!.addEventListener("click", () => {
    input.value = "";
    filter = "all";
    chips.forEach((o) => o.setAttribute("aria-pressed", String(o.dataset.filter === "all")));
    render();
    input.focus();
  });
  grid.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>(".tile")?.dataset.id;
    if (id) open(id);
  });
  render();
  /** A tapped #tag: the query goes in the box and the filter resets. */
  return (query) => {
    input.value = query;
    filter = "all";
    chips.forEach((o) => o.setAttribute("aria-pressed", String(o.dataset.filter === "all")));
    render();
  };
}
