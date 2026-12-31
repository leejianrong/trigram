import { describe, expect, it } from "vitest";
import { findSky, fogRange, readSky } from "../../src/feed/sky";

type N = { userData?: unknown; children?: N[] };
const scene = (...nodes: N[]) => ({ traverse(cb: (n: N) => void) { const go = (n: N) => { cb(n); n.children?.forEach(go); }; go({ children: nodes }); } });

describe("the viewer reads a world's sky", () => {
  it("reads a compiled world node's extras and lowercases colours", () => {
    expect(findSky(scene({ userData: {} }, { userData: { compiledFrom: ["a@1"], sky: { top: "#AABBCC", bottom: "#001122", fog: 0.25 } } }))).toEqual({ top: "#aabbcc", bottom: "#001122", fog: 0.25 });
  });
  it("finds nothing in a world with no sky, so seed worlds keep the default background", () => {
    expect(findSky(scene({ userData: { compiledFrom: [] } }, { children: [{ userData: { behavior: "spin y 20" } }] }))).toBeNull();
    expect(findSky(scene())).toBeNull();
  });
  it("ignores invalid values instead of guessing", () => {
    for (const bad of [null, "x", 3, [], {}, { top: "#fff", bottom: "#000000" }, { top: "#aabbcc" }, { top: 1, bottom: 2 }, { top: "#gggggg", bottom: "#000000" }]) expect(readSky(bad)).toBeNull();
    expect(findSky(scene({ userData: { sky: { top: "red", bottom: "blue" } } }))).toBeNull();
  });
  it("clamps fog to 0..1 and treats a missing or non-numeric fog as none", () => {
    const base = { top: "#000000", bottom: "#ffffff" };
    expect(readSky({ ...base, fog: 9 })!.fog).toBe(1);
    expect(readSky({ ...base, fog: -3 })!.fog).toBe(0);
    expect(readSky({ ...base, fog: "lots" })!.fog).toBe(0);
    expect(readSky({ ...base, fog: NaN })!.fog).toBe(0);
    expect(readSky(base)!.fog).toBe(0);
  });
  it("skips an invalid sky and takes the next valid one", () => {
    expect(findSky(scene({ userData: { sky: { top: "x" } } }, { userData: { sky: { top: "#000000", bottom: "#111111" } } }))!.top).toBe("#000000");
  });
  it("fog distances shrink as fog grows and none means no fog", () => {
    expect(fogRange(0, 40)).toBeNull();
    expect(fogRange(0.5, 0)).toBeNull();
    const a = fogRange(0.2, 40)!, b = fogRange(1, 40)!;
    expect(b.far).toBeLessThan(a.far);
    expect(b.far).toBeCloseTo(20);
    expect(a.near).toBeLessThan(a.far);
  });
});
