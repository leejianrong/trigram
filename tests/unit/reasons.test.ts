import { describe, expect, it } from "vitest";
import { formatBytes, kindForFile, REASONS, reasonFor } from "../../src/upload/reasons";

describe("upload reasons", () => {
  it("every message is a plain sentence: no codes, no jargon", () => {
    for (const [code, text] of Object.entries(REASONS)) {
      expect(text, code).toMatch(/[.]$/);
      expect(text, code).not.toMatch(/_|HTTP|\b4\d\d\b|\bJSON\b|\bURI\b/);
    }
  });
  it("a code without an entry shows the server message", () => expect(reasonFor("quota_daily", "10 uploads a day")).toBe("10 uploads a day"));
  it("an unknown code still reads well", () => expect(reasonFor("brand_new_code")).toBe("Something went wrong. Try again."));
  it("picks the post kind from the file", () => {
    expect(kindForFile("Chair.GLB")).toBe("asset");
    for (const f of ["a.ply", "a.spz", "a.splat"]) expect(kindForFile(f)).toBe("world");
  });
  it("formats sizes", () => {
    expect(formatBytes(500)).toBe("1 KB");
    expect(formatBytes(25_000_000)).toBe("25.0 MB");
    expect(formatBytes(100_000_000)).toBe("100 MB");
  });
});
