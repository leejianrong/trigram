import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FIX = path.resolve(import.meta.dirname, "../fixtures");
const types: Record<string, string> = { ".json": "application/json", ".glb": "model/gltf-binary", ".webp": "image/webp", ".spz": "application/octet-stream" };

async function openFeed(page: Page) {
  return openFeedWith(page, "");
}

async function openFeedWith(page: Page, extra: string, at = "/") {
  const { errors, requests } = await routeFixtures(page);
  await page.goto(`${at}?media=https://fixtures.test${extra}`);
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 }); // ready = the 3D engine is loaded too
  return { errors, requests };
}

/** Serve the tiny fixtures for https://fixtures.test and collect console errors and requested files. */
async function routeFixtures(page: Page) {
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
  await page.route("**/api/v1/feed*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ posts: [], next: null }) })); // no API posts unless a test mocks some (registered later, so it wins)
  return { errors, requests };
}

type Pose = { x: number; y: number; z: number; yaw: number; pitch: number };
const fly = (page: Page) => page.evaluate(() => (window as unknown as { __trigram: { fly(): Pose | null } }).__trigram.fly());
const forwardOf = (p: Pose) => [-Math.sin(p.yaw) * Math.cos(p.pitch), Math.sin(p.pitch), -Math.cos(p.yaw) * Math.cos(p.pitch)];
const moved = (a: Pose, b: Pose) => [b.x - a.x, b.y - a.y, b.z - a.z];
const dot = (a: number[], b: number[]) => a.reduce((n, v, i) => n + v * b[i]!, 0);
async function enterWorld(page: Page, index: number) {
  await goTo(page, index);
  const slot = page.locator(".slot").nth(index);
  await expect(slot).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  await slot.locator(".enter").click();
  await expect(slot).toHaveAttribute("data-entered", "true");
  return slot;
}

// Slots of the other tab are hidden, so bring the slot's tab forward first (as a user would) before scrolling to it.
const goTo = (page: Page, i: number) => page.evaluate((n) => {
  const el = document.querySelectorAll<HTMLElement>(".slot")[n];
  if (!el) return;
  if (el.hidden) document.querySelector<HTMLElement>(`.tabs [data-tab=${el.dataset.kind}s]`)?.click();
  el.scrollIntoView({ block: "start" });
}, i);
const visibleKinds = (page: Page) => page.evaluate(() => [...new Set([...document.querySelectorAll<HTMLElement>(".slot")].filter((e) => !e.hidden).map((e) => e.dataset.kind))]);
const states = (page: Page) => page.evaluate(() => (window as unknown as { __trigram: { states(): [string, string][] } }).__trigram.states());
// renderer.info describes the last frame drawn, so wait for two fresh frames before trusting it.
const stats = (page: Page) => page.evaluate(async () => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return (window as unknown as { __trigram: { stats(): { geometries: number; textures: number; triangles: number; splats: boolean; activeId: string } } }).__trigram.stats();
});

test("scrolling 20 items: poster is ready first, one live view at a time, no errors", { tag: "@heavy" }, async ({ page }) => {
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
  const seen: { geometries: number; textures: number; triangles: number; splats: boolean }[] = [];
  for (let i = 0; i < 12; i++) {
    await goTo(page, i);
    await expect(page.locator(".slot").nth(i)).toHaveAttribute("data-state", "live", { timeout: 45_000 });
    seen.push(await stats(page));
  }
  // A glTF item must render only itself: the fixture sphere is 1152 triangles. Extra triangles mean the previous splat is still being drawn.
  for (const [i, v] of seen.entries()) if (!v.splats) expect(v.triangles, `triangles at item ${i}`).toBe(1152);
  // Splat items hold more textures than glTF items, so compare each item with the previous one of the same kind (i % 3).
  // Spark allocates a fixed set of textures lazily during the first two splat visits (when exactly depends on CI speed), so measure from the third visit on: a per-visit leak still shows up as growth between 6 and 9 (and 7 and 10, 8 and 11).
  for (let k = 0; k < 3; k++) {
    const series = seen.filter((_, i) => i % 3 === k).slice(2);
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

type View = { azimuth: number; elevation: number; zoom: number };
const view = (page: Page) => page.evaluate(() => (window as unknown as { __trigram: { view(): View } }).__trigram.view());

async function liveFirstItem(page: Page) {
  await openFeed(page);
  await expect(page.locator(".slot").nth(0)).toHaveAttribute("data-state", "live", { timeout: 45_000 });
}

test("tapping a gizmo axis snaps to the top and bottom views", async ({ page }) => {
  await liveFirstItem(page);
  await page.locator('.slot[data-state=live] .gizmo [data-axis="+y"]').click();
  await expect.poll(async () => (await view(page)).elevation, { timeout: 20_000 }).toBeGreaterThan(1.5);
  await page.locator('.slot[data-state=live] .gizmo [data-axis="-y"]').click();
  await expect.poll(async () => (await view(page)).elevation, { timeout: 20_000 }).toBeLessThan(-1.5);
  await page.locator('.slot[data-state=live] .gizmo [data-axis="+z"]').click();
  await expect.poll(async () => Math.abs((await view(page)).elevation), { timeout: 20_000 }).toBeLessThan(0.01);
});

test("dragging the gizmo orbits in both axes", async ({ page }) => {
  await liveFirstItem(page);
  const gizmo = page.locator(".slot[data-state=live] .gizmo");
  const box = (await gizmo.boundingBox())!;
  // Find a point on the gizmo background (not on an axis ball) to start the drag.
  const start = await gizmo.evaluate((el) => {
    const r = el.getBoundingClientRect();
    for (let dy = 8; dy < r.height - 8; dy += 6) for (let dx = 8; dx < r.width - 8; dx += 6) {
      if (document.elementFromPoint(r.left + dx, r.top + dy) === el) return { x: r.left + dx, y: r.top + dy };
    }
    return null;
  });
  expect(start, `background point inside ${JSON.stringify(box)}`).not.toBeNull();
  const before = await view(page);
  await page.mouse.move(start!.x, start!.y);
  await page.mouse.down();
  await page.mouse.move(start!.x - 20, start!.y + 40, { steps: 6 });
  await page.mouse.up();
  const after = await view(page);
  expect(after.elevation - before.elevation).toBeGreaterThan(0.3);
  expect(Math.abs(after.azimuth - before.azimuth)).toBeGreaterThan(0.1);
});

test("pinching on the model zooms", async ({ page }) => {
  await liveFirstItem(page);
  const before = await view(page);
  await page.locator("canvas.viewer").evaluate((c) => {
    const fire = (type: string, id: number, x: number) =>
      c.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: x, clientY: 400, bubbles: true }));
    fire("pointerdown", 1, 150); fire("pointerdown", 2, 250);
    for (let i = 1; i <= 5; i++) { fire("pointermove", 1, 150 - i * 15); fire("pointermove", 2, 250 + i * 15); }
    fire("pointerup", 1, 75); fire("pointerup", 2, 325);
  });
  const after = await view(page);
  expect(after.zoom).toBeLessThan(before.zoom * 0.7); // fingers moved apart: closer to the model
});

test("a failed manifest shows a message and a retry button instead of a black screen", async ({ page }) => {
  await page.route("https://fixtures.test/**", (route) => route.fulfill({ status: 503, body: "down", headers: { "access-control-allow-origin": "*" } }));
  await page.goto("/?media=https://fixtures.test");
  await expect(page.locator("#boot-error")).toContainText("Could not start the feed");
  await expect(page.locator("#boot-error button")).toBeVisible();
});

test("debug HUD runs a tour and returns a report", { tag: "@heavy" }, async ({ page }) => {
  test.setTimeout(180_000);
  const { errors } = await openFeedWith(page, "&debug=1");
  await expect(page.locator("#hud")).toBeVisible();
  const report = await page.evaluate(() =>
    (window as unknown as { __trigram: { tour(o: { dwellMs: number; extraSwipes: number }): Promise<{ items: { state: string; fps: number }[]; swipes: { errors: number; count: number }; firstPosterMs: number | null }> } }).__trigram.tour({ dwellMs: 150, extraSwipes: 6 }));
  expect(report.items).toHaveLength(20);
  expect(report.items.every((i) => i.state === "live")).toBe(true);
  expect(report.items.every((i) => i.fps > 0)).toBe(true);
  expect(report.swipes).toMatchObject({ count: 6, errors: 0 });
  expect(report.swipes).toMatchObject({ texturesEnd: expect.any(Number) });
  expect(report.firstPosterMs).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

for (const [index, label] of [[1, "splat"], [2, "glTF scene"]] as const) {
  test(`world posts: Enter locks the feed on a ${label}, Exit returns to the same item`, async ({ page }) => {
    test.setTimeout(120_000); // software GL stalls the main thread while a splat frame renders
    const { errors } = await openFeed(page);
    await expect(page.locator(".slot").nth(0).locator(".enter")).toHaveCount(0); // assets have no Enter
    await goTo(page, index);
    const slot = page.locator(".slot").nth(index);
    await expect(slot).toHaveAttribute("data-state", "live", { timeout: 45_000 });
    await slot.locator(".enter").click();
    await expect(slot).toHaveAttribute("data-entered", "true");
    await expect(page.locator(".tabs")).toBeHidden(); // no tab switching while inside a world
    await expect(page.locator(".bar")).toBeHidden(); // nor the app chrome and post actions
    await expect(slot.locator(".actions")).toBeHidden();
    expect(await page.locator("#feed").evaluate((f) => getComputedStyle(f).overflowY)).toBe("hidden");

    // Entered: one-finger drag looks around (it would scroll the feed otherwise) and the orbit camera stays put.
    const before = (await fly(page))!;
    expect(before).not.toBeNull();
    const orbitBefore = await view(page);
    await page.locator("canvas.viewer").evaluate((c) => {
      const fire = (type: string, y: number) => c.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "touch", clientX: 200, clientY: y, bubbles: true }));
      fire("pointerdown", 300);
      for (let i = 1; i <= 6; i++) fire("pointermove", 300 + i * 20);
      fire("pointerup", 420);
    });
    expect(Math.abs((await fly(page))!.pitch - before.pitch)).toBeGreaterThan(0.3);
    expect(await view(page)).toEqual(orbitBefore);

    await slot.locator(".exit").click();
    expect(await fly(page)).toBeNull();
    await expect(slot).not.toHaveAttribute("data-entered", "true");
    expect(await page.locator("#feed").evaluate((f) => getComputedStyle(f).overflowY)).toBe("scroll");
    expect((await states(page)).find(([, s]) => s === "live")?.[0]).toBe(`fx-${index}`);
    expect(errors).toEqual([]);
  });
}

test("world posts: the browser Back button exits a world too", async ({ page }) => {
  test.setTimeout(120_000);
  await openFeed(page);
  await goTo(page, 1);
  const slot = page.locator(".slot").nth(1);
  await expect(slot).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  await slot.locator(".enter").click();
  await expect(slot).toHaveAttribute("data-entered", "true");
  await page.goBack();
  await expect(slot).not.toHaveAttribute("data-entered", "true");
  await expect(slot).toHaveAttribute("data-state", "live");
});

