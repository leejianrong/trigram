import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FIX = path.resolve(import.meta.dirname, "../fixtures");
const types: Record<string, string> = { ".json": "application/json", ".glb": "model/gltf-binary", ".webp": "image/webp", ".spz": "application/octet-stream" };

async function openFeed(page: Page) {
  const errors: string[] = [];
  const requests: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://fixtures.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    requests.push(file);
    await route.fulfill({
      body: await fs.readFile(path.join(FIX, file)),
      headers: { "content-type": types[path.extname(file)] ?? "application/octet-stream", "access-control-allow-origin": "*" },
    });
  });
  await page.goto("/?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached();
  return { errors, requests };
}

const goTo = (page: Page, i: number) => page.evaluate((n) => document.querySelectorAll(".slot")[n]?.scrollIntoView({ block: "start" }), i);
const states = (page: Page) => page.evaluate(() => (window as unknown as { __trigram: { states(): [string, string][] } }).__trigram.states());
const stats = (page: Page) => page.evaluate(() => (window as unknown as { __trigram: { stats(): { geometries: number; textures: number; activeId: string } } }).__trigram.stats());

test("scrolling 20 items: poster is ready first, one live view at a time, no errors", async ({ page }) => {
  test.setTimeout(180_000); // CI has software GL on few cores: ~5x slower than a laptop
  const { errors } = await openFeed(page);
  await expect(page.locator(".slot")).toHaveCount(20);
  for (let i = 0; i < 20; i++) {
    await goTo(page, i);
    const slot = page.locator(".slot").nth(i);
    await expect(slot).toHaveAttribute("data-state", "live", { timeout: 45_000 });
    const posterReady = await slot.locator("img.poster").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
    expect(posterReady, `poster of item ${i}`).toBe(true);
    const busy = (await states(page)).filter(([, s]) => s !== "poster");
    expect(busy, `items not showing a poster after reaching item ${i}`).toHaveLength(1);
    expect(await page.locator("canvas.viewer").evaluate((c, n) => c.parentElement === document.querySelectorAll(".slot")[n], i)).toBe(true);
  }
  expect(errors).toEqual([]);
});

test("GPU memory is freed when leaving an item", async ({ page }) => {
  test.setTimeout(180_000);
  await openFeed(page);
  const seen: { geometries: number; textures: number }[] = [];
  for (let i = 0; i < 12; i++) {
    await goTo(page, i);
    await expect(page.locator(".slot").nth(i)).toHaveAttribute("data-state", "live", { timeout: 45_000 });
    seen.push(await stats(page));
  }
  // Splat items hold more textures than glTF items, so compare each item with the previous one of the same kind (i % 3).
  // The first splat leaves a fixed set of Spark textures allocated for the session, so measure from the second visit on: a per-visit leak shows up as growth along 3,6,9 (and 4,7,10 and 5,8,11).
  for (let k = 0; k < 3; k++) {
    const series = seen.filter((_, i) => i % 3 === k).slice(1);
    expect(series.at(-1)!.geometries, `geometries, kind ${k}: ${JSON.stringify(series)}`).toBeLessThanOrEqual(series[0]!.geometries);
    expect(series.at(-1)!.textures, `textures, kind ${k}: ${JSON.stringify(series)}`).toBeLessThanOrEqual(series[0]!.textures);
  }
});

test("the next item's file is prefetched before it is reached", async ({ page }) => {
  const { requests } = await openFeed(page);
  await goTo(page, 0);
  await expect(page.locator(".slot").nth(0)).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  await expect.poll(() => requests.filter((r) => r === "points.spz").length, { timeout: 5000 }).toBeGreaterThan(0);
  expect(await states(page).then((s) => s[1]?.[1])).toBe("poster");
});
