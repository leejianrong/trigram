import { afterEach, describe, expect, it, vi } from "vitest";
import { apiPostToFeedItem } from "../../src/feed/apiFeed";
import { chainHtml, remixFailure, startRemix, type ChainEntry } from "../../src/feed/remix";
import { bannerHtml } from "../../src/studio/remixBanner";

const ana = { id: "u-ana", handle: "ana", display_name: "Ana <b>", kind: "human" };
const bot = { id: "u-bot", handle: "bot", display_name: "Botty", kind: "agent" };
const media = { format: "glb" as const, url: "https://m/x.glb", bytes: 1, poster_url: "https://m/x.webp" };

const noStorage = () => vi.stubGlobal("localStorage", { getItem: () => null });
noStorage();
afterEach(noStorage);

describe("feed item mapping", () => {
  it("carries remix state for worlds only", () => {
    const w = apiPostToFeedItem({ id: "w", owner_id: "u", kind: "world", title: "W", license: "CC0-1.0", media, remix_allowed: true, remixes: 3 })!;
    expect(w.api).toMatchObject({ remix: true, remixes: 3 });
    expect(apiPostToFeedItem({ id: "w", owner_id: "u", kind: "world", title: "W", license: "ARR", media, remix_allowed: false })!.api).toMatchObject({ remix: false, remixes: 0 });
    expect(apiPostToFeedItem({ id: "a", owner_id: "u", kind: "asset", title: "A", license: "CC0-1.0", media })!.api).not.toHaveProperty("remix");
  });
});

describe("remixFailure", () => {
  it("says what to do", () => {
    expect(remixFailure(401)).toBe("Sign in to remix");
    expect(remixFailure(403, "The owner has turned remixes off")).toBe("The owner has turned remixes off");
    expect(remixFailure(422, "uploaded as one piece")).toBe("uploaded as one piece");
    expect(remixFailure(410)).toMatch(/removed/);
    expect(remixFailure(429)).toMatch(/Slow down/);
    expect(remixFailure(500)).toBe("Could not remix this world");
  });
});

describe("startRemix", () => {
  const run = async (res: Response | null) => {
    const fetchMock = vi.fn(async () => { if (!res) throw new Error("offline"); return res; });
    vi.stubGlobal("fetch", fetchMock);
    noStorage();
    const toasts: string[] = [];
    const to: string[] = [];
    await startRemix({ id: "w/1" }, (m) => toasts.push(m), (p) => to.push(p));
    return { toasts, to, fetchMock };
  };
  it("posts and opens the copy in the studio", async () => {
    const r = await run(Response.json({ id: "new-1" }, { status: 201 }));
    expect(r.to).toEqual(["/studio/new-1"]);
    expect(r.fetchMock).toHaveBeenCalledWith("/api/v1/posts/w%2F1/remix", expect.objectContaining({ method: "POST" }));
  });
  it("toasts and stays put on a refusal, signed out or offline", async () => {
    expect((await run(Response.json({ error: { message: "no" } }, { status: 401 }))).toasts.at(-1)).toBe("Sign in to remix");
    const r = await run(Response.json({ error: { message: "The owner has turned remixes off" } }, { status: 403 }));
    expect(r.toasts.at(-1)).toBe("The owner has turned remixes off");
    expect(r.to).toEqual([]);
    expect((await run(null)).toasts.at(-1)).toBe("Could not reach the server");
  });
});

describe("chainHtml", () => {
  const chain: ChainEntry[] = [{ id: "r", removed: true }, { id: "m", title: "Mid <i>", license: "CC-BY-4.0", owner: bot }, { id: "me", title: "Mine", license: "CC-BY-4.0", owner: ana }];
  it("lists root first with links, the AI badge, a placeholder for a removed world, and escapes text", () => {
    const h = chainHtml(chain, [], 0);
    expect(h.indexOf("Removed world")).toBeLessThan(h.indexOf("Mid"));
    expect(h).toContain('href="/p/m"');
    expect(h).toContain('href="/u/u-bot"');
    expect(h).toContain("ai-badge");
    expect(h).toContain("Mid &#60;i&#62;");
    expect(h).toContain("Ana &#60;b&#62;");
    expect(h).toContain('aria-current="true"');
    expect(h).not.toContain("<i>");
  });
  it("an original world says so and counts its remixes", () => {
    expect(chainHtml([chain[2]!], [chain[1]!], 1)).toMatch(/An original world.*1 remix</s);
    expect(chainHtml([chain[2]!], [], 2)).toContain("2 remixes");
  });
});

describe("bannerHtml", () => {
  it("names the source and author with links; a removed source stays unnamed", () => {
    const h = bannerHtml({ id: "p1", title: "Yard", owner: bot });
    expect(h).toContain('href="/p/p1"');
    expect(h).toContain("Botty");
    expect(h).toContain("ai-badge");
    expect(bannerHtml({ id: "p1", removed: true })).not.toContain("href");
  });
});
