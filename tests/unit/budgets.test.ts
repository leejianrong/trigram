import { describe, expect, it } from "vitest";
import { analyzeBundle, checkBundle, checkContent, parseStaticImports } from "../../scripts/budgets-lib";

const bundle = { entryGzipBytes: 20000, engineGzipBytes: 1250000, lazyChunkGzipBytes: 30000, lazyTotalGzipBytes: 120000, studioChunkGzipBytes: 60000 };
const content = { maxSplats: 1_000_000, maxTriangles: 400_000, maxGlbBytes: 25e6, maxSpzBytes: 12e6 };

describe("bundle budget", () => {
  it("passes at the limit and names each overrun", () => {
    expect(checkBundle({ entryGzip: 20000, engineGzip: 1250000 }, bundle)).toEqual([]);
    expect(checkBundle({ entryGzip: 20001, engineGzip: 1250001 }, bundle)).toHaveLength(2);
    expect(checkBundle({ entryGzip: 20001, engineGzip: 5 }, bundle)[0]).toContain("first-load entry");
  });
});

describe("studio budget (TRI-65)", () => {
  it("counts studio-* files together against its own cap and keeps them out of the generic lazy caps", () => {
    expect(checkBundle({ entryGzip: 1, engineGzip: 1, lazyChunks: { "studio-a.js": 45000, "studio-a.css": 5000, "page-b.js": 29000 } }, bundle)).toEqual([]);
    const over = checkBundle({ entryGzip: 1, engineGzip: 1, lazyChunks: { "studio-a.js": 55000, "studio-a.css": 5001 } }, bundle);
    expect(over).toHaveLength(1);
    expect(over[0]).toContain("studio chunks total 60001");
    expect(checkBundle({ entryGzip: 1, engineGzip: 1, lazyChunks: { "x-a.js": 30001 } }, bundle)).toHaveLength(1); // other chunks are unchanged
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

describe("first-load analysis", () => {
  const chunks = {
    "index.js": { gzip: 10000, staticImports: ["sound.js"] },
    "sound.js": { gzip: 2000, staticImports: [] },
    "index.css": { gzip: 5000, staticImports: [] },
    "upload.js": { gzip: 9000, staticImports: ["sound.js"] },
    "viewer-x.js": { gzip: 1_100_000, staticImports: [] },
  };
  const refs = ["index.js", "index.css", "sound.js"];

  it("does not charge a lazy chunk to entry", () => {
    const r = analyzeBundle(chunks, refs);
    expect(r.entry.sort()).toEqual(["index.css", "index.js", "sound.js"]);
    expect(r.entryGzip).toBe(17000);
    expect(r.lazy).toEqual({ "upload.js": 9000 });
    expect(r.engineGzip).toBe(1_100_000);
  });
  it("charges a lazy chunk that entry imports statically", () => {
    const r = analyzeBundle({ ...chunks, "index.js": { gzip: 10000, staticImports: ["upload.js"] } }, refs);
    expect(r.entry).toContain("upload.js");
    expect(r.lazy).toEqual({});
    expect(r.entryGzip).toBe(26000);
  });
  it("fails a lazy chunk over its cap and the lazy total", () => {
    expect(checkBundle({ entryGzip: 1, engineGzip: 1, lazyChunks: { "a.js": 30001 } }, bundle)[0]).toContain("a.js");
    const many = Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`c${i}.js`, 25000]));
    expect(checkBundle({ entryGzip: 1, engineGzip: 1, lazyChunks: many }, bundle)).toEqual([expect.stringContaining("lazy chunks total")]);
  });
  it("parses static imports but not import()", () => {
    const code = 'import{a as b}from"./sound-1.js";import"./side.js";const x=()=>import("./login-2.js");export{c}from"./re.js";';
    expect(parseStaticImports(code).sort()).toEqual(["re.js", "side.js", "sound-1.js"]);
  });
});
