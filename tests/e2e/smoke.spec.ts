import { expect, test } from "@playwright/test";

test("app shell loads on a phone with WebGL and no console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");
  await expect(page.locator("html[data-ready=true]")).toBeAttached();
  await expect(page).toHaveTitle("Trigram");

  const hasWebGL2 = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  expect(hasWebGL2).toBe(true);

  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  expect(errors).toEqual([]);
});
