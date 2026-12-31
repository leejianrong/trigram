# Sound sheet (TRI-57)

What every notable object in the six crafted worlds sounds like, and where the sound comes from. Declared in the world scripts (`scripts/worlds/*.py`) with `animated(..., tap=, ambient=, near=)` for moving parts and `hitbox(...)` for things that are merged into the world's meshes; the vocabulary is in `docs/worlds.md`. Sound is off until the speaker button is pressed. At most 8 loops sound at once (the loudest win).

## Sources and licences

Every sound is generated in code: no recordings, no downloads, no files bundled. Source for all rows: **generated in code, CC0-1.0, Trigram**.

| Sound | Recipe | Code |
|---|---|---|
| Loops: waterfall, river, wind, fire, rain, waves, bubbles, creak, hum, purr | noise through one-pole filters (waterfall, river, wind, waves, rain), noise plus crackle blips (fire), chirp blips (bubbles), FM and sine tones (creak, hum, purr); 3 s seamless loops | `src/audio/samples.ts` |
| One-shots: bell, pop, chime, thud, whoosh, bloop | one oscillator with a pitch sweep and a decay | `VOICES` in `src/feed/sound.ts` |
| One-shot: meow | sawtooth, pitch up then down, through a band-pass sweeping 800 to 2400 Hz and back (a vowel mouth) | `VOICES` in `src/feed/sound.ts` |
| Music: lofi, piano, marimba | generated loops, a seed picks key, tempo and tune | `src/audio/music.ts` |

Gaps (for a human, only if the synthesis is not good enough on a phone): the meow is a rough synthetic cat, and `creak`, `fire` and `bubbles` are stylised rather than realistic. The engine has one seam for replacing a loop with a recorded CC0 file (`sampleBuffer` in `src/audio/samples.ts`); none is in use, and any recording would need its source and licence listed here first.

## Worlds

Notation: ambient `sample gain radius`; tap `sound / hold`. A tap sound plays once, a hold loops while the object is pressed. Rows marked (box) are invisible hit boxes in the glb.

### island (music: marimba 0.5, seed 7)

| Object | Ambient | Tap | Notes |
|---|---|---|---|
| Waterfall (box) | waterfall 0.8, 16 | hold waterfall | |
| River and pond (box) | river 0.5, 8 | sound bloop | |
| Wind over the island (box) | wind 0.3, 18 | | |
| Windmill blades | creak 0.3, 7 | whoosh, spin | |
| Hot air balloon | fire 0.35, 6 | whoosh, hop | the burner |
| Houses, 6 (box) | | thud | a knock |
| Well (box) | | bloop | |
| River bridge, rope bridge (box) | | hold creak | |
| Clouds, 8 | | pop, pulse | |
| Drifting rocks | | thud, hop | |

### lofi-room (music: lofi 0.5, seed 11)

| Object | Ambient | Tap | Notes |
|---|---|---|---|
| Rain at the window (box) | rain 0.6, 9 | | the rain itself is an emitter |
| Cat (box) | | sound meow, hold purr | |
| Bed (box) | | hold creak | |
| Monitor (box) | hum 0.3, 5 | chime | |
| Desk lamp (box) | | pop | a switch click |
| Chair (box) | | hold creak | |
| Bean bag (box) | | pop | |

### winter-cabin (music: piano 0.5, seed 23)

| Object | Ambient | Tap | Notes |
|---|---|---|---|
| Cabin (box) | fire 0.6, 7 | thud | hearth inside, a knock |
| Chimney smoke | | puff (emitter burst) | |
| Firewood stack (box) | | thud | |
| Snowman (box) | | pop | |
| Frozen pond (box) | | chime | ice ting |
| Wind over the clearing (box) | wind 0.4, 22 | | |

### desert-ruins (music: marimba 0.5, seed 41)

| Object | Ambient | Tap | Notes |
|---|---|---|---|
| Wind over the dunes (box) | wind 0.5, 20 | | |
| Temple (box) | | bell | `near` chime within 4 |
| Banner | | whoosh, pulse | |
| Colonnade (box) | | thud | |
| Sun gate (box) | hum 0.25, 6 | chime | |
| Obelisk (box) | hum 0.2, 6 | bell | |
| Oasis (box) | river 0.25, 6 | bloop | |
| Floating blocks, 4 | | thud, hop | |

### coral-reef (music: piano 0.5, seed 5)

| Object | Ambient | Tap | Notes |
|---|---|---|---|
| Swell over the reef (box) | waves 0.4, 25 | | |
| Treasure chest (box) | bubbles 0.5, 8 | chime | the bubble column is an emitter with a puff |
| Jellyfish | hum 0.25, 6 | chime, pulse | |
| Fish, 12 | | bloop, hop | |
| Rock arch (box) | | thud | |

### asteroid-garden (music: lofi 0.45, seed 19)

| Object | Ambient | Tap | Notes |
|---|---|---|---|
| Space (box) | hum 0.2, 20 | | |
| Ringed planet | hum 0.3, 12 | chime, pulse | |
| Moon | | bell, hop | |
| Cottage (box) | | thud | a knock |
| Blossom tree (box) | | hold wind | |
| Mushrooms (box) | | pop | |
| Crystals (box) | hum 0.3, 6 | chime | |
| Rocket (box) | | whoosh | |

Silent on purpose: grass, flowers, string lights, posters, books, rubble, coral, kelp, cacti, snow and rain (particles), stars.

Creators pick these in the studio's Properties and World panels (TRI-67, `docs/studio.md`): the sound names, loops and moods come from the lists in `src/audio/declare.ts` and `src/feed/tap.ts`, and every Preview button plays through the same player.
