import { describe, expect, it } from "vitest";
import { searchItems } from "../../src/explore/search";
import type { FeedItem } from "../../src/feed/manifest";

const mk = (id: string, title: string, author: string, kind: FeedItem["kind"] = "asset", license = "CC0-1.0", tags: string[] = [], description = ""): FeedItem => ({ id, kind, title, description, tags, format: "glb", url: "", posterUrl: "", bytes: 0, license, author, upAxis: "+y" });
const items = [
  mk("a", "Brass pot", "Poly Haven"),
  mk("b", "Worn bookshelf", "Rob Tuytel"),
  mk("c", "Street at night", "Marcel", "world", "CC-BY-4.0"),
  mk("d", "Potted plant", "Poly Haven"),
  mk("e", "Harbour", "Poly Haven", "world", "CC0-1.0", ["cozy", "low-poly"], "Boats at dusk"),
  mk("f", "Desk lamp", "Marcel", "asset", "CC0-1.0", ["cozy"]),
];
const ids = (r: FeedItem[]) => r.map((i) => i.id);

describe("searchItems", () => {
  it("finds a post by tag, with or without the #, and by caption", () => {
    expect(ids(searchItems(items, "#cozy", "all"))).toEqual(["e", "f"]);
    expect(ids(searchItems(items, "cozy", "all"))).toEqual(["e", "f"]);
    expect(ids(searchItems(items, "#low-poly", "world"))).toEqual(["e"]);
    expect(ids(searchItems(items, "dusk", "all"))).toEqual(["e"]);
  });
  it("no query returns everything in feed order; the filter narrows by kind", () => {
    expect(ids(searchItems(items, "  ", "all"))).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(ids(searchItems(items, "", "world"))).toEqual(["c", "e"]);
    expect(ids(searchItems(items, "", "asset"))).toEqual(["a", "b", "d", "f"]);
  });
  it("matches title and author, ignoring case", () => {
    expect(ids(searchItems(items, "BRASS", "all"))).toEqual(["a"]);
    expect(ids(searchItems(items, "tuytel", "all"))).toEqual(["b"]);
  });
  it("needs every word, in any order", () => {
    expect(ids(searchItems(items, "haven harbour", "all"))).toEqual(["e"]);
    expect(ids(searchItems(items, "pot brass", "all"))).toEqual(["a"]);
  });
  it("ranks a title that starts with the word first, then a later word, then a part-word, then the author", () => {
    expect(ids(searchItems(items, "pot", "all"))).toEqual(["d", "a"]); // "Potted plant" starts with it, "Brass pot" has it later
    expect(ids(searchItems(items, "haven", "all"))).toEqual(["a", "d", "e"]); // author only: feed order
  });
  it("finds by kind and licence words", () => {
    expect(ids(searchItems(items, "world", "all"))).toEqual(["c", "e"]);
    expect(ids(searchItems(items, "cc-by", "all"))).toEqual(["c"]);
  });
  it("combines the filter with the query and can match nothing", () => {
    expect(ids(searchItems(items, "haven", "world"))).toEqual(["e"]);
    expect(searchItems(items, "zzz", "all")).toEqual([]);
  });
});

describe("mergeResults (TRI-91)", () => {
  it("puts seed matches first and adds API posts the seed does not hold, once each", async () => {
    const { mergeResults } = await import("../../src/explore/search");
    expect(mergeResults([items[0]!, items[1]!], [items[1]!, mk("z", "Api pot", "Ana"), mk("z", "dup", "Ana")]).map((i) => i.id)).toEqual(["a", "b", "z"]);
  });
});
