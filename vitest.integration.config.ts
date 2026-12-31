import { defineConfig } from "vitest/config";

// Real Postgres and an S3 store (scripts/dev/stack.sh up, then load .stack.env). Each suite skips itself when its settings are absent.
export default defineConfig({
  test: { include: ["tests/integration/**/*.test.ts"], testTimeout: 30_000, fileParallelism: false, pool: "forks", maxWorkers: 2 },
});
