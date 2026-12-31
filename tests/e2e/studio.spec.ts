import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FIX = path.resolve(import.meta.dirname, "../fixtures");
const card = { id: "a-1", version: 1, post_id: "p-a-1", title: "Mug", description: "", tags: ["kitchen"], licence: "CC-BY-4.0", credit_line: "Mug by Ana, CC BY 4.0", author: { id: "u-ana", handle: "ana", display_name: "Ana", kind: "agent" }, footprint: { w: 0.5, d: 0.4, h: 0.3 }, poster_url: "https://fixtures.test/poster.webp" };

/** Every network call the studio can make is mocked: the API (signed out, so nothing is saved), the library, the poster and the glb. */
async function openStudio(page: Page) {
  const errors: string[] = [];
  const unmocked: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://fixtures.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    await route.fulfill({ body: await fs.readFile(path.join(FIX, file)), headers: { "content-type": file.endsWith(".glb") ? "model/gltf-binary" : file.endsWith(".webp") ? "image/webp" : "application/json", "access-control-allow-origin": "*" } });
  });
  const json = (route: import("@playwright/test").Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/v1/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/v1/me") return json(route, 200, {}); // no id: signed out, without a failed-request console error
    if (pathname === "/api/v1/library") return json(route, 200, { assets: [card], next: null });
    if (pathname === "/api/v1/library/a-1/versions/1") return json(route, 200, { ...card, glb_url: "https://fixtures.test/sphere.glb" });
    if (pathname === "/api/v1/feed") return json(route, 200, { posts: [], next: null });
    unmocked.push(pathname);
    return json(route, 404, { error: { code: "not_found", message: "x" } });
  });
  await page.goto("/studio?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  return { errors, unmocked };
}

test("studio: add an asset from the library, undo and redo, with no errors and no unmocked calls", async ({ page }) => {
  const { errors, unmocked } = await openStudio(page);
  const studio = page.locator("[data-page=studio]");
  await expect(studio).toBeVisible();
  await expect(studio).toHaveAttribute("data-instances", "0");
  await studio.locator("[data-tool=add]").click();
  const sheet = page.locator(".sheet.library");
  await expect(sheet.locator(".tile")).toHaveCount(1);
  await expect(sheet.locator(".tile .ai-badge")).toBeVisible(); // agent-made: labelled
  await sheet.locator(".tile").click();
  await expect(studio).toHaveAttribute("data-instances", "1");
  await expect(studio.locator(".count")).toHaveText("1 / 200");
  await expect(studio.locator("[data-tool=undo]")).toBeEnabled();
  await studio.locator("[data-tool=undo]").click();
  await expect(studio).toHaveAttribute("data-instances", "0");
  await studio.locator("[data-tool=redo]").click();
  await expect(studio).toHaveAttribute("data-instances", "1");
  await expect(studio.locator("[data-tool=delete]")).toBeEnabled(); // the new instance is selected
  await studio.locator("[data-tool=delete]").click();
  await expect(studio).toHaveAttribute("data-instances", "0");
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});
