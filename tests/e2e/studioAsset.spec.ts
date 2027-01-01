import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";

const FIX = path.resolve(import.meta.dirname, "../fixtures");

/** The asset editor with every network call mocked: the API (signed in), the save flow (POST, PUT, poll) and the fixtures host. No canvas pointer events are used anywhere. */
async function openEditor(page: Page, compile: "ok" | "failed" = "ok") {
  const errors: string[] = [];
  const unmocked: string[] = [];
  const calls: { method: string; path: string; body: unknown }[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://fixtures.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    await route.fulfill({ body: await fs.readFile(path.join(FIX, file)), headers: { "content-type": file.endsWith(".glb") ? "model/gltf-binary" : file.endsWith(".webp") ? "image/webp" : "application/json", "access-control-allow-origin": "*" } });
  });
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    const p = pathname.replace("/api/v1", "");
    if (p === "/me") return json(route, 200, { id: "u1" });
    if (p === "/feed") return json(route, 200, { posts: [], next: null });
    const body = req.postData() ? JSON.parse(req.postData()!) : undefined;
    if (req.method() === "POST" && p === "/posts") { calls.push({ method: "POST", path: p, body }); return json(route, 201, { id: "p9" }); }
    if (req.method() === "PUT" && p === "/assets/a-p9/doc") { calls.push({ method: "PUT", path: p, body }); return json(route, 202, { asset_id: "a-p9", post_id: "p9", version: 1, compile: { status: "pending" } }); }
    if (req.method() === "GET" && p === "/assets/a-p9/doc") return json(route, 200, { asset_id: "a-p9", version: 1, asset_version: 1, status: compile, doc: {}, ...(compile === "failed" ? { error: { code: "compile_failed", message: "The optimizer refused the model." } } : {}) });
    unmocked.push(`${req.method()} ${p}`);
    return json(route, 404, { error: { code: "not_found", message: "x" } });
  });
  await page.goto("/studio/asset?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const editor = page.locator('[data-page="studio-asset"]');
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("data-parts", "0");
  return { editor, errors, unmocked, calls };
}

test("asset editor: build a 2-part asset with buttons and number fields only, watch the meter, save, compile ok, place in a world", async ({ page }) => {
  const { editor, errors, unmocked, calls } = await openEditor(page);
  const tri = editor.getByTestId("meter-triangles");
  await expect(tri).toHaveAttribute("data-value", "0");
  await expect(editor.getByTestId("save-asset")).toBeDisabled(); // no parts yet

  await editor.getByTestId("part-add").click();
  await editor.getByTestId("part-prim-box").click();
  await expect(editor).toHaveAttribute("data-parts", "1");
  await expect(tri).toHaveAttribute("data-value", "12");
  await editor.getByTestId("part-add").click();
  await editor.getByTestId("part-prim-cylinder").click();
  await expect(editor).toHaveAttribute("data-parts", "2");
  await expect(tri).toHaveAttribute("data-value", "60"); // 12 + 4 x 12 segments
  await expect(editor.getByTestId("meter-parts")).toHaveAttribute("data-value", "2");

  const field = async (label: string, value: string) => { const f = editor.getByLabel(label, { exact: true }); await f.fill(value); await f.press("Enter"); };
  await field("Part segments", "32"); // the cylinder is selected
  await expect(tri).toHaveAttribute("data-value", String(12 + 128));
  await field("Part position X", "1.5");
  await editor.getByTestId("swatch-4").click();
  await expect(editor.getByLabel("Part colour", { exact: true })).toHaveValue("#f0a63c");
  await field("Part colour", "#112233");
  await expect(editor.getByLabel("Part colour", { exact: true })).toHaveValue("#112233");

  const rows = editor.getByTestId("part-row");
  await expect(rows).toHaveCount(2);
  await rows.nth(0).click();
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
  await field("Part size X", "2");
  await expect(editor.getByLabel("Part size X", { exact: true })).toHaveValue("2");

  await editor.getByTestId("tool-undo").click(); // the size
  await expect(editor.getByLabel("Part size X", { exact: true })).toHaveValue("1");
  await editor.getByTestId("tool-redo").click();

  await editor.getByTestId("asset-name").fill("Mug");
  await expect(editor.getByTestId("save-asset")).toBeEnabled();
  await editor.getByTestId("save-asset").click();
  await expect(editor.getByTestId("save-status")).toHaveAttribute("data-state", "ok", { timeout: 20_000 });
  await expect(editor.getByTestId("place-in-world")).toBeVisible();
  await expect(editor.getByTestId("place-in-world")).toHaveAttribute("href", "/studio");
  await expect(editor.getByTestId("view-in-library")).toHaveAttribute("href", "/library");

  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /posts", "PUT /assets/a-p9/doc"]);
  expect(calls[0]!.body).toMatchObject({ kind: "asset", title: "Mug", license: "CC-BY-4.0" });
  const doc = calls[1]!.body as { name: string; parts: { prim: string; size: number[]; segments?: number; colour: string; pos: number[] }[] };
  expect(doc.name).toBe("Mug");
  expect(doc.parts.map((p) => p.prim)).toEqual(["box", "cylinder"]);
  expect(doc.parts[0]!.size[0]).toBe(2);
  expect(doc.parts[1]).toMatchObject({ segments: 32, colour: "#112233" });
  expect(doc.parts[1]!.pos[0]).toBe(1.5);
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});

