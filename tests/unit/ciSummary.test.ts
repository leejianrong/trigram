import { describe, expect, it } from "vitest";
import { summarize, type Report } from "../../scripts/ci-summary";

const test = (title: string, status: "expected" | "unexpected" | "flaky" | "skipped", ...ms: number[]) => ({ title, tests: [{ status, results: ms.map((duration) => ({ duration })) }] });
const report = (durationMs: number): Report => ({
  stats: { duration: durationMs },
  suites: [{ suites: [{ specs: [test("fast", "expected", 1000), test("slow", "expected", 90_000), test("flake", "flaky", 60_000, 20_000), test("broken", "unexpected", 5000)] }] }],
});

describe("ci summary", () => {
  it("counts failures, lists flaky tests and the slowest first", () => {
    const r = summarize(report(120_000), null);
    expect(r.failed).toBe(1);
    expect(r.flaky).toEqual(["flake"]);
    expect(r.markdown).toContain("4 tests, 120 s wall");
    expect(r.markdown.indexOf("slow")).toBeLessThan(r.markdown.indexOf("fast"));
  });
  it("sums retries into a test's time", () => {
    expect(summarize(report(1), null).markdown).toContain("80.0 s flake");
  });
  it("flags a run over its wall-clock budget", () => {
    expect(summarize(report(181_000), 180).overBudget).toBe(true);
    expect(summarize(report(180_000), 180).overBudget).toBe(false);
    expect(summarize(report(999_000), null).overBudget).toBe(false);
  });
});
