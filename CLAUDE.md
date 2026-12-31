# Trigram

A social feed for 3D assets and explorable worlds (TikTok-style, mobile web first).
Build status: snap feed with one shared renderer (TRI-3), touch controls (TRI-24) and a perf HUD (`?debug=1`, TRI-4). World posts have Enter/Exit (TRI-5: locks the feed, Back exits) and free-fly (TRI-6: joystick + drag-look on touch, WASD + mouse drag on desktop, `src/feed/fly.ts` is the pure math). The API skeleton and D1 schema exist (TRI-8, `docs/api.md`; dev-only auth stub). The upload page (TRI-12) sends files to the API; accounts (so no real uploads in production) and the optimizer host (TRI-36) are not built yet.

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
- Memory: the box OOM-died twice on 2026-12-31 (scope peaked 19 GB). Likely cause: two worker subagents at once, each running `make check` (vitest forks a worker per core, each loading three.js) plus the optimizer's hostile-file tests (big glb/texture/splat inputs through sharp, poster renders in headless Chromium). Rules: ONE subagent at a time; check `free -h` (>10 GB available) and `uptime` before a heavy step; vitest is capped at 3 forked workers in `vitest.config.ts` (TRI-83; `npm run test:unit` peak total RSS 1.3 GB -> 0.7 GB, 4 s either way; `make check` peaks 0.8 GB, 8 s), so don't raise it; run `npx vitest run --maxWorkers=2` for heavy suites; hostile tests must cap their inputs (tens of MB, not GB) and assert RSS; never keep a browser open; kill anything over ~4 GB RSS.
- Branch per card off fresh `main` (`tri-12-upload-page`), PR only, squash-merge once CI is green. No direct pushes, no force-push.
- Fast tests need no network, browser or Cloudflare. Heavier tests (Playwright, real bindings) run in CI only.
- Every bug gets a failing test first. Perf budgets in SLICES.md are tests, not opinions.
- No secrets in the repo or chat. Cloudflare and OAuth secrets are set by Jian via `dopbase`.
- Ask Jian before paid Cloudflare plans, payments, or anything touching the store milestone.
- Do not scrape Sketchfab. Seed content must be CC0/CC-BY with attribution kept.
- Seed content: see `docs/seed.md` (R2 bucket `trigram-seed`, rebuild scripts in `scripts/seed/`).
- `server/` is the Node server for the homelab (ADR-0011, `docs/server.md`): `make stack` (Postgres + Garage in podman), `make integration`, `make image`. The Worker stays until it is replaced.
- `node scripts/make-fixtures.mjs` regenerates the tiny e2e fixtures in `tests/fixtures/`. E2E never hits the network; add `?media=https://fixtures.test` and route it (see `tests/e2e/feed.spec.ts`).
