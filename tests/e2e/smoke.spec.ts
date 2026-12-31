import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

const FIX = path.resolve(import.meta.dirname, "../fixtures");

const types: Record<string, string> = { ".json": "application/json", ".glb": "model/gltf-binary", ".webp": "image/webp", ".spz": "application/octet-stream" };

test("app shell loads on a phone with WebGL and no console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));

  // No real network: the seed manifest comes from a local fixture instead of the R2 bucket.
  await page.route("https://fixtures.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    await route.fulfill({ body: await fs.readFile(path.join(FIX, file)), headers: { "content-type": types[path.extname(file)] ?? "application/octet-stream", "access-control-allow-origin": "*" } });
  });
  await page.goto("/?media=https://fixtures.test");
  // data-shell = the shell has mounted. data-ready also waits for the 1.15 MB engine chunk and WebGL init, which this test does not need.
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  await expect(page).toHaveTitle("Trigram");

  const hasWebGL2 = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  expect(hasWebGL2).toBe(true);

  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  expect(errors).toEqual([]);
});
