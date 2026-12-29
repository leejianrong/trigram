import { describe, expect, it } from "vitest";
import { isDisplayed } from "../../src/debug/budget";

describe("isDisplayed", () => {
  it("is false while Spark still shows nothing or the previous, smaller splat", () => {
    expect(isDisplayed(0, 500_000)).toBe(false);
    expect(isDisplayed(250_000, 500_000)).toBe(false);
    expect(isDisplayed(500_000, 1_000_000)).toBe(false);
  });
  it("is true once the displayed count is the requested one", () => {
    expect(isDisplayed(500_000, 500_000)).toBe(true);
    expect(isDisplayed(1_000_000, 1_000_000)).toBe(true);
  });
  it("is false for a larger previous splat", () => {
    expect(isDisplayed(2_671_814, 250_000)).toBe(false);
  });
});

import { overallFraction } from "../../src/debug/budget";

describe("overallFraction", () => {
  const steps = [10_000, 30_000, 60_000];
  it("starts at 0 and counts finished steps fully", () => {
    expect(overallFraction(steps, -1, 0)).toBe(0);
    expect(overallFraction(steps, 0, 0)).toBe(0);
    expect(overallFraction(steps, 1, 0)).toBeCloseTo(0.1);
    expect(overallFraction(steps, 2, 30_000)).toBeCloseTo(0.7);
  });
  it("never reads as complete while a step overruns", () => {
    expect(overallFraction(steps, 2, 999_999)).toBeLessThan(1);
    expect(overallFraction(steps, 0, 999_999)).toBeCloseTo(0.099);
  });
});
