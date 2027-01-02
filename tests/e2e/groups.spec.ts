import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FIX = path.resolve(import.meta.dirname, "../fixtures");
const types: Record<string, string> = { ".json": "application/json", ".glb": "model/gltf-binary", ".webp": "image/webp", ".spz": "application/octet-stream" };

interface Member { user: { id: string; handle: string; display_name: string; kind: string }; role: string }
/** Mocks the groups API in memory; no real network. `role` is the signed-in viewer's role in the group (null = not a member). */
async function mockGroups(page: Page, initialRole: string | null, signedIn = true) {
  let role = initialRole;
  const invites: { id: string; uses: number; max_uses: number; expires_at: string; revoked: boolean; active: boolean }[] = [];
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
    if (p === "/me") return signedIn ? json(200, { id: "ana", handle: "ana", display_name: "Ana", kind: "human" }) : json(401, { error: { code: "unauthenticated", message: "Sign in" } });
    if (p === "/groups" && req.method() === "POST") { state.created = true; return json(201, { id: "studio-one", name: "Studio One" }); }
    if (p === "/users/studio-one") return json(200, { id: "studio-one", handle: "studio-one", display_name: "Studio One", kind: "group", followers: 3, following_count: 0, following: false, group: { rules: "Be kind.\nCredit everyone.", members: members.length, ...(role ? { my_role: role } : {}) } });
    if (p === "/groups/studio-one" && req.method() === "GET") return json(200, { id: "studio-one", name: "Studio One", rules: "Be kind.\nCredit everyone.", members: members.length, my_role: role, home_post_id: null, home_world: null });
    if (p === "/groups/studio-one/feed") return json(200, { posts: [], next: null });
    if (p === "/groups/studio-one/invites" && req.method() === "POST") { invites.push({ id: "i1", uses: 0, max_uses: 10, expires_at: "2027-03-08T00:00:00.000Z", revoked: false, active: true }); return json(201, { id: "i1", link: "/g/studio-one#invite=gi_secrettoken1234567890" }); }
    if (p === "/groups/studio-one/invites" && req.method() === "GET") return json(200, { invites });
    if (p === "/groups/studio-one/invites/i1" && req.method() === "DELETE") { invites.length = 0; return json(200, { id: "i1", revoked: true }); }
    if (p === "/groups/studio-one/join" && req.method() === "POST") { calls.push(`BODY ${req.postData()}`); role = "member"; return json(200, { group_id: "studio-one", user_id: "ana", role: "member", joined: true }); }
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
  // Diagnostics for the next CI failure: anything that leaves the mocked origins or fails shows in the test output.
  page.on("requestfailed", (r) => console.log(`[groups flake] requestfailed ${r.url()} ${r.failure()?.errorText}`));
  page.on("console", (m) => { if (m.type() === "error") console.log(`[groups flake] console ${m.text()}`); });
  await page.goto("/groups/new?media=https://fixtures.test");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const create = page.locator(".page[data-page=groups]");
  await expect(create).toBeVisible();
  await create.getByLabel("Name").fill("Studio One");
  await create.getByLabel("Rules (optional)").fill("Be kind.");
  await create.getByRole("button", { name: "Create group" }).click();
  await expect(page).toHaveURL(/\/u\/studio-one\?media=https:\/\/fixtures\.test/); // lands on the new group's profile, still on the fixture media host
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

test("an invite link: the join sheet confirms, clears the fragment and shows the member state", async ({ page }) => {
  const { calls } = await mockGroups(page, null);
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/g/studio-one?media=https://fixtures.test#invite=gi_secrettoken1234567890");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const sheet = page.locator("section.sheet[role=dialog]");
  await expect(sheet).toContainText("Studio One");
  await sheet.getByRole("button", { name: "Join group" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".page[data-page=user] .member-state")).toHaveText("You are a member");
  expect(new URL(page.url()).hash).toBe("");
  expect(calls).toContain('BODY {"token":"gi_secrettoken1234567890"}');
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});

test("signed out, an invite link asks to sign in and joins nothing", async ({ page }) => {
  const { calls } = await mockGroups(page, null, false);
  await page.goto("/g/studio-one?media=https://fixtures.test#invite=gi_secrettoken1234567890");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const sheet = page.locator("section.sheet[role=dialog]");
  await expect(sheet.getByRole("link", { name: "Sign in" })).toBeVisible();
  expect(calls.some((c) => c.startsWith("POST /groups/studio-one/join"))).toBe(false);
});

test("signed out, the invite link survives sign-in and lands back on the group page", async ({ page }) => {
  let signedIn = false;
  const { calls } = await mockGroups(page, null, false);
  await page.route("**/api/v1/auth/token", (route) => { signedIn = true; return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "ana", handle: "ana", display_name: "Ana", kind: "human" }) }); });
  // after sign-in /me answers; later-registered routes win, so re-mock /me and the group as a signed-in visitor
  await page.route("**/api/v1/me", (route) => signedIn ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "ana", handle: "ana", display_name: "Ana", kind: "human" }) }) : route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: "unauthenticated", message: "Sign in" } }) }));
  await page.goto("/g/studio-one?media=https://fixtures.test#invite=gi_secrettoken1234567890");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const sheet = page.locator("section.sheet[role=dialog]");
  await sheet.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(page.url()).not.toContain("invite");
  await page.locator("form.composer input[name='token']").fill("lt_logintoken");
  await page.locator("form.composer").getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/g\/studio-one\?media=https:\/\/fixtures\.test#invite=gi_secrettoken1234567890/);
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  await sheet.getByRole("button", { name: "Join group" }).click();
  expect(calls).toContain('BODY {"token":"gi_secrettoken1234567890"}');
});

