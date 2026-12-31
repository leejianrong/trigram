# V1 performance results (TRI-4)

Targets from SLICES.md V1, measured on a 2022 mid-range Android phone:

| Target | Phone result |
|---|---|
| First poster visible in under 1.0 s | **Miss: 1261 ms** (mobile data, cold) |
| 10 MB GLB interactive in under 3 s on 4G | **Pass, but not a clean 4G number**: 9.8 MB bookshelf 621 ms, 8 MB fire escape 594 ms, 15 MB pier 1017 ms, 20 MB candleholders 1004 ms |
| 30 swipes, no crash, under 20% memory growth between swipe 10 and 30 | **Pass**: 0 errors, JS heap 26 to 26 MB, textures 13 to 13, geometries 4 to 4 |
| Median 30 fps (world mode, TRI-7) | **Not yet measured as worlds.** Seed splats (single objects) ran 20 to 60 fps, see below |

## How to measure on a phone

1. Open `https://trigram.leejianrong2.workers.dev/?debug=1` (reload twice if you see an old version).
2. For the 4G number, use the phone on mobile data (Wi-Fi off). For a fair run, close other tabs.
3. Tap **Run tour**. It scrolls through all 20 items (3 s each), then does 10 more adjacent swipes (5 up, 5 down). With the 19 swipes of the item pass that is 29 transitions in all. Takes about 3 minutes. Keep the screen on.
4. Tap **Copy report** and paste the JSON into the card (or `docs/`). If the clipboard is blocked, the report is shown on screen.

What the numbers mean: `loadMs` is activation to interactive (fetch, parse, GPU upload), `fps` is the median over the 3 s dwell, `p95` is the 95th percentile frame time in ms. The swipe snapshot compares texture, geometry and JS heap counts at the same item before and after the swipes.

## Headless baseline (software GL, NOT representative of a phone)

Pixel 7 emulation in headless Chromium on the dev machine, real R2 files. Software rendering draws a 1M-splat frame in about 10 s, so fps here says nothing about phones. What it does show is that the pipeline works end to end and nothing leaks.

- First poster: 426 ms
- 30 swipes: 0 errors, textures 13 to 13, geometries 4 to 4, JS heap 11.9 to 11.9 MB
- The 36 to 47 s stalls seen earlier after a splat are explained by this: while a splat frame takes about 10 s, the page cannot process the next load. Confirm on a real phone before treating it as closed.

| Item | Format | MB | Load ms | fps | p95 ms | Geometries | Textures |
|---|---|---|---|---|---|---|---|
| mountain | spz | 10.2 | 950 | 59.2 | 10325 | 4 | 12 |
| chinese-sofa | glb | 0.6 | 63 | 16.6 | 66 | 5 | 14 |
| standing-chalkboard | glb | 0.9 | 77 | 13.8 | 85 | 6 | 17 |
| carved-elephant | glb | 0.9 | 66 | 19.3 | 54 | 5 | 14 |
| brass-pot | glb | 0.4 | 62 | 16.3 | 78 | 5 | 14 |
| worn-bookshelf | glb | 9.8 | 715 | 7.5 | 144 | 5 | 14 |
| hanging-lamp | glb | 1.8 | 82 | 2.9 | 343 | 6 | 17 |
| fire-escape | glb | 8 | 648 | 13.1 | 82 | 11 | 18 |
| industrial-pipes | glb | 2.2 | 91 | 17.5 | 67 | 12 | 18 |
| brass-candleholders | glb | 20.2 | 1221 | 12.6 | 4625 | 11 | 25 |
| wooden-pier | glb | 15.1 | 851 | 7 | 2162 | 16 | 18 |
| coffee-cart | glb | 1.4 | 77 | 7.1 | 149 | 7 | 18 |
| horse-statue | glb | 0.9 | 67 | 13.1 | 80 | 6 | 17 |
| workshop | glb-scene | 3.5 | 119 | 8.6 | 761 | 21 | 39 |
| lantern-lounge | glb-scene | 4 | 134 | 1.8 | 559 | 22 | 49 |
| harbour | glb-scene | 5.4 | 129 | 2.8 | 1104 | 42 | 42 |
| back-alley | glb-scene | 3.7 | 108 | 6.6 | 819 | 33 | 42 |
| tree | spz | 10.4 | 660 | 0.1 | 11320 | 4 | 13 |
| pizza | spz | 5.1 | 244 | 0.1 | 11279 | 4 | 13 |
| plant-scan | spz | 1.6 | 69 | 0.2 | 5726 | 4 | 13 |

Load times above come from a warm run: the previous item's prefetch had usually already pulled the next file into the HTTP cache, so they understate a cold load. Use the phone run for the load-time target.

## Phone result (2026-12-28, TRI-4)

Android 10, Chrome 159, 411x721 at DPR 2.625, on mobile data. Full JSON is in the TRI-4 card comments.

