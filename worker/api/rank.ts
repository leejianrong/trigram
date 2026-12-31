/** Feed ranking v1 (TRI-17, QUESTIONS.md A5). Pure: no clock, no randomness, no database. */

/**
 * Every tunable in one place. Scores are in "half-lives": a post loses 1 unit per `halfLifeHours` of age,
 * and likes add at most `maxLikeBonus` units, so likes can offset at most `maxLikeBonus * halfLifeHours` hours of age.
 */
export const RANK = {
  /** Age at which a post's recency weight halves. */
  halfLifeHours: 36,
  /** Half-lives gained per ln(1 + likes). 10 likes is about 0.6 half-lives (21 h), 100 likes about 1.15 (41 h). */
  likeWeight: 0.25,
  /** Ceiling on the like bonus: 1.5 half-lives = 54 h, so no like count outranks a post more than ~2.25 days newer. */
  maxLikeBonus: 1.5,
} as const;

export interface Rankable { id: string; owner_id: string; created_at: string; /** Set once the scheduler published it: the post is as new as that, not as its draft. */ published_at?: string | null; likes: number }
export interface Ranked<T extends Rankable> { post: T; reason: "following" | "ranked"; score: number }

export interface ScoreInput { createdAtMs: number; likes: number; followedAuthor: boolean; nowMs: number }

/**
 * Higher is better. 0 for a brand-new post with no likes, falling by 1 per half-life.
 * `followedAuthor` does not change the number: following is a tier in `rankPosts`, not a bonus.
 */
export function scorePost({ createdAtMs, likes, nowMs }: ScoreInput): number {
  const ageH = Math.max(0, nowMs - createdAtMs) / 3_600_000; // clock skew: a future post is new, not better than new
  const bonus = Math.min(RANK.maxLikeBonus, RANK.likeWeight * Math.log1p(Math.max(0, likes)));
  return -ageH / RANK.halfLifeHours + bonus;
}

/** A repost as the ranker sees it: who made it and when. The reposter counts as the author for the following tier, the repost time as the post's age (TRI-62). */
export interface Repost { reposter_id: string; reposted_at: string }
export interface RankedItem<T extends Rankable, R extends Repost> { post: T; reason: "following" | "ranked" | "repost"; score: number; repost?: R }

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The feed: native posts and reposts by followed accounts in one ranking. Followed first (a hard tier; a repost is always in it, since only followed
 * accounts' reposts are fetched), then score, then newest, then id. Each original shows once: a native post by a followed author beats any repost of it,
 * otherwise the best-ranked entry wins (so a repost by a followed account lifts a post the viewer does not follow, and of two reposters the earliest-ranked one is credited).
 */
export function rankFeed<T extends Rankable, R extends Repost>(natives: readonly T[], reposts: readonly { post: T; repost: R }[], { nowMs, following }: { nowMs: number; following: ReadonlySet<string> }): RankedItem<T, R>[] {
  const nativeFollowed = new Set(natives.filter((p) => following.has(p.owner_id)).map((p) => p.id));
  const entries = [
    ...natives.map((post) => ({ post, repost: undefined as R | undefined, followed: following.has(post.owner_id), atMs: Date.parse(post.published_at ?? post.created_at), tie: post.id })),
    ...reposts.filter((r) => !nativeFollowed.has(r.post.id)).map(({ post, repost }) => ({ post, repost: repost as R | undefined, followed: following.has(repost.reposter_id), atMs: Date.parse(repost.reposted_at), tie: `${post.id}/${repost.reposter_id}` })),
  ].map((e) => ({ ...e, score: scorePost({ createdAtMs: e.atMs, likes: e.post.likes, followedAuthor: e.followed, nowMs }) }));
  entries.sort((a, b) => Number(b.followed) - Number(a.followed) || b.score - a.score || b.atMs - a.atMs || cmp(a.tie, b.tie));
  const seen = new Set<string>();
  const out: RankedItem<T, R>[] = [];
  for (const e of entries) {
    if (seen.has(e.post.id)) continue;
    seen.add(e.post.id);
    out.push({ post: e.post, reason: e.repost ? "repost" : e.followed ? "following" : "ranked", score: e.score, ...(e.repost ? { repost: e.repost } : {}) });
  }
  return out;
}

/** Followed authors' posts first (a hard tier), then the rest. Inside a tier: score, then newest, then id. */
export function rankPosts<T extends Rankable>(posts: readonly T[], opts: { nowMs: number; following: ReadonlySet<string> }): Ranked<T>[] {
  return rankFeed<T, Repost>(posts, [], opts).map(({ post, reason, score }) => ({ post, reason: reason as Ranked<T>["reason"], score }));
}
