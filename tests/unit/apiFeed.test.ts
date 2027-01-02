import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiPostToFeedItem, attachApiFeed, fetchFeedPage, newItems, openMissing, type ApiPost, type FeedHost } from "../../src/feed/apiFeed";
import type { FeedItem } from "../../src/feed/manifest";

const media = { format: "glb" as const, url: "https://m.test/media/a/m/model.glb", bytes: 900, poster_url: "https://m.test/media/a/m/poster.webp" };
const post = (id: string, over: Partial<ApiPost> = {}): ApiPost => ({ id, owner_id: "u1", owner_kind: "human", owner_handle: "ana", owner_name: "Ana", kind: "asset", title: `Post ${id}`, description: "d", tags: ["Brass"], license: "CC0-1.0", likes: 3, comments: 1, reason: "ranked", media, ...over });
const seedItem = (id: string): FeedItem => ({ id, kind: "asset", title: id, description: "", tags: [], format: "glb", url: "u", posterUrl: "p", bytes: 1, license: "CC0-1.0", author: "Trigram", upAxis: "+y" });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" }, ...init });

describe("apiPostToFeedItem", () => {
  it("maps a post to the feed's item shape", () => {
    expect(apiPostToFeedItem(post("a", { liked: true, reason: "following", owner_kind: "agent" }))).toEqual({
      id: "a", kind: "asset", title: "Post a", description: "d", tags: ["brass"], format: "glb", url: media.url, posterUrl: media.poster_url, bytes: 900, license: "CC0-1.0", author: "Ana", upAxis: "+y",
      api: { ownerId: "u1", ownerHandle: "ana", ownerKind: "agent", likes: 3, comments: 1, liked: true, following: true, downloadAllowed: false, reposts: 0 },
    });
  });
  it("leaves liked out for an anonymous viewer and falls back to the handle for the name", () => {
    const item = apiPostToFeedItem(post("a", { owner_name: "" }))!;
    expect("liked" in item.api!).toBe(false);
    expect(item.author).toBe("ana");
  });
  it("is null without usable media or with an unknown kind or format", () => {
    expect(apiPostToFeedItem(post("a", { media: null }))).toBeNull();
    expect(apiPostToFeedItem(post("a", { media: undefined }))).toBeNull();
    expect(apiPostToFeedItem(post("a", { media: { ...media, format: "obj" as never } }))).toBeNull();
    expect(apiPostToFeedItem(post("a", { kind: "scene" as never }))).toBeNull();
  });
});

describe("apiPostToFeedItem reposts (TRI-62)", () => {
  const by = { id: "u2", handle: "bob", display_name: "Bob", kind: "agent" };
  it("carries the count and the viewer's state, and keeps the original's credit", () => {
    const item = apiPostToFeedItem(post("a", { reposts: 4, reposted: true }))!;
    expect(item.api).toMatchObject({ reposts: 4, reposted: true, ownerHandle: "ana" });
    expect(item.api!.repost).toBeUndefined();
    expect("reposted" in apiPostToFeedItem(post("a", {}))!.api!).toBe(false); // anonymous: left out
  });
  it("maps a repost item: who, their kind and the quote", () => {
    const item = apiPostToFeedItem(post("a", { reason: "repost", reposted_by: by, quote: "<b>hi</b>" }))!;
    expect(item.author).toBe("Ana");
    expect(item.api).toMatchObject({ ownerId: "u1", following: false, repost: { by: { id: "u2", handle: "bob", name: "Bob", kind: "agent" }, quote: "<b>hi</b>" } });
  });
  it("a repost without a usable reposter is shown as a plain post", () => {
    expect(apiPostToFeedItem(post("a", { reason: "repost" }))!.api!.repost).toBeUndefined();
    expect(apiPostToFeedItem(post("a", { reason: "repost", reposted_by: { handle: "x" } }))!.api!.repost).toBeUndefined();
    expect(apiPostToFeedItem(post("a", { reason: "repost", reposted_by: by }))!.api!.repost!.quote).toBe("");
  });
});

describe("newItems", () => {
  it("drops unready posts, ids already in the feed and repeats, and keeps the server's order", () => {
    const got = newItems([post("b"), post("x", { media: null }), post("a"), post("b"), null, 5, post("c")], new Set(["a"]));
    expect(got.map((i) => i.id)).toEqual(["b", "c"]);
  });
  it("tolerates a body that is not a list", () => expect(newItems({ nope: 1 }, new Set())).toEqual([]));
});

