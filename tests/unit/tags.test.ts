import { describe, expect, it } from "vitest";
import { MAX_TAGS, parseTags } from "../../src/feed/tags";

describe("parseTags", () => {
  it("lowercases and strips the leading #", () => {
    expect(parseTags(["#Cozy", "LowPoly"])).toEqual(["cozy", "lowpoly"]);
  });
  it("splits text on spaces and commas", () => {
    expect(parseTags("#Low-Poly, cozy  #night")).toEqual(["low-poly", "cozy", "night"]);
  });
  it("drops duplicates and empties, keeping first-seen order", () => {
    expect(parseTags(["b", "#B", "", "#", "a", "b"])).toEqual(["b", "a"]);
  });
  it("replaces unsafe characters and trims hyphens", () => {
    expect(parseTags(["wood work!", "<b>x</b>", "--a--"])).toEqual(["wood-work", "b-x-b", "a"]);
  });
  it("keeps non-latin letters", () => {
    expect(parseTags("#茶 #Café")).toEqual(["茶", "café"]);
  });
  it("keeps at most 10 tags and 30 characters each", () => {
    const many = Array.from({ length: 15 }, (_, i) => `t${i}`);
    expect(parseTags(many)).toHaveLength(MAX_TAGS);
    expect(parseTags(["a".repeat(50)])[0]).toHaveLength(30);
  });
});
