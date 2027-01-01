import { describe, expect, it } from "vitest";
import { uploadMode } from "../../src/upload/mode";
import { CHOICES } from "../../src/ui/create";

describe("upload mode", () => {
  it("opens the link field for #link or ?mode=link only", () => {
    expect(uploadMode("", "#link")).toBe("link");
    expect(uploadMode("?media=x&mode=link", "")).toBe("link");
    expect(uploadMode("", "")).toBe("file");
    expect(uploadMode("?mode=file", "#other")).toBe("file");
  });
});
describe("create choices", () => {
  it("is exactly this list, in order: id and where it goes (a new choice is one line here)", () => {
    expect(CHOICES.map((c) => [c.id, c.href])).toEqual([
      ["studio", "/studio"],
      ["asset", "/studio/asset"],
      ["upload", "/upload"],
      ["link", "/upload#link"],
      ["group", "/groups/new"],
    ]);
  });
});
