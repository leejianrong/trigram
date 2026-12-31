import { describe, expect, it } from "vitest";
import { RANK, rankFeed, rankPosts, scorePost } from "../../worker/api/rank";

const NOW = Date.parse("2026-06-10T12:00:00Z");
const H = 3_600_000;
const post = (id: string, owner: string, ageH: number, likes = 0) => ({ id, owner_id: owner, created_at: new Date(NOW - ageH * H).toISOString(), likes });
const order = (posts: ReturnType<typeof post>[], following: string[] = []) => rankPosts(posts, { nowMs: NOW, following: new Set(following) }).map((r) => r.post.id);

describe("scorePost", () => {
  const s = (ageH: number, likes = 0, followedAuthor = false) => scorePost({ createdAtMs: NOW - ageH * H, likes, followedAuthor, nowMs: NOW });
  it("loses one half-life unit per half-life of age", () => {
    expect(s(0) - s(RANK.halfLifeHours)).toBeCloseTo(1, 9);
  });
  it("likes have diminishing returns and a cap", () => {
    expect(s(0, 10) - s(0, 0)).toBeGreaterThan(s(0, 20) - s(0, 10));
    expect(s(0, 1e9)).toBe(RANK.maxLikeBonus);
  });
  it("a future timestamp (clock skew) counts as brand new", () => {
    expect(scorePost({ createdAtMs: NOW + 5 * H, likes: 0, followedAuthor: false, nowMs: NOW })).toBe(0);
  });
});

describe("rankPosts", () => {
  it("a followed creator's new post is first", () => {
    expect(order([post("hot", "x", 1, 500), post("new", "f", 0)], ["f"])).toEqual(["new", "hot"]);
  });
  it("a followed old post still comes before a non-followed new one", () => {
    expect(order([post("new", "x", 0, 50), post("old", "f", 24 * 30)], ["f"])).toEqual(["old", "new"]);
  });
  it("tags the reason", () => {
    const r = rankPosts([post("a", "f", 1), post("b", "x", 0)], { nowMs: NOW, following: new Set(["f"]) });
    expect(r.map((x) => x.reason)).toEqual(["following", "ranked"]);
  });
  it("without follows everything is ranked", () => {
    expect(rankPosts([post("a", "x", 1)], { nowMs: NOW, following: new Set() })[0]!.reason).toBe("ranked");
  });
  it("recency beats likes for a modestly newer post", () => {
    expect(order([post("liked", "x", 50, 20), post("fresh", "y", 1, 0)])).toEqual(["fresh", "liked"]);
  });
  it("likes break near-ties", () => {
    expect(order([post("plain", "x", 2, 0), post("liked", "y", 3, 8)])).toEqual(["liked", "plain"]);
  });
  it("likes cannot dominate: a huge count does not beat a post several days newer", () => {
    const capDays = (RANK.maxLikeBonus * RANK.halfLifeHours) / 24;
    expect(capDays).toBeLessThanOrEqual(3);
    expect(order([post("viral", "x", 24 * 6, 1e9), post("new", "y", 0)])).toEqual(["new", "viral"]);
  });
  it("is deterministic and breaks exact ties by newest then id", () => {
    const a = post("b", "x", 5), b = post("a", "y", 5), c = post("c", "z", 4, 0);
    const fwd = order([a, b, c]);
    expect(order([c, b, a])).toEqual(fwd);
    expect(fwd).toEqual(["c", "a", "b"]);
  });
  it("orders within the followed tier by score", () => {
    expect(order([post("old", "f", 100), post("new", "g", 1)], ["f", "g"])).toEqual(["new", "old"]);
  });
  it("does not mutate its input", () => {
    const input = [post("a", "x", 9), post("b", "x", 1)];
    order(input);
    expect(input.map((p) => p.id)).toEqual(["a", "b"]);
  });
});

describe("rankFeed (reposts, TRI-62)", () => {
  const rp = (p: ReturnType<typeof post>, by: string, ageH: number) => ({ post: p, repost: { reposter_id: by, reposted_at: new Date(NOW - ageH * H).toISOString() } });
  const run = (natives: ReturnType<typeof post>[], reposts: ReturnType<typeof rp>[], following: string[]) => rankFeed(natives, reposts, { nowMs: NOW, following: new Set(following) });
  const ids = (r: ReturnType<typeof run>) => r.map((x) => `${x.post.id}:${x.reason}${x.repost ? `@${x.repost.reposter_id}` : ""}`);

  it("a repost by a followed account joins the followed tier, aged by the repost time not the post's", () => {
    const old = post("old", "z", 24 * 30);
    expect(ids(run([post("new", "x", 0)], [rp(old, "f", 1)], ["f"]))).toEqual(["old:repost@f", "new:ranked"]);
  });
  it("is ordered by repost time inside the tier", () => {
    const a = post("a", "x", 100), b = post("b", "y", 200);
    expect(ids(run([], [rp(a, "f", 5), rp(b, "f", 1)], ["f"]))).toEqual(["b:repost@f", "a:repost@f"]);
  });
  it("a native post by a followed author wins over a repost of it, even a fresher one", () => {
    const p = post("p", "a", 30);
    expect(ids(run([p], [rp(p, "f", 0)], ["a", "f"]))).toEqual(["p:following"]);
  });
  it("a native post by someone not followed yields to a followed reposter's item", () => {
    const p = post("p", "a", 1);
    expect(ids(run([p], [rp(p, "f", 2)], ["f"]))).toEqual(["p:repost@f"]);
  });
  it("two reposters of one original give one item, from the earliest-ranked", () => {
    const p = post("p", "a", 50);
    expect(ids(run([], [rp(p, "f1", 9), rp(p, "f2", 3)], ["f1", "f2"]))).toEqual(["p:repost@f2"]);
  });
  it("is deterministic whatever the input order, including exact ties", () => {
    const p = post("p", "a", 50), q = post("q", "b", 50);
    const reps = [rp(p, "f2", 4), rp(p, "f1", 4), rp(q, "f1", 4)];
    const want = ids(run([], reps, ["f1", "f2"]));
    expect(ids(run([], [...reps].reverse(), ["f1", "f2"]))).toEqual(want);
    expect(want).toEqual(["p:repost@f1", "q:repost@f1"]);
  });
  it("rankPosts without reposts is unchanged", () => {
    expect(rankPosts([post("a", "f", 1), post("b", "x", 0)], { nowMs: NOW, following: new Set(["f"]) }).map((x) => x.post.id)).toEqual(["a", "b"]);
  });
});
