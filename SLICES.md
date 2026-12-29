# Trigram: Slices

Vertical increments. Each ends in something you can demonstrate. V1 confronts the riskiest unknown: whether 3D, including splats, can scroll smoothly on a mid-range phone.

Test device for all perf lines: a 2022 mid-range Android (for example a Pixel 6a class) on Chrome, 4G throttling where stated. Also spot-check iOS Safari.

## V1: Phone feed performance spike

**Delivers:** R0 (feed part), R1

**Build plan**

1. Scaffold the TypeScript PWA, three.js and Spark, plus a Playwright mobile profile. Deploy a static preview on Cloudflare (free tier).
2. Hand-pick about 20 seed files: 12 GLBs (CC0 or CC-BY, 1 to 25 MB), 4 splats, 4 glTF scenes. Run them through gltf-transform and SPZ conversion manually, and render posters. Put them in R2.
3. Build the full-screen snap feed: poster first, one shared renderer, prefetch next, dispose previous (ADR-0006).
4. Add a debug HUD showing fps, frame time, load time and GPU memory estimate.
5. Record results in `docs/perf-v1.md`. If targets fail, try the ADR-0006 fallback (video turntables) and record which items break.

**Demo:** On a real phone, scroll 20 mixed items. Drag an asset to look around it. A HUD shows numbers.

**Rests on assumptions:** A4 (caps), A5 (one live context). If wrong, caps drop or the feed switches to turntable video, which changes V2 and V3.

### Test plan

#### End-to-end
- Playwright (mobile emulation): scrolling 20 items shows each poster before its live view, and no console errors.
- On the test device, the first poster shows within 1.0 s and a 10 MB GLB is interactive within 3 s on 4G throttling.
- On the test device, 30 consecutive swipes do not crash or reload the tab, and memory stays flat (no more than 20% growth between swipe 10 and swipe 30).

#### Integration
- Renderer attaches and detaches cleanly: after a swipe, the previous item's geometry and textures are disposed (checked via renderer.info).
- Prefetch of the next item starts before the swipe completes.

#### Unit
- Item-state machine (poster, loading, live, disposed) transitions.

## V2: Enter a world

**Delivers:** R0 (enter part), R1

**Build plan**

1. Add world post kind with Enter button and exit.
2. Free-fly camera: touch virtual joystick plus look-drag on mobile, WASD plus mouse on desktop.
3. Load splat (SPZ) and glTF scene through the same renderer, and tune per-world budgets.
4. Record world fps numbers in `docs/perf-v1.md`.

**Demo:** Scroll to a splat world, tap Enter, fly through it, tap Exit and land back on the same feed position.

**Rests on assumptions:** A6 (no physics, no avatar). The 60 MB world cap (A4).

### Test plan

#### End-to-end
- Tap Enter on a splat world and a glTF scene: camera moves with joystick input, and Exit returns to the same feed item.
- On the test device, median fps is at least 30 in a world at the splat cap (1M splats, about 4 MB of SPZ) over a scripted fly-through. The byte size is not the budget; the splat count is.
- Rotating the phone mid-world does not lose the scene or the controls.

#### Integration
- Entering and exiting 10 times in a row leaves GPU memory flat.

#### Unit
- Camera controller maps joystick vectors to velocity, clamped to max speed.

## V3: Upload and optimize

**Delivers:** R2, R6

**Build plan**

1. API skeleton (`/api/v1`), D1 schema for User, Post, Media (ADR-0004 fields present). Dev-only auth stub.
2. Signed direct-to-R2 upload into a private prefix.
3. Validator and optimizer job (ADR-0007): caps, extension allowlist, no external URIs, gltf-transform, SPZ conversion, poster render. Verify the optimizer fits Workers limits. If not, move it to a Cloudflare container or an external worker (ADR-0003 note).
4. Serve optimized files from a separate cookieless origin (ADR-0007).
5. Upload page with progress and specific rejection reasons. Draft to published state.

**Demo:** Upload a 20 MB GLB and a 40 MB PLY splat. A minute or two later both appear in the feed, optimized, with posters. Upload an oversized and a malformed file and see clear rejections.

