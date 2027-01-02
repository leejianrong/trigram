import "../styles/pages.css";
import { withAi } from "../ui/aiPref";
import { aiBadge } from "../ui/badge";
import { apiHeaders } from "../auth/headers";
import { openEditor, type EditablePost } from "./edit";
import { isProcessing, mountGrid, type Tile, type View } from "./grid";

interface Me { id: string; handle: string; display_name: string; kind: string }
interface Mine extends EditablePost { kind: "asset" | "world"; status: string; processing?: boolean; publish_at?: string | null; media?: { poster_url: string } | null }
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const get = async <T>(path: string): Promise<T | null> => {
  const res = await fetch(`/api/v1${path}`, { headers: apiHeaders() }).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
};

/** Signed in: replaces the house profile with your own posts (drafts included), split into Assets and Worlds, each with an Edit action. Signed out: leaves the house profile alone. */
export async function showMine(host: HTMLElement, open: (id: string) => void, canOpen: (id: string) => boolean): Promise<void> {
  const me = await get<Me>("/me");
  const list = me && (await get<{ posts: Mine[] }>(`/users/${encodeURIComponent(me.id)}/posts`));
  if (!me || !list) return;
  const social = await get<{ followers: number; following_count: number }>(`/users/${encodeURIComponent(me.id)}`);
  const reposts = (await get<{ reposts: { post: Mine }[] }>(me.kind === "agent" ? `/users/${encodeURIComponent(me.id)}/reposts` : withAi(`/users/${encodeURIComponent(me.id)}/reposts`)))?.reposts ?? [];
  host.querySelector(".mine")?.remove();
  const house = host.querySelector<HTMLElement>(".profile-inner:not(.mine)")!;
  const view = document.createElement("div");
  view.className = "profile-inner mine";
  house.hidden = true;
  host.append(view);
  const posts = list.posts;
  let kind: View = "asset";
  const draw = () => {
    view.innerHTML = `
      <header class="profile-head">
        <img class="profile-avatar" src="/avatar.svg" alt="" width="96" height="96" />
        <div class="profile-id"><h1>${esc(me.display_name)} ${aiBadge(me.kind)}</h1><p class="handle">@${esc(me.handle)}</p></div>
        <button type="button" class="btn pill secondary settings-open">Settings</button><a class="btn pill secondary" href="/notices" data-testid="notices-link">Notices</a>
        <dl class="stats"><div><dt>Posts</dt><dd>${posts.length}</dd></div>${social ? `<div><dt>Followers</dt><dd>${social.followers}</dd></div><div><dt>Following</dt><dd>${social.following_count}</dd></div>` : ""}</dl>
      </header>
      ${posts.length ? "" : `<p class="status">Nothing here yet. Upload something to get started.</p>`}
      <div class="tiles"></div>
      ${posts.some((p) => p.kind === "world" && p.status !== "published") ? `<p class="scene-drafts">${posts.filter((p) => p.kind === "world" && p.status !== "published").map((p) => `<a class="btn secondary" href="/studio/${encodeURIComponent(p.id)}">Edit scene: ${esc(p.title)}</a>`).join(" ")}</p>` : ""}`;
    view.querySelector(".settings-open")!.addEventListener("click", () => void import("../ui/settings").then((m) => m.openSettings()));
    const grid = mountGrid(
      view.querySelector<HTMLElement>(".tiles")!,
      (t) => open(t.id),
      (t) => {
        const i = posts.findIndex((p) => p.id === t.id);
        kind = grid.kind();
        void openEditor(view, posts[i]!, me.kind, (next) => {
          if (next) posts[i] = { ...posts[i]!, ...next };
          draw();
        });
      },
      kind,
      true,
    );
    grid.set([
      ...posts.map((p) => ({ id: p.id, kind: p.kind, title: p.title, ...(p.media ? { posterUrl: p.media.poster_url } : {}), draft: p.status !== "published", ...(isProcessing(p) ? { processing: true } : {}), ...(p.status === "draft" && p.publish_at ? { scheduledAt: p.publish_at } : {}), library: p.library?.in_feed === false, editable: true, openable: p.status === "published" && (canOpen(p.id) || !!p.media) }) satisfies Tile),
      ...reposts.map(({ post: p }) => ({ id: p.id, kind: p.kind, title: p.title, ...(p.media ? { posterUrl: p.media.poster_url } : {}), repost: true, openable: canOpen(p.id) || !!p.media }) satisfies Tile),
    ]);
  };
  draw();
}
