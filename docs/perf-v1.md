# V1 performance results (TRI-4)

Targets from SLICES.md V1, measured on a 2022 mid-range Android phone:

| Target | Phone result |
|---|---|
| First poster visible in under 1.0 s | _fill in_ |
| 10 MB GLB interactive in under 3 s on 4G | _fill in_ |
| 30 swipes, no crash, under 20% memory growth between swipe 10 and 30 | _fill in_ |
| Median 30 fps (world mode, TRI-7) | _fill in_ |

## How to measure on a phone

1. Open `https://trigram.leejianrong2.workers.dev/?debug=1` (reload twice if you see an old version).
2. For the 4G number, use the phone on mobile data (Wi-Fi off). For a fair run, close other tabs.
3. Tap **Run tour**. It scrolls through all 20 items (3 s each), then does 30 adjacent swipes up and back down. Takes about 3 minutes. Keep the screen on.
4. Tap **Copy report** and paste the JSON into the card (or `docs/`). If the clipboard is blocked, the report is shown on screen.

What the numbers mean: `loadMs` is activation to interactive (fetch, parse, GPU upload), `fps` is the median over the 3 s dwell, `p95` is the 95th percentile frame time in ms. The swipe snapshot compares texture, geometry and JS heap counts at the same item before and after 30 swipes.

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
