import { describe, expect, it } from "vitest";
import { userFromPath, pageFromPath } from "../../src/feed/tabs";
import { isProcessing, splitByKind, splitTiles } from "../../src/profile/grid";
import { follow } from "../../src/profile/follow";

describe("/u/<handle-or-id> route", () => {
  it("parses the key and ignores everything else", () => {
    expect(userFromPath("/u/ana")).toBe("ana");
    expect(userFromPath("/u/builder-1/")).toBe("builder-1");
    expect(userFromPath("/u/a%20b")).toBe("a b");
    expect(userFromPath("/u/")).toBeNull();
    expect(userFromPath("/u")).toBeNull();
    expect(userFromPath("/users/ana")).toBeNull();
    expect(userFromPath("/u/ana/x")).toBeNull();
    expect(pageFromPath("/u/ana")).toBe("user");
  });
});

describe("splitByKind", () => {
  it("keeps order within each kind", () => {
    const r = splitByKind([{ kind: "asset", n: 1 }, { kind: "world", n: 2 }, { kind: "asset", n: 3 }]);
    expect(r.asset.map((p) => p.n)).toEqual([1, 3]);
    expect(r.world.map((p) => p.n)).toEqual([2]);
  });
});

describe("follow (optimistic)", () => {
  const start = { following: false, followers: 4 };
  it("shows the new state at once, then keeps the server's numbers", async () => {
    const seen: unknown[] = [];
    const r = await follow(start, true, async () => ({ following: true, followers: 5 }), (s) => seen.push(s));
    expect(seen).toEqual([{ following: true, followers: 5 }, { following: true, followers: 5 }]);
    expect(r).toBe("ok");
  });
  it("rolls back when the request fails", async () => {
    const seen: unknown[] = [];
    const r = await follow({ following: true, followers: 5 }, false, async () => null, (s) => seen.push(s));
    expect(seen).toEqual([{ following: false, followers: 4 }, { following: true, followers: 5 }]);
    expect(r).toBe("error");
  });
  it("never goes below zero", async () => {
    const seen: { followers: number }[] = [];
    await follow({ following: true, followers: 0 }, false, async () => null, (s) => seen.push(s));
    expect(seen[0]!.followers).toBe(0);
  });
});

describe("splitTiles (TRI-62)", () => {
  it("puts reposts under their own chip, never under Assets or Worlds", () => {
    const r = splitTiles([{ kind: "asset", n: 1 }, { kind: "world", n: 2, repost: true }, { kind: "asset", n: 3, repost: true }, { kind: "world", n: 4 }]);
    expect(r.asset.map((x) => x.n)).toEqual([1]);
    expect(r.world.map((x) => x.n)).toEqual([4]);
    expect(r.repost.map((x) => x.n)).toEqual([2, 3]);
  });
});

describe("isProcessing (TRI-91)", () => {
  it("follows the API's flag, except for a scheduled draft", () => {
    expect(isProcessing({ processing: true })).toBe(true);
    expect(isProcessing({ processing: false })).toBe(false);
    expect(isProcessing({})).toBe(false); // an API that predates the field
    expect(isProcessing({ processing: true, publish_at: "2027-02-01T00:00:00Z" })).toBe(false);
  });
});