| Item | Format | MB | Load ms | fps | p95 ms | Worst ms | Triangles |
|---|---|---|---|---|---|---|---|
| mountain | spz | 10.2 | 449 | 20 | 51 | 52 | 2.0M |
| chinese-sofa | glb | 0.6 | 146 | 59.9 | 18 | 32 | 704 |
| worn-bookshelf | glb | 9.8 | 621 | 59.9 | 17 | 132 | 10k |
| fire-escape | glb | 8 | 594 | 59.9 | 18 | 260 | 11k |
| brass-candleholders | glb | 20.2 | 1004 | 59.9 | 23 | 1227 | 42k |
| wooden-pier | glb | 15.1 | 1017 | 60.2 | 18 | 554 | 85k |
| workshop | glb-scene | 3.5 | 236 | 59.9 | 18 | 22 | 78k |
| lantern-lounge | glb-scene | 4 | 297 | 59.9 | 19 | 498 | 219k |
| harbour | glb-scene | 5.4 | 264 | 59.9 | 19 | 173 | 302k |
| tree | spz | 10.4 | 568 | 52.4 | 173 | 225 | 2.0M |
| pizza | spz | 5.1 | 280 | 59.9 | 107 | 128 | 1.0M |
| plant-scan | spz | 1.6 | 83 | 60.2 | 20 | 77 | 227k |

The other 8 items look like their neighbours (all glTF at 59.9 fps, p95 17 to 19 ms). All 20 items reached `live`.

What this says:

- **Assets and scenes are fine.** Every glTF holds 60 fps with p95 under 25 ms, up to 302k triangles. The 4k-texture 20 MB asset loads in 1.0 s.
- **First poster is the one miss**: 1261 ms against a 1.0 s target. That includes the manifest fetch and the first poster over mobile data. Follow-up card.
- **Splats are the risk.** The 1M-splat mountain runs at 20 fps (below the 30 fps world target) and the tree and pizza have p95 frame times of 173 and 107 ms (visible stutter) even though their median is 52 to 60 fps. Sorting cost grows with splat count and these are single objects, not rooms. Real worlds (TRI-7) need a splat budget and likely a lower cap than the 60 MB planned. Follow-up card.
- **Memory is flat** over the swipe phase (JS heap, textures, geometries). This does not measure real GPU memory, and textures are WebP, not KTX2 (TRI-11), so the GPU side is still untested.
- **The 4G number is not clean.** A 10 MB file in 449 ms is about 180 Mbit/s, faster than 4G, so the phone was probably on a good 5G or LTE-A link, or the file was already cached. Load times for later items are also warm because of prefetch. Treat these as best case. A throttled run (Chrome DevTools remote debugging, 4G profile) would give the real figure.
- The earlier 36 to 47 s stalls were a headless software-GL artifact: on the phone no item took more than 1.0 s to load.

## World result (2026-12-29, TRI-7)

Street intersection (spz, 23.6 MB, 2.67M splats), scripted 40 s fly-through in an entered world, same Android 10 / Chrome 159 phone, dpr 2.625, via the **Benchmark world** button in `?debug=1`.

| Splat pixel ratio | Frames | Median fps | Median ms | p95 ms | Worst ms |
|---|---|---|---|---|---|
| 2 (default) | 890 | 20.3 | 49 | 196 | 576 |
| 1 | 987 | 22.2 | 45 | 194 | 260 |

An earlier 60 s run at the default ratio gave 20.5 fps, p95 195 ms, so the runs agree.

- **The 30 fps world target is missed** at 2.67M splats: about 20 fps median.
- **Resolution is not the bottleneck.** A quarter of the pixels buys about 10% (20.3 to 22.2 fps) and p95 does not move. The cost scales with the splat count (generate and sort), not fill rate. The p95 of about 195 ms is the periodic re-sort.
- **Next lever is fewer splats, not a lower pixel ratio** (TRI-26): decimate worlds on upload and set a splat cap. The earlier 1M-splat mountain ran at 20 fps in TRI-4 too, so the cap has to be well under 1M for 30 fps; the tree (2M) and pizza (1M) show the stutter at p95 as well. The pixel-ratio override stays as a debug knob.
- JS heap reads about 10 MB, so splat data lives outside the JS heap. GPU memory is still unmeasured.

## Splat budget (2026-12-29, TRI-26)

