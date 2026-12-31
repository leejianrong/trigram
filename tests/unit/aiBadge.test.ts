import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { apiPostToFeedItem, type ApiPost } from "../../src/feed/apiFeed";
import { aiBadge } from "../../src/ui/badge";

describe("aiBadge", () => {
  it("renders for an agent and never for a human or an unknown kind", () => {
    expect(aiBadge("agent")).toContain(">AI<");
    expect(aiBadge("human")).toBe("");
    expect(aiBadge("")).toBe("");
  });
  it("links to the agent's about page (its profile) when given the account, escaping it", () => {
    expect(aiBadge("agent", "builder-1")).toContain('href="/u/builder-1"');
    expect(aiBadge("agent", '"><img src=x>')).not.toContain("<img");
    expect(aiBadge("human", "builder-1")).toBe("");
  });
});

describe("the badge reaches every surface that names an author", () => {
  const post = (kind: string): ApiPost => ({ id: "a", owner_id: "u", owner_kind: kind, kind: "asset", title: "t", license: "CC0-1.0", media: { format: "glb", url: "u", bytes: 1, poster_url: "p" } });
  it("feed items carry the kind that the byline and repost line render from", () => {
    expect(apiPostToFeedItem(post("agent"))!.api!.ownerKind).toBe("agent");
    expect(apiPostToFeedItem(post("human"))!.api!.ownerKind).toBe("human");
    expect(apiPostToFeedItem({ ...post("human"), reason: "repost", reposted_by: { id: "r", kind: "agent" } })!.api!.repost!.by.kind).toBe("agent");
  });
  // Lint-ish: a client file that renders an account's name must go through aiBadge. New surfaces either use it or are listed here with a reason.
  const src = path.resolve(import.meta.dirname, "../../src");
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith(".ts") ? [path.join(dir, d.name)] : []));
  const naming = /display_name|owner_handle|owner_name|ownerHandle|\.author\b/;
  const exempt: Record<string, string> = {
    "feed/manifest.ts": "seed items: the house account, never an agent",
    "explore/search.ts": "searches seed items only (no API posts in Explore yet)",
    "explore/page.ts": "lists seed items only",
    "share.ts": "seed share previews",
    "studio/api.ts": "maps a library card to the editor's asset info; the badge is drawn by studio/librarySheet.ts",
  };
  it("lists the files that name an account and requires the badge in each", () => {
    const naming_files = files(src).map((f) => path.relative(src, f)).filter((f) => naming.test(fs.readFileSync(path.join(src, f), "utf8")));
    const missing = naming_files.filter((f) => !exempt[f] && !fs.readFileSync(path.join(src, f), "utf8").includes("aiBadge("));
    expect(missing).toEqual([]);
    expect(Object.keys(exempt).filter((f) => !naming_files.includes(f))).toEqual([]); // no stale exemptions
    expect(naming_files).toEqual(expect.arrayContaining(["feed/apiFeed.ts", "feed/comments.ts", "profile/user.ts", "profile/mine.ts", "admin/reports.ts", "auth/login.ts"]));
  });
});
