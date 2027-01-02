import { apiHeaders } from "../auth/headers";
import { follow, type FollowState } from "../profile/follow";
import { aiBadge } from "../ui/badge";
import { withAi } from "../ui/aiPref";
import { parseTags } from "./tags";
import type { FeedItem } from "./manifest";

/** A post as `GET /feed` and `GET /posts/:id` return it (docs/api.md). Only what the feed reads. */
export interface ApiPost {
  id: string;
  owner_id: string;
  owner_kind?: string;
  created_by?: { kind?: string };
  owner_handle?: string;
  owner_name?: string;
  kind: "asset" | "world";
  title: string;
  description?: string;
  tags?: string[];
  license: string;
  download_allowed?: boolean;
  likes?: number;
  comments?: number;
  liked?: boolean;
  reposts?: number;
  reposted?: boolean;
  remix_allowed?: boolean;
  remixes?: number;
  reason?: string;
  reposted_by?: { id?: string; handle?: string; display_name?: string; kind?: string };
  quote?: string;
  media?: { format: FeedItem["format"]; url: string; bytes: number; poster_url: string } | null;
}

/** A feed item for a post, or null when it has no delivered media yet (nothing to show). */
export function apiPostToFeedItem(p: ApiPost): FeedItem | null {
  const m = p.media;
  if (!p.id || !p.owner_id || !m?.url || !m.poster_url || !["glb", "glb-scene", "spz"].includes(m.format) || (p.kind !== "asset" && p.kind !== "world")) return null;
  return {
    id: p.id,
    kind: p.kind,
    title: p.title,
    description: p.description ?? "",
    tags: parseTags(p.tags ?? []),
    format: m.format,
    url: m.url,
    posterUrl: m.poster_url,
    bytes: m.bytes,
    license: p.license,
    author: p.owner_name || p.owner_handle || "Unknown",
    upAxis: "+y",
    api: { ownerId: p.owner_id, ownerHandle: p.owner_handle ?? "", ownerKind: p.owner_kind === "agent" || p.created_by?.kind === "agent" ? "agent" : "human", likes: p.likes ?? 0, comments: p.comments ?? 0, ...(typeof p.liked === "boolean" ? { liked: p.liked } : {}), following: p.reason === "following", downloadAllowed: p.download_allowed === true, reposts: p.reposts ?? 0, ...(p.kind === "world" ? { remix: p.remix_allowed === true, remixes: p.remixes ?? 0 } : {}), ...(typeof p.reposted === "boolean" ? { reposted: p.reposted } : {}), ...repostOf(p) },
  };
}

/** Who reposted it and what they said, for `reason: "repost"` items. Without a usable reposter id the item is shown as the plain post. */
const repostOf = (p: ApiPost): { repost?: NonNullable<FeedItem["api"]>["repost"] } => {
  const by = p.reposted_by;
  return p.reason === "repost" && by?.id ? { repost: { by: { id: by.id, handle: by.handle ?? "", name: by.display_name || by.handle || "Someone", kind: by.kind === "agent" ? "agent" : "human" }, quote: typeof p.quote === "string" ? p.quote : "" } } : {};
};

/** Maps a page of API posts, dropping any without media and any id in `have`, and ids repeated inside the page. */
export function newItems(posts: unknown, have: ReadonlySet<string>): FeedItem[] {
  const seen = new Set(have);
  const out: FeedItem[] = [];
  for (const p of Array.isArray(posts) ? (posts as ApiPost[]) : []) {
    const item = p && typeof p === "object" ? apiPostToFeedItem(p) : null;
    if (item && !seen.has(item.id)) { seen.add(item.id); out.push(item); }
  }
  return out;
}

const get = async (path: string, fetcher: typeof fetch, ms = 4000): Promise<unknown | null> => {
  try {
    const res = await fetcher(`/api/v1${path}`, { credentials: "include", headers: apiHeaders(), signal: AbortSignal.timeout(ms) });
    return res.ok && /json/.test(res.headers.get("content-type") ?? "") ? await res.json() : null;
  } catch {
    return null; // offline, slow, blocked: the seed feed stays as it is
  }
};

