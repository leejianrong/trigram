import type { FeedItem } from "../feed/manifest";
import { HOUSE_ACCOUNT } from "../feed/manifest";
import { icon } from "../ui/icons";

type Kind = "asset" | "world";
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The profile page. Until accounts exist there is one profile, Trigram, which owns every post. Tapping a tile opens it in the feed. */
export function mountProfile(host: HTMLElement, items: FeedItem[], open: (id: string) => void): void {
  host.classList.add("profile");
  const count = (k: Kind) => items.filter((i) => i.kind === k).length;
  host.innerHTML = `
    <div class="profile-inner">
      <header class="profile-head">
        <img class="profile-avatar" src="/avatar.svg" alt="" width="96" height="96" />
        <div class="profile-id">
          <h1>${HOUSE_ACCOUNT}</h1>
          <p class="handle">@trigram</p>
        </div>
        <dl class="stats">
          <div><dt>Posts</dt><dd>${items.length}</dd></div>
          <div><dt>Assets</dt><dd>${count("asset")}</dd></div>
          <div><dt>Worlds</dt><dd>${count("world")}</dd></div>
        </dl>
      </header>
      <div class="chips" role="group" aria-label="Show">
        <button type="button" class="chip" data-kind="asset" aria-pressed="true">Assets</button>
        <button type="button" class="chip" data-kind="world" aria-pressed="false">Worlds</button>
      </div>
      <div class="grid"></div>
    </div>`;
  const grid = host.querySelector<HTMLElement>(".grid")!;
  const chips = [...host.querySelectorAll<HTMLButtonElement>(".chip")];
  const render = (kind: Kind) => {
    grid.innerHTML = items
      .filter((i) => i.kind === kind)
      .map(
        (i) => `<button type="button" class="tile" data-id="${esc(i.id)}" aria-label="${esc(i.title)}">
          <img src="${esc(i.posterUrl)}" alt="" loading="lazy" decoding="async" />
          <span class="kind">${icon(i.kind)}</span>
          <span class="cap">${esc(i.title)}</span>
        </button>`,
      )
      .join("");
  };
  chips.forEach((c) =>
    c.addEventListener("click", () => {
      chips.forEach((o) => o.setAttribute("aria-pressed", String(o === c)));
      render(c.dataset.kind as Kind);
    }),
  );
  grid.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>(".tile")?.dataset.id;
    if (id) open(id);
  });
  render("asset");
}
