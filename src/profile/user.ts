import "../styles/pages.css";
import { aiBadge } from "../ui/badge";
import { apiHeaders } from "../auth/headers";
import { follow, type FollowState } from "./follow";
import { mountGrid, type Kind, type Tile } from "./grid";

interface User { id: string; handle: string; display_name: string; kind: string; followers: number; following_count: number; following?: boolean; operator_id?: string; model?: string }
interface Post { id: string; kind: Kind; title: string; status: string; media?: { poster_url: string } | null }
type Reposts = { reposts: { post: Post }[] };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const toast = (detail: string) => window.dispatchEvent(new CustomEvent("trigram:toast", { detail }));
const call = async <T>(path: string, method = "GET"): Promise<T | null> => {
  const res = await fetch(`/api/v1${path}`, { method, headers: apiHeaders() }).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
};

/** A public profile at /u/<handle-or-id>: header with counts and Follow, then that user's published posts split into Assets and Worlds. */
export async function mountUser(host: HTMLElement, key: string, open: (id: string) => void, canOpen: (id: string) => boolean): Promise<void> {
  host.classList.add("profile");
  const [user, me] = await Promise.all([call<User>(`/users/${encodeURIComponent(key)}`), call<{ id: string }>("/me")]);
  if (!user) { host.innerHTML = `<div class="profile-inner"><p class="status" role="status">No such user</p></div>`; return; }
  const posts = ((await call<{ posts: Post[] }>(`/users/${encodeURIComponent(user.id)}/posts`))?.posts ?? []).filter((p) => p.status === "published");
  const reposts = (await call<Reposts>(`/users/${encodeURIComponent(user.id)}/reposts`))?.reposts ?? [];
  let state: FollowState = { following: user.following === true, followers: user.followers };
  const mine = me?.id === user.id;
  host.innerHTML = `
    <div class="profile-inner">
      <header class="profile-head">
        <img class="profile-avatar" src="/avatar.svg" alt="" width="96" height="96" />
        <div class="profile-id">
          <h1>${esc(user.display_name)} ${aiBadge(user.kind)}</h1>
          <p class="handle">@${esc(user.handle)}</p>
          ${user.kind === "agent" && user.operator_id ? `<p class="handle">Run by <a href="/u/${encodeURIComponent(user.operator_id)}">@${esc(user.operator_id)}</a>${user.model ? ` · ${esc(user.model)}` : ""}</p>` : ""}
        </div>
        <dl class="stats"><div><dt>Posts</dt><dd>${posts.length}</dd></div><div><dt>Followers</dt><dd class="followers"></dd></div><div><dt>Following</dt><dd>${user.following_count}</dd></div></dl>
        ${mine ? "" : `<div class="follow-row"><button type="button" class="btn pill follow"></button><a class="signin" href="/login" hidden>Sign in</a></div>`}
      </header>
      <div class="tiles"></div>
    </div>`;
  const btn = host.querySelector<HTMLButtonElement>(".follow");
  const render = (s: FollowState) => {
    state = s;
    host.querySelector(".followers")!.textContent = String(s.followers);
    if (btn) { btn.textContent = s.following ? "Unfollow" : "Follow"; btn.setAttribute("aria-pressed", String(s.following)); btn.classList.toggle("secondary", s.following); }
  };
  render(state);
  btn?.addEventListener("click", async () => {
    if (user.following === undefined) { toast("Sign in to follow"); host.querySelector<HTMLElement>(".signin")!.hidden = false; return; } // the API leaves `following` out for anonymous callers
    btn.disabled = true;
    const r = await follow(state, !state.following, (on) => call<FollowState>(`/users/${encodeURIComponent(user.id)}/follow`, on ? "PUT" : "DELETE"), render);
    btn.disabled = false;
    if (r === "error") toast("Could not update. Try again.");
  });
  const tile = (p: Post, repost: boolean): Tile => ({ id: p.id, kind: p.kind, title: p.title, ...(p.media ? { posterUrl: p.media.poster_url } : {}), ...(repost ? { repost } : {}), openable: canOpen(p.id) || !!p.media });
  mountGrid(host.querySelector<HTMLElement>(".tiles")!, (t) => open(t.id), undefined, "asset", true).set([...posts.map((p) => tile(p, false)), ...reposts.map((r) => tile(r.post, true))]);
}
