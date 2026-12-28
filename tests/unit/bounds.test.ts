import { describe, expect, it } from "vitest";
import { percentileBox } from "../../src/feed/bounds";

describe("percentileBox", () => {
  it("ignores far-away stray points", () => {
    const pts: number[] = [];
    for (let i = 0; i < 1000; i++) pts.push((i % 10) - 5, (i % 7) - 3, (i % 5) - 2);
    pts.push(5000, -5000, 9000, -8000, 4000, 7000); // two strays, 0.2%
    const box = percentileBox(new Float32Array(pts));
    for (let a = 0; a < 3; a++) {
      expect(Math.abs(box.min[a]!)).toBeLessThan(10);
      expect(Math.abs(box.max[a]!)).toBeLessThan(10);
    }
  });

  it("covers the whole cloud when there are no outliers", () => {
    const box = percentileBox(new Float32Array([0, 0, 0, 1, 2, 3, 2, 4, 6]), 0, 1);
    expect(box.min).toEqual([0, 0, 0]);
    expect(box.max).toEqual([2, 4, 6]);
  });

  it("handles an empty cloud", () => {
    expect(percentileBox(new Float32Array(0)).max).toEqual([0, 0, 0]);
  });
});
