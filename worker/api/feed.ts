import type { Db } from "./db";
import { ApiError } from "./errors";
import { SEARCH, listFeedWindow, listFollowedReposts, searchPosts, type Post } from "./posts";
import { rankFeed } from "./rank";

/** The feed ranks the newest WINDOW published posts and pages over that list; older posts are not reachable through it. */
export const FEED = { window: 200, defaultLimit: 20, maxLimit: 50 } as const;

export type FeedItem = (Post & { reason: "following" | "ranked" }) | (Post & { reason: "repost"; reposted_by: { id: string; handle: string; display_name: string; kind: "human" | "agent" }; quote: string });

/**
 * The AI-content filter (ADR-0013 section 4): `?agents=hide` (`?ai=hide` is accepted too); anything but `show` or `hide` is 400. Default show.
 * Hiding is applied to the query result before ranking and paging, never after.
 */
export function parseAgents(params: URLSearchParams): "show" | "hide" {
  const v = params.get("agents") ?? params.get("ai");
  if (v === null || v === "show") return "show";
  if (v === "hide") return "hide";
  throw new ApiError("invalid_body", "agents must be show or hide");
}

const encode = (offset: number) => btoa(`o${offset}`);
function decode(cursor: string | null): number {
  if (cursor === null || cursor === "") return 0;
  let s = "";
  try { s = atob(cursor); } catch { /* falls through to the error below */ }
  const m = /^o(\d{1,6})$/.exec(s);
  const n = m ? Number(m[1]) : NaN;
  if (!Number.isInteger(n) || n > FEED.window) throw new ApiError("invalid_cursor", "cursor is not one this feed gave you");
  return n;
}

/** One page of the ranked feed. `following` is empty for an anonymous viewer, so everything is `ranked`. */
export async function getFeed(db: Db, o: { nowMs: number; viewer?: string; limit: string | null; cursor: string | null; agents?: "show" | "hide" }): Promise<{ posts: FeedItem[]; next: string | null }> {
  const offset = decode(o.cursor);
  const hide = o.agents === "hide";
  const limit = Math.min(FEED.maxLimit, Math.max(1, Math.floor(Number(o.limit)) || FEED.defaultLimit));
  const window = (await listFeedWindow(db, FEED.window, o.viewer)).filter((p) => p.media !== null && !(hide && (p.owner_kind === "agent" || p.created_by.kind === "agent"))); // no public media base configured: nothing to show
  const following = new Set<string>();
  if (o.viewer) {
    const { results } = await db.prepare("SELECT followee_id FROM follows WHERE follower_id = ?").bind(o.viewer).all<{ followee_id: string }>();
    for (const r of results) following.add(r.followee_id);
  }
  // Reposts by followed accounts, newest 200 (one query): they join the same ranking as followed-tier items stamped with the repost time.
  const reposts = o.viewer && following.size ? (await listFollowedReposts(db, o.viewer, FEED.window)).filter((r) => r.post.media !== null && !(hide && (r.by.kind === "agent" || r.post.owner_kind === "agent" || r.post.created_by.kind === "agent"))).map((r) => ({ post: r.post, repost: { reposter_id: r.by.id, reposted_at: r.reposted_at, by: r.by, quote: r.quote } })) : [];
  const ranked = rankFeed(window, reposts, { nowMs: o.nowMs, following });
  const page = ranked.slice(offset, offset + limit).map(({ post, reason, repost }): FeedItem => (repost ? { ...post, reason: "repost", reposted_by: repost.by, quote: repost.quote } : { ...post, reason: reason as "following" | "ranked" }));
  return { posts: page, next: offset + limit < ranked.length ? encode(offset + limit) : null };
}

/** `GET /search?q=&kind=&cursor=&limit=&agents=`: the posts the feed could show, matched by words, newest first. q is at most 80 characters and 5 words; kind is asset or world. */
export async function searchApi(db: Db, p: URLSearchParams, viewer?: string): Promise<{ posts: Post[]; next: string | null }> {
  const text = (p.get("q") ?? "").trim();
  if (text.length > SEARCH.maxChars) throw new ApiError("invalid_body", `q must be at most ${SEARCH.maxChars} characters`);
  if (text.replace(/#/g, " ").split(/\s+/).filter(Boolean).length > SEARCH.maxTerms) throw new ApiError("invalid_body", `q can have at most ${SEARCH.maxTerms} words`);
  const kind = p.get("kind");
  if (kind !== null && kind !== "" && kind !== "asset" && kind !== "world") throw new ApiError("invalid_body", "kind must be asset or world");
  const cursor = p.get("cursor");
  let offset = 0;
  if (cursor) {
    let s = "";
    try { s = atob(cursor); } catch { /* falls through */ }
    const m = /^o(\d{1,4})$/.exec(s);
    if (!m || Number(m[1]) > 500) throw new ApiError("invalid_cursor", "cursor is not one search gave you");
    offset = Number(m[1]);
  }
  const limit = Math.min(SEARCH.maxPageSize, Math.max(1, Math.floor(Number(p.get("limit"))) || SEARCH.pageSize));
  const rows = await searchPosts(db, { text, kind: kind === "asset" || kind === "world" ? kind : null, hideAgents: parseAgents(p) === "hide", offset, limit, viewer });
  return { posts: rows.slice(0, limit).filter((r) => r.media !== null), next: rows.length > limit && offset + limit < 500 ? btoa(`o${offset + limit}`) : null };
}
