# V1 seed set

205 posts (TRI-20): the 21 from the V1 spike and the street (12 assets, 4 glTF scene worlds, 4 splat worlds, the `street` world) plus 184 more Poly Haven CC0 models picked by `scripts/seed/pick.mjs` (most downloaded first, under half the triangle budget, 1k textures). All CC0 or CC-BY, credits in `seed/ATTRIBUTION.md`. Worlds are scarce under open licences: 9 of 205.

**Hosted at** `https://pub-7f148a7cf9e44d2987764ba3ef8ad20f.r2.dev` (R2 bucket `trigram-seed`, public dev URL, CORS open for GET). `manifest.json` at the root lists every file. This URL is rate-limited by Cloudflare and is for development only. The production media origin comes with TRI-12.

**Rebuild:** `node scripts/seed/build.mjs [id ...]`, then `node scripts/seed/poster.mjs`, `node scripts/seed/attribution.mjs`, `scripts/seed/upload.sh`. Raw downloads go to `.seed-work/` and outputs to `seed/out/`, both gitignored.

**Sizes:** assets 0.4 to 20 MB, scenes 3.5 to 5.4 MB, object splats 1.6 to 10.4 MB (113k to 1M splats), `street` 4.0 MB (1M splats, decimated from 2.67M, see below).

## Captions and tags (TRI-54)

Every manifest entry has `description` (one or two sentences) and `tags` (lowercase, at most 10). `node scripts/seed/describe.mjs` writes both: worlds are hand-written in the script, assets get a line and tags from a keyword rule on the id plus `asset`/`world`, the licence family and `polyhaven`. Run it after `build.mjs`, which rewrites the entries it rebuilds. Not uploaded yet: `manifest.json` in R2 (`trigram-seed`) must be replaced by `seed/manifest.json` (`scripts/seed/upload.sh`) before the live feed shows captions; until then the feed shows none and Explore finds posts by title as before.

## Known gaps (matter for V1/V2 results)

- Optimized with WebP textures and meshopt. The plan says KTX2; that needs the `toktx` binary and is left to TRI-11. WebP decodes to full RGBA on the GPU, so memory use here is higher than KTX2 would be. Treat V1 GPU numbers as pessimistic.
- Splat worlds are single objects except `street` (TRI-23): a street intersection, 2.67M splats, 23.6 MB as SPZ, Z-up (`upAxis: "+z"`), CC-BY-4.0 by cfahlgren1 with a CC-BY Model Y baked in (credits in `seed/ATTRIBUTION.md`). It exercises splat count (2.67x the next biggest) but at 23.6 MB it sits below the 30 to 60 MB the card asked for, because SPZ here drops spherical harmonics. The 60 MB world cap is still untested. It is a street, not a room. No clean CC0/CC-BY room-scale splat turned up: InteriorGS is gated and not openly licensed, SceneSplat-49K is CC-BY-SA aggregated from non-commercial datasets, and the 3D SCAN STUDIO iris pack named in the plan is full-body scans, not rooms.
- The `street` poster is a software-GL render cropped by hand: stray distant splats inflate the bounding sphere, so the default framing shows the street small. TRI-7 should frame worlds from a robust (percentile) bound, not the full sphere.
- `street` rebuild: download the `.ply` from the dataset page, `transcodeSpz` it (see `scripts/seed/build.mjs` for the call). It is not in `build.mjs` yet.
- glTF scene worlds are composed from props on a flat floor. They test triangle and texture load, not real level design.
- Tool-converted SPZ drops spherical harmonics (the dataset has none).

## Splat decimation and bench files (TRI-26)

`scripts/seed/decimate.ts` keeps the N most important Gaussians of a 3DGS `.ply` (importance = opacity x projected area). `node scripts/seed/decimate-cli.mjs in.ply out.spz N` decimates and transcodes to SPZ. The street at 250k / 500k / 1M splats (1.6 / 2.5 / 4.0 MB) lives in R2 under `bench/street-N.spz`; only the debug button **Benchmark splat budget** loads them. They are not in the manifest.

## The street at the splat cap (TRI-7, TRI-26)

The full 2.67M-splat street (23.6 MB) ran at 20 fps on the reference phone, so the feed serves `street-1m.spz`: the same scene decimated to the 1,000,000-splat cap (4.0 MB, 60 fps median, p95 69 ms, see `docs/perf-v1.md`). The original `street.spz` stays in R2 unreferenced (the key is immutable-cached for a year, so the new build has a new name). To trade fidelity for smoothness, rebuild with `node scripts/seed/decimate-cli.mjs .seed-work/street/street.ply seed/out/street-1m.spz 500000` and update `bytes` and `splats` in `seed/manifest.json`.

## Who posts what

Until accounts exist every post is posted by the Trigram account (avatar `public/avatar.svg`, profile page at `/profile`). In `manifest.json`, `author` is the **original creator**; the app shows it as a credit line ("asset by Fran Calvente · polyhaven.com · CC0-1.0") with a link to `source`, and the byline is always Trigram. When real posting arrives the upload form needs the same three fields: original creator, source link, licence.

## Pending upload: sound sheet worlds (TRI-57)

`seed/manifest.json` already points at new stems whose files are not in R2 yet (R2 needs Jian's OK): `island-6`, `lofi-room-4`, `winter-cabin-6`, `desert-ruins-4`, `coral-reef-5`, `asteroid-garden-4`. They replace the emitter-world stems of TRI-77 (`winter-cabin-5`, `lofi-room-3`, `coral-reef-4`), which were never uploaded. Until the upload the live manifest is unchanged and the feed keeps serving the old stems. Steps:

1. `node --experimental-strip-types scripts/worlds/add-to-seed.ts <id> "<Title>" <stem>` for each (titles as in `seed/manifest.json`) to write `seed/out/<stem>.glb` and `.poster.webp`. It drops `description` and `tags` from the manifest entry: skip the manifest change it makes and use `git`'s manifest, which already has them.
2. Upload `seed/out/<stem>.glb` and `.poster.webp` for the six stems to `trigram-seed`, then `seed/manifest.json`.
