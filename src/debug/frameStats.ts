export interface FrameSummary {
  frames: number;
  /** Median frames per second, from the median frame time. */
  fps: number;
  medianMs: number;
  p95Ms: number;
  worstMs: number;
}

/** Rolling window of frame times in milliseconds. */
export class FrameStats {
  private times: number[] = [];
  constructor(private capacity = 240) {}

  push(ms: number): void {
    this.times.push(ms);
    if (this.times.length > this.capacity) this.times.shift();
  }

  reset(): void {
    this.times = [];
  }

  summary(): FrameSummary {
    const n = this.times.length;
    if (n === 0) return { frames: 0, fps: 0, medianMs: 0, p95Ms: 0, worstMs: 0 };
    const sorted = [...this.times].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(n - 1, Math.floor(q * n))]!;
    const medianMs = at(0.5);
    return { frames: n, fps: medianMs > 0 ? 1000 / medianMs : 0, medianMs, p95Ms: at(0.95), worstMs: sorted[n - 1]! };
  }
}
