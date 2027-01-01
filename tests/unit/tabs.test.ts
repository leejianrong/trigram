import { describe, expect, it } from "vitest";
import { pageFromPath, pathForTab, tabForKind, tabFromPath } from "../../src/feed/tabs";

describe("tabs", () => {
  it("maps URL paths to tabs, defaulting to Assets", () => {
    expect(tabFromPath("/")).toBe("assets");
    expect(tabFromPath("/assets")).toBe("assets");
    expect(tabFromPath("/worlds")).toBe("worlds");
    expect(tabFromPath("/worlds/")).toBe("worlds");
    expect(tabFromPath("/worldsmith")).toBe("assets");
    expect(tabFromPath("/something-else")).toBe("assets");
  });
  it("round-trips a tab through its path and kind", () => {
    expect(tabFromPath(pathForTab("worlds"))).toBe("worlds");
    expect(tabFromPath(pathForTab("assets"))).toBe("assets");
    expect(tabForKind("world")).toBe("worlds");
    expect(tabForKind("asset")).toBe("assets");
  });
  it("finds non-feed pages by path", () => {
    expect(pageFromPath("/explore")).toBe("explore");
    expect(pageFromPath("/profile/")).toBe("profile");
    expect(pageFromPath("/upload")).toBe("upload");
    expect(pageFromPath("/login")).toBe("login");
    expect(pageFromPath("/studio")).toBe("studio");
    expect(pageFromPath("/studio/p1")).toBe("studio");
    expect(pageFromPath("/groups/new")).toBe("groups");
    expect(pageFromPath("/groupsx")).toBeNull();
    expect(pageFromPath("/studios")).toBeNull();
    expect(pageFromPath("/")).toBeNull();
    expect(pageFromPath("/worlds")).toBeNull();
    expect(pageFromPath("/profiles")).toBeNull();
  });
});

describe("/g/<id> (group invite links)", () => {
  it("is the profile page, like /u/<id>", async () => {
    const { pageFromPath, userFromPath } = await import("../../src/feed/tabs");
    expect(userFromPath("/g/studio-one")).toBe("studio-one");
    expect(pageFromPath("/g/studio-one")).toBe("user");
    expect(userFromPath("/g/a/b")).toBeNull();
  });
});
