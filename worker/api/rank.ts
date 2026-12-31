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

export interface Rankable { id: string; owner_id: string; created_at: string; likes: number }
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

/** Followed authors' posts first (a hard tier), then the rest. Inside a tier: score, then newest, then id. */
export function rankPosts<T extends Rankable>(posts: readonly T[], { nowMs, following }: { nowMs: number; following: ReadonlySet<string> }): Ranked<T>[] {
  const rows = posts.map((post) => {
    const followed = following.has(post.owner_id);
    const createdAtMs = Date.parse(post.created_at);
    return { post, createdAtMs, reason: followed ? ("following" as const) : ("ranked" as const), score: scorePost({ createdAtMs, likes: post.likes, followedAuthor: followed, nowMs }) };
  });
  rows.sort((a, b) => Number(b.reason === "following") - Number(a.reason === "following") || b.score - a.score || b.createdAtMs - a.createdAtMs || (a.post.id < b.post.id ? -1 : a.post.id > b.post.id ? 1 : 0));
  return rows.map(({ post, reason, score }) => ({ post, reason, score }));
}