describe("fetchFeedPage", () => {
  beforeEach(() => vi.stubGlobal("localStorage", { getItem: () => null }));
  afterEach(() => vi.unstubAllGlobals());
  it("sends credentials and the cursor, and returns items with the next cursor", async () => {
    const f = vi.fn<typeof fetch>(async () => json({ posts: [post("a")], next: "c2" }));
    expect(await fetchFeedPage("c1", new Set(), f as never)).toMatchObject({ items: [{ id: "a" }], next: "c2" });
    expect(String(f.mock.calls[0]![0])).toBe("/api/v1/feed?cursor=c1");
    expect(f.mock.calls[0]![1]).toMatchObject({ credentials: "include" });
  });
  it("is null on network failure, an error status, HTML or a broken body, without throwing", async () => {
    expect(await fetchFeedPage(null, new Set(), (async () => { throw new TypeError("offline"); }) as never)).toBeNull();
    expect(await fetchFeedPage(null, new Set(), (async () => json({ error: {} }, { status: 401 })) as never)).toBeNull();
    expect(await fetchFeedPage(null, new Set(), (async () => new Response("<html>", { headers: { "content-type": "text/html" } })) as never)).toBeNull();
    expect(await fetchFeedPage(null, new Set(), (async () => json({ posts: "x" })) as never)).toBeNull();
  });
  it("an empty feed is a page with no items and no next", async () => expect(await fetchFeedPage(null, new Set(), (async () => json({ posts: [], next: null })) as never)).toEqual({ items: [], next: null }));
});

/** A feed host over a plain array, enough to check order, dedupe and paging without a DOM. */
function fakeHost(seed: string[]) {
  const slots = seed.map((id) => ({ data: seedItem(id), el: {} as HTMLElement }));
  let watcher: ((i: FeedItem) => void) | undefined;
  const opened: string[] = [];
  const host: FeedHost = {
    slots,
    addItems(items, at) {
      const fresh = items.filter((d) => !slots.some((s) => s.data.id === d.id)).map((data) => ({ data, el: {} as HTMLElement }));
      slots.splice(at, 0, ...fresh);
      return []; // no DOM: the byline is not decorated here
    },
    removeItems(pred) { const keep = slots.filter((s) => !pred(s.data)); const n = slots.length - keep.length; slots.splice(0, slots.length, ...keep); return n; },
    openPost: (id) => { opened.push(id); return slots.some((s) => s.data.id === id); },
    watch: (cb) => { watcher = cb; },
  };
  return { host, ids: () => slots.map((s) => s.data.id), activate: (id: string) => watcher?.(slots.find((s) => s.data.id === id)!.data), opened };
}

describe("attachApiFeed", () => {
  beforeEach(() => { vi.stubGlobal("location", { pathname: "/" }); vi.stubGlobal("localStorage", { getItem: () => null }); });
  afterEach(() => vi.unstubAllGlobals());

  it("puts API posts first in server order, seed after, deduped by id", async () => {
    const h = fakeHost(["seed-1", "seed-2"]);
    await attachApiFeed(h.host, null, (async () => json({ posts: [post("a"), post("seed-2"), post("b")], next: null })) as never);
    expect(h.ids()).toEqual(["a", "b", "seed-1", "seed-2"]);
  });
  it("leaves the seed feed alone when the API fails, is empty or answers 401", async () => {
    for (const f of [async () => { throw new Error("offline"); }, async () => json({ posts: [], next: null }), async () => json({}, { status: 401 })]) {
      const h = fakeHost(["seed-1"]);
      await attachApiFeed(h.host, null, f as never);
      expect(h.ids()).toEqual(["seed-1"]);
    }
  });
  it("fetches the next page by cursor near the end of the API items, inserted after them and before the seed", async () => {
    const h = fakeHost(["seed-1"]);
    const urls: string[] = [];
    const f = async (u: RequestInfo | URL) => {
      urls.push(String(u));
      return String(u).includes("cursor=c2") ? json({ posts: [post("d"), post("e")], next: null }) : json({ posts: [post("a"), post("b"), post("c")], next: "c2" });
    };
    await attachApiFeed(h.host, null, f as never);
    h.activate("seed-1"); // not an API post: no request
    h.activate("a"); // three API posts, near the end already
    await vi.waitFor(() => expect(h.ids()).toEqual(["a", "b", "c", "d", "e", "seed-1"]));
    expect(urls).toEqual(["/api/v1/feed", "/api/v1/feed?cursor=c2"]);
    h.activate("e"); // next is null now: no third request
    expect(urls).toHaveLength(2);
  });
  it("does not page while far from the end", async () => {
    const h = fakeHost([]);
    const urls: string[] = [];
    const first = Array.from({ length: 8 }, (_, i) => post(`p${i}`));
    await attachApiFeed(h.host, null, (async (u: string) => (urls.push(u), json({ posts: first, next: "c2" }))) as never);
    h.activate("p0");
    h.activate("p4");
    expect(urls).toHaveLength(1);
    h.activate("p5");
    await vi.waitFor(() => expect(urls).toHaveLength(2));
  });
  it("a deep link to a post outside the first page fetches it, puts it first and opens it, then restores the permalink", async () => {
    const replaced: unknown[][] = [];
    vi.stubGlobal("location", { pathname: "/assets", search: "?x=1" }); // the feed already rewrote the address
    vi.stubGlobal("history", { state: null, replaceState: (...a: unknown[]) => replaced.push(a) });
    const h = fakeHost(["seed-1"]);
    const f = async (u: RequestInfo | URL) => (String(u) === "/api/v1/posts/zzz" ? json(post("zzz")) : json({ posts: [post("a")], next: null }));
    await attachApiFeed(h.host, "zzz", f as never);
    expect(h.ids()).toEqual(["zzz", "a", "seed-1"]);
    expect(h.opened.at(-1)).toBe("zzz");
    expect(replaced).toEqual([[null, "", "/p/zzz?x=1"]]);
  });
  it("a deep link that cannot be found (404) neither throws nor adds anything", async () => {
    const h = fakeHost(["seed-1"]);
    const f = async (u: RequestInfo | URL) => (String(u).startsWith("/api/v1/posts/") ? json({ error: {} }, { status: 404 }) : json({ posts: [post("a")], next: null }));
    await attachApiFeed(h.host, "gone", f as never);
    expect(h.ids()).toEqual(["a", "seed-1"]);
  });
});

