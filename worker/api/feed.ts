import type { Db } from "./db";
import { ApiError } from "./errors";
import { listFeedWindow, type Post } from "./posts";
import { rankPosts } from "./rank";

/** The feed ranks the newest WINDOW published posts and pages over that list; older posts are not reachable through it. */
export const FEED = { window: 200, defaultLimit: 20, maxLimit: 50 } as const;

export type FeedItem = Post & { reason: "following" | "ranked" };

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
export async function getFeed(db: Db, o: { nowMs: number; viewer?: string; limit: string | null; cursor: string | null }): Promise<{ posts: FeedItem[]; next: string | null }> {
  const offset = decode(o.cursor);
  const limit = Math.min(FEED.maxLimit, Math.max(1, Math.floor(Number(o.limit)) || FEED.defaultLimit));
  const window = (await listFeedWindow(db, FEED.window, o.viewer)).filter((p) => p.media !== null); // no public media base configured: nothing to show
  const following = new Set<string>();
  if (o.viewer) {
    const { results } = await db.prepare("SELECT followee_id FROM follows WHERE follower_id = ?").bind(o.viewer).all<{ followee_id: string }>();
    for (const r of results) following.add(r.followee_id);
  }
  const ranked = rankPosts(window, { nowMs: o.nowMs, following });
  const page = ranked.slice(offset, offset + limit).map(({ post, reason }) => ({ ...post, reason }));
  return { posts: page, next: offset + limit < ranked.length ? encode(offset + limit) : null };
}
