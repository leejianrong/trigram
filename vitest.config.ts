import { defineConfig } from "vitest/config";

// Fast layer: no network, no browser, no Cloudflare bindings. Anything heavier lives in tests/e2e (Playwright, added in TRI-1).
export default defineConfig({
  // Memory cap (TRI-83): at most 3 forked workers (default is one per core, each loading three.js). Measured peak ~0.7 GB vs ~1.3 GB, same wall time.
  test: { include: ["tests/unit/**/*.test.ts", "src/**/*.test.ts"], pool: "forks", maxWorkers: 3 },
});
