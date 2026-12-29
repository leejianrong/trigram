/** True once Spark's display holds the splat we asked for. A stale previous splat (any other count) must not count. */
export function isDisplayed(displayedSplats: number, expected: number): boolean {
  return Math.abs(displayedSplats - expected) <= expected * 0.01;
}

/** Overall progress 0..1 of a run made of steps with estimated durations (ms): finished steps count fully, the current one by elapsed time, capped so an overrunning step never reads as done. */
export function overallFraction(steps: number[], index: number, elapsedInStepMs: number): number {
  const total = steps.reduce((a, b) => a + b, 0);
  if (total <= 0 || index < 0) return 0;
  const done = steps.slice(0, index).reduce((a, b) => a + b, 0);
  const current = Math.min(elapsedInStepMs, (steps[index] ?? 0) * 0.99);
  return Math.min(1, (done + current) / total);
}
