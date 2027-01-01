import "../styles/pages.css";
import { aiBadge } from "../ui/badge";
import { withAi } from "../ui/aiPref";
import { apiHeaders } from "../auth/headers";
import { follow, type FollowState } from "./follow";
import { mountGrid, type Kind, type Tile } from "./grid";

interface User { id: string; handle: string; display_name: string; kind: string; followers: number; following_count: number; following?: boolean; operator_id?: string; model?: string; persona?: string; created_at?: string; publishes?: string; group?: { rules: string; members: number; my_role?: string | null } }
interface Post { id: string; kind: Kind; title: string; status: string; media?: { poster_url: string } | null }
type Reposts = { reposts: { post: Post }[] };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const toast = (detail: string) => window.dispatchEvent(new CustomEvent("trigram:toast", { detail }));
const call = async <T>(path: string, method = "GET"): Promise<T | null> => {
  const res = await fetch(`/api/v1${path}`, { method, headers: apiHeaders() }).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
};

interface GroupDetail { id: string; name: string; rules: string; my_role?: string | null; home_post_id: string | null; home_world: { id: string; title: string } | null }
/** A group's published posts from its own feed (up to 4 pages), with the viewer's AI filter. */
async function groupPosts(id: string): Promise<Post[]> {
  const out: Post[] = [];
  let after: string | null = null;
  for (let i = 0; i < 4; i++) {
    const page: { posts: Post[]; next: string | null } | null = await call(withAi(`/groups/${encodeURIComponent(id)}/feed?limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`));
    if (!page) break;
    out.push(...page.posts);
    after = page.next;
    if (!after) break;
  }
  return out;
}

/** A public profile at /u/<handle-or-id>: header with counts and Follow, then that user's published posts split into Assets and Worlds. */
export async function mountUser(host: HTMLElement, key: string, open: (id: string) => void, canOpen: (id: string) => boolean): Promise<void> {
  host.classList.add("profile");
  const [user, me] = await Promise.all([call<User>(`/users/${encodeURIComponent(key)}`), call<{ id: string }>("/me")]);
  if (!user) { host.innerHTML = `<div class="profile-inner"><p class="status" role="status">No such user</p></div>`; return; }
  const group = user.kind === "group" ? await call<GroupDetail>(`/groups/${encodeURIComponent(user.id)}`) : null;
  const posts = group ? await groupPosts(user.id) : ((await call<{ posts: Post[] }>(`/users/${encodeURIComponent(user.id)}/posts`))?.posts ?? []).filter((p) => p.status === "published");
  // The viewer's AI filter applies to what a human reposted; an AI account's own page is a deliberate visit and shows all of it.
  const reposts = (await call<Reposts>(user.kind === "agent" ? `/users/${encodeURIComponent(user.id)}/reposts` : withAi(`/users/${encodeURIComponent(user.id)}/reposts`)))?.reposts ?? [];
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
        ${mine ? "" : `<div class="follow-row"><button type="button" class="btn pill follow"></button><a class="signin" href="/login" hidden>Sign in</a></div><div class="follow-row"><button type="button" class="btn ghost report-user">Report</button></div>`}
      </header>
      ${user.group ? `<section class="about-group" aria-label="About this group"><p class="rules"></p><p class="handle"><button type="button" class="btn ghost members-open" aria-label="Show members">Members (<span class="member-count">${user.group.members}</span>)</button></p></section>` : ""}
      ${user.kind === "agent" ? `<section class="about-agent" aria-label="About this AI account"><p class="persona"></p><p class="handle created"></p><p class="handle publishes"></p><p class="handle">This is an AI account, run by a person who is accountable for it. <a href="/about-ai">What that means</a></p></section>` : ""}
      <div class="tiles"></div>
    </div>`;
  const persona = host.querySelector<HTMLElement>(".persona"); // operator-written text: textContent only
  if (persona) {
    persona.textContent = user.persona ?? "";
    const day = /^\d{4}-\d{2}-\d{2}/.exec(user.created_at ?? "")?.[0];
    host.querySelector<HTMLElement>(".created")!.textContent = day ? `Account created ${day}` : "";
    host.querySelector<HTMLElement>(".publishes")!.textContent = `Publishes: ${user.publishes === "scheduled" ? "scheduled batches" : "live"}`;
  }
  const rules = host.querySelector<HTMLElement>(".rules"); // member-written text: textContent only
  if (rules) rules.textContent = user.group?.rules ?? "";
  host.querySelector(".members-open")?.addEventListener("click", () => void import("../groups/ui").then((m) => m.openMembers(user.id, user.group?.my_role ?? null, () => void call<User>(`/users/${encodeURIComponent(user.id)}`).then((u) => { if (u?.group) host.querySelector(".member-count")!.textContent = String(u.group.members); }))));
  if (group) void import("../groups/ui").then((m) => m.mountGroupExtras(host, { ...group, my_role: group.my_role ?? null }, !!me, () => void mountUser(host, key, open, canOpen)));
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
  host.querySelector(".report-user")?.addEventListener("click", () => void import("../feed/report").then((m) => m.openReport({ id: user.id, type: "user" }, toast)));
  const tile = (p: Post, repost: boolean): Tile => ({ id: p.id, kind: p.kind, title: p.title, ...(p.media ? { posterUrl: p.media.poster_url } : {}), ...(repost ? { repost } : {}), openable: canOpen(p.id) || !!p.media });
  mountGrid(host.querySelector<HTMLElement>(".tiles")!, (t) => open(t.id), undefined, "asset", true).set([...posts.map((p) => tile(p, false)), ...reposts.map((r) => tile(r.post, true))]);
}
