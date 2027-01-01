import { describe, expect, it } from "vitest";
import { canJoinLibrary, libraryBody } from "../../src/library/choice";
import { footprintText, libraryError, libraryQuery, NO_FILTERS, splitSearch } from "../../src/library/query";
import { pageFromPath } from "../../src/feed/tabs";

describe("library query helpers", () => {
  it("splits #tags out of the search box, last tag wins", () => {
    expect(splitSearch("red #Kitchen mug")).toEqual({ text: "red mug", tag: "kitchen" });
    expect(splitSearch("#a #b")).toEqual({ text: "", tag: "b" });
    expect(splitSearch("   ")).toEqual({ text: "", tag: "" });
  });
  it("builds the query string, leaving empty filters out", () => {
    expect(libraryQuery(NO_FILTERS)).toBe("");
    expect(libraryQuery({ text: "a b", tag: "x", licence: "CC0-1.0", animated: true, sound: true, hideAi: true }, "cur")).toBe("?q=a+b&tag=x&licence=CC0-1.0&animated=1&sound=1&agents=hide&cursor=cur");
  });
  it("writes sizes in cm for small things and metres for big ones", () => {
    expect(footprintText({ w: 0.5, d: 0.4, h: 0.3 })).toBe("50 x 40 x 30 cm");
    expect(footprintText({ w: 1.25, d: 0.8, h: 2 })).toBe("1.25 x 0.8 x 2 m");
  });
  it("explains a rate limit", () => {
    expect(libraryError(429)).toMatch(/Too many/);
    expect(libraryError(null)).toMatch(/reach/);
  });
  it("routes the pages", () => {
    expect(pageFromPath("/library")).toBe("library");
    expect(pageFromPath("/library-terms")).toBe("library-terms");
    expect(pageFromPath("/notices")).toBe("notices");
    expect(pageFromPath("/admin/appeals")).toBe("admin");
  });
});

describe("publish choice", () => {
  it("only assets with a library licence can join", () => {
    expect(canJoinLibrary("asset", "CC-BY-4.0")).toBe(true);
    expect(canJoinLibrary("asset", "ARR")).toBe(false);
    expect(canJoinLibrary("asset", "CC-BY-NC-4.0")).toBe(false);
    expect(canJoinLibrary("world", "CC0-1.0")).toBe(false);
  });
  it("maps the toggle to the API field: both, library only, feed only, or nothing", () => {
    expect(libraryBody("asset", "CC0-1.0", true, "both")).toEqual({ add: true, feed: true });
    expect(libraryBody("asset", "CC0-1.0", true, "library")).toEqual({ add: true, feed: false });
    expect(libraryBody("asset", "CC0-1.0", false, "library")).toEqual({ add: false });
    expect(libraryBody("world", "CC0-1.0", true, "both")).toBeUndefined();
  });
});
