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
  it("has the studio not built yet (no route) and the two upload paths routed", () => {
    const by = Object.fromEntries(CHOICES.map((c) => [c.id, c]));
    expect(by.studio!.href).toBeUndefined();
    expect(by.upload!.href).toBe("/upload");
    expect(by.link!.href).toBe("/upload#link");
  });
});
