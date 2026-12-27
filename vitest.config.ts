import { defineConfig } from "vitest/config";

// Fast layer: no network, no browser, no Cloudflare bindings. Anything heavier lives in tests/e2e (Playwright, added in TRI-1).
export default defineConfig({
  test: { include: ["tests/unit/**/*.test.ts", "src/**/*.test.ts"] },
});