test("an owner creates an invite link and can copy or revoke it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await mockGroups(page, "owner");
  await page.goto("/g/studio-one?media=https://fixtures.test");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const profile = page.locator(".page[data-page=user]");
  await profile.getByRole("button", { name: "Invite people" }).click();
  const sheet = page.locator("section.sheet[role=dialog]");
  await sheet.getByRole("button", { name: "Create link" }).click();
  await expect(sheet.getByLabel("Invite link", { exact: true })).toHaveValue(/\/g\/studio-one#invite=gi_secrettoken/);
  await expect(sheet.getByRole("button", { name: "Copy invite link" })).toBeVisible();
  await expect(sheet.locator("li[data-invite='i1']")).toContainText("0/10 used");
  await sheet.getByRole("button", { name: /Revoke invite/ }).click();
  await expect(sheet.locator("li[data-invite]")).toHaveCount(0);
});

/** Mocks a group as seen by a moderator (TRI-110): one post that can be hidden and unhidden, and a members list with a pausable member. No real network. */
async function mockModeration(page: Page) {
  const hidden = new Map<string, string>();
  const paused = { until: null as string | null };
  const calls: string[] = [];
  await page.route("https://fixtures.test/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    await route.fulfill({ body: await fs.readFile(path.join(FIX, file)), headers: { "content-type": types[path.extname(file)] ?? "application/octet-stream", "access-control-allow-origin": "*" } });
  });
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace("/api/v1", "");
    const json = (status: number, body: object) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    calls.push(`${req.method()} ${p}${url.search}`);
    const post = (h?: string) => ({ id: "p1", kind: "asset", title: "Teapot", status: "published", media: null, ...(h ? { hidden: { reason: h } } : {}) });
    if (p === "/config") return json(200, {});
    if (p === "/feed") return json(200, { posts: [], next: null });
    if (p === "/me") return json(200, { id: "bob", handle: "bob", display_name: "Bob", kind: "human" });
    if (p === "/users/studio-one") return json(200, { id: "studio-one", handle: "studio-one", display_name: "Studio One", kind: "group", followers: 0, following_count: 0, following: false, group: { rules: "Be kind.", members: 3, my_role: "owner" } });
    if (p === "/groups/studio-one" && req.method() === "GET") return json(200, { id: "studio-one", name: "Studio One", rules: "Be kind.", members: 3, my_role: "owner", home_post_id: null, home_world: null, limits: { posts_today: 2, posts_cap: 30, member_posts_cap: 10, members: 3, members_cap: 500, invites_active: 1, invites_cap: 20 } });
    if (p === "/groups/studio-one/feed") return json(200, { posts: url.searchParams.get("hidden") === "1" ? (hidden.has("p1") ? [post(hidden.get("p1"))] : []) : hidden.has("p1") ? [] : [post()], next: null });
    if (p === "/groups/studio-one/posts/p1/hide" && req.method() === "POST") { hidden.set("p1", (JSON.parse(req.postData() ?? "{}") as { reason: string }).reason); return json(200, { post_id: "p1", hidden: true, changed: true }); }
    if (p === "/groups/studio-one/posts/p1/hide" && req.method() === "DELETE") { hidden.delete("p1"); return json(200, { post_id: "p1", hidden: false, changed: true }); }
    if (p === "/groups/studio-one/members" && req.method() === "GET") return json(200, { next: null, members: [{ user: { id: "ana", handle: "ana", display_name: "Ana", kind: "human" }, role: "owner" }, { user: { id: "cy", handle: "cy", display_name: "Cy", kind: "human" }, role: "member", ...(paused.until ? { posting_banned_until: paused.until } : {}) }] });
    if (p === "/groups/studio-one/members/cy/posting-ban" && req.method() === "PUT") { calls.push(`BODY ${req.postData()}`); paused.until = "2027-03-08T00:00:00.000Z"; return json(200, { user_id: "cy", posting_banned_until: paused.until, indefinite: false }); }
    if (p === "/groups/studio-one/members/cy/posting-ban" && req.method() === "DELETE") { paused.until = null; return json(200, { changed: true }); }
    if (p === "/users/studio-one/posts" || p === "/users/studio-one/reposts") return json(200, p.endsWith("posts") ? { posts: [] } : { reposts: [] });
    return json(404, { error: { code: "not_found", message: "No such thing" } });
  });
  return { calls };
}

