# Trigram

A social feed for 3D assets and explorable worlds (TikTok-style, mobile web first).
Build status: snap feed with one shared renderer (TRI-3), touch controls (TRI-24) and a perf HUD (`?debug=1`, TRI-4). World posts have Enter/Exit (TRI-5: locks the feed, Back exits) and free-fly (TRI-6: joystick + drag-look on touch, WASD + mouse drag on desktop, `src/feed/fly.ts` is the pure math). Studio v1 (TRI-65, `docs/studio.md`) assembles worlds from library assets at `/studio`. The API skeleton and D1 schema exist (TRI-8, `docs/api.md`; dev-only auth stub). The upload page (TRI-12) sends files to the API; accounts (so no real uploads in production) and the optimizer host (TRI-36) are not built yet.
Stateful worlds (TRI-111, `docs/stateful-worlds.md`): a published world can opt in to an append-only event log (invited contributors, studio ops, revert by compensating event, polling, no realtime); the viewer does not apply it yet.
WebXR spike (TRI-105, `docs/xr.md`): `?xr=1` shows Enter VR on mesh worlds when the browser supports immersive-vr; unverified on any device.

## Where things are
- `PLAN.md` the plan. `docs/adr/` decisions, do not re-litigate them. `SLICES.md` build order and acceptance tests.
- `QUESTIONS.md` assumptions (A1-A17). If one turns out wrong, edit it there and say so in the PR.
- Board: Pandan board `TRI` (`pandan board use TRI`). One epic per slice. Cards carry "Done when" checklists.

## Commands
- `make` lists targets. `make install` (npm ci), `make hooks` (pre-push), `make check` (lint + typecheck + unit).
- `npm run dev` local app. `npm run test:e2e` Playwright on a Pixel 7 profile (builds first). `npm test` runs unit then e2e.
- `npm run deploy` publishes to https://trigram.leejianrong2.workers.dev (free tier, manual for now). `npm run deploy:dry` checks the bundle offline.
- Node 22+. Dependencies are locked: commit `package-lock.json`.

## Conventions
- The dev box is shared by ~27 agents. Browser runs are throttled (`test:e2e` is niced, 3 cores, 1 worker). Run e2e rarely: once per milestone, not per edit. `npm run test:e2e` is the smoke set (what gates PRs); `npm run test:e2e:heavy` runs the `@heavy` tests (CI runs them on main, nightly and on viewer PRs; not a required check). Tag a test `{ tag: "@heavy" }` if it takes over ~30 s on CI. CI retries a test once and lists retried (flaky) tests in the job summary: fix those, never raise a timeout to hide one. Lean on unit tests and CI. Never screenshot a splat scene in software GL unless the visuals truly matter, and never leave a browser running.
- Memory: the box OOM-died twice on 2026-12-31 (scope peaked 19 GB). Cause (found 2026-12-31): a hostile-file test (TRI-50) built a PLY declaring 4 billion splats as a real ~48 GB buffer. Hostile inputs must be small files that DECLARE huge sizes, never real big allocations. The unit suite itself peaks about 1.3 GB (maxWorkers=3). Rules: ONE subagent at a time; run risky tests under `systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=0`; check `free -h` (>10 GB available) and `uptime` before a heavy step; never keep a browser open; kill anything over ~4 GB RSS.
- Branch per card off fresh `main` (`tri-12-upload-page`), PR only, squash-merge once CI is green. No direct pushes, no force-push.
- Fast tests need no network, browser or Cloudflare. Heavier tests (Playwright, real bindings) run in CI only.
- Every bug gets a failing test first. Perf budgets in SLICES.md are tests, not opinions.
- No secrets in the repo or chat. Cloudflare and OAuth secrets are set by Jian via `dopbase`.
- Ask Jian before paid Cloudflare plans, payments, or anything touching the store milestone.
- Do not scrape Sketchfab. Seed content must be CC0/CC-BY with attribution kept.
- Groups (TRI-108, ADR-0016, `docs/groups.md`) are `users` rows of kind `group`: never compare `post.owner_id` to a caller, use `canEditPost` (a test scans `worker/`), and code that reads `users.kind` must handle `group`.
- Seed content: see `docs/seed.md` (R2 bucket `trigram-seed`, rebuild scripts in `scripts/seed/`).
- `server/` is the Node server for the homelab (ADR-0011, `docs/server.md`): `make stack` (Postgres + Garage in podman), `make integration`, `make image`. The Worker stays until it is replaced.
- `mcp/` is the MCP server for agents (TRI-74, `docs/mcp.md`): `npm run build:mcp`, then `node dist-mcp/server.js`. Its tests use a fake API (`tests/helpers/fakeApi.ts`).
- Releases (`docs/releasing.md`): SemVer 0.x, tag `vX.Y.Z` on green main starts `release.yml` (images to GHCR, draft GitHub Release, bump PR for `deploy/helm/trigram/values-homelab.yaml`; merging it deploys via Argo CD). `make release-check`. Migrations stay backward compatible with the previous release.
- `node scripts/make-fixtures.mjs` regenerates the tiny e2e fixtures in `tests/fixtures/`. E2E never hits the network; add `?media=https://fixtures.test` and route it (see `tests/e2e/feed.spec.ts`). `html[data-shell=true]` means the shell mounted; `html[data-ready=true]` also waits for the 3D engine (wait for it with a 30 s timeout, only in tests that need the engine).
