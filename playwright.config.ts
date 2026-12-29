import { defineConfig, devices } from "@playwright/test";

// Phone profile is the reference device class for every perf and layout test (see SLICES.md).
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  workers: process.env.CI ? undefined : 1, // shared dev box: software GL is CPU-heavy, so one browser at a time locally
  timeout: 60_000, // CI runners are slow with software GL; several tests sat at 24 of 30 s
  retries: 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: "http://localhost:4173", trace: "retain-on-failure" },
  projects: [{ name: "mobile-chrome", use: { ...devices["Pixel 7"] } }],
  webServer: {
    command: "npm run build && npm run preview -- --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
