# Crafted worlds and props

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
| lofi-room (rainy night bedroom, cut-away) | 3.1k | 280 KB |
| winter-cabin (snowy clearing, log cabin) | 7.4k | 510 KB |
| desert-ruins (stepped temple, colonnade, oasis) | 2.6k | 200 KB |
| coral-reef (seabed disc, coral, fish, jellyfish) | 6.8k | 590 KB |
| asteroid-garden (grassy asteroid, cottage, ringed planet) | 3.7k | 370 KB |

## Moving parts

Wrap anything that should move in `with animated("name", pivot, "spin y 22"):` (kit.py). Behaviours: `spin <axis> <deg/s>`, `bob <axis> <amplitude> <period s>`, `sway <axis> <degrees> <period s>`, joined with `;`. Axes and the pivot are in Blender coordinates; the kit converts. Add `tap="sound bell; hop"` to make it answer a tap: a sound (`bell`, `pop`, `chime`, `thud`, `whoosh`, `bloop`, `meow`; synthesised, off until the speaker button is pressed) an effect (`pulse`, `hop`, `spin`) and `hold purr` (a loop while the node is pressed; samples `waterfall`, `river`, `wind`, `fire`, `rain`, `waves`, `bubbles`, `creak`, `hum`, `purr`). `ambient="wind 0.6 12"` makes the group a looping source: sample, loudness 0..1, radius in units (0.5..200); it gets louder as you fly closer, at most 8 sources sound at once. `near="bell 4"` plays a sound when you fly within 4 units. All of it is synthesised, off until the speaker button is pressed, and silent while the tab is hidden. The group becomes its own node (everything else is still joined by material), so keep groups few: a cloud, a balloon, a set of blades, not every leaf. The viewer runs them (`src/feed/animator.ts`), see ADR-0010.

Things merged into the world's meshes (a cat, a well, a waterfall) get `kit.hitbox(name, center, size, tap=, ambient=, near=)`: an invisible empty node, axis-aligned box in Blender coordinates, no triangles, so the meshes stay merged. The viewer taps and hears it by that box; the nearest box a tap enters wins, so fit it tight. Leave out the effect (`hop`, `pulse`): there is nothing to move. A world keeps at most 64 nodes (`tests/unit/worlds.test.ts` checks that and that every declared extra parses). Every object's sound, with sources and licences, is in `docs/sounds.md`.

## Particles (snow, smoke, bubbles, sparks)

`kit.emitter("snow", center, size, emit="flake 40 8 0.6 0.05 0.3", burst="puff 12")` adds an invisible marker; its box (centre and size in Blender coordinates) is where particles appear. No meshes: the viewer draws each emitter as one draw call and computes every position on the GPU from a per-particle seed and the time (`src/feed/emitters.ts`, maths in `src/feed/particles.ts`).

- `emit`: `<kind> <per second> <life s> <speed units/s> <size units> [<sway units>]`. Kinds: `flake`, `rain`, `leaf` fall from the top of the box and fade out at its floor (a particle lives only as long as the fall, so a low box needs no extra rate); `smoke` (grows, fades), `bubble`, `spark` (shrinks, arcs back down), `dust` rise from the floor. Colour comes with the kind; a world cannot set one.
- `burst`: `puff <pieces>` or `confetti <pieces>`, thrown out of the box centre when the box is tapped inside a world (a marker may have `emit`, `burst` or both).
- Clamps: rate 0..500/s, life 0.2..30 s, speed 0..20, size 0.005..2, sway 0..5, burst 1..64 pieces; at most 16 emitters per world, 2000 particles each, 6000 in all (shrunk in proportion past that). Reduced motion shows one still frame and no bursts. Particles are not part of the triangle budget (they are points); cost is the draw call plus fill rate, watch `draw` and `sprites` on the `?debug=1` HUD.
- The optimizer keeps empty nodes that carry extras (`prune({ keepExtras: true })`), so markers survive upload processing.

In the worlds: winter-cabin has snow and chimney smoke (tap the smoke for a puff), lofi-room has rain outside the window, coral-reef has drifting bubbles and a column rising from the chest. They replaced about 60, 26 and 24 static meshes. Island, desert-ruins and asteroid-garden have nothing that falls, rises or drifts as a swarm (their stars and flowers are fixed), so they stay as they are.

## Props (assets)

Single objects live in `props/` and are built the same way, one script per set (`retro_tech.py`, `food.py`, `succulents.py`, `potions.py`; each writes several glbs). Budget: ≤15k triangles each (the real ones are 250 to 1.3k). Publish with `add-to-seed.ts <id> "<Title>" <id> asset`.

Pitfalls that bit us: `cone_add` radius1 is the BOTTOM radius; tilting a cylinder by Euler angles is only approximate, so use `kit.between(m, p0, p1, r0, r1)`; materials must be created after `reset()` (per object), not at import; potion liquid is opaque and emissive on purpose (no transparency cost). To see a set: `blender -b --python scripts/worlds/inspect_glb.py -- <dir> props/*.glb` then `node scripts/worlds/sheet.mjs <dir>`.

| Set | Objects |
|---|---|
| Retro tech | handheld console, cassette, CRT TV, rotary phone |
| Food | ramen bowl, nigiri plate, dumpling basket |
| Succulents | echeveria, barrel cactus, snake plant, jade plant |
| Potions | purple flask, cyan vial, pink flask, gold bottle, green mushroom brew |

## Logo

`scripts/logo/build.mjs` projects the logo geometry (four corner pyramids around a solid core) to `src/ui/logoFaces.ts` and the SVGs in `public/`; colours are the `--logo-*` tokens, the core flips with the theme. `scripts/worlds/pyramid.py` builds the same shape as `props/trigram-pyramid.glb` (the first post). Wordmark: Russo One (SIL OFL, `public/fonts/`), mixed case "Trigram".
