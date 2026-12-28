import { describe, expect, it } from "vitest";
import { FrameStats } from "../../src/debug/frameStats";

describe("FrameStats", () => {
  it("reports zeros when empty", () => {
    expect(new FrameStats().summary()).toEqual({ frames: 0, fps: 0, medianMs: 0, p95Ms: 0, worstMs: 0 });
  });

  it("uses the median so one hitch does not hide a smooth feed", () => {
    const s = new FrameStats();
    for (let i = 0; i < 99; i++) s.push(16);
    s.push(400);
    const r = s.summary();
    expect(r.fps).toBeCloseTo(62.5, 1);
    expect(r.worstMs).toBe(400);
    expect(r.p95Ms).toBe(16);
  });

  it("p95 exposes sustained jank", () => {
    const s = new FrameStats();
    for (let i = 0; i < 90; i++) s.push(16);
    for (let i = 0; i < 10; i++) s.push(100);
    expect(s.summary().p95Ms).toBe(100);
  });

  it("keeps only the most recent window", () => {
    const s = new FrameStats(3);
    [100, 100, 10, 10, 10].forEach((v) => s.push(v));
    expect(s.summary()).toMatchObject({ frames: 3, medianMs: 10 });
  });
});
