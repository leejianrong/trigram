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
    if (pathname === "/api/v1/assets/a-1/doc") return json(route, 200, { asset_id: "a-1", version: 1, status: "ok", doc: { v: 1, name: "Mug", parts: [{ id: "p1", prim: "box", size: [1, 1, 1], pos: [0, 0.5, 0], rot: [0, 0, 0], colour: "#d94b4b" }], groups: [] } }); // TRI-104: the studio asks whether a selected asset has a source document
    if (pathname === "/api/v1/posts/1") return json(route, 200, { can_edit: false });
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

// TRI-66: a world can be built with no pointer events on the canvas at all.
test("studio: build a world with the outline, number fields and buttons only", async ({ page }) => {
  const { errors, unmocked } = await openStudio(page);
  const studio = page.locator("[data-page=studio]");
  const transform = studio.getByTestId("transform-summary");
  const tf = async () => ((await transform.getAttribute("data-transform")) ?? "").split(",").map(Number);
  await studio.getByTestId("tool-add").click();
  const tile = page.locator(".sheet.library .tile");
  await expect(tile).toHaveCount(1);
  await tile.click();
  await tile.click();
  await expect(studio).toHaveAttribute("data-instances", "2");

  await studio.getByTestId("outline-toggle").click();
  const rows = studio.getByTestId("outline-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Mug 1");
  await expect(rows.nth(1)).toContainText("Mug 2");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true"); // the last added
  await rows.nth(0).focus();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter"); // select the first
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");

  await studio.getByTestId("numbers-toggle").click();
  const field = async (label: string, value: string) => { const f = studio.getByLabel(label, { exact: true }); await f.fill(value); await f.press("Enter"); };
  await field("Position X", "3.14");
  await field("Position Z", "-2.5");
  await field("Rotation Y", "450");
  await field("Scale", "2");
  const [x, , z, rot, scale] = await tf();
  expect([x, z, rot, scale]).toEqual([3.14, -2.5, 90, 2]); // exact: typed values are not snapped; 450 wraps to 90
  await field("Position X", "999");
  await expect(studio.getByTestId("field-error")).toContainText("-20 to 20");
  expect((await tf())[0]).toBe(20);
  await expect(studio.getByLabel("Position X", { exact: true })).toHaveAttribute("aria-describedby", "f-x-hint");

  await studio.getByTestId("tool-duplicate").click();
  await expect(studio).toHaveAttribute("data-instances", "3");
  await studio.getByTestId("tool-delete").click();
  await expect(studio).toHaveAttribute("data-instances", "2");
  await studio.getByTestId("tool-undo").click();
  await expect(studio).toHaveAttribute("data-instances", "3");
  await studio.getByTestId("tool-redo").click();
  await expect(studio).toHaveAttribute("data-instances", "2");
  await expect(studio.getByTestId("publish")).toBeVisible();
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});

test("studio: keyboard-only add, focus lands on the new row, announcements, delete, undo, help", async ({ page }) => {
  const { errors, unmocked } = await openStudio(page);
  const studio = page.locator("[data-page=studio]");
  const say = studio.getByTestId("announcer");
  await studio.getByTestId("tool-add").focus();
  await page.keyboard.press("Enter");
  const tile = page.locator(".sheet.library .tile");
  await expect(tile).toHaveCount(1);
  await tile.focus();
  await page.keyboard.press("Enter");
  await expect(studio).toHaveAttribute("data-instances", "1");
  const row = studio.getByTestId("outline-row");
  await expect(row).toBeFocused();
  await expect(say).toHaveText("Added Mug 1");
  await page.keyboard.press("Delete");
  await expect(studio).toHaveAttribute("data-instances", "0");
  await expect(say).toHaveText("Deleted Mug 1");
  await page.keyboard.press("Control+z");
  await expect(studio).toHaveAttribute("data-instances", "1");
  await expect(say).toContainText("Undone");
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});