test("a moderator hides a post from the group with a reason and finds it under Hidden", async ({ page }) => {
  const { calls } = await mockModeration(page);
  await page.goto("/g/studio-one?media=https://fixtures.test");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  const profile = page.locator(".page[data-page=user]");
  await expect(profile.getByLabel("Group limits")).toContainText("Uploads today 2/30");
  await profile.getByRole("button", { name: "Moderate posts" }).click();
  const sheet = page.locator("section.sheet[role=dialog]");
  await sheet.getByRole("button", { name: "Hide Teapot from group" }).click();
  await sheet.getByLabel("Reason").fill("off topic");
  await sheet.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(sheet.locator("li[data-post='p1']")).toHaveCount(0); // gone from the Posts list
  expect(calls).toContain("POST /groups/studio-one/posts/p1/hide");
  await sheet.getByRole("button", { name: "Hidden" }).click();
  const row = sheet.locator("li[data-post='p1']");
  await expect(row).toContainText("off topic");
  await row.getByRole("button", { name: "Unhide Teapot" }).click();
  await expect(sheet.locator("li[data-post='p1']")).toHaveCount(0);
  await expect(sheet.getByText("Nothing is hidden")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("pause posting from the members sheet, then lift it", async ({ page }) => {
  const { calls } = await mockModeration(page);
  await page.goto("/g/studio-one?media=https://fixtures.test");
  await expect(page.locator("html[data-shell=true]")).toBeAttached();
  await page.locator(".page[data-page=user]").getByRole("button", { name: "Show members" }).click();
  const sheet = page.locator("section.members[role=dialog]");
  await expect(sheet.locator("li[data-member='ana'] .pause")).toHaveCount(0); // the owner cannot be paused
  await sheet.getByRole("button", { name: "Pause posting for @cy" }).click();
  await sheet.getByLabel("Pause length").selectOption("7");
  await sheet.getByLabel("Reason").fill("spam");
  await sheet.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(sheet.locator("li[data-member='cy'] .paused")).toHaveText("Paused until 2027-03-08");
  expect(calls).toContain('BODY {"duration_days":7,"reason":"spam"}');
  await sheet.getByRole("button", { name: "Lift pause for @cy" }).click();
  await expect(sheet.locator("li[data-member='cy'] .paused")).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Pause posting for @cy" })).toBeVisible();
});