test("fly mode: WASD moves forward, back and sideways relative to where you look", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await openFeed(page);
  await enterWorld(page, 2);
  const start = (await fly(page))!;
  const fwd = forwardOf(start);
  await page.keyboard.down("w");
  await page.waitForTimeout(600);
  await page.keyboard.up("w");
  const afterW = (await fly(page))!;
  expect(dot(moved(start, afterW), fwd)).toBeGreaterThan(0.01);

  await page.keyboard.down("s");
  await page.waitForTimeout(600);
  await page.keyboard.up("s");
  const afterS = (await fly(page))!;
  expect(dot(moved(afterW, afterS), fwd)).toBeLessThan(-0.01);

  await page.keyboard.down("e");
  await page.waitForTimeout(400);
  await page.keyboard.up("e");
  expect(((await fly(page))!.y) - afterS.y).toBeGreaterThan(0.005);

  // Released keys stop the camera.
  const rest = (await fly(page))!;
  await page.waitForTimeout(300);
  expect(await fly(page)).toEqual(rest);
  expect(errors).toEqual([]);
});

test("fly mode: the joystick moves the camera and the controls survive rotating the phone", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await openFeed(page);
  const slot = await enterWorld(page, 2);
  const stick = slot.locator(".joystick");
  await expect(stick).toBeVisible();
  const box = (await stick.boundingBox())!;
  const start = (await fly(page))!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 4, { steps: 4 }); // push fully forward
  await page.waitForTimeout(600);
  await page.mouse.up();
  const after = (await fly(page))!;
  expect(dot(moved(start, after), forwardOf(start))).toBeGreaterThan(0.01);

  // Rotate to landscape: same pose, still entered, controls still on screen.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.height, height: size.width });
  await expect(slot).toHaveAttribute("data-entered", "true");
  await expect(stick).toBeVisible();
  await expect(slot.locator(".fly-btn").first()).toBeVisible();
  const rest = (await fly(page))!;
  expect(rest.yaw).toBeCloseTo(after.yaw);
  expect(rest.pitch).toBeCloseTo(after.pitch);
  const b2 = (await stick.boundingBox())!;
  expect(b2.y + b2.height).toBeLessThanOrEqual(size.width);
  expect(errors).toEqual([]);
});

for (const [index, label] of [[1, "splat"], [2, "glTF scene"]] as const) {
  test(`10 enter/exit cycles on a ${label} leave GPU memory flat`, { tag: "@heavy" }, async ({ page }) => {
    test.setTimeout(180_000);
    // Splats draw at pixel ratio 2 by default: ~1.5M px of software-GL fill per frame on this profile, which starves the page on a shared runner.
    // The cycles test lifecycle, not fill rate, so draw them at 1 (the same ?splatpr override the A/B perf runs use).
    const { errors } = await openFeedWith(page, "&splatpr=1");
    const slot = await enterWorld(page, index);
    const seen: { geometries: number; textures: number }[] = [];
    const timings: string[] = [];
    let t = Date.now();
    const lap = (what: string) => { const n = Date.now(); timings.push(`${what}: ${n - t} ms`); console.log(`[tri-89] ${label} ${timings.at(-1)}`); t = n; };
    for (let i = 0; i < 10; i++) {
      if (i > 0) await slot.locator(".enter").click();
      await expect(slot).toHaveAttribute("data-entered", "true");
      await page.keyboard.down("w");
      await page.waitForTimeout(150);
      await page.keyboard.up("w");
      await slot.locator(".exit").click();
      lap(`cycle ${i} exit click`);
      await expect(slot).not.toHaveAttribute("data-entered", "true");
      const s = await stats(page);
      lap(`cycle ${i} stats`);
      seen.push({ geometries: s.geometries, textures: s.textures });
    }
    await test.info().attach("cycle-timings", { body: timings.join("\n"), contentType: "text/plain" });
    // Compare from the third cycle on: Spark allocates a few textures lazily at first.
    expect(seen.slice(2).map((s) => s.geometries)).toEqual(Array(8).fill(seen[2]!.geometries));
    // Spark's lazy texture set can land late on a slow runner (one step of 3, seen 9 -> 12 on cycle 10). A leak adds textures every cycle, so bound the spread instead.
    const tex = seen.slice(2).map((s) => s.textures);
    expect(Math.max(...tex) - Math.min(...tex)).toBeLessThanOrEqual(3);
    expect(errors).toEqual([]);
  });
}

test("scripted fly-through reports frame times and moves the camera", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await openFeed(page);
  await enterWorld(page, 2);
  const start = (await fly(page))!;
  const summary = await page.evaluate(() => (window as unknown as { __trigram: { flyThrough(ms: number): Promise<{ frames: number; fps: number }> } }).__trigram.flyThrough(2000));
  expect(summary.frames).toBeGreaterThan(5);
  expect(summary.fps).toBeGreaterThan(0);
  const end = (await fly(page))!;
  expect(Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z)).toBeGreaterThan(0.01);
  expect(errors).toEqual([]);
});

test("Assets and Worlds are separate tabs with their own URL", async ({ page }) => {
  const { errors } = await openFeed(page);
  await expect(page.locator(".tabs [data-tab=assets]")).toHaveAttribute("aria-pressed", "true");
  expect(new URL(page.url()).pathname).toBe("/assets");
  expect(await visibleKinds(page)).toEqual(["asset"]);
  await expect(page.locator(".empty")).toBeHidden(); // the "No assets yet" message only shows for an empty tab
  await page.locator(".tabs [data-tab=worlds]").click();
  expect(new URL(page.url()).pathname).toBe("/worlds");
  expect(new URL(page.url()).searchParams.get("media")).toBe("https://fixtures.test"); // other params survive
  expect(await visibleKinds(page)).toEqual(["world"]);
  await page.locator(".tabs [data-tab=assets]").click();
  expect(await visibleKinds(page)).toEqual(["asset"]);
  expect(errors).toEqual([]);
});

test("a /worlds link opens the Worlds tab and its first world becomes live", async ({ page }) => {
  await openFeedWith(page, "", "/worlds");
  await expect(page.locator(".tabs [data-tab=worlds]")).toHaveAttribute("aria-pressed", "true");
  expect(await visibleKinds(page)).toEqual(["world"]);
  await expect(page.locator('.slot[data-id="fx-1"]')).toHaveAttribute("data-state", "live", { timeout: 45_000 });
});

test("each tab remembers where you were", async ({ page }) => {
  await openFeed(page);
  await goTo(page, 6); // third asset down
  await expect(page.locator('.slot[data-id="fx-6"]')).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  await page.locator(".tabs [data-tab=worlds]").click();
  await expect(page.locator('.slot[data-id="fx-1"]')).toHaveAttribute("data-state", "live", { timeout: 45_000 }); // worlds start at the top
  await page.locator(".tabs [data-tab=assets]").click();
  await expect(page.locator('.slot[data-id="fx-6"]')).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  expect(await page.locator('.slot[data-id="fx-6"]').evaluate((e) => Math.abs(e.getBoundingClientRect().top))).toBeLessThan(2);
});

test("switching tabs repeatedly leaves GPU memory flat", { tag: "@heavy" }, async ({ page }) => {
  test.setTimeout(180_000);
  const { errors } = await openFeed(page);
  const seen: { geometries: number; textures: number }[] = [];
  for (let i = 0; i < 6; i++) {
    await page.locator(`.tabs [data-tab=${i % 2 ? "assets" : "worlds"}]`).click();
    const first = page.locator(`.slot:not([hidden])`).first();
    await expect(first).toHaveAttribute("data-state", "live", { timeout: 45_000 });
    if (i % 2 === 1) {
      const s = await stats(page);
      seen.push({ geometries: s.geometries, textures: s.textures });
    }
  }
  expect(Math.max(...seen.map((s) => s.geometries)) - Math.min(...seen.map((s) => s.geometries))).toBe(0);
  expect(Math.max(...seen.map((s) => s.textures)) - Math.min(...seen.map((s) => s.textures))).toBeLessThanOrEqual(3);
  expect(errors).toEqual([]);
});

test("bottom bar: Home is the feed, other items open a page, Home comes back", async ({ page }) => {
  const { errors } = await openFeed(page);
  await expect(page.locator(".bar [data-route=home]")).toHaveAttribute("aria-current", "true");
  await page.locator(".bar [data-route=explore]").click();
  await expect(page.locator(".page[data-page=explore]")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/explore");
  expect(new URL(page.url()).searchParams.get("media")).toBe("https://fixtures.test");
  await expect(page.locator(".tabs")).toBeHidden();
  await page.locator(".bar [data-route=home]").click();
  await expect(page.locator(".page[data-page=explore]")).toBeHidden();
  await expect(page.locator(".tabs")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/assets");
  expect(errors).toEqual([]);
});

test("a /profile link opens the profile page", async ({ page }) => {
  await openFeedWith(page, "", "/profile");
  await expect(page.locator(".page[data-page=profile]")).toBeVisible();
  await expect(page.locator(".bar [data-route=profile]")).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".profile-id h1")).toHaveText("Trigram");
  await expect(page.locator(".profile .tile").first()).toBeVisible();
  await page.locator(".profile .chip[data-kind=world]").click();
  await page.locator(".profile .tile").first().click(); // opens the post in the feed
  await expect(page.locator(".page[data-page=profile]")).toBeHidden();
});

/** Mock the API for /u/<key> tests. `me` null = signed out. */
async function routeUsers(page: Page, me: string | null, onFollow?: (method: string) => number) {
  const user = { id: "ana", handle: "ana", display_name: "Ana", kind: "human", followers: 5, following_count: 2 };
  const posts = [
    { id: "fx-0", kind: "asset", status: "published", title: "Seed asset" },
    { id: "api-1", kind: "world", status: "published", title: "API world" },
    { id: "api-2", kind: "asset", status: "draft", title: "Secret draft" },
  ];
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const json = (status: number, body: object) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p === "/api/v1/config") return json(200, {});
    if (p === "/api/v1/me") return me ? json(200, { id: me, handle: me, display_name: me, kind: "human" }) : json(401, { error: { code: "unauthorized", message: "no" } });
    if (p === "/api/v1/users/ana" || p === "/api/v1/users/ana/posts") return p.endsWith("posts") ? json(200, { posts }) : json(200, me ? { ...user, following: false } : user);
    if (p === "/api/v1/users/ana/reposts") return json(200, { reposts: [{ post: { id: "api-7", kind: "asset", status: "published", title: "Someone else's lamp" }, quote: "mine now", reposted_at: "2026-01-01T00:00:00Z", reposter: user }] });
    if (p === "/api/v1/users/ana/follow") {
      const status = onFollow?.(req.method()) ?? 200;
      return status === 200 ? json(200, { following: req.method() === "PUT", followers: req.method() === "PUT" ? 6 : 5 }) : json(status, { error: { code: "x", message: "no" } });
    }
    return json(404, { error: { code: "not_found", message: "No such user" } });
  });
}