test("asset editor: a validation error blocks Save, and a typed compile failure is shown", async ({ page }) => {
  const { editor, errors, unmocked, calls } = await openEditor(page, "failed");
  await editor.getByTestId("part-add").click();
  await editor.getByTestId("part-prim-sphere").click();
  await expect(editor.getByTestId("save-asset")).toBeEnabled();
  await editor.getByTestId("asset-name").fill("");
  await expect(editor.getByTestId("save-asset")).toBeDisabled();
  await expect(editor.getByTestId("problems")).toContainText("Name");
  await editor.getByTestId("save-asset").click({ force: true }); // a disabled button does nothing
  expect(calls).toEqual([]);
  // an out-of-range number is clamped with a message, never an invalid document
  await editor.getByLabel("Part size X", { exact: true }).fill("99");
  await editor.getByLabel("Part size X", { exact: true }).press("Enter");
  await expect(editor.getByTestId("field-error")).toContainText("must be 0.01 to 10");
  await editor.getByTestId("asset-name").fill("Ball");
  await expect(editor.getByTestId("problems")).toBeHidden();
  await editor.getByTestId("save-asset").click();
  await expect(editor.getByTestId("save-status")).toHaveAttribute("data-state", "failed", { timeout: 20_000 });
  await expect(editor.getByTestId("save-result")).toContainText("The optimizer refused the model.");
  await expect(editor.getByTestId("place-in-world")).toBeHidden();
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});

// TRI-104: groups, a movement and the draw-call meter, with no canvas gesture. The Groups panel starts folded on a phone.
test("asset editor: make a group with a movement, assign a part, watch draw calls, save with groups", async ({ page }) => {
  const { editor, errors, unmocked, calls } = await openEditor(page);
  const draws = editor.getByTestId("meter-draws");
  for (const prim of ["box", "box"]) { await editor.getByTestId("part-add").click(); await editor.getByTestId(`part-prim-${prim}`).click(); }
  await expect(editor).toHaveAttribute("data-parts", "2");
  await expect(draws).toHaveAttribute("data-value", "1"); // one merged mesh

  const toggle = editor.getByTestId("groups-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  // the strip must not cover the stage or the dock with the Groups panel open
  const box = async (sel: string) => (await editor.locator(sel).first().boundingBox())!;
  const stage = await box("div.stage"), strip = await box("div.strip"), dock = await box("nav.dock");
  expect(stage.y + stage.height).toBeLessThanOrEqual(strip.y + 1);
  expect(strip.y + strip.height).toBeLessThanOrEqual(dock.y + 1);
  await expect(editor.getByTestId("group-create")).toBeVisible();

  await editor.getByTestId("part-row").nth(0).click(); // p1
  await editor.getByTestId("group-name").fill("Blades");
  await expect(editor.getByTestId("group-create")).toBeEnabled();
  await editor.getByTestId("group-create").click();
  const row = editor.getByTestId("group-row");
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(row).toContainText("blades");
  await expect(draws).toHaveAttribute("data-value", "1"); // a label does not add a mesh

  await expect(editor.getByTestId("group-behavior-add")).toBeEnabled();
  await editor.getByTestId("group-behavior-add").click();
  await expect(editor.getByTestId("group-behavior-kind-0")).toHaveValue("spin");
  await expect(draws).toHaveAttribute("data-value", "2"); // the group moves: its own mesh, plus the merged one
  await editor.getByLabel("Group pivot Y", { exact: true }).fill("1.5");
  await editor.getByLabel("Group pivot Y", { exact: true }).press("Enter");

  await editor.getByTestId("part-row").nth(1).click(); // p2 joins the group from the part form
  const sel = editor.getByTestId("part-group");
  await expect(sel).toBeVisible();
  await sel.selectOption("blades");
  await expect(draws).toHaveAttribute("data-value", "1"); // no part is left static
  await expect(editor.getByTestId("part-row").nth(1)).toContainText("blades");

  await editor.getByTestId("asset-name").fill("Windmill");
  await expect(editor.getByTestId("tool-preview")).toBeEnabled();
  await editor.getByTestId("save-asset").click();
  await expect(editor.getByTestId("save-status")).toHaveAttribute("data-state", "ok", { timeout: 20_000 });
  const doc = calls.find((c) => c.method === "PUT")!.body as { groups: { id: string; pivot: number[]; behavior?: string }[]; parts: { group?: string }[] };
  expect(doc.groups).toEqual([{ id: "blades", pivot: [0, 1.5, 0], behavior: "spin y 30" }]);
  expect(doc.parts.map((p) => p.group)).toEqual(["blades", "blades"]);
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});