// TRI-67: movement, sound, colour, music and sky from the panels, with no canvas gestures. Audio cannot play headless; the preview buttons must simply not error.
test("studio: set movement, sounds, colour, music and sky from the panels", async ({ page }) => {
  const { errors, unmocked } = await openStudio(page);
  const studio = page.locator("[data-page=studio]");
  await studio.getByTestId("tool-add").click();
  await page.locator(".sheet.library .tile").click();
  await expect(studio).toHaveAttribute("data-instances", "1");
  await studio.getByTestId("props-toggle").click();
  await studio.getByTestId("world-toggle").click();
  const body = studio.getByTestId("props-body");

  await expect(body).toContainText("Asset default: none");
  await studio.getByTestId("prop-behavior-add").click();
  await expect(body).toHaveAttribute("data-behavior", "spin y 30");
  await studio.getByTestId("prop-behavior-kind-0").selectOption("sway");
  await expect(body).toHaveAttribute("data-behavior", "sway y 10 4");
  await expect(studio.getByTestId("prop-behavior-value-0")).toBeEnabled();
  await studio.getByTestId("prop-behavior-value-0").fill("25");
  await expect(body).toHaveAttribute("data-behavior", "sway y 25 4");

  await studio.getByTestId("prop-ambient-sample").selectOption("wind");
  await expect(body).toHaveAttribute("data-ambient", "wind 0.6 12");
  await expect(studio.getByTestId("prop-ambient-radius")).toBeEnabled();
  await studio.getByTestId("prop-ambient-radius").fill("20");
  await expect(body).toHaveAttribute("data-ambient", "wind 0.6 20");
  await studio.getByTestId("preview-ambient").click();
  await studio.getByTestId("prop-tap-sound").selectOption("bell");
  await expect(body).toHaveAttribute("data-tap", "sound bell");
  await studio.getByTestId("preview-tap").click();
  await studio.getByTestId("prop-near-sound").selectOption("chime");
  await expect(body).toHaveAttribute("data-near", "chime 4");

  await studio.getByTestId("swatch-0-0").click();
  await expect(studio.getByTestId("colour-hex-0")).toHaveValue("#e5484d");
  await studio.getByTestId("colour-hex-0").fill("zzz");
  await studio.getByTestId("colour-hex-0").press("Enter");
  await expect(studio.getByTestId("props-error")).toContainText("not a colour");

  await studio.getByTestId("world-mood").selectOption("lofi");
  await expect(studio.getByTestId("world-seed")).toHaveValue("0");
  await studio.getByTestId("world-reroll").click();
  await expect(studio.getByTestId("world-seed")).not.toHaveValue("0");
  await studio.getByTestId("world-music-preview").click();
  await studio.getByTestId("world-music-stop").click();
  await studio.getByTestId("sky-dusk").click();
  await expect(studio.getByTestId("sky-dusk")).toHaveAttribute("aria-pressed", "true");
  await expect(studio.getByTestId("sky-state")).toHaveAttribute("data-sky", "#35296b,#ff9a6b,0.25");

  await studio.getByTestId("reset-behavior").click();
  await expect(body).toHaveAttribute("data-behavior", "");
  await expect(studio.getByTestId("reset-behavior")).toBeDisabled();
  await studio.getByTestId("tool-undo").click(); // the reset
  await expect(body).toHaveAttribute("data-behavior", "sway y 25 4");
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});

test("studio: Preview runs the world and Back to editing (or Escape) returns", async ({ page }) => {
  const { errors, unmocked } = await openStudio(page);
  const studio = page.locator("[data-page=studio]");
  await studio.getByTestId("tool-add").click();
  await page.locator(".sheet.library .tile").click();
  await expect(studio).toHaveAttribute("data-instances", "1");
  await expect(studio).toHaveAttribute("data-preview", "off");
  await studio.getByTestId("tool-preview").click();
  await expect(studio).toHaveAttribute("data-preview", "on");
  await expect(studio.getByTestId("tool-preview")).toHaveAttribute("aria-label", "Back to editing");
  await expect(studio.getByTestId("tool-add")).toBeDisabled(); // editing is off
  await expect(studio.getByTestId("preview-note")).toBeVisible();
  await expect(studio).toHaveAttribute("data-selected", "");
  await studio.getByTestId("tool-preview").click();
  await expect(studio).toHaveAttribute("data-preview", "off");
  await expect(studio.getByTestId("tool-add")).toBeEnabled();
  await studio.getByTestId("tool-preview").click();
  await expect(studio).toHaveAttribute("data-preview", "on");
  await page.keyboard.press("Escape");
  await expect(studio).toHaveAttribute("data-preview", "off");
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});

// TRI-104: a selected instance of an editor-made asset offers its source document in the asset editor, as a copy.
test("studio: Edit a copy in the asset editor opens the asset's document", async ({ page }) => {
  const { errors, unmocked } = await openStudio(page);
  const studio = page.locator("[data-page=studio]");
  await studio.getByTestId("tool-add").click();
  await page.locator(".sheet.library .tile").click();
  await expect(studio).toHaveAttribute("data-instances", "1");
  const edit = studio.getByTestId("edit-copy");
  await expect(edit).toBeVisible();
  await expect(edit).toHaveAttribute("href", "/studio/asset/1?media=https://fixtures.test"); // the probe answered 200
  await edit.click();
  await page.waitForURL(/\/studio\/asset\/1\?/);
  const editor = page.locator('[data-page="studio-asset"]');
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("data-parts", "1");
  await expect(editor.getByTestId("copy-banner")).toBeVisible();
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});