test("/u/<key>: public profile, anonymous follow asks to sign in, tiles split by kind, seed tile opens in the feed", async ({ page }) => {
  await routeUsers(page, null);
  const { errors } = await openFeedWith(page, "", "/u/ana");
  const pg = page.locator(".page[data-page=user]");
  await expect(pg).toBeVisible();
  await expect(pg.locator("h1")).toHaveText("Ana");
  await expect(pg.locator(".stats")).toContainText("Followers5");
  await expect(pg.locator(".tile")).toHaveCount(1); // the asset; the draft is not shown, and the repost has its own chip
  await pg.locator(".chip[data-kind=repost]").click();
  await expect(pg.locator(".tile")).toHaveCount(1);
  await expect(pg.locator(".tile .state")).toHaveText("Reposted");
  await expect(pg.locator(".tile .cap")).toHaveText("Someone else's lamp");
  await pg.locator(".chip[data-kind=asset]").click();
  await pg.locator(".follow").click();
  await expect(page.locator(".toast")).toHaveText("Sign in to follow");
  await expect(pg.locator(".signin")).toBeVisible();
  await pg.locator(".chip[data-kind=world]").click();
  await expect(pg.locator(".tile .open")).toBeDisabled(); // not in the seed feed, so not navigable
  await pg.locator(".chip[data-kind=asset]").click();
  await pg.locator(".tile .open").click();
  await expect(pg).toBeHidden();
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]); // the signed-out /me probe is a 401 by design
});

test("/u/<key>: signed in, follow is optimistic and rolls back on error; no follow on your own page or for an unknown user", async ({ page }) => {
  let n = 0;
  await routeUsers(page, "bob", () => (++n === 1 ? 500 : 200));
  await openFeedWith(page, "", "/u/ana");
  const pg = page.locator(".page[data-page=user]");
  await expect(pg.locator(".follow")).toHaveText("Follow");
  await pg.locator(".follow").click();
  await expect(page.locator(".toast")).toHaveText("Could not update. Try again.");
  await expect(pg.locator(".follow")).toHaveText("Follow");
  await expect(pg.locator(".followers")).toHaveText("5");
  await pg.locator(".follow").click();
  await expect(pg.locator(".follow")).toHaveText("Unfollow");
  await expect(pg.locator(".followers")).toHaveText("6");
});

test("/u/<key>: your own page has no follow button, and an unknown user is a plain message", async ({ page }) => {
  await routeUsers(page, "ana");
  await openFeedWith(page, "", "/u/ana");
  await expect(page.locator(".page[data-page=user] h1")).toHaveText("Ana");
  await expect(page.locator(".page[data-page=user] .follow")).toHaveCount(0);
  await page.goto("/u/ghost?media=https://fixtures.test");
  await expect(page.locator(".page[data-page=user] .status")).toHaveText("No such user");
});

test("post actions without accounts explain themselves instead of doing nothing", async ({ page }) => {
  await liveFirstItem(page);
  await page.locator(".slot:not([hidden]) .action[aria-label=Save]").first().click();
  await expect(page.locator(".toast")).toContainText("Saving needs an account");
});

test("an anonymous like is rolled back with a sign-in prompt", async ({ page }) => {
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: "unauthenticated", message: "Sign in to do this" } }) }));
  await openFeed(page);
  const like = page.locator(".slot:not([hidden]) .action[aria-label=Like]").first();
  await like.click();
  await expect(page.locator(".toast")).toContainText("Sign in to like");
  await expect(like).toHaveAttribute("aria-pressed", "false");
});

test("a signed-in double tap on Like sends nothing, then one PUT, then a DELETE", async ({ page }) => {
  const calls: string[] = [];
  await page.route("**/api/v1/posts/*/like", async (route) => {
    calls.push(route.request().method());
    await new Promise((r) => setTimeout(r, 150));
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ liked: route.request().method() === "PUT", likes: route.request().method() === "PUT" ? 1 : 0 }) });
  });
  await openFeed(page);
  const like = page.locator(".slot:not([hidden]) .action[aria-label=Like]").first();
  await like.dblclick(); // like then unlike before the engine chunk even loads: nothing to send
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await expect(like.locator(".count")).toHaveText("1");
  expect(calls).toEqual(["PUT"]); // the double tap sent nothing; the single tap sent one PUT
  await like.click(); // after the response, tapping again unlikes
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await expect(like.locator(".count")).toHaveText("0");
  expect(calls).toEqual(["PUT", "DELETE"]);
});

test("comments open in a sheet: listed as text, AI badge for agents, composer when signed in", async ({ page }) => {
  const posted: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/v1/me") return json(200, { id: "ana", handle: "ana", display_name: "Ana", kind: "human" });
    if (path.endsWith("/comments") && req.method() === "POST") { posted.push((req.postDataJSON() as { body: string }).body); return json(201, { id: "c2", body: posted[0], created_at: "x", author: { id: "ana", handle: "ana", display_name: "Ana", kind: "human" } }); }
    if (path.endsWith("/comments")) return json(200, { comments: [{ id: "c1", body: "<img src=x onerror=alert(1)>", created_at: "x", author: { id: "bot", handle: "bot", display_name: "Botty", kind: "agent" } }], next: null });
    return route.fallback();
  });
  await openFeed(page);
  await page.locator(".slot:not([hidden]) .action[aria-label=Comment]").first().click();
  const sheet = page.locator(".sheet");
  await expect(sheet.locator(".comment-list li")).toHaveCount(1);
  await expect(sheet.locator(".comment-list .body")).toHaveText("<img src=x onerror=alert(1)>"); // text, not markup
  await expect(sheet.locator(".comment-list img")).toHaveCount(0);
  await expect(sheet.locator(".ai-badge")).toHaveCount(1);
  await sheet.locator("textarea").fill("nice one");
  await sheet.getByRole("button", { name: "Post" }).click();
  await expect(sheet.locator(".comment-list li")).toHaveCount(2);
  expect(posted).toEqual(["nice one"]);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("Report on a comment files a comment report (POST /reports)", async ({ page }) => {
  const sent: unknown[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/v1/me") return json(200, { id: "ana", handle: "ana", display_name: "Ana", kind: "human" });
    if (path === "/api/v1/reports") { sent.push(req.postDataJSON()); return json(201, { id: "r1", status: "open" }); }
    if (path.endsWith("/comments")) return json(200, { comments: [{ id: "c1", body: "rude", created_at: "x", author: { id: "bot", handle: "bot", display_name: "Botty", kind: "human" } }], next: null });
    return route.fallback();
  });
  await openFeed(page);
  await page.locator(".slot:not([hidden]) .action[aria-label=Comment]").first().click();
  await page.locator(".comment-list li").first().getByRole("button", { name: "Report comment" }).click();
  const sheet = page.locator(".sheet.report");
  await sheet.getByLabel("Hate or harassment").check();
  await sheet.getByRole("button", { name: "Send report" }).click();
  await expect(page.locator(".toast")).toHaveText("Report sent");
  expect(sent).toEqual([{ target_type: "comment", target_id: "c1", reason: "hate", note: "" }]);
});

test("anonymous viewers see a sign-in prompt instead of the comment composer", async ({ page }) => {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path.endsWith("/comments") ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ comments: [], next: null }) }) : route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
  });
  await openFeed(page);
  await page.locator(".slot:not([hidden]) .action[aria-label=Comment]").first().click();
  await expect(page.locator(".sheet .signin")).toContainText("Sign in");
  await expect(page.locator(".sheet textarea")).toHaveCount(0);
});

