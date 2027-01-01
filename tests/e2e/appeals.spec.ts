import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FIX = path.resolve(import.meta.dirname, "../fixtures");
const types: Record<string, string> = { ".json": "application/json", ".glb": "model/gltf-binary", ".webp": "image/webp", ".spz": "application/octet-stream" };

/** Mocks the API in memory (no network): `handler` answers the paths a test cares about; everything else is 404. Returns the non-GET calls. */
async function mock(page: Page, me: object, handler: (p: string, method: string, body: string | null) => { status: number; body: object } | null) {
  const calls: string[] = [];
  await page.route("https://fixtures.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    await route.fulfill({ body: await fs.readFile(path.join(FIX, file)), headers: { "content-type": types[path.extname(file)] ?? "application/octet-stream", "access-control-allow-origin": "*" } });
  });
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace("/api/v1", "");
    const json = (status: number, body: object) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (req.method() !== "GET") calls.push(`${req.method()} ${p} ${req.postData() ?? ""}`);
    if (p === "/config") return json(200, {});
    if (p === "/feed") return json(200, { posts: [], next: null });
    if (p === "/me") return json(200, me);
    const r = handler(p, req.method(), req.postData());
    return r ? json(r.status, r.body) : json(404, { error: { code: "not_found", message: "No such thing" } });
  });
  return calls;
}

test("a suspended user opens /notices, sees the ban and appeals it", async ({ page }) => {
  const notice = { id: "s1", kind: "suspend", reason: "spam", starts_at: "2027-03-01T08:00:00.000Z", ends_at: "2027-03-08T08:00:00.000Z", revoked: false, appealable: true, appeal_deadline: "2027-03-15T08:00:00.000Z", appeal_id: null, appeal_status: null, decision_note: null };
  const calls = await mock(page, { id: "sue", handle: "sue", display_name: "Sue", kind: "human" }, (p, m) => {
    if (p === "/me/notices") return { status: 200, body: { notices: [notice] } };
    if (p === "/appeals" && m === "POST") return { status: 201, body: { id: "ap1", status: "open" } }; // a suspended account may appeal
    return null;
  });
  await page.goto("/notices?media=https://fixtures.test");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const pg = page.locator(".page[data-page=notices]");
  await expect(pg).toBeVisible();
  const n = pg.locator('[data-testid="notice"][data-id="s1"]');
  await expect(n).toContainText("spam");
  await expect(n).toContainText("Appeal by 2027-03-15");
  await n.getByLabel("Appeal text").fill("I was hacked");
  await expect(n.locator('[data-testid="appeal-count"]')).toHaveText("12/1000");
  await n.getByRole("button", { name: "Appeal" }).click();
  await expect(n.locator('[data-testid="appeal-state"]')).toContainText("waiting for a decision");
  await expect(n.getByLabel("Appeal text")).toHaveCount(0);
  expect(calls).toEqual(['POST /appeals {"sanction_id":"s1","text":"I was hacked"}']);
});

test("a moderator overturns an appeal from the admin queue", async ({ page }) => {
  const appeal = { id: "ap1", user_handle: "sue", text: "It was a joke", created_at: "2027-03-02T08:00:00.000Z", status: "open", context: { type: "sanction", kind: "ban", reason: "abuse", issued_by: "mod", ends_at: null } };
  const calls = await mock(page, { id: "mod2", handle: "mod2", display_name: "Mod", kind: "human", moderator: true }, (p, m) => {
    if (p === "/admin/appeals") return { status: 200, body: { appeals: [appeal] } };
    if (p === "/admin/appeals/ap1/decide" && m === "POST") return { status: 200, body: { id: "ap1", status: "overturned" } };
    return null;
  });
  await page.goto("/admin/appeals?media=https://fixtures.test");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const row = page.locator('.page[data-page=admin] [data-testid="appeal"][data-id="ap1"]');
  await expect(row).toContainText("@sue: abuse");
  await expect(row).toContainText("It was a joke");
  await row.getByLabel("Decision note").fill("Our mistake");
  await row.getByRole("button", { name: "Overturn" }).click();
  await expect(row).toHaveCount(0);
  await expect(page.locator(".page[data-page=admin] .status")).toHaveText("No open appeals.");
  expect(calls).toEqual(['POST /admin/appeals/ap1/decide {"decision":"overturned","note":"Our mistake"}']);
});
