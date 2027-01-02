import "../styles/pages.css";
import { icon } from "../ui/icons";

export type Kind = "asset" | "world";
export interface Tile {
  id: string;
  kind: Kind;
  title: string;
  /** Poster image: the seed's, or the delivered poster of an API post. Without one the tile shows the kind icon. */
  posterUrl?: string;
  draft?: boolean;
  /** A draft whose file is uploaded and still being optimized (TRI-91): shown as Processing, not Draft. */
  processing?: boolean;
  /** A scheduled draft (TRI-70): when it will publish, UTC ISO. Shown as a Scheduled marker with the local date. */
  scheduledAt?: string;
  /** A repost of someone else's post (TRI-62): listed under Reposts with a marker, never under Assets or Worlds. */
  repost?: boolean;
  /** Library only (TRI-61): not in the feed, shown to its owner marked "Library". */
  library?: boolean;
  editable?: boolean;
  /** Tapping opens the post in the feed. False for posts the feed cannot show yet (still processing, so no delivered media). */
  openable: boolean;
}

/** Still being optimized (the API's `processing`, TRI-91), and not a scheduled draft (that shows Scheduled). */
export const isProcessing = (p: { processing?: boolean; publish_at?: string | null }): boolean => p.processing === true && !p.publish_at;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export type View = Kind | "repost";
export const splitByKind = <T extends { kind: Kind }>(xs: T[]): Record<Kind, T[]> => ({ asset: xs.filter((x) => x.kind === "asset"), world: xs.filter((x) => x.kind === "world") });
/** The chips' lists: reposts get their own, so a repost never counts as the reposter's own asset or world. */
export const splitTiles = <T extends { kind: Kind; repost?: boolean }>(xs: T[]): Record<View, T[]> => ({ ...splitByKind(xs.filter((x) => !x.repost)), repost: xs.filter((x) => x.repost) });

/** The Assets/Worlds chips (and Reposts, for real accounts) and a tile grid, shared by the house, own and public profiles. `set` swaps the tiles and keeps the chosen chip. */
export function mountGrid(host: HTMLElement, onOpen: (t: Tile) => void, onEdit?: (t: Tile) => void, initial: View = "asset", withReposts = false): { set(tiles: Tile[]): void; kind(): View } {
  host.innerHTML = `<div class="chips" role="group" aria-label="Show"><button type="button" class="chip" data-kind="asset" aria-pressed="${initial === "asset"}">Assets</button><button type="button" class="chip" data-kind="world" aria-pressed="${initial === "world"}">Worlds</button>${withReposts ? `<button type="button" class="chip" data-kind="repost" aria-pressed="${initial === "repost"}">Reposts</button>` : ""}</div><div class="grid"></div><p class="none" hidden></p>`;
  const grid = host.querySelector<HTMLElement>(".grid")!;
  const none = host.querySelector<HTMLElement>(".none")!;
  const chips = [...host.querySelectorAll<HTMLButtonElement>(".chip")];
  let shown: Tile[] = [];
  let kind = initial;
  let all: Tile[] = [];
  const draw = () => {
    shown = splitTiles(all)[kind];
    none.hidden = shown.length > 0;
    none.textContent = `No ${kind}s yet`; // "No reposts yet"
    grid.innerHTML = shown
      .map(
        (t, i) => `<div class="tile${t.posterUrl ? "" : " bare"}${t.editable ? " editable" : ""}" data-i="${i}">
          <button type="button" class="open" aria-label="${esc(t.title)}"${t.openable ? "" : " disabled"}>
            ${t.posterUrl ? `<img src="${esc(t.posterUrl)}" alt="" width="300" height="400" loading="lazy" decoding="async" />` : ""}
            <span class="kind">${icon(t.kind)}</span>
            <span class="cap">${esc(t.title)}</span>
          </button>
          ${t.scheduledAt ? `<span class="state">Scheduled · ${esc(new Date(t.scheduledAt).toLocaleDateString(undefined, { day: "numeric", month: "short" }))}</span>` : t.processing ? `<span class="state">Processing</span>` : t.draft ? `<span class="state">Draft</span>` : t.repost ? `<span class="state">Reposted</span>` : t.library ? `<span class="state">Library</span>` : ""}
          ${t.editable ? `<button type="button" class="btn secondary edit" aria-label="Edit ${esc(t.title)}">Edit</button>` : ""}
        </div>`,
      )
      .join("");
  };
  chips.forEach((c) =>
    c.addEventListener("click", () => {
      kind = c.dataset.kind as View;
      chips.forEach((o) => o.setAttribute("aria-pressed", String(o === c)));
      draw();
    }),
  );
  grid.addEventListener("click", (e) => {
    const el = e.target as Element;
    const t = shown[Number(el.closest<HTMLElement>(".tile")?.dataset.i)];
    if (!t) return;
    if (el.closest(".edit")) onEdit?.(t);
    else if (el.closest(".open:not(:disabled)")) onOpen(t);
  });
  return { set: (tiles) => { all = tiles; draw(); }, kind: () => kind };
}
