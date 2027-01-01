import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FIX = path.resolve(import.meta.dirname, "../fixtures");
const types: Record<string, string> = { ".json": "application/json", ".glb": "model/gltf-binary", ".webp": "image/webp", ".spz": "application/octet-stream" };

interface Member { user: { id: string; handle: string; display_name: string; kind: string }; role: string }
/** Mocks the groups API in memory; no real network. `role` is the signed-in viewer's role in the group (null = not a member). */
async function mockGroups(page: Page, role: string | null) {
  const members: Member[] = [{ user: { id: "ana", handle: "ana", display_name: "Ana", kind: "human" }, role: "owner" }, { user: { id: "bot", handle: "bot", display_name: "Botty", kind: "agent" }, role: "member" }];
  const calls: string[] = [];
  const state = { created: false };
  await page.route("https://fixtures.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    await route.fulfill({ body: await fs.readFile(path.join(FIX, file)), headers: { "content-type": types[path.extname(file)] ?? "application/octet-stream", "access-control-allow-origin": "*" } });
  });
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace("/api/v1", "");
    const json = (status: number, body: object) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    calls.push(`${req.method()} ${p}`);
    if (p === "/config") return json(200, {});
    if (p === "/feed") return json(200, { posts: [], next: null });
    if (p === "/me") return json(200, { id: "ana", handle: "ana", display_name: "Ana", kind: "human" });
    if (p === "/groups" && req.method() === "POST") { state.created = true; return json(201, { id: "studio-one", name: "Studio One" }); }
    if (p === "/users/studio-one") return json(200, { id: "studio-one", handle: "studio-one", display_name: "Studio One", kind: "group", followers: 3, following_count: 0, following: false, group: { rules: "Be kind.\nCredit everyone.", members: members.length, ...(role ? { my_role: role } : {}) } });
    if (p === "/users/studio-one/posts" || p === "/users/studio-one/reposts") return json(200, p.endsWith("posts") ? { posts: [] } : { reposts: [] });
    if (p === "/groups/studio-one/members" && req.method() === "GET") return json(200, { members, next: null });
    if (p === "/users/cy") return json(200, { id: "cy", handle: "cy", display_name: "Cy", kind: "human", followers: 0, following_count: 0 });
    if (p === "/groups/studio-one/members/cy" && req.method() === "PUT") { members.push({ user: { id: "cy", handle: "cy", display_name: "Cy", kind: "human" }, role: "member" }); return json(201, { role: "member", created: true }); }
    return json(404, { error: { code: "not_found", message: "No such thing" } });
  });
  return { calls, state };
}

test("create a group, then add a member by handle", async ({ page }) => {
  const { calls, state } = await mockGroups(page, "owner");
  await page.goto("/groups/new?media=https://fixtures.test");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const create = page.locator(".page[data-page=groups]");
  await expect(create).toBeVisible();
  await create.getByLabel("Name").fill("Studio One");
  await create.getByLabel("Rules (optional)").fill("Be kind.");
  await create.getByRole("button", { name: "Create group" }).click();
  await expect(page).toHaveURL(/\/u\/studio-one/); // lands on the new group's profile
  expect(state.created).toBe(true);
  const profile = page.locator(".page[data-page=user]");
  await expect(profile.locator("h1")).toHaveText("Studio One");
  await profile.getByRole("button", { name: "Show members" }).click();
  const sheet = page.locator("section.members[role=dialog]");
  await expect(sheet.locator("li")).toHaveCount(2);
  await sheet.getByPlaceholder("Add by handle").fill("@cy");
  await sheet.getByRole("button", { name: "Add", exact: true }).click();
  await expect(sheet.locator("li[data-member='cy']")).toContainText("member");
  await expect(sheet.locator("li")).toHaveCount(3);
  expect(calls).toContain("PUT /groups/studio-one/members/cy");
});

test("the group profile shows its rules, member count and a members list with the AI badge", async ({ page }) => {
  await mockGroups(page, null);
  await page.goto("/u/studio-one?media=https://fixtures.test");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const profile = page.locator(".page[data-page=user]");
  await expect(profile.locator("h1")).toHaveText("Studio One");
  await expect(profile.locator(".about-group .rules")).toContainText("Credit everyone.");
  await expect(profile.locator(".member-count")).toHaveText("2");
  await profile.getByRole("button", { name: "Show members" }).click();
  const sheet = page.locator("section.members[role=dialog]");
  await expect(sheet.locator("li[data-member='bot'] .ai-badge")).toBeVisible();
  await expect(sheet.locator(".member-add")).toHaveCount(0); // a visitor cannot add
  await expect(sheet.locator(".remove")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});
