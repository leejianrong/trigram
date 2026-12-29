# ADR-0009: The optimizer runs in Node, outside the Worker

- Status: Accepted (answers the open question in ADR-0003)
- Date: 2026-12-30
- Deciders: Claude (TRI-11), to be confirmed by Jian

## Context
ADR-0003 asked whether the optimizer fits Workers limits. It does not: `sharp` (texture resize and WebP) is a native module, the splat transcoder and poster render need a full Node or a browser, and a 50 MB file decoded in memory goes past the 128 MB Worker limit and the CPU budget on the free plan.

## Decision
The optimizer is plain Node code in `optimizer/`: `optimizeGlb` (dedup, prune, WebP textures at most 2048 px, meshopt), `toSpz` (PLY and .splat to SPZ), `renderPoster` (headless Chromium and three.js) and `runJob`, which ties them to the database and the two buckets through small interfaces. The Worker only validates the first bytes on arrival (TRI-10) and stores the upload. `runJob` writes to the public bucket last, so a failure leaves a draft, an error code and nothing public, and a rerun is safe.

Measured on this box, 3 cores, niced: a 57 MB glb with a 4096 px texture and 179k triangles became 2.55 MB with a poster in 4.0 s (optimize 1.1 s, poster 2.9 s).

## Alternatives considered
| Option | Why not |
|--------|---------|
| In the Worker | No `sharp`, memory and CPU limits |
| Cloudflare Containers or Browser Rendering | Paid plan; needs Jian's approval (ADR-0003) |

## Consequences
Something has to run `runJob` once per upload: a Cloudflare container, a small VM, or this box. That choice costs money or needs credentials, so it is on the board as a needs-human card. Splat posters are a plain card until a machine with a GPU renders them; the seed worlds use dataset thumbnails.
