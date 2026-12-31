import { aiBadge } from "../ui/badge";
import { apiHeaders } from "../auth/headers";
import { icon } from "../ui/icons";
import { openEditor, type EditablePost } from "./edit";

interface Me { id: string; handle: string; display_name: string; kind: string }
interface Mine extends EditablePost { kind: "asset" | "world"; status: string }
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const get = async <T>(path: string): Promise<T | null> => {
  const res = await fetch(`/api/v1${path}`, { headers: apiHeaders() }).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
};

/** Signed in: replaces the house profile with your own posts (drafts included), each with an Edit action. Signed out: leaves the house profile alone. */
export async function showMine(host: HTMLElement, open: (id: string) => void): Promise<void> {
  const me = await get<Me>("/me");
  const list = me && (await get<{ posts: Mine[] }>(`/users/${encodeURIComponent(me.id)}/posts`));
  if (!me || !list) return;
  const social = await get<{ followers: number; following_count: number }>(`/users/${encodeURIComponent(me.id)}`);
  host.querySelector(".mine")?.remove();
  const house = host.querySelector<HTMLElement>(".profile-inner:not(.mine)")!;
  const view = document.createElement("div");
  view.className = "profile-inner mine";
  house.hidden = true;
  host.append(view);
  const posts = list.posts;
  const draw = () => {
    view.innerHTML = `
      <header class="profile-head">
        <img class="profile-avatar" src="/avatar.svg" alt="" width="96" height="96" />
        <div class="profile-id"><h1>${esc(me.display_name)} ${aiBadge(me.kind)}</h1><p class="handle">@${esc(me.handle)}</p></div>
        <dl class="stats"><div><dt>Posts</dt><dd>${posts.length}</dd></div>${social ? `<div><dt>Followers</dt><dd>${social.followers}</dd></div><div><dt>Following</dt><dd>${social.following_count}</dd></div>` : ""}</dl>
      </header>
      ${posts.length ? "" : `<p class="status">Nothing here yet. Upload something to get started.</p>`}
      <div class="grid">${posts
        .map(
          (p, i) => `<div class="tile mine-tile" data-i="${i}">
            <span class="kind">${icon(p.kind)}</span>
            ${p.status === "published" ? "" : `<span class="state">Draft</span>`}
            <span class="cap">${esc(p.title)}</span>
            <button type="button" class="btn secondary edit" aria-label="Edit ${esc(p.title)}">Edit</button>
          </div>`,
        )
        .join("")}</div>`;
  };
  draw();
  view.addEventListener("click", (e) => {
    const tile = (e.target as Element).closest<HTMLElement>(".mine-tile");
    if (!tile) return;
    const i = Number(tile.dataset.i);
    const p = posts[i]!;
    if (!(e.target as Element).closest(".edit")) return p.status === "published" ? open(p.id) : undefined;
    void openEditor(view, p, me.kind, (next) => {
      if (next) posts[i] = { ...p, ...next };
      draw();
    });
  });
}