describe("the AI filter (TRI-87)", () => {
  let fire: (() => void) | undefined;
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("location", { pathname: "/" });
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal("addEventListener", (type: string, cb: () => void) => { if (type === "trigram:ai") fire = cb; });
  });
  afterEach(() => vi.unstubAllGlobals());
  it("sends agents=hide with the page request once the viewer hides AI content", async () => {
    const seen: string[] = [];
    localStorage.setItem("trigram.ai", "hide");
    await fetchFeedPage(null, new Set(), (async (url: string) => { seen.push(url); return json({ posts: [], next: null }); }) as never);
    await fetchFeedPage("c1", new Set(), (async (url: string) => { seen.push(url); return json({ posts: [], next: null }); }) as never);
    expect(seen).toEqual(["/api/v1/feed?agents=hide", "/api/v1/feed?cursor=c1&agents=hide"]);
  });
  it("toggling drops the API posts, keeps the seed, and refills from a fresh request without a reload", async () => {
    const h = fakeHost(["seed-1"]);
    const urls: string[] = [];
    await attachApiFeed(h.host, null, (async (url: string) => { urls.push(url); return json({ posts: url.includes("agents=hide") ? [post("h1")] : [post("a"), post("bot", { owner_kind: "agent" })], next: null }); }) as never);
    expect(h.ids()).toEqual(["a", "bot", "seed-1"]);
    localStorage.setItem("trigram.ai", "hide");
    fire!();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.ids()).toEqual(["h1", "seed-1"]);
    expect(urls.at(-1)).toBe("/api/v1/feed?agents=hide");
    localStorage.setItem("trigram.ai", "show");
    fire!();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.ids()).toEqual(["a", "bot", "seed-1"]);
  });
});

describe("openMissing", () => {
  beforeEach(() => vi.stubGlobal("localStorage", { getItem: () => null }));
  afterEach(() => vi.unstubAllGlobals());
  it("inserts a fetched post first and opens it; a missing or unready post opens nothing", async () => {
    const h = fakeHost(["seed-1"]);
    expect(await openMissing(h.host, "q", false, (async () => json(post("q"))) as never)).toBe(true);
    expect(h.ids()).toEqual(["q", "seed-1"]);
    expect(await openMissing(h.host, "r", false, (async () => json({ error: {} }, { status: 404 })) as never)).toBe(false);
    expect(await openMissing(h.host, "s", false, (async () => json(post("s", { media: null }))) as never)).toBe(false);
    expect(h.ids()).toEqual(["q", "seed-1"]);
  });
});

describe("search (TRI-91)", () => {
  beforeEach(() => vi.stubGlobal("localStorage", { getItem: () => null }));
  afterEach(() => vi.unstubAllGlobals());
  it("searchApiPosts maps posts with media, drops the rest, and is empty when the API is down", async () => {
    const { searchApiPosts } = await import("../../src/feed/apiFeed");
    const seen: string[] = [];
    const ok = (async (url: string) => { seen.push(url); return json({ posts: [post("a1"), post("a2", { media: null })] }); }) as never;
    expect((await searchApiPosts("pot #x", "world", ok)).map((i) => i.id)).toEqual(["a1"]);
    expect(seen[0]).toContain("/search?q=pot%20%23x&kind=world");
    expect(await searchApiPosts("pot", "all", (async () => { throw new Error("offline"); }) as never)).toEqual([]);
  });
});
