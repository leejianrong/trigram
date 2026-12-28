# V1 seed set

20 posts for the V1 performance spike (TRI-2): 12 assets, 4 glTF scene worlds, 4 splat worlds. All CC0 or CC-BY, credits in `seed/ATTRIBUTION.md`.

**Hosted at** `https://pub-7f148a7cf9e44d2987764ba3ef8ad20f.r2.dev` (R2 bucket `trigram-seed`, public dev URL, CORS open for GET). `manifest.json` at the root lists every file. This URL is rate-limited by Cloudflare and is for development only. The production media origin comes with TRI-12.

**Rebuild:** `node scripts/seed/build.mjs [id ...]`, then `node scripts/seed/poster.mjs`, `node scripts/seed/attribution.mjs`, `scripts/seed/upload.sh`. Raw downloads go to `.seed-work/` and outputs to `seed/out/`, both gitignored.

**Sizes:** assets 0.4 to 20 MB, scenes 3.5 to 5.4 MB, splats 1.6 to 10.4 MB (113k to 1M splats).

## Known gaps (matter for V1/V2 results)

- Optimized with WebP textures and meshopt. The plan says KTX2; that needs the `toktx` binary and is left to TRI-11. WebP decodes to full RGBA on the GPU, so memory use here is higher than KTX2 would be. Treat V1 GPU numbers as pessimistic.
- Splat "worlds" are single objects (mesh-to-splat conversions and small scans), not room-scale captures. The 60 MB world cap and the 40 MB splat fly-through in TRI-7 are not exercised yet. A room-scale CC0 capture is needed (candidate: the 3D SCAN STUDIO iris CC0 pack, ~2M splats, hosted on Box).
- glTF scene worlds are composed from props on a flat floor. They test triangle and texture load, not real level design.
- Tool-converted SPZ drops spherical harmonics (the dataset has none).
