import { describe, expect, it } from "vitest";
import { evaluate, parseBehaviors, phaseOf } from "../../src/feed/behaviors";

describe("parseBehaviors", () => {
  it("reads the three shapes, several at once", () => {
    expect(parseBehaviors("spin y 20; bob z 0.3 5;sway x 4 8")).toEqual([
      { kind: "spin", axis: "y", dps: 20 },
      { kind: "bob", axis: "z", amp: 0.3, period: 5 },
      { kind: "sway", axis: "x", deg: 4, period: 8 },
    ]);
  });
  it("drops anything it does not understand", () => {
    expect(parseBehaviors("explode y 5; spin w 1; spin y; bob z a b; eval(alert) y 1")).toEqual([]);
    expect(parseBehaviors(undefined)).toEqual([]);
    expect(parseBehaviors({ kind: "spin" })).toEqual([]);
    expect(parseBehaviors("spin y 20".repeat(100))).toEqual([]);
  });
  it("clamps runaway numbers", () => {
    expect(parseBehaviors("spin y 99999; bob x 1e9 0; sway z 500 0.01")).toEqual([
      { kind: "spin", axis: "y", dps: 360 },
      { kind: "bob", axis: "x", amp: 100, period: 0.5 },
      { kind: "sway", axis: "z", deg: 90, period: 0.5 },
    ]);
  });
});

describe("evaluate", () => {
  it("spin turns at the given rate", () => {
    expect(evaluate({ kind: "spin", axis: "y", dps: 90 }, 2).rotate).toBeCloseTo(Math.PI);
  });
  it("bob and sway start at rest and stay within their amplitude", () => {
    expect(evaluate({ kind: "bob", axis: "y", amp: 2, period: 4 }, 0).translate).toBeCloseTo(0);
    expect(evaluate({ kind: "bob", axis: "y", amp: 2, period: 4 }, 1).translate).toBeCloseTo(2);
    expect(Math.abs(evaluate({ kind: "sway", axis: "x", deg: 10, period: 3 }, 0.7).rotate)).toBeLessThanOrEqual((10 * Math.PI) / 180 + 1e-9);
  });
  it("phase keeps copies out of step, deterministically", () => {
    const b = { kind: "bob", axis: "y", amp: 1, period: 4 } as const;
    expect(evaluate(b, 1, phaseOf("cloud-1")).translate).not.toBeCloseTo(evaluate(b, 1, phaseOf("cloud-2")).translate);
    expect(phaseOf("cloud-1")).toBe(phaseOf("cloud-1"));
  });
});