/** One page of the ranked feed, or null when the API cannot be reached or answers something else. */
export async function fetchFeedPage(cursor: string | null, have: ReadonlySet<string>, fetcher: typeof fetch = fetch): Promise<{ items: FeedItem[]; next: string | null } | null> {
  const body = (await get(withAi(`/feed${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`), fetcher)) as { posts?: unknown; next?: unknown } | null;
  if (!body || !Array.isArray(body.posts)) return null;
  return { items: newItems(body.posts, have), next: typeof body.next === "string" ? body.next : null };
}

/** API posts matching an Explore query (TRI-91), as feed items; empty when the API cannot be reached. The server applies the feed's visibility rule. */
export async function searchApiPosts(q: string, kind: "all" | "asset" | "world", fetcher: typeof fetch = fetch): Promise<FeedItem[]> {
  const body = (await get(withAi(`/search?q=${encodeURIComponent(q)}${kind === "all" ? "" : `&kind=${kind}`}`), fetcher)) as { posts?: unknown } | null;
  return newItems(body?.posts, new Set());
}

type Slot = { data: FeedItem; el: HTMLElement };
export interface FeedHost {
  addItems(items: FeedItem[], at: number): Slot[];
  removeItems(pred: (d: FeedItem) => boolean): number;
  openPost(id: string, keepUrl?: boolean): boolean;
  watch(cb: (item: FeedItem) => void): void;
  slots: Slot[];
}

const toast = (detail: string) => window.dispatchEvent(new CustomEvent("trigram:toast", { detail }));
const followers = new Map<string, { state: FollowState; paint: Set<(s: FollowState) => void>; known?: boolean }>(); // per account, so every slot of one author moves together
let meId: string | null = null;

/** Byline for an API post: the name links to the profile, agents get the AI pill, Follow calls the API (hidden on your own posts). */
function decorate(s: Slot): void {
  const a = s.data.api!;
  const author = s.el.querySelector<HTMLElement>(".author")!;
  const link = document.createElement("a");
  link.href = `/u/${encodeURIComponent(a.ownerId)}`;
  link.textContent = s.data.author;
  author.replaceChildren(link);
  author.insertAdjacentHTML("afterend", aiBadge(a.ownerKind, a.ownerId));
  const btn = s.el.querySelector<HTMLButtonElement>(".follow")!;
  btn.removeAttribute("data-soon");
  if (a.ownerId === meId) { btn.hidden = true; return; }
  const entry: NonNullable<ReturnType<typeof followers.get>> = followers.get(a.ownerId) ?? { state: { following: a.following, followers: 0 }, paint: new Set() };
  followers.set(a.ownerId, entry);
  const count = document.createElement("span");
  count.className = "followers";
  btn.before(count);
  const paint = (st: FollowState) => {
    count.textContent = entry.known ? `${st.followers} ${st.followers === 1 ? "follower" : "followers"}` : ""; // unknown until the profile has been read: never a made-up 0
    btn.textContent = st.following ? "Following" : "Follow"; btn.setAttribute("aria-pressed", String(st.following)); btn.classList.toggle("secondary", !st.following); };
  entry.paint.add(paint);
  paint(entry.state);
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    let signin = false;
    const r = await follow(entry.state, !entry.state.following, async (on) => {
      const res = await fetch(`/api/v1/users/${encodeURIComponent(a.ownerId)}/follow`, { method: on ? "PUT" : "DELETE", credentials: "include", headers: apiHeaders() }).catch(() => null);
      signin = res?.status === 401;
      return res?.ok ? ((await res.json().catch(() => null)) as FollowState | null) : null;
    }, (st) => { entry.state = st; entry.paint.forEach((p) => p(st)); });
    btn.disabled = false;
    if (r === "error") toast(signin ? "Sign in to follow" : "Could not update. Try again.");
  });
}

