import { describe, expect, it } from "vitest";
import { mediaBase } from "../../src/config";
import { parseManifest, sourceHost, upAxisQuaternion } from "../../src/feed/manifest";

const entry = { id: "a", kind: "asset", title: "A", format: "glb", file: "a.glb", poster: "a.webp", bytes: 1, license: "CC0-1.0", author: "x" };

describe("manifest", () => {
  it("builds absolute urls and defaults the up axis", () => {
    const [item] = parseManifest([entry], "https://m.example");
    expect(item?.url).toBe("https://m.example/a.glb");
    expect(item?.posterUrl).toBe("https://m.example/a.webp");
    expect(item?.upAxis).toBe("+y");
  });

  it("normalises tags and defaults the caption", () => {
    const [bare, tagged] = parseManifest([entry, { ...entry, id: "b", description: "A pot.", tags: ["#Brass", "brass", "Kitchen"] }], "https://m.example");
    expect(bare).toMatchObject({ description: "", tags: [] });
    expect(tagged).toMatchObject({ description: "A pot.", tags: ["brass", "kitchen"] });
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

describe("upAxisQuaternion", () => {
  const rotate = (q: [number, number, number, number], v: [number, number, number]) => {
    const [x, y, z, w] = q;
    const [vx, vy, vz] = v;
    const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
    return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)].map((n) => +n.toFixed(6) + 0);
  };
  it("maps each capture's up axis onto world +Y", () => {
    expect(rotate(upAxisQuaternion("+y"), [0, 1, 0])).toEqual([0, 1, 0]);
    expect(rotate(upAxisQuaternion("-y"), [0, -1, 0])).toEqual([0, 1, 0]);
    expect(rotate(upAxisQuaternion("+z"), [0, 0, 1])).toEqual([0, 1, 0]);
  });

  it("posts everything as Trigram and credits the original creator", () => {
    const [mine, theirs] = parseManifest([{ ...entry, author: "Trigram" }, { ...entry, id: "b", author: "Ana", source: "https://polyhaven.com/a/b" }], "https://m.example");
    expect(mine?.author).toBe("Trigram");
    expect(mine?.credit).toBeUndefined();
    expect(theirs?.author).toBe("Trigram");
    expect(theirs?.credit).toEqual({ by: "Ana", source: "https://polyhaven.com/a/b" });
  });

  it("shows a source link only for web URLs", () => {
    expect(sourceHost("https://www.polyhaven.com/a/b")).toBe("polyhaven.com");
    expect(sourceHost("javascript:alert(1)")).toBeNull();
    expect(sourceHost("not a url")).toBeNull();
  });
});