The street decimated by importance (opacity x projected area) and flown for 20 s each on the same phone (`Benchmark splat budget`, fix in PR #18). Pixel ratio default.

| Splats | SPZ size | Median fps | p95 ms | Worst ms |
|---|---|---|---|---|
| 250,000 | 1.6 MB | 59.9 | 20 | 46 |
| 500,000 | 2.5 MB | 59.9 | 23 | 107 |
| 1,000,000 | 4.0 MB | 59.9 | 69 | 171 |
| 2,671,814 (full) | 23.6 MB | 20.3 | 196 | 576 |

Decision:

- **Cap: 1,000,000 splats per world.** It holds the 30 fps median with room to spare (60 fps). Over-cap uploads are decimated, not rejected.
- **Recommended: 500,000 or fewer.** At 1M the median is fine but p95 reaches 69 ms, which is visible stutter. At 500k p95 is 23 ms.
- **The byte cap is not the binding limit.** 1M splats is 4 MB of SPZ, so the 60 MB world cap stays as a safety net only. Splat count is the budget.
- **Caveat:** the TRI-4 mountain (1M splats, different scene, tuned differently) ran at 20 fps, so scene content (splat size, overdraw) matters too. The cap is validated for the street; other scenes need a spot check. TRI-21 should gate on this.
- The first run showed 20 fps at the full 2.67M splats, so the unmodified street fails the target and is replaced by the decimated version in the seed set.

Raw phone reports: `docs/perf/2026-12-29-street-world.json` and `docs/perf/2026-12-29-street-splat-budget.json`. The TRI-4 tour numbers are in the table above. Add new phone runs to `docs/perf/` as dated JSON files.

## First poster (2026-12-30, TRI-25)

The phone tour measured 1261 ms (target 1.0 s). Cause: the app was one 3.4 MB script (1.15 MB gzipped: three.js and Spark) that had to download and run before the manifest was even requested, so the first poster waited for the whole 3D engine.

Fix: the 3D engine is now a separate chunk (`viewer-*.js`) loaded after the first poster (or 800 ms); the entry script is 7.7 KB gzipped. An inline head script starts a `preconnect` and a manifest `preload` for the media bucket while the app script downloads (skipped when `?media=` overrides the bucket, as tests do). A regression test holds the engine chunk back and requires the poster to be painted first.

Measured in headless Chromium with the network at 1.6 Mbps down, 150 ms RTT and a 4x CPU slowdown (not a phone, not a clean 4G):

| Build | First poster (ms) |
|---|---|
| Before (live, single bundle) | 7062, 7137, 7544 |
| After (split engine, hints) | 916, 940, 942, 941 |

The manifest request now starts at about 200 ms and the poster at about 570 ms, so the remaining time is two round trips plus a 32 KB image. Next real-phone tour should confirm `firstPosterMs` under 1000. The engine now arrives after the poster, so the first item shows a spinner a moment longer before it goes live; the per-item load times in the tour no longer include the engine download.

## CI performance gate (TRI-21)

Budgets live in `perf-budgets.json`. Two checks run in CI:

- `budgets` job (every PR): after `vite build`, `scripts/check-budgets.ts` fails if first load (the files `dist/index.html` references plus their static imports, CSS included) is over 20 KB gzipped, any lazily loaded non-viewer chunk is over 30 KB or all of them together over 120 KB (TRI-88: lazy pages no longer count to first load), the 3D engine chunk over 1.25 MB gzipped (now 1.14 MB), or any seed item is over the content caps (1M splats, 400k triangles, 25 MB glb, 12 MB spz). Shown failing by lowering a cap.
- `@heavy` test "200 seeded posts" (main, nightly, viewer PRs): 200 posts, 60 jumps, exactly one live view each time, JS heap growth under 25% after warm-up, under 8000 DOM nodes (now 5766). Shown failing by lowering the DOM cap.

Not gated: frame rate and first-poster time. Software GL on shared runners cannot produce phone numbers, so those stay phone checks (Run tour, Benchmark buttons on `?debug=1`).

## Phone results, 2026-12-30 (after TRI-25, TRI-26, TRI-7)

Same Android 10 phone. Raw: `docs/perf/2026-12-30-phone-tour.json` (condensed), `docs/perf/2026-12-30-street-fly-1m.json`.

| Check | Target | Result |
|---|---|---|
| First poster | under 1.0 s | **Pass: 72 ms** (was 1261 ms; a warm cache helps, the emulated cold 4G run was 916 to 942 ms) |
| Street at the 1M cap, 60 s free-fly | median 30 fps | **Pass: 59.9 fps** median, p95 71 ms, worst 204 ms, 2548 frames, heap 26 MB |
| Tour, 21 items | median 30 fps | **Pass: every item 35 fps or more**; all glb and glb-scene items 59.5 to 60.2 fps |
| 10 swipes | no errors, flat memory | **Pass**: 0 errors, heap 26 to 26 MB, textures 16 to 16, geometries 4 to 4 |

Watch: the 1M-splat items in the tour dwell (mountain 35, street 36, tree 46 fps; p95 171 to 191 ms) are well under their fly-through median (street 59.9). The tour samples the first 3 s after load, so it includes splat sorting and upload; the fly-through is the steady state. Worst single frames were 1340 ms (candleholders, 20 MB glb load) and 369 ms (tree). If jank on arrival matters, that is the next thing to look at.
