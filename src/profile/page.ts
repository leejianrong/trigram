import "../styles/pages.css";
import type { FeedItem } from "../feed/manifest";
import { HOUSE_ACCOUNT } from "../feed/manifest";
import { mountGrid, splitByKind } from "./grid";

/** The profile page. Until accounts exist there is one profile, Trigram, which owns every post. Tapping a tile opens it in the feed. */
export function mountProfile(host: HTMLElement, items: FeedItem[], open: (id: string) => void): void {
  host.classList.add("profile");
  const by = splitByKind(items);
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
          <div><dt>Assets</dt><dd>${by.asset.length}</dd></div>
          <div><dt>Worlds</dt><dd>${by.world.length}</dd></div>
        </dl>
      </header>
      <div class="tiles"></div>
    </div>`;
  mountGrid(host.querySelector<HTMLElement>(".tiles")!, (t) => open(t.id)).set(items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, posterUrl: i.posterUrl, openable: true })));
}
