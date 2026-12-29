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
