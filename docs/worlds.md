# Crafted worlds and assets

Hand-made low-poly content, scripted in Blender (5.x, headless). Rationale and ideas: the content-spike brief (TRI-38).

```
blender -b --python scripts/worlds/island.py -- worlds     # writes worlds/island.glb + island.blend
node scripts/worlds/poster.mjs worlds/island.glb worlds/island.poster.webp --world
```

- `scripts/worlds/kit.py`: helpers (boxes, cones, gable roofs, flat-coloured materials, join-by-material, export). Colours go through `tuned()`: the viewer's bright environment and ACES tone mapping wash flat colours out, so authored colours are darkened and saturated. Write the colour you mean; the kit corrects it.
- One script per world. Seeded random, so a rebuild gives the same file. Open the `.blend` to tweak by hand.
- No textures. Everything is joined by material, so a world is about a dozen draw calls.
- Budget: worlds ≤150k triangles, assets ≤15k (`tests/unit/worlds.test.ts` checks every `worlds/*.glb` against the validator and `perf-budgets.json`).
- Visual pass before publishing a world: `blender -b worlds/<id>.blend --python scripts/worlds/inspect.py -- <dir> "name:camera x,y,z:target x,y,z" ...` renders close-ups (Workbench, no GPU). Look for floating parts, inverted shapes (`cone_add` radius1 is the BOTTOM radius), parts rotated the wrong way, and things that block the poster view. The first island had all of these.
- Posters: `scripts/worlds/poster.mjs` must render at 720x1280 (the page draws at that size; a smaller browser window crops it). The renderer views from +x, -y (Blender axes), above: keep that side open so the subject is visible.
- Fly mode has no collision: build real interiors for rooms, prefer open sky for the rest.
- Licence for our own creations: CC0-1.0, author "Trigram".
- To publish a world: `node --experimental-strip-types scripts/worlds/add-to-seed.ts <id> "<Title>" [file-stem]` (use a new stem such as `island-2` when replacing a published world: R2 files are cached for a year), then upload `seed/out/<id>.glb`, `<id>.poster.webp` and `seed/manifest.json` to `trigram-seed` (needs Jian's OK for R2 writes).

| World | Triangles | glb |
|---|---|---|
| island (floating island village) | 6.6k | 560 KB (about 160 KB optimised) |
| lofi-room (rainy night bedroom, cut-away) | 3.2k | 280 KB |
| winter-cabin (snowy clearing, log cabin) | 8.7k | 640 KB |
