import { describe, expect, it } from "vitest";
import { searchItems } from "../../src/explore/search";
import type { FeedItem } from "../../src/feed/manifest";

const mk = (id: string, title: string, author: string, kind: FeedItem["kind"] = "asset", license = "CC0-1.0"): FeedItem => ({ id, kind, title, format: "glb", url: "", posterUrl: "", bytes: 0, license, author, upAxis: "+y" });
const items = [
  mk("a", "Brass pot", "Poly Haven"),
  mk("b", "Worn bookshelf", "Rob Tuytel"),
  mk("c", "Street at night", "Marcel", "world", "CC-BY-4.0"),
  mk("d", "Potted plant", "Poly Haven"),
  mk("e", "Harbour", "Poly Haven", "world"),
];
const ids = (r: FeedItem[]) => r.map((i) => i.id);

describe("searchItems", () => {
  it("no query returns everything in feed order; the filter narrows by kind", () => {
    expect(ids(searchItems(items, "  ", "all"))).toEqual(["a", "b", "c", "d", "e"]);
    expect(ids(searchItems(items, "", "world"))).toEqual(["c", "e"]);
    expect(ids(searchItems(items, "", "asset"))).toEqual(["a", "b", "d"]);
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
