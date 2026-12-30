import { describe, expect, it } from "vitest";
import { checkBundle, checkContent } from "../../scripts/budgets-lib";

const bundle = { entryGzipBytes: 20000, engineGzipBytes: 1250000 };
const content = { maxSplats: 1_000_000, maxTriangles: 400_000, maxGlbBytes: 25e6, maxSpzBytes: 12e6 };

describe("bundle budget", () => {
  it("passes at the limit and names each overrun", () => {
    expect(checkBundle({ entryGzip: 20000, engineGzip: 1250000 }, bundle)).toEqual([]);
    expect(checkBundle({ entryGzip: 20001, engineGzip: 1250001 }, bundle)).toHaveLength(2);
    expect(checkBundle({ entryGzip: 20001, engineGzip: 5 }, bundle)[0]).toContain("entry shell");
  });
});

describe("content budget", () => {
  it("passes at the limit", () => expect(checkContent([{ id: "a", format: "spz", bytes: 12e6, splats: 1_000_000 }, { id: "b", format: "glb", bytes: 25e6, triangles: 400_000 }], content)).toEqual([]));
  it("fails one item over each limit, naming the item", () => {
    const bad = checkContent([
      { id: "w", format: "spz", splats: 1_000_001 },
      { id: "t", format: "glb", triangles: 400_001 },
      { id: "g", format: "glb", bytes: 25e6 + 1 },
      { id: "s", format: "spz", bytes: 12e6 + 1 },
    ], content);
    expect(bad.map((m) => m.split(":")[0])).toEqual(["w", "t", "g", "s"]);
  });
});
