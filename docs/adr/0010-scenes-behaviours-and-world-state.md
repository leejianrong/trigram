# ADR-0010: Declared behaviours, one scene format, and how worlds get state

- Status: Accepted (decisions from Jian, 2026-12-31), details to be confirmed as each card lands
- Deciders: Jian, Claude

## Context
Worlds are static glb files. We want them alive (movement, tap actions), makeable by more than Blender users (templates, a mobile studio, prompts), eventually stateful and maybe multiplayer, and viewable in headsets. None of that should depend on the art style: low-poly is our house style because it is cheap to make and to render, not a platform rule.

## Decisions
1. **Behaviours are declared data, never code.** A node carries `extras.behavior`, e.g. `spin y 22; bob z 0.3 6`, with a fixed vocabulary (`spin`, `bob`, `sway`) and, in `extras.tap`, a tap action: one of six synthesised sounds and one of three effects (`pulse`, `hop`, `spin`). Sound is off until the user turns it on. The viewer parses and clamps (`src/feed/behaviors.ts`). A node also states its `pivot`, because meshopt quantisation moves node origins. Uploads can say only numbers in these shapes, so there is nothing to sandbox. Reduced-motion users get a still scene.
2. **One scene format.** Templates, the studio and prompt-to-world will all produce the same small description (parts, colours, positions, behaviours) that compiles to a glb. The existing validator, optimizer, budgets and poster step stay the only way in. A separate ADR defines it (TRI-45) before any of those features is built.
3. **Style-agnostic pipeline.** Admission is by budget (triangles, draw calls, texture memory, bytes), not by look. Realistic glb and splats stay welcome. Low-poly flat-colour content is what we generate and what the studio makes.
4. **Stateful worlds are invite-only at first.** A world's state is an append-only log of contributions (place, remove, note) on top of its base glb, applied by one authority per world, replayable and reversible. Only invited accounts may add events until report and takedown tools exist.
5. **Multiplayer is a separate layer.** Presence (who is here, where they stand) is ephemeral and never stored; durable state is the event log. Both can live behind one Cloudflare Durable Object per world, but they are different channels, so adding multiplayer later does not change the state model.
6. **Generation is a paid feature.** Prompt-to-asset and prompt-to-world cost money per use, so they sit behind a subscription with a hard per-account cap. Nothing is built or billed before Jian approves a spend limit and a payment provider.
7. **Headsets.** Interaction is written against a ray and a select event (pointer, touch or controller) so WebXR can reuse it. Viewing in a Quest or Vision Pro browser is a planned card, not a rewrite.

## Consequences
Every new world feature has to fit the vocabulary or extend it deliberately. Stateful and generative features wait on accounts, moderation and payments. The behaviour runtime costs a few matrix updates per frame, and nothing when a scene has none.

## Addendum 2026-12-31: sound vocabulary (TRI-55)
Three more declared extras, same rules (fixed names, parsed, clamped, nothing else read): `extras.ambient` = `<sample> <gain 0..1> <radius 0.5..200>` (a looping source, louder as you fly closer, silent beyond the radius, at most 8 voices, loudest win); `extras.near` = `<sound> <radius 0.5..100>` (a one-shot when you fly within the radius); and `hold <sample>` inside `extras.tap` (a loop while the node is pressed). Samples are a fixed list the engine makes itself (`wind`, `hum`, `purr`); a world never supplies audio or a URL. Music and effects are separate volume layers, sound is still off until the speaker button, and the audio context is suspended while the tab is hidden. Code in `src/audio/`; it costs nothing when sound is off or a scene has no sources.

## Addendum 2026-12-31: particle vocabulary (TRI-76)
Two more declared extras, same rules (fixed names, parsed, clamped): `extras.emit` = `<flake|smoke|bubble|spark|leaf|rain|dust> <rate> <life> <speed> <size> [<sway>]` on an invisible marker node whose box is the emission area, and `extras.burst` = `<puff|confetti> <pieces>` for a tap. Kinds carry their own colour and behaviour; a world supplies numbers and a name only. Positions are computed in the shader (one draw call per emitter), capped at 2000 particles per emitter and 6000 per world, and still under reduced motion. Details in `docs/worlds.md`.

## Addendum 2026-12-31: music (TRI-58)
One more declared extra, same rules: `extras.music` = `<lofi|piano|marimba> [volume 0..1] [seed 0..65535]` on any node. Music is generated in code (`src/audio/music.ts`, synth voices, no sample files) and rendered once to a gapless loop; it plays on the music layer while sound is on and the world declares it.

## Addendum 2027-01-02: stateful worlds, event log only (TRI-111, 80a)
Decision #4 is built as an append-only `world_events` log over a published scene, with invite-only contributors and polling; #5 (presence, realtime) is not built and ADR-0005 (single-player worlds) stands. Events are the studio's ops, reverts are compensating events, and the folded state is recomputed, never stored. Details, limits and what is left out: `docs/stateful-worlds.md`.