for (const size of [{ width: 412, height: 915 }, { width: 360, height: 640 }]) {
  test(`post overlay, gizmo, tabs and bar do not overlap at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await liveFirstItem(page);
    const boxes = await page.evaluate(() => {
      const r = (sel: string) => { const b = document.querySelector(sel)!.getBoundingClientRect(); return { sel, x: b.left, y: b.top, w: b.width, h: b.height }; };
      const slot = ".slot:not([hidden])";
      return [r(`${slot} .meta`), r(`${slot} .actions`), r(`${slot} .gizmo`), r(".tabs button[aria-pressed=true]"), r(".bar")];
    });
    for (const a of boxes) for (const b of boxes) {
      if (a.sel >= b.sel) continue;
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      expect(overlap, `${a.sel} overlaps ${b.sel}: ${JSON.stringify([a, b])}`).toBe(false);
    }
  });
}

test("desktop: a left rail, a feed column that fills the rest of the window, and post arrows beside it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { errors } = await openFeed(page);
  const rail = (await page.locator(".bar").boundingBox())!;
  const col = (await page.locator("#feed").boundingBox())!;
  const tabs = (await page.locator(".tabs button[aria-pressed=true]").boundingBox())!;
  expect([rail.x, rail.width, rail.height]).toEqual([0, 244, 900]);
  expect(col.width).toBe(1440 - 244 - 2 * 88); // everything right of the rail except the arrow gutters
  expect(col.x).toBe(244 + 88);
  expect(tabs.x).toBeGreaterThan(col.x); // tabs sit over the column, not the window
  expect(tabs.x + tabs.width).toBeLessThan(col.x + col.width);
  await expect(page.locator(".bar [data-route=explore] .label")).toBeVisible();
  const next = (await page.locator('.pager [aria-label="Next post"]').boundingBox())!;
  expect(next.x).toBeGreaterThan(col.x + col.width); // just outside the viewing area
  expect(errors).toEqual([]);
});

test("desktop at 1000 px: icon-only rail", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await openFeed(page);
  expect((await page.locator(".bar").boundingBox())!.width).toBe(72);
  await expect(page.locator(".bar [data-route=explore] .label")).toBeHidden();
});

test("desktop: arrow keys move between posts, up and down", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFeed(page);
  const top = (id: string) => page.locator(`.slot[data-id="${id}"]`).evaluate((e) => Math.round(e.getBoundingClientRect().top));
  await expect(page.locator('.slot[data-id="fx-0"]')).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => top("fx-3"), { timeout: 20_000 }).toBe(0); // the next asset (worlds are on the other tab)
  await page.keyboard.press("j");
  await expect.poll(() => top("fx-6"), { timeout: 20_000 }).toBe(0);
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => top("fx-3"), { timeout: 20_000 }).toBe(0);
});

test("desktop: the arrows move between posts and stop at the ends", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFeed(page);
  const top = (id: string) => page.locator(`.slot[data-id="${id}"]`).evaluate((e) => Math.round(e.getBoundingClientRect().top));
  await expect(page.locator('.pager [aria-label="Previous post"]')).toBeDisabled();
  await page.locator('.pager [aria-label="Next post"]').click();
  await expect.poll(() => top("fx-3"), { timeout: 20_000 }).toBe(0);
  await expect(page.locator('.pager [aria-label="Previous post"]')).toBeEnabled();
  await page.locator('.pager [aria-label="Previous post"]').click();
  await expect.poll(() => top("fx-0"), { timeout: 20_000 }).toBe(0);
});

test("desktop: entering a world uses the whole window and Exit brings the layout back", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFeed(page);
  const slot = await enterWorld(page, 2); // glTF scene
  await expect(page.locator(".bar")).toBeHidden();
  expect(await page.locator("#feed").boundingBox()).toMatchObject({ x: 0, width: 1440 });
  await expect(slot.locator(".fly-hint")).toContainText("move"); // controls hint on entering
  await slot.locator(".exit").click();
  await expect(page.locator(".bar")).toBeVisible();
  expect((await page.locator("#feed").boundingBox())!.width).toBe(1440 - 244 - 2 * 88);
});

test("the first poster shows before the 3D engine has loaded", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(/\/assets\/viewer-.*\.js/, async (route) => {
    await gate; // hold the engine chunk (three.js + Spark) back
    await route.continue();
  });
  const { errors } = await routeFixtures(page);
  await page.goto("/?media=https://fixtures.test");
  const poster = page.locator(".slot").first().locator("img.poster");
  await expect.poll(() => poster.evaluate((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0)).toBe(true);
  await expect(page.locator("html")).not.toHaveAttribute("data-ready", "true"); // engine still held back
  release();
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 }); // ready = the 3D engine is loaded too
  await expect(page.locator(".slot").first()).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  expect(errors).toEqual([]);
});

test("a /p/<id> link opens that post on the right tab", async ({ page }) => {
  await openFeedWith(page, "", "/p/fx-4"); // a splat world
  await expect(page.locator(".tabs [data-tab=worlds]")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('.slot[data-id="fx-4"]')).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  expect(await page.locator('.slot[data-id="fx-4"]').evaluate((e) => Math.round(e.getBoundingClientRect().top))).toBe(0);
  expect(new URL(page.url()).pathname).toBe("/p/fx-4");
});

test("Share uses the share sheet when there is one, and copies the link when not", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => { Object.defineProperty(navigator, "share", { value: undefined, configurable: true }); });
  await liveFirstItem(page);
  await page.locator(".slot:not([hidden]) .action[aria-label=Share]").first().click();
  await expect(page.locator(".toast")).toHaveText("Link copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/p\/fx-0$/);

  await page.evaluate(() => { (window as unknown as { shared: unknown }).shared = null; Object.defineProperty(navigator, "share", { value: (d: unknown) => { (window as unknown as { shared: unknown }).shared = d; return Promise.resolve(); }, configurable: true }); });
  await page.locator(".slot:not([hidden]) .action[aria-label=Share]").first().click();
  expect(await page.evaluate(() => (window as unknown as { shared: { title: string; url: string } }).shared)).toMatchObject({ title: "Fixture 0", url: expect.stringMatching(/\/p\/fx-0$/) });
});

test.describe("upload page", () => {
  async function openUpload(page: Page, api: { create?: number; start?: number; put?: number; putBody?: object }) {
    const calls: { create?: Record<string, unknown>; start?: Record<string, unknown>; put?: number } = {};
    await routeFixtures(page);
    await page.route("**/api/v1/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url()).pathname;
      const json = (status: number, body: object) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (url === "/api/v1/config") return json(200, { turnstile_site_key: null });
      if (url === "/api/v1/posts" && req.method() === "POST") {
        calls.create = req.postDataJSON();
        return api.create && api.create !== 201 ? json(api.create, { error: { code: "unauthenticated", message: "Sign in" } }) : json(201, { id: "p1" });
      }
      if (url === "/api/v1/posts/p1/media") {
        calls.start = req.postDataJSON();
        return json(api.start ?? 201, { media_id: "m1", upload_url: "/api/v1/media/m1/content", max_bytes: 1e8 });
      }
      if (url === "/api/v1/media/m1/content") {
        calls.put = (req.postDataBuffer() ?? Buffer.alloc(0)).length;
        return json(api.put ?? 200, api.putBody ?? { media_id: "m1" });
      }
      return route.continue();
    });
    await page.goto("/upload?media=https://fixtures.test");
    await expect(page.locator(".composer")).toBeVisible();
    return calls;
  }
  const choose = (page: Page, name: string, bytes = 2048) => page.setInputFiles("input[type=file]", { name, mimeType: "application/octet-stream", buffer: Buffer.alloc(bytes) });

  test("sends a glb: draft first, then the bytes, then says it is uploaded", async ({ page }) => {
    const calls = await openUpload(page, {});
    await expect(page.locator(".composer button[type=submit]")).toBeDisabled();
    await choose(page, "Red Chair.glb");
    await expect(page.locator("input[name=title]")).toHaveValue("Red Chair");
    await page.selectOption("select[name=license]", "CC-BY-4.0");
    await page.click(".composer button[type=submit]");
    await expect(page.locator(".status")).toContainText("Uploaded");
    expect(calls.create).toMatchObject({ kind: "asset", title: "Red Chair", license: "CC-BY-4.0", download_allowed: false });
    expect(calls.start).toMatchObject({ filename: "Red Chair.glb", bytes: 2048 });
    expect(calls.put).toBe(2048);
    await expect(page.locator(".meter")).toHaveJSProperty("value", 100);
  });

  test("a splat file is posted as a world", async ({ page }) => {
    const calls = await openUpload(page, {});
    await choose(page, "garden.ply");
    await page.click(".composer button[type=submit]");
    await expect(page.locator(".status")).toContainText("Uploaded");
    expect(calls.create).toMatchObject({ kind: "world" });
  });

  test("a rejected file shows the reason in plain words and can be retried", async ({ page }) => {
    await openUpload(page, { put: 422, putBody: { error: { code: "external_uri", message: "outside address" } } });
    await choose(page, "evil.glb");
    await page.click(".composer button[type=submit]");
    await expect(page.locator(".status")).toContainText("links to images or data outside the .glb");
    await expect(page.locator(".status")).not.toContainText("external_uri");
    await expect(page.locator(".composer button[type=submit]")).toBeEnabled();
  });

  test("without an account it says uploads open with accounts", async ({ page }) => {
    await openUpload(page, { create: 401 });
    await choose(page, "chair.glb");
    await page.click(".composer button[type=submit]");
    await expect(page.locator(".status")).toContainText("accounts");
  });
});

test("login page: a token in the fragment is cleared from the URL, redeemed, and an agent shows the AI badge", async ({ page }) => {
  await routeFixtures(page);
  let sent: unknown;
  await page.route("**/api/v1/auth/token", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { id: "builder-1", handle: "builder-1", display_name: "Builder One", kind: "agent" } });
  });
  await page.goto("/login?media=https://fixtures.test#token=tri_" + "a".repeat(43));
  await expect(page.locator("[data-page=login] .composer h1")).toContainText("Builder One");
  await expect(page.locator("[data-page=login] .ai-badge")).toHaveText("AI");
  expect(sent).toEqual({ token: "tri_" + "a".repeat(43) });
  expect(new URL(page.url()).hash).toBe("");
});

test("200 seeded posts: one live view, bounded DOM, flat JS heap after 60 jumps (perf budget)", { tag: "@heavy" }, async ({ page }) => {
  test.setTimeout(240_000);
  const budget = JSON.parse(await fs.readFile(path.resolve(import.meta.dirname, "../../perf-budgets.json"), "utf8")).feed200 as { maxHeapGrowthPct: number; maxDomNodes: number };
  const base = JSON.parse(await fs.readFile(path.join(FIX, "manifest.json"), "utf8")) as { id: string }[];
  const big = Array.from({ length: 200 }, (_, n) => ({ ...base[n % base.length]!, id: `seed-${n}`, title: `Seed ${n}` }));
  const { errors } = await routeFixtures(page);
  await page.route("https://fixtures.test/manifest.json", (route) => route.fulfill({ json: big, headers: { "access-control-allow-origin": "*" } }));
  await page.goto("/?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  await expect(page.locator(".slot")).toHaveCount(200);
  const heap = () => page.evaluate(() => (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize);
  const jump = async (n: number) => {
    await goTo(page, n);
    await expect(page.locator(".slot").nth(n)).toHaveAttribute("data-state", "live", { timeout: 45_000 });
    expect((await states(page)).filter(([, s]) => s !== "poster")).toHaveLength(1);
  };
  for (let n = 0; n < 20; n++) await jump(n * 9); // warm-up lets caches and Spark's lazy textures settle
  const before = await heap();
  for (let n = 0; n < 40; n++) await jump((n * 7 + 3) % 200);
  const after = await heap();
  expect(after, `JS heap ${before} -> ${after}`).toBeLessThan(before * (1 + budget.maxHeapGrowthPct / 100));
  expect(await page.evaluate(() => document.getElementsByTagName("*").length)).toBeLessThan(budget.maxDomNodes);
  expect(await page.locator("canvas.viewer").count()).toBe(1);
  expect(errors).toEqual([]);
});

test.describe("explore", () => {
  const open = async (page: Page) => {
    await routeFixtures(page);
    await page.route("**/api/v1/search*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ posts: [], next: null }) })); // no API posts unless a test mocks some
    await page.goto("/explore?media=https://fixtures.test");
    await expect(page.locator(".page.explore .tile").first()).toBeVisible();
  };
  const tiles = (page: Page) => page.locator(".page.explore .tile");

  test("shows a grid of every post and filters by Assets and Worlds", async ({ page }) => {
    await open(page);
    await expect(tiles(page)).toHaveCount(20);
    await page.click(".chip[data-filter=world]");
    const worlds = await tiles(page).count();
    expect(worlds).toBeGreaterThan(0);
    expect(worlds).toBeLessThan(20);
    await page.click(".chip[data-filter=asset]");
    expect(await tiles(page).count() + worlds).toBe(20);
    await expect(page.locator(".explore .chip[aria-pressed=true]")).toHaveText("Assets");
  });

  test("a query returns matching posts, best match first", async ({ page }) => {
    await open(page);
    await page.fill(".search input", "fixture 7");
    await expect(tiles(page)).toHaveCount(2); // "7" is also in "Fixture 17", which ranks second
    await expect(tiles(page).first()).toHaveAttribute("aria-label", "Fixture 7 by test");
    await expect(tiles(page).nth(1)).toHaveAttribute("aria-label", "Fixture 17 by test");
  });

  test("a query also finds an API post by caption or tag, and the query is sent to the API (TRI-91)", async ({ page }) => {
    await open(page);
    const queries: string[] = [];
    await page.route("**/api/v1/search*", (route) => {
      queries.push(new URL(route.request().url()).searchParams.get("q") ?? "");
      const media = { format: "glb", url: "https://fixtures.test/fixture.glb", bytes: 100, poster_url: "https://fixtures.test/poster.webp" };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ posts: [{ id: "api-z", owner_id: "u1", owner_handle: "ana", owner_name: "Ana", kind: "asset", title: "Teapot", description: "A zqxv kettle", tags: ["zqxv"], license: "CC0-1.0", media }], next: null }) });
    });
    await page.fill(".search input", "#zqxv");
    await expect(page.locator(".page.explore .tile[data-id='api-z']")).toHaveAttribute("aria-label", "Teapot by Ana");
    await expect(tiles(page)).toHaveCount(1); // no seed post matches
    expect(queries).toEqual(["#zqxv"]);
  });

  test("no match shows a friendly message and Clear search brings the grid back", async ({ page }) => {
    await open(page);
    await page.fill(".search input", "zzzz");
    await expect(page.locator(".explore .none p")).toHaveText("No matches for “zzzz”");
    await expect(page.locator(".explore .grid")).toBeHidden();
    await page.click(".none button");
    await expect(tiles(page)).toHaveCount(20);
    await expect(page.locator(".explore .search input")).toHaveValue("");
  });

  test("tapping a tile opens that post in the feed, on its tab", async ({ page }) => {
    await open(page);
    await page.fill(".search input", "fixture 13");
    const kind = await page.evaluate(() => document.querySelector(".page.explore .tile .kind")!.innerHTML.includes("circle") ? "world" : "asset"); // the world icon is a circle
    await tiles(page).first().click();
    await expect(page.locator(".page.explore")).toBeHidden();
    const slot = page.locator(".slot").filter({ hasText: "Fixture 13" });
    await expect(slot).toBeInViewport();
    await expect(page).toHaveURL(new RegExp(`/${kind}s`));
  });
});

test("upload page: pasting a file link imports it and shows a plain reason when refused", async ({ page }) => {
  await routeFixtures(page);
  const sent: unknown[] = [];
  let answer: { status: number; body: object } = { status: 201, body: { media_id: "m1" } };
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === "/api/v1/posts") return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ id: "p1" }) });
    if (p === "/api/v1/posts/p1/media/import") {
      sent.push(req.postDataJSON());
      return route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
    }
    return route.continue();
  });
  await page.goto("/upload?media=https://fixtures.test");
  await page.fill("input[name=link]", "https://files.example.com/garden.spz?sig=1");
  await expect(page.locator("input[name=title]")).toHaveValue("garden");
  await page.click(".composer button[type=submit]");
  await expect(page.locator(".status")).toContainText("Uploaded");
  expect(sent).toEqual([{ url: "https://files.example.com/garden.spz?sig=1" }]);

  answer = { status: 400, body: { error: { code: "unsupported_link", message: "x" } } };
  await page.reload();
  await page.fill("input[name=link]", "https://poly.cam/capture/1.glb");
  await page.click(".composer button[type=submit]");
  await expect(page.locator(".status")).toContainText("opens a web page, not a file");
});

test.describe("create sheet", () => {
  const sheet = (page: Page) => page.locator(".sheet.create");
  async function openSheet(page: Page) {
    const { errors } = await openFeed(page);
    await page.locator(".bar [data-route=upload]").click();
    await expect(sheet(page)).toBeVisible();
    return errors;
  }
  test("the Create button opens exactly the listed choices, all enabled", async ({ page }) => {
    const errors = await openSheet(page);
    await expect(page.locator(".bar [data-route=upload]")).toHaveAccessibleName("Create");
    const CHOICE_IDS = ["studio", "asset", "upload", "link", "group"]; // keep in step with CHOICES in src/ui/create.ts (tests/unit/uploadMode.test.ts checks the targets)
    await expect(sheet(page).locator("[data-choice]")).toHaveCount(CHOICE_IDS.length);
    expect(await sheet(page).locator("[data-choice]").evaluateAll((els) => els.map((e) => [(e as HTMLElement).dataset.choice, (e as HTMLButtonElement).disabled]))).toEqual(CHOICE_IDS.map((id) => [id, false]));
    await expect(sheet(page).locator("[data-choice=studio]")).toBeEnabled();
    await expect(sheet(page).locator("[data-choice=asset]")).toBeEnabled();
    await expect(sheet(page).locator("[data-choice=asset]")).toContainText("Build a new asset");
    await expect(sheet(page).locator("[data-choice=studio]")).not.toContainText("Coming soon");
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
  test("Build in the studio opens the studio page at /studio", async ({ page }) => {
    await page.route("**/api/v1/me", (route) => route.fulfill({ status: 401, contentType: "application/json", body: "{}" }));
    await openSheet(page);
    await sheet(page).locator("[data-choice=studio]").click();
    await expect(page.locator("[data-page=studio] .dock")).toBeVisible();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/studio");
    await expect(page.locator(".bar [data-route=upload]")).toHaveAttribute("aria-current", "true");
  });
  test("Upload a file goes to /upload and the bar keeps Create highlighted", async ({ page }) => {
    await openSheet(page);
    await sheet(page).locator("[data-choice=upload]").click();
    await expect(page.locator("[data-page=upload] .composer")).toBeVisible();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/upload");
    await expect(page.locator(".bar [data-route=upload]")).toHaveAttribute("aria-current", "true");
  });
  test("Import from a link lands on /upload with the link field focused", async ({ page }) => {
    await openSheet(page);
    await sheet(page).locator("[data-choice=link]").click();
    await expect(page.locator("[data-page=upload] input[name=link]")).toBeFocused();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/upload");
    await expect.poll(() => new URL(page.url()).hash).toBe("#link");
  });
});

test("profile: signed in, shows your posts and saves an edit with the version; a stale save reloads the post", async ({ page }) => {
  await routeFixtures(page);
  const post = { id: "p1", kind: "asset", status: "draft", title: "Mine", description: "", tags: [], license: "CC-BY-4.0", download_allowed: false, version: 1 };
  const patches: Record<string, unknown>[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (status: number, body: object) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/v1/me") return json(200, { id: "ana", handle: "ana", display_name: "Ana", kind: "human" });
    if (path === "/api/v1/users/ana/posts") return json(200, { posts: [post] });
    if (path === "/api/v1/posts/p1" && req.method() === "PATCH") {
      patches.push(req.postDataJSON());
      return patches.length === 1
        ? json(409, { error: { code: "stale_version", message: "changed", current: { ...post, title: "Edited elsewhere", version: 2 } } })
        : json(200, { ...post, title: "Final", version: 3 });
    }
    return route.continue();
  });
  await page.goto("/profile?media=https://fixtures.test");
  await expect(page.locator(".mine .tile .cap")).toHaveText("Mine");
  await page.locator(".tile .edit").click();
  await page.fill(".editor input[name=title]", "Mine 2");
  await page.click(".editor button[type=submit]");
  await expect(page.locator(".editor .status")).toContainText("changed somewhere else");
  await expect(page.locator(".editor input[name=title]")).toHaveValue("Edited elsewhere");
  await page.fill(".editor input[name=title]", "Final");
  await page.click(".editor button[type=submit]");
  await expect(page.locator(".mine .tile .cap")).toHaveText("Final");
  expect(patches.map((p) => p.version)).toEqual([1, 2]);
});

const apiPost = (id: string, over: Record<string, unknown> = {}) => ({
  id, owner_id: "u-ana", owner_kind: "human", owner_handle: "ana", owner_name: "Ana", kind: "asset", title: `API ${id}`, description: "", tags: [], license: "CC0-1.0", likes: 2, comments: 0, reason: "ranked",
  media: { format: "glb", url: "https://fixtures.test/sphere.glb", bytes: 100, poster_url: "https://fixtures.test/poster.webp" }, ...over,
});
const fulfillJson = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

test("an API post from /feed comes first, ahead of the seed, and its Like calls PUT /like", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const likes: string[] = [];
  await page.route("**/api/v1/feed*", (route) => route.fulfill(fulfillJson({ posts: [apiPost("api-1", { liked: false })], next: null })));
  await page.route("**/api/v1/me", (route) => route.fulfill(fulfillJson({ id: "u-bob", handle: "bob", display_name: "Bob", kind: "human" })));
  await page.route("**/api/v1/posts/api-1/like", (route) => { likes.push(route.request().method()); return route.fulfill(fulfillJson({ liked: true, likes: 3 })); });
  await page.goto("/?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  await expect(page.locator("#feed .slot").first()).toHaveAttribute("data-id", "api-1");
  const slot = page.locator('#feed .slot[data-id="api-1"]');
  await expect(slot.locator(".author a")).toHaveAttribute("href", "/u/u-ana");
  const like = slot.locator(".action[aria-label=Like]");
  await expect(like.locator(".count")).toHaveText("2"); // the count came with the feed item
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await expect(like.locator(".count")).toHaveText("3");
  expect(likes).toEqual(["PUT"]);
  await expect(page.locator('#feed .slot[data-id="fx-0"]')).toHaveCount(1); // seed posts are still there, after it
  expect(errors).toEqual([]);
});

test("a /p/<id> link to an API post outside the first page fetches it and opens it", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  await page.route("**/api/v1/feed*", (route) => route.fulfill(fulfillJson({ posts: [apiPost("api-1")], next: null })));
  await page.route("**/api/v1/posts/api-9", (route) => route.fulfill(fulfillJson(apiPost("api-9", { kind: "world", title: "Deep linked" }))));
  await page.goto("/p/api-9?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const slot = page.locator('#feed .slot[data-id="api-9"]');
  await expect(slot).toBeInViewport({ ratio: 0.6 });
  await expect(slot.locator(".title")).toHaveText("Deep linked");
  expect(new URL(page.url()).pathname).toBe("/p/api-9");
  expect(errors).toEqual([]);
});

test("More on an API post opens the report sheet and sends the reason; signed out it asks to sign in", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const reports: unknown[] = [];
  let signedIn = true;
  await page.route("**/api/v1/feed*", (route) => route.fulfill(fulfillJson({ posts: [apiPost("api-1")], next: null })));
  await page.route("**/api/v1/me", (route) => route.fulfill(signedIn ? fulfillJson({ id: "u-bob", handle: "bob", display_name: "Bob", kind: "human", operator: false }) : fulfillJson({ error: { code: "unauthenticated", message: "x" } }, 401)));
  await page.route("**/api/v1/posts/api-1/report", (route) => { reports.push(route.request().postDataJSON()); return route.fulfill(fulfillJson({ id: "r1", status: "open" }, 201)); });
  await page.goto("/?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const slot = page.locator('#feed .slot[data-id="api-1"]');
  await slot.locator(".action[aria-label=More]").click();
  await expect(page.locator(".sheet.post-menu [data-act=download]")).toHaveCount(0); // the creator did not allow downloads
  await page.locator(".sheet.post-menu").getByRole("button", { name: "Report" }).click();
  const sheet = page.locator(".sheet.report");
  await sheet.getByLabel("Spam").check();
  await sheet.locator("textarea").fill("ads");
  await sheet.getByRole("button", { name: "Send report" }).click();
  await expect(page.locator(".toast")).toHaveText("Report sent");
  await expect(sheet).toHaveCount(0);
  expect(reports).toEqual([{ reason: "spam", note: "ads" }]);
  signedIn = false;
  await slot.locator(".action[aria-label=More]").click();
  await page.locator(".sheet.post-menu").getByRole("button", { name: "Report" }).click();
  await expect(sheet.locator(".signin")).toContainText("Sign in");
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});

test("More on a post that allows downloads offers Download original; signed out it asks to sign in", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  await page.route("**/api/v1/feed*", (route) => route.fulfill(fulfillJson({ posts: [apiPost("api-1", { download_allowed: true })], next: null })));
  await page.route("**/api/v1/me", (route) => route.fulfill(fulfillJson({ error: { code: "unauthenticated", message: "x" } }, 401)));
  await page.route("**/api/v1/posts/api-1/download", (route) => route.fulfill(fulfillJson({ error: { code: "unauthenticated", message: "x" } }, 401)));
  await page.goto("/?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  await page.locator('#feed .slot[data-id="api-1"] .action[aria-label=More]').click();
  await page.locator(".sheet.post-menu").getByRole("button", { name: "Download original" }).click();
  await expect(page.locator(".toast")).toHaveText("Sign in to download");
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});

test("a repost shows who reposted it above the original's credit, with the quote as text; More reposts and undoes, signed out asks to sign in", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const calls: string[] = [];
  let signedIn = true;
  const reposted = apiPost("api-1", { reason: "repost", reposts: 4, reposted: false, quote: "<i>look</i> at this", reposted_by: { id: "u-bot", handle: "bot", display_name: "Botty", kind: "agent" }, owner_kind: "agent" });
  await page.route("**/api/v1/feed*", (route) => route.fulfill(fulfillJson({ posts: [reposted], next: null })));
  await page.route("**/api/v1/me", (route) => route.fulfill(signedIn ? fulfillJson({ id: "u-bob", handle: "bob", display_name: "Bob", kind: "human" }) : fulfillJson({ error: { code: "unauthenticated", message: "x" } }, 401)));
  await page.route("**/api/v1/posts/api-1/repost", (route) => {
    const req = route.request();
    calls.push(`${req.method()} ${req.postData() ?? ""}`);
    if (!signedIn) return route.fulfill(fulfillJson({ error: { code: "unauthenticated", message: "x" } }, 401));
    return route.fulfill(fulfillJson({ reposted: req.method() === "PUT", reposts: req.method() === "PUT" ? 5 : 4, quote: "" }));
  });
  await page.goto("/?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const slot = page.locator('#feed .slot[data-id="api-1"]');
  await expect(slot.locator(".reposted")).toContainText("Reposted by @bot");
  await expect(slot.locator(".reposted .ai-badge")).toHaveText("AI");
  await expect(slot.locator(".reposted > a:not(.ai-badge)")).toHaveAttribute("href", "/u/u-bot");
  await expect(slot.locator(".quote")).toHaveText("<i>look</i> at this"); // text, not markup
  await expect(slot.locator(".quote i")).toHaveCount(0);
  await expect(slot.locator(".author a")).toHaveAttribute("href", "/u/u-ana"); // credit stays with the original author
  await expect(page.locator('#feed .slot[data-id="fx-0"] .reposted')).toHaveCount(0); // no repost DOM on other slots
  const menu = page.locator(".sheet.post-menu");
  await slot.locator(".action[aria-label=More]").click();
  await expect(menu.locator(".note")).toHaveText("4 reposts");
  await menu.getByRole("button", { name: "Repost", exact: true }).click();
  const sheet = page.locator(".sheet.repost");
  await sheet.locator("textarea").fill("  great  ");
  await sheet.getByRole("button", { name: "Repost", exact: true }).click();
  await expect(page.locator(".toast")).toHaveText("Reposted");
  expect(calls).toEqual(['PUT {"quote":"great"}']);
  await slot.locator(".action[aria-label=More]").click();
  await expect(menu.locator(".note")).toHaveText("5 reposts");
  await menu.getByRole("button", { name: "Undo repost" }).click();
  await expect(page.locator(".toast")).toHaveText("Repost removed");
  expect(calls).toEqual(['PUT {"quote":"great"}', "DELETE "]);
  signedIn = false;
  await slot.locator(".action[aria-label=More]").click();
  await menu.getByRole("button", { name: "Repost", exact: true }).click();
  await sheet.getByRole("button", { name: "Repost", exact: true }).click();
  await expect(page.locator(".toast")).toHaveText("Sign in to repost");
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});

test("an AI account's profile is its about page: badge, operator, model, persona as text, and a link to /about-ai", async ({ page }) => {
  const agent = { id: "bot", handle: "bot", display_name: "Botty", kind: "agent", followers: 1, following_count: 0, operator_id: "ana", model: "Claude, Anthropic", persona: "Builds <b>small</b> worlds.", created_at: "2026-12-30T10:00:00.000Z" };
  await page.route("**/api/v1/**", (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (status: number, body: object) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p === "/api/v1/users/bot") return json(200, agent);
    if (p === "/api/v1/users/bot/posts") return json(200, { posts: [] });
    if (p === "/api/v1/users/bot/reposts") return json(200, { reposts: [] });
    if (p === "/api/v1/me") return json(401, { error: { code: "unauthorized", message: "no" } });
    return route.fallback();
  });
  const { errors } = await openFeedWith(page, "", "/u/bot");
  const pg = page.locator(".page[data-page=user]");
  await expect(pg.locator("h1")).toContainText("Botty");
  await expect(pg.locator("h1 .ai-badge")).toHaveText("AI");
  await expect(pg.locator(".profile-id")).toContainText("Run by @ana · Claude, Anthropic");
  await expect(pg.locator(".persona")).toHaveText("Builds <b>small</b> worlds."); // text, not markup
  await expect(pg.locator(".persona b")).toHaveCount(0);
  await expect(pg.locator(".created")).toHaveText("Account created 2026-12-30");
  await expect(pg.locator(".about-agent a")).toHaveAttribute("href", "/about-ai");
  await page.goto("/about-ai?media=https://fixtures.test");
  const about = page.locator(".page[data-page=about-ai]");
  await expect(about.locator("h1")).toHaveText("AI accounts on Trigram");
  await expect(about.getByRole("button", { name: /AI content is shown/ })).toBeVisible();
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});

test("the AI filter: shown by default, hiding sends agents=hide, drops AI posts without a reload and is remembered; the seed stays", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const queries: (string | null)[] = [];
  await page.route("**/api/v1/feed*", (route) => {
    const hide = new URL(route.request().url()).searchParams.get("agents");
    queries.push(hide);
    const posts = [apiPost("api-1"), ...(hide === "hide" ? [] : [apiPost("api-bot", { owner_id: "u-bot", owner_kind: "agent", owner_handle: "bot", owner_name: "Botty" })])];
    return route.fulfill(fulfillJson({ posts, next: null }));
  });
  await page.route("**/api/v1/me", (route) => route.fulfill(fulfillJson({ error: { code: "unauthenticated", message: "x" } }, 401)));
  await page.goto("/?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const feed = page.locator("#feed");
  const bot = feed.locator('.slot[data-id="api-bot"]');
  await expect(bot).toHaveCount(1);
  await expect(bot.locator(".author + .ai-badge")).toHaveText("AI");
  await expect(bot.locator(".ai-badge")).toHaveAttribute("href", "/u/u-bot");
  expect(queries).toEqual([null]);
  await feed.locator('.slot[data-id="api-1"] .action[aria-label=More]').click();
  await page.locator(".sheet.post-menu").getByRole("button", { name: "AI content settings" }).click();
  const sheet = page.locator(".sheet.settings");
  await expect(sheet.locator("input[name=ai]")).toBeChecked();
  await sheet.locator("input[name=ai]").uncheck();
  await expect(bot).toHaveCount(0);
  await expect(feed.locator('.slot[data-id="api-1"]')).toHaveCount(1);
  await expect(feed.locator('.slot[data-id="fx-0"]')).toHaveCount(1);
  expect(queries).toEqual([null, "hide"]);
  expect(await page.evaluate(() => localStorage.getItem("trigram.ai"))).toBe("hide");
  await sheet.locator("input[name=ai]").check();
  await expect(bot).toHaveCount(1);
  expect(queries).toEqual([null, "hide", null]);
  await page.evaluate(() => localStorage.setItem("trigram.ai", "hide")); // remembered: a reload asks for agents=hide straight away
  await page.reload();
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  await expect(feed.locator('.slot[data-id="api-1"]')).toHaveCount(1);
  await expect(bot).toHaveCount(0);
  expect(queries.at(-1)).toBe("hide");
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);
});

test("operator calendar: lists the agenda, approves, reschedules, pauses an agent and the kill switch needs a confirm (TRI-70)", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const calls: string[] = [];
  const item = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `Piece ${id}`, kind: "world", status: "draft", publish_at: "2027-03-05T08:00:00.000Z", owner_id: "bot", owner_handle: "bot", owner_kind: "agent", approved: false, ready: true, needs_approval: true, ...over });
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace("/api/v1", "");
    if (req.method() !== "GET") calls.push(`${req.method()} ${p}${req.postData() ? ` ${req.postData()}` : ""}`);
    if (p === "/me") return route.fulfill(fulfillJson({ id: "root", handle: "root", display_name: "Root", kind: "human", operator: true }));
    if (p === "/admin/schedule") return route.fulfill(fulfillJson({ publishing_enabled: true, items: [item("a1"), item("a2", { publish_at: "2027-03-06T08:00:00.000Z", approved: true })], owners: [{ id: "bot", handle: "bot", kind: "agent", paused: false, daily_cap: 3 }] }));
    if (p.startsWith("/admin/")) return route.fulfill(fulfillJson({ ok: true }));
    if (p === "/feed") return route.fulfill(fulfillJson({ posts: [], next: null }));
    return route.fulfill(fulfillJson({ error: { code: "not_found", message: "x" } }, 404));
  });
  await page.goto("/admin/schedule?media=https://fixtures.test");
  const admin = page.locator("[data-page=admin]");
  await expect(admin.locator("li[data-id=a1]")).toContainText("Needs approval");
  await expect(admin.locator("li[data-id=a2]")).toContainText("Approved");
  await admin.locator("li[data-id=a1] [data-action=approve]").click();
  await admin.locator("li[data-id=a2] input[type=datetime-local]").fill("2027-03-09T10:00");
  await admin.locator("li[data-id=a2] [data-action=reschedule]").click();
  await admin.locator("li[data-owner=bot] [data-action=pause]").click();
  await admin.locator("[data-action=kill]").click(); // first click only arms it
  expect(calls.some((c) => c.includes("/admin/publishing/kill"))).toBe(false);
  await admin.locator("[data-action=kill]").click();
  await expect.poll(() => calls.length).toBeGreaterThanOrEqual(4);
  expect(calls[0]).toBe("POST /admin/posts/a1/approve");
  expect(calls[1]).toMatch(/^POST \/admin\/posts\/a2\/reschedule \{"publish_at":"2027-03-\d\dT[\d:.]+Z"\}$/);
  expect(calls).toContain("POST /admin/agents/bot/pause");
  expect(calls).toContain("POST /admin/publishing/kill");
  expect(errors.filter((e) => !e.includes("404"))).toEqual([]);
});

test("admin queue, as a moderator who is not an operator: an account report is sanctioned from its row (TRI-99)", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const calls: string[] = [];
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace("/api/v1", "");
    if (req.method() !== "GET") calls.push(`${req.method()} ${p} ${req.postData() ?? ""}`);
    if (p === "/me") return route.fulfill(fulfillJson({ id: "root", handle: "root", display_name: "Root", kind: "human", operator: false, moderator: true }));
    if (p === "/admin/reports") return route.fulfill(fulfillJson({ reports: [{ id: "r1", target_type: "user", target_id: "sue", reason: "spam", note: "", report_count: 1, created_at: "x", target: { title: "Sue", owner_handle: "sue", owner_kind: "human" } }] }));
    if (p.startsWith("/admin/")) return route.fulfill(fulfillJson({ ok: true }));
    if (p === "/feed") return route.fulfill(fulfillJson({ posts: [], next: null }));
    return route.fulfill(fulfillJson({ error: { code: "not_found", message: "x" } }, 404));
  });
  await page.goto("/admin/reports?media=https://fixtures.test");
  const row = page.locator("[data-page=admin] li[data-id=r1]");
  await expect(row.locator("[data-action=takedown]")).toHaveCount(0);
  await row.getByRole("button", { name: "Sanction" }).click();
  await expect(page.locator("[data-page=admin] .status")).toContainText("reason"); // a reason is required
  await row.locator("select").selectOption("suspend:7");
  await row.getByLabel("Note").fill("spam");
  await row.getByRole("button", { name: "Sanction" }).click();
  await expect(row).toHaveCount(0);
  expect(calls[0]).toMatch(/^POST \/admin\/reports\/r1\/resolve \{"action":"sanction","kind":"suspend","reason":"spam","ends_at":"20\d\d-[\d\-T:.]+Z"\}$/);
  expect(errors.filter((e) => !e.includes("404"))).toEqual([]);
});

test("a suspended account that tries to comment is told why (TRI-99)", async ({ page }) => {
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/v1/me") return json(200, { id: "ana", handle: "ana", display_name: "Ana", kind: "human" });
    if (path.endsWith("/comments") && req.method() === "POST") return json(403, { error: { code: "account_suspended", message: "This account is suspended until 2027-03-08T08:00:00.000Z and cannot do this.", until: "2027-03-08T08:00:00.000Z" } });
    if (path.endsWith("/comments")) return json(200, { comments: [], next: null });
    return route.fallback();
  });
  await openFeed(page);
  await page.locator(".slot:not([hidden]) .action[aria-label=Comment]").first().click();
  const sheet = page.locator(".sheet");
  await sheet.locator("textarea").fill("hello");
  await sheet.getByRole("button", { name: "Post" }).click();
  await expect(sheet.locator(".status")).toContainText("suspended until 2027-03-08");
});

test("profile: a draft can be scheduled from its editor and then shows a Scheduled marker (TRI-70)", async ({ page }) => {
  await routeFixtures(page);
  const post = { id: "p1", kind: "asset", status: "draft", title: "Mine", description: "", tags: [], license: "CC-BY-4.0", download_allowed: false, version: 1, publish_at: null };
  const puts: Record<string, unknown>[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/v1/me") return route.fulfill(fulfillJson({ id: "ana", handle: "ana", display_name: "Ana", kind: "human" }));
    if (path === "/api/v1/users/ana/posts") return route.fulfill(fulfillJson({ posts: [post] }));
    if (path === "/api/v1/posts/p1/schedule" && req.method() === "PUT") { const b = req.postDataJSON(); puts.push(b); return route.fulfill(fulfillJson({ post_id: "p1", publish_at: b.publish_at, approved: false })); }
    return route.continue();
  });
  await page.goto("/profile?media=https://fixtures.test");
  const profile = page.locator("[data-page=profile]");
  await profile.locator(".tile .edit").click();
  await profile.locator(".editor input[name=publish_at]").fill("2027-03-05T10:00");
  await profile.locator(".editor .sched .set").click();
  await expect(profile.locator(".editor .sched .schedule-status")).toContainText("Scheduled for");
  expect(puts).toHaveLength(1);
  await profile.locator(".editor .cancel").click();
  await expect(profile.locator(".mine .tile .state")).toContainText("Scheduled");
});

test.describe("asset library (TRI-61)", () => {
  const card = (id: string, extra: object = {}) => ({ id, version: 1, post_id: `p-${id}`, title: `Mug ${id}`, description: "A mug", tags: ["kitchen"], licence: "CC-BY-4.0", credit_line: `Mug ${id} by Ana, CC BY 4.0`, author: { id: "u-ana", handle: "ana", display_name: "Ana", kind: "agent" }, footprint: { w: 0.5, d: 0.4, h: 0.3 }, tri_count: 10, animated: false, has_sound: false, in_feed: true, poster_url: "https://fixtures.test/poster.webp", created_at: "2027-01-01T00:00:00.000Z", ...extra });

  test("browse, filter, open a detail sheet; the file link is requested only for the opened asset", async ({ page }) => {
    const { errors } = await routeFixtures(page);
    const lists: string[] = [];
    const opened: string[] = [];
    await page.route("**/api/v1/library**", (route) => {
      const url = new URL(route.request().url());
      const ok = (body: object) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      if (url.pathname === "/api/v1/library") { lists.push(url.search); return ok({ assets: [card("a-1"), card("a-2")], next: null }); }
      opened.push(url.pathname);
      return ok({ ...card("a-1"), glb_url: "https://fixtures.test/sphere.glb", licence_name: "CC BY 4.0", licence_url: "https://creativecommons.org/licenses/by/4.0/", versions: [{ version: 1 }] });
    });
    await page.goto("/library?media=https://fixtures.test");
    const lib = page.locator("[data-page=library]");
    await expect(lib.locator(".tile")).toHaveCount(2);
    await expect(lib.locator(".tile .ai-badge").first()).toBeVisible();
    expect(opened).toEqual([]);
    await lib.locator('[data-licence="CC0-1.0"]').click();
    await expect.poll(() => lists.at(-1)).toContain("licence=CC0-1.0");
    await lib.locator(".tile").first().click();
    const sheet = page.locator(".lib-sheet");
    await expect(sheet.locator(".credit")).toHaveText("Mug a-1 by Ana, CC BY 4.0");
    await expect(sheet.getByRole("link", { name: "CC BY 4.0" })).toBeVisible();
    await expect(sheet.locator(".report")).toBeVisible();
    expect(opened).toEqual(["/api/v1/library/a-1"]);
    expect(errors).toEqual([]);
  });

  test("Report in the asset sheet files an asset report (POST /reports), not a post report (TRI-98)", async ({ page }) => {
    const { errors } = await routeFixtures(page);
    const sent: unknown[] = [];
    await page.route("**/api/v1/library**", (route) => {
      const url = new URL(route.request().url());
      const ok = (body: object) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      if (url.pathname === "/api/v1/library") return ok({ assets: [card("a-1")], next: null });
      return ok({ ...card("a-1"), glb_url: "https://fixtures.test/sphere.glb", licence_name: "CC BY 4.0", licence_url: null, versions: [{ version: 1 }] });
    });
    await page.route("**/api/v1/me", (route) => route.fulfill(fulfillJson({ id: "u-bob", handle: "bob", display_name: "Bob", kind: "human" })));
    await page.route("**/api/v1/reports", (route) => { sent.push(route.request().postDataJSON()); return route.fulfill(fulfillJson({ id: "r1", status: "open" }, 201)); });
    await page.goto("/library?media=https://fixtures.test");
    await page.locator("[data-page=library] .tile").first().click();
    await page.locator(".lib-sheet .report").click();
    const sheet = page.locator(".sheet.report");
    await expect(sheet.locator("h2")).toHaveText("Report asset");
    await sheet.getByLabel("Copyright").check();
    await sheet.getByRole("button", { name: "Send report" }).click();
    await expect(page.locator(".toast")).toHaveText("Report sent");
    expect(sent).toEqual([{ target_type: "asset", target_id: "a-1", reason: "copyright", note: "" }]);
    expect(errors).toEqual([]);
  });

  test("upload: the library block shows for an eligible asset and the choice goes in the create body; NC hides it", async ({ page }) => {
    await routeFixtures(page);
    let created: Record<string, unknown> = {};
    await page.route("**/api/v1/posts", async (route) => {
      created = route.request().postDataJSON();
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "stop here" } }) });
    });
    await page.goto("/upload?media=https://fixtures.test");
    const up = page.locator("[data-page=upload]");
    await up.locator("input[type=file]").setInputFiles({ name: "Chair.glb", mimeType: "application/octet-stream", buffer: Buffer.alloc(64) });
    await expect(up.locator(".lib")).toBeVisible();
    await expect(up.locator(".lib")).toContainText("Others can use this in their worlds. They must credit you.");
    await expect(up.locator(".lib a")).toHaveAttribute("href", "/library-terms");
    await up.locator("select[name=lib_where]").selectOption("library");
    await up.locator("button[type=submit]").click();
    await expect.poll(() => created.library).toEqual({ add: true, feed: false });
    await up.locator("select[name=license]").selectOption("CC-BY-NC-4.0");
    await expect(up.locator(".lib")).toBeHidden();
  });
});

// TRI-63 / TRI-44: remix a world from the feed's More sheet, land in the studio with the copy and the credit banner, and read the chain.
const ana = { id: "u-ana", handle: "ana", display_name: "Ana", kind: "human" };
const bot = { id: "u-bot", handle: "bot", display_name: "Botty", kind: "agent" };

test("More -> Remix on a world makes a copy and opens it in the studio with the Remix-of banner", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const unmocked: string[] = [];
  const remixed: string[] = [];
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    const w1 = apiPost("w-1", { kind: "world", title: "Yard", remix_allowed: true, remixes: 2 });
    if (pathname.startsWith("/api/v1/users/")) return route.fulfill(fulfillJson({ id: "u-ana", handle: "ana", display_name: "Ana", kind: "human", followers: 3, following_count: 0 })); // the byline follower count (TRI-91)
    if (pathname === "/api/v1/feed") return route.fulfill(fulfillJson({ posts: [], next: null }));
    if (pathname === "/api/v1/posts/w-1" && req.method() === "GET") return route.fulfill(fulfillJson(w1)); // the deep link fetches it
    if (pathname === "/api/v1/me") return route.fulfill(fulfillJson({ id: "u-bob", kind: "human" }));
    if (pathname === "/api/v1/posts/w-1/remix" && req.method() === "POST") { remixed.push(pathname); return route.fulfill(fulfillJson({ id: "new-1", status: "draft" }, 201)); }
    if (pathname === "/api/v1/posts/new-1/scene") return route.fulfill(fulfillJson(req.method() === "PUT" ? { version: 2 } : { version: 1, scene: { v: 1, title: "Remix of Yard", instances: [] } }, req.method() === "PUT" ? 201 : 200));
    if (pathname === "/api/v1/posts/new-1") return route.fulfill(fulfillJson({ id: "new-1", kind: "world", remix: { forked_from: { id: "w-1", title: "Yard", owner: ana } } }));
    unmocked.push(pathname);
    return route.fulfill(fulfillJson({ error: { code: "not_found", message: "x" } }, 404));
  });
  await page.goto("/p/w-1?media=https://fixtures.test"); // a deep link makes the world the active slot, so its actions exist
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const slot = page.locator('#feed .slot[data-id="w-1"]');
  await expect(slot).toBeInViewport({ ratio: 0.6 });
  await slot.locator(".action[aria-label=More]").click();
  const menu = page.locator(".sheet.post-menu");
  await expect(menu.locator("[data-act=chain]")).toHaveText(/2 remixes/);
  await menu.locator("[data-act=remix]").click();
  await expect(page).toHaveURL(/\/studio\/new-1/);
  // Remix reloads the page, and the studio only boots once the shared 3D engine is loaded again, so wait for that (cold CI runners need well over 5 s) before the 5 s banner check.
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const banner = page.locator('[data-page=studio] [data-testid="remix-banner"]');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Remix of Yard by Ana");
  await expect(banner.locator('a[href="/p/w-1"]')).toHaveCount(1);
  expect(remixed).toEqual(["/api/v1/posts/w-1/remix"]);
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});

test("the Remix chain sheet lists the ancestors root first, with links, the AI badge and a removed placeholder", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  await page.route("**/api/v1/feed*", (route) => route.fulfill(fulfillJson({ posts: [], next: null })));
  await page.route("**/api/v1/posts/w-3", (route) => route.fulfill(fulfillJson(apiPost("w-3", { kind: "world", title: "Third", remix_allowed: true, remixes: 1 }))));
  await page.route("**/api/v1/me", (route) => route.fulfill(fulfillJson({ id: "u-bob", kind: "human" })));
  await page.route("**/api/v1/posts/w-3/lineage", (route) => route.fulfill(fulfillJson({ post_id: "w-3", depth: 2, chain: [
    { id: "w-0", removed: true },
    { id: "w-2", title: "Second", license: "CC-BY-4.0", owner: bot },
    { id: "w-3", title: "Third", license: "CC-BY-4.0", owner: ana },
  ] })));
  await page.route("**/api/v1/posts/w-3/remixes", (route) => route.fulfill(fulfillJson({ remixes: [{ id: "w-4", title: "Fourth", license: "CC-BY-4.0", owner: { ...ana, id: "u-cy", display_name: "Cy" } }], next: null })));
  await page.goto("/p/w-3?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const slot = page.locator('#feed .slot[data-id="w-3"]');
  await expect(slot).toBeInViewport({ ratio: 0.6 });
  await slot.locator(".action[aria-label=More]").click();
  await page.locator(".sheet.post-menu [data-act=chain]").click();
  const sheet = page.locator(".sheet.chain-sheet");
  const items = sheet.locator("ol.chain > li");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveText("Removed world");
  await expect(items.nth(1)).toContainText("Second");
  await expect(items.nth(1).locator(".ai-badge")).toBeVisible();
  await expect(items.nth(1).locator('a[href="/p/w-2"]')).toHaveCount(1);
  await expect(items.nth(1).locator('a[href="/u/u-bot"]').first()).toBeVisible();
  await expect(items.nth(2)).toHaveAttribute("aria-current", "true");
  await expect(sheet.locator("ul.chain a[href='/p/w-4']")).toHaveText("Fourth");
  await expect(sheet).toContainText("1 remix");
  expect(errors).toEqual([]);
});

// TRI-111: an editor of a stateful world invites a contributor from the Contributors sheet; the studio opens the folded state in contribute mode.
test("More -> Contributors invites and removes a contributor by handle", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const unmocked: string[] = [];
  const sent: string[] = [];
  let people: object[] = [];
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === "/api/v1/feed") return route.fulfill(fulfillJson({ posts: [], next: null }));
    if (pathname.startsWith("/api/v1/users/")) return route.fulfill(fulfillJson({ id: "u-ana", handle: "ana", display_name: "Ana", kind: "human", followers: 3, following_count: 0 })); // the byline follower count (TRI-91)
    if (pathname === "/api/v1/posts/w-5" && req.method() === "GET") return route.fulfill(fulfillJson({ ...apiPost("w-5", { kind: "world", title: "Yard" }), can_edit: true, stateful: true }));
    if (pathname === "/api/v1/me") return route.fulfill(fulfillJson({ id: "u-ana", kind: "human" }));
    if (pathname === "/api/v1/posts/w-5/world/contributors" && req.method() === "GET") return route.fulfill(fulfillJson({ post_id: "w-5", stateful: true, max: 20, contributors: people }));
    if (pathname === "/api/v1/posts/w-5/world/contributors/bob" && req.method() === "POST") { sent.push("invite bob"); people = [{ id: "u-bob", handle: "bob", display_name: "Bob", kind: "human", ai: false, role: "contributor" }]; return route.fulfill(fulfillJson({ created: true }, 201)); }
    if (pathname === "/api/v1/posts/w-5/world/contributors/bob" && req.method() === "DELETE") { sent.push("remove bob"); people = []; return route.fulfill(fulfillJson({ removed: true })); }
    unmocked.push(pathname);
    return route.fulfill(fulfillJson({ error: { code: "not_found", message: "x" } }, 404));
  });
  await page.goto("/p/w-5?media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const slot = page.locator('#feed .slot[data-id="w-5"]');
  await expect(slot).toBeInViewport({ ratio: 0.6 });
  await slot.locator(".action[aria-label=More]").click();
  await expect(page.locator(".sheet.post-menu [data-act=contribute]")).toHaveCount(1); // stateful: anyone signed in may try
  await page.locator(".sheet.post-menu [data-act=contributors]").click();
  const sheet = page.locator(".sheet.contrib");
  await expect(sheet.getByTestId("stateful-toggle")).toBeChecked();
  await sheet.getByLabel("Handle").fill("@bob");
  await sheet.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(sheet.locator("ul.people > li")).toHaveCount(1);
  await expect(sheet.locator("ul.people > li").first()).toContainText("@bob");
  await sheet.getByRole("button", { name: "Remove bob" }).click();
  await expect(sheet.locator("ul.people > li")).toHaveCount(0);
  expect(sent).toEqual(["invite bob", "remove bob"]);
  expect(unmocked).toEqual([]);
  expect(errors).toEqual([]);
});

test("/studio?world= opens the folded state of a stateful world and hides Publish", async ({ page }) => {
  const { errors } = await routeFixtures(page);
  const unmocked: string[] = [];
  await page.route("**/api/v1/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/v1/me") return route.fulfill(fulfillJson({ id: "u-bob", kind: "human" }));
    if (pathname === "/api/v1/feed") return route.fulfill(fulfillJson({ posts: [], next: null }));
    if (pathname === "/api/v1/posts/w-5/world/state") return route.fulfill({ ...fulfillJson({ post_id: "w-5", base_version: 1, head: 2, hash: "h", skipped: [], reverted: [], scene: { v: 1, title: "Yard", bounds: { w: 40, d: 40, h: 20 }, instances: [{ id: "b1", asset: "a-tree", version: 1, pos: [1, 0, 1], rotY: 0, scale: 1, colours: {} }] } }), headers: { etag: '"1.2"' } });
    if (pathname.startsWith("/api/v1/library") || pathname.startsWith("/api/v1/assets")) return route.fulfill(fulfillJson({ assets: [], next: null }));
    unmocked.push(pathname);
    return route.fulfill(fulfillJson({ error: { code: "not_found", message: "x" } }, 404));
  });
  await page.goto("/studio?world=w-5&media=https://fixtures.test");
  await expect(page.locator("html[data-ready=true]")).toBeAttached({ timeout: 30_000 });
  const studio = page.locator("[data-page=studio]");
  await expect(studio).toHaveAttribute("data-instances", "1");
  await expect(studio.getByTestId("publish")).toBeHidden();
  expect(unmocked.filter((p) => !p.includes("/library") && !p.includes("/assets"))).toEqual([]);
  expect(errors).toEqual([]);
});

// TRI-105: the Enter VR button (WebXR spike). The browser is faked: no headset, no session is ever started.
const fakeXr = (page: Page, supported: boolean) =>
  page.addInitScript((ok) => Object.defineProperty(navigator, "xr", { value: { isSessionSupported: async () => ok }, configurable: true }), supported);

test("Enter VR shows in an entered mesh world with ?xr=1 and a supporting browser, not in a splat world", async ({ page }) => {
  await fakeXr(page, true);
  const { errors } = await openFeedWith(page, "&xr=1");
  const slot = await enterWorld(page, 2);
  await expect(slot.getByTestId("enter-vr")).toHaveAccessibleName("Enter VR");
  await slot.locator(".exit").click();
  await expect(slot.getByTestId("enter-vr")).toHaveCount(0);
  await goTo(page, 1);
  const splat = page.locator(".slot").nth(1);
  await expect(splat).toHaveAttribute("data-state", "live", { timeout: 45_000 });
  await splat.locator(".enter").click();
  await expect(splat).toHaveAttribute("data-entered", "true");
  await expect(splat.getByTestId("enter-vr")).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const [name, flag, supported] of [["without the flag", "", true], ["without WebXR support", "&xr=1", false]] as const) {
  test(`no Enter VR button ${name}`, async ({ page }) => {
    await fakeXr(page, supported);
    const { errors } = await openFeedWith(page, flag);
    const slot = await enterWorld(page, 2);
    await page.waitForTimeout(500); // the support check is async; it must have had its chance
    await expect(slot.getByTestId("enter-vr")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("profile: a draft whose file is still being optimized shows Processing, not Draft (TRI-91)", async ({ page }) => {
  await routeFixtures(page);
  const post = { id: "p2", kind: "asset", status: "draft", title: "Busy", description: "", tags: [], license: "CC0-1.0", download_allowed: false, version: 1, publish_at: null, processing: true, media: null };
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/me") return route.fulfill(fulfillJson({ id: "ana", handle: "ana", display_name: "Ana", kind: "human" }));
    if (path === "/api/v1/users/ana/posts") return route.fulfill(fulfillJson({ posts: [post, { ...post, id: "p3", title: "Plain", processing: false }] }));
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: { code: "not_found", message: "no" } }) });
  });
  await page.goto("/profile?media=https://fixtures.test");
  const tiles = page.locator("[data-page=profile] .mine .tile");
  await expect(tiles.filter({ hasText: "Busy" }).locator(".state")).toHaveText("Processing");
  await expect(tiles.filter({ hasText: "Plain" }).locator(".state")).toHaveText("Draft");
});