**Rests on assumptions:** A3 (formats), A4 (caps), A13 (sandbox). If the optimizer does not fit Workers, hosting split changes.

### Test plan

#### End-to-end
- Upload a 25 MB GLB: published and visible in the feed in under 2 minutes, with a poster.
- Upload a PLY splat: output is an SPZ, smaller than the original, and renders in a world post.
- Upload hostile fixtures (huge triangle count, external URI, unlisted extension, truncated file, 500 MB file): each is rejected with its specific reason code, and nothing public is written.

#### Integration
- Optimizer on fixture files: output size and triangle count are within the caps.
- A failed optimization leaves the Post as a draft with the error stored.

#### Unit
- Limit checks (size, triangles, texture dimensions, splat count).
- glTF extension allowlist and URI scanner.

## V4: Accounts, profiles and publishing

**Delivers:** R3 (accounts, profiles), R4

**Build plan**

1. Email magic link and Google OAuth, with HttpOnly sessions. Secrets set by Jian via `dopbase`.
2. Profile page with grid of own posts. Edit page: title, description, license picker, download toggle (default off).
3. `canDownload(user, post)` and a download endpoint serving the original only when allowed.
4. Optimistic version counter on Post edits.

**Demo:** Sign in, upload, set CC-BY with download on, publish. Another account sees a Download button. Turn it off and it disappears.

**Rests on assumptions:** A9 (single owner, optimistic concurrency), A12 (auth).

### Test plan

#### End-to-end
- Sign in with a magic link, create a post, and see it on the profile and in the feed.
- A signed-in viewer can download only when `download_allowed` is true, and gets 403 otherwise, including for direct URL guesses.
- Two edits from two tabs: the second, stale write is rejected with a conflict message.

#### Integration
- A user cannot edit or delete another user's Post (403).
- Download serves the original with the license text attached.

#### Unit
- `canDownload` truth table (owner, other user, anonymous, flag on or off, status removed).

## V5: Social loop and moderation

**Delivers:** R3 (follow, like, comment), R5

**Build plan**

1. Like, follow, comment endpoints and UI. Follow-based and recency feed ranking (A5).
2. Report button and Report rows. Admin queue with takedown (status removed, public URLs revoked).
3. Basic rate limits on writes and uploads.

**Demo:** Follow a creator, like a post, comment. Report a post from a second account. The admin removes it and it disappears from every feed and the direct URL returns 410.

**Rests on assumptions:** A14 (manual moderation only), A5 (simple ranking).

### Test plan

#### End-to-end
- Follow a creator: their new post shows up first in your feed.
- Report then takedown: post disappears from feed, profile, and its direct URL returns 410 within 1 minute.
- Anonymous viewers can see the feed but are prompted to sign in on like or comment.

#### Integration
- Like and follow are idempotent (double tap results in one row).
- Rate limit returns 429 after the threshold.

#### Unit
- Ranking score function ordering on fixture data.

## V6: Import links, seed and launch gate

**Delivers:** R7, R1 (as a release gate), cold-start readiness

**Build plan**

1. Import-from-link for Marble, Luma and Polycam exports (fetch with SSRF protection, then the V3 pipeline). Drop any provider that offers no public export.
2. Seed 200 CC0/CC-BY posts with attribution and license retained, plus invite about 20 creators.
3. CI performance gate: the Playwright budget tests from V1 and V2 run on a fixed device profile and fail the build on regression.
4. Short follow-up research on Spatial, Luma and Polycam feeds (competitor gap in QUESTIONS.md).

**Demo:** Paste a Marble world link and it becomes a published world post. The seeded feed has 200 items and passes the perf gate.

**Rests on assumptions:** A17 (seeding is enough), and that providers allow import of user exports.

### Test plan

#### End-to-end
- Paste a valid public export link: a world post is published within 2 minutes. An internal or private IP link is refused.
- With 200 seeded posts, the V1 and V2 budget tests still pass.

#### Integration
- Importer rejects redirects to private address ranges.
- Attribution and license render on every seeded post.

#### Unit
- URL allowlist and private-range checker.

## After the MVP

The store (R8) gets its own planning run. It starts when real creators are asking for it, and it needs Jian's approval for payments and legal terms. See PLAN.md, "Next milestone: store".
