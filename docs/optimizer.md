# Optimizer

Code: `optimizer/`. Decision: ADR-0009. Tests: `tests/unit/optimizer.test.ts`.

| Step | What it does |
|------|--------------|
| `validateUpload` | Full check of the original (`worker/validate/`, TRI-10) |
| `optimizeGlb` | dedup, prune, textures to WebP at most 2048 px, meshopt |
| `toSpz` | PLY or .splat to SPZ; an .spz passes through |
| `renderPoster` | 720x1280 webp; glb via headless Chromium, splat gets a plain card |
| `runJob` | Publishes `media/<post>/<media>/model.(glb\|spz)` and `poster.webp`, fills the media row, sets the post `published` |

A failure stores `error_code` on the media row, leaves the post a draft and writes nothing public. Codes: the validator's, plus `original_missing`, `publish_failed`, `optimize_failed`, `not_uploaded`.

Measured (3 cores, niced, Chromium software GL): 57 MB glb, 179k triangles, one 4096 px texture to 2.55 MB with poster in 4.0 s.