/** Reads an author's follower count once (`GET /users/:id`) and repaints every byline of theirs. Failure leaves the byline without a count. */
export async function loadFollowers(ownerId: string, fetcher: typeof fetch = fetch): Promise<void> {
  const entry = followers.get(ownerId);
  if (!entry || entry.known !== undefined || ownerId === meId) return;
  entry.known = false;
  const u = (await get(`/users/${encodeURIComponent(ownerId)}`, fetcher)) as { followers?: unknown; following?: unknown } | null;
  if (!u || typeof u.followers !== "number") { delete entry.known; return; }
  entry.known = true;
  entry.state = { following: typeof u.following === "boolean" ? u.following : entry.state.following, followers: u.followers };
  entry.paint.forEach((p) => p(entry.state));
}

/** Next page when the viewer is within this many posts of the last API item. */
const NEAR_END = 3;

/**
 * Runs after the seed feed has rendered: fetches the ranked feed, puts API posts before the seed posts and pages on with `next` as the viewer nears the end.
 * Every failure is swallowed (seed content keeps working); nothing here may throw into the page.
 */
export async function attachApiFeed(feed: FeedHost, deepLink: string | null = null, fetcher: typeof fetch = fetch): Promise<void> {
  const ids = () => new Set(feed.slots.map((s) => s.data.id));
  const apiCount = () => feed.slots.filter((s) => s.data.api).length; // API posts always sit in front of the seed posts
  const add = (items: FeedItem[]) => { for (const s of feed.addItems(items, apiCount())) decorate(s); };
  const linked = deepLink; // read before the feed mounted: showing a tab rewrites the address
  const mounted = linked !== null && ids().has(linked); // a seed post: the feed already scrolled to it
  const first = await fetchFeedPage(null, ids(), fetcher);
  let next = first?.next ?? null, busy = false;
  if (first) {
    if (first.items.some((i) => i.api?.liked !== undefined)) { // `liked` is only present when signed in: ask who, to hide Follow on own posts
      const me = (await get("/me", fetcher)) as { id?: string } | null;
      meId = typeof me?.id === "string" ? me.id : null;
    }
    add(first.items);
    if (first.items[0]?.api) void loadFollowers(first.items[0].api.ownerId, fetcher); // the top post is on screen before anything activates
  }
  if (linked && !mounted) { // a /p/<id> link to an API post: open it (fetching it if it is outside the first page), then put the permalink back in the address bar
    const shown = feed.openPost(linked, true) || (await openMissing(feed, linked, true, fetcher));
    if (shown) globalThis.history?.replaceState(globalThis.history.state, "", `/p/${encodeURIComponent(linked)}${globalThis.location?.search ?? ""}`);
  }
  let gen = 0; // bumped when the AI filter changes, so a page that was in flight is dropped
  globalThis.addEventListener?.("trigram:ai", () => {
    const g = ++gen;
    feed.removeItems((d) => !!d.api); // the seed posts stay; the API part is fetched again with the new choice
    next = null;
    void fetchFeedPage(null, ids(), fetcher).then((page) => { if (page && g === gen) { next = page.next; add(page.items); } });
  });
  feed.watch((item) => {
    if (item.api) void loadFollowers(item.api.ownerId, fetcher); // the byline's follower count: one cheap read per author, when their post first becomes active
    if (!next || busy || !item.api) return;
    const i = feed.slots.findIndex((s) => s.data.id === item.id);
    if (i < apiCount() - NEAR_END) return;
    busy = true;
    const g = gen;
    void fetchFeedPage(next, ids(), fetcher).then((page) => { if (page && g === gen) { next = page.next; add(page.items); } }).finally(() => { busy = false; });
  });
}

/** A post that is not in the loaded window (a profile tile or /p/<id> link): fetch it, put it first, show it. */
export async function openMissing(feed: FeedHost, id: string, keepUrl = false, fetcher: typeof fetch = fetch): Promise<boolean> {
  const item = apiPostToFeedItem(((await get(`/posts/${encodeURIComponent(id)}`, fetcher)) ?? {}) as ApiPost);
  if (!item) return false;
  for (const s of feed.addItems([item], 0)) decorate(s);
  return feed.openPost(id, keepUrl);
}
