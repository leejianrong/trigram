import { describe, expect, it } from "vitest";
import { mediaBase } from "../../src/config";
import { parseManifest } from "../../src/feed/manifest";

const entry = { id: "a", kind: "asset", title: "A", format: "glb", file: "a.glb", poster: "a.webp", bytes: 1, license: "CC0-1.0", author: "x" };

describe("manifest", () => {
  it("builds absolute urls and defaults the up axis", () => {
    const [item] = parseManifest([entry], "https://m.example");
    expect(item?.url).toBe("https://m.example/a.glb");
    expect(item?.posterUrl).toBe("https://m.example/a.webp");
    expect(item?.upAxis).toBe("+y");
  });

  it("rejects entries without a file or poster", () => {
    expect(() => parseManifest([{ ...entry, file: "" }], "https://m.example")).toThrow(/incomplete/);
    expect(() => parseManifest({}, "https://m.example")).toThrow(/array/);
  });

  it("lets ?media override the base and strips a trailing slash", () => {
    expect(mediaBase("?media=http://x.test/")).toBe("http://x.test");
    expect(mediaBase("")).toMatch(/^https:\/\//);
  });
});
