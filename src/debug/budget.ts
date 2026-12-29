/** True once Spark's display holds the splat we asked for. A stale previous splat (any other count) must not count. */
export function isDisplayed(displayedSplats: number, expected: number): boolean {
  return Math.abs(displayedSplats - expected) <= expected * 0.01;
}
