# Studio v1 (TRI-65)

A phone-first editor that assembles a world from library assets. Route `/studio` (new) and `/studio/<postId>` (edit a draft). Reached from Create > "Build in the studio" and, for a world draft, from "Edit scene" on your profile. Formats: ADR-0012 and `docs/scenes.md`; assets: `docs/library.md`.

## Code map
| File | Job |
|---|---|
| `src/studio/model.ts`, `snap.ts`, `place.ts`, `editor.ts` | The pure core: document, selection, commands, undo/redo, snapping, bounds, caps, footprint placement and stacking. No DOM, no three.js. |
| `src/studio/math.ts` | Gesture and camera maths (twist, pinch, ground-plane ray, orbit camera). Pure. |
| `src/studio/templates.ts` | Starter scenes. |
| `src/studio/api.ts`, `autosave.ts` | API client (fetch injected) with plain-words errors; debounced autosave and the on-device copy. |
| `src/studio/assets.ts`, `scene3d.ts`, `gestures.ts` | Fetch each asset once; the three.js world; pointer gestures. |
| `src/studio/fields.ts`, `outline.ts` | TRI-66: pure helpers (parse and clamp typed numbers, default names, announcement words, shortcut list) and the outline and numeric form panels. |
| `src/studio/props.ts`, `world.ts`, `kit.ts`, `audition.ts`, `propsPanel.ts`, `worldPanel.ts` | TRI-67: pure form serialisers, defaults extraction and sky/music data; the Properties and World panels; hearing a sound while building. `src/feed/sky.ts` is the viewer's sky reader. |
| `src/studio/registry.ts`, `panels.ts`, `icons.ts`, `librarySheet.ts`, `studio.ts` | Panel and tool registries and the built-ins, the library sheet, the page. |

The studio is one lazy chunk (`studio-*.js` and `.css`) with its own budget, `studioChunkGzipBytes` in `perf-budgets.json` (all `studio-*` files together; they are outside the generic lazy caps). The first-load entry only holds the route and the page mount.

## One renderer
There is one WebGL context (`SharedViewer`). The studio borrows it: `viewer.lend(host)` moves the canvas into the studio, gives the studio its own `Scene` and `Camera` (sharing the viewer's environment map) and draws **on demand** only (`lease.invalidate()`), so an idle studio costs no frames. `lease.release()` puts the canvas back where the feed had it; the feed's scene is untouched, and its pause state is still set by the shell. three.js is imported only through `src/feed/viewer.ts` (a named re-export list), so there is a single copy in the `viewer-*` chunk. Entering and leaving is driven by the shell's `trigram:page` event; leaving flushes a pending save, frees the studio's GPU memory (`dispose` on cached models; three re-uploads if you return) and releases the lease. Pixel ratio is capped at 2, there are no shadows, and the frame times go into the same `viewer.frames` the `?debug=1` HUD reads (idle gaps over 250 ms are not counted).

## Controls
**Camera mode** (default)
- One finger: orbit. Two fingers: pinch to zoom, twist to turn the view, drag to pan.
- Mouse: drag orbits, right-drag or Shift-drag pans, wheel zooms.

**Object mode** (dock: Camera/Object)
- Finger on an object: select it and drag it along the ground (snapped; dropping onto another object stacks it on top). Finger on empty ground: orbit, so you are never stuck.
- Two fingers with something selected: twist turns it about Y, pinch scales it. A whole gesture is one undo step.

In both modes a tap selects the object under it and a tap on empty ground deselects. The selection panel above the dock has turn (15 degrees) and bigger/smaller buttons, so nothing depends on two-finger gestures.

Desktop keys (`?` lists them in the app): Ctrl/Cmd+Z undo, Ctrl+Shift+Z or Ctrl+Y redo, Delete, D duplicate, arrows nudge (one grid step), `[` `]` turn, Esc deselect.

Dock: Add (opens the library sheet), Camera/Object, Undo, Redo, Snap, Duplicate, Delete. Every target is at least 44 px.

## Without the canvas (TRI-66)
Everything the gestures do can be done from the DOM, for keyboard and screen-reader users and for AI accounts (`docs/agents.md`, "Driving the studio").
- **Objects** panel (a `role=listbox`, document order, folded on a phone, a side panel from 900 px wide): rows named by asset title and its place among instances of that asset ("Mug 2"), or the node name once renamed. Up/Down/Home/End move focus, Enter or Space selects, Enter on the selected row or F2 renames (node names: a-z, 0-9, hyphen, 32 characters, as the compiler needs), Delete deletes (undo brings it back). Selecting here or on the canvas is the same `editor.select`.
- **Edit numbers** panel for the selected object: Position X, Y (height), Z in metres, Rotation Y in degrees (0..360, negatives accepted, wraps), Scale (0.1..10), each a `type=number` with a label and a limits hint (`aria-describedby`). **Typed numbers are exact: they are not snapped** (`raw`), only clamped. While typing, valid values apply and merge into one undo step per field (`coalesce: form-<field>`, 800 ms); Enter or leaving the field validates: garbage or out-of-range gives an inline `role=alert` message and the field is set to the clamped value. Move buttons step one grid unit (0.1 m with Snap off); turn buttons are in the selection panel above.
- **Announcements**: one `aria-live=polite` region says Added, Duplicated, Deleted, Moved to x, z, Rotated, Scaled, Renamed, Undone, Redone.
- A keyboard-added object (Enter on a library tile) lands at the centre of the stage, is selected, and focus moves to its row.
- `?` or the top-bar `?` button opens the Keyboard sheet (list: `SHORTCUTS` in `fields.ts`). The canvas is focusable (`aria-label` explains that nothing needs it).
- Not done: an AI badge on rows (the editor does not hold the asset author), and the 40-character free-text name of the card (the scene model's `name` is a node name).

## Snapping, placement, limits
- Snap (on by default): position 0.25 m, rotation 15 degrees, scale 0.25. Off: free values (rounded to 4 decimals). Typed values (TRI-66) pass `raw: true`.
- Everything stays inside `bounds` (default 40 x 40 x 20 m; templates set their own). Scale 0.1..10.
- A new object is dropped at the ground point under the middle of the visible stage, on the ground (y = 0) or on top of the highest object whose footprint box overlaps it (footprints are measured by the server; the box is turned by `rotY` and scaled). Dragging re-stacks the same way. Only objects with known footprints take part.
- Caps: 200 objects and 50 distinct assets (`SCENE` in `worker/limits.ts`). The editor refuses with a message in words; nothing is dropped silently. The count shows as `n / 200` (`data-instances` on the page for tests).

## Undo model
Every change is a command (add, remove, set) holding only the fields that changed; undo and redo replay it. A new command clears the redo stack. `beginGesture()`/`endGesture()` make everything between them one step (drags, twist/pinch); `coalesce` keys merge typed edits inside 800 ms (for the numeric form). Selection, snap and title are not undoable. Loading a template, a draft or an import clears the history. At most 200 steps.

## Templates
`src/studio/templates.ts`. A template is `{ id, title, description, assets: {id, version}[], scene }`: a scene document plus what a picker needs. To author one: write the scene (instances reference library asset ids and exact versions; positions are metres, y = 0 on the ground; set `bounds` and `sky`), list its assets in `assets` (the `needs()` helper derives them), add it to `TEMPLATES`. `applyTemplate(template, available)` keeps only pieces whose asset the library really has and returns the rest in `missing`, so a dev or empty library gives an empty ground-plane scene with the template's bounds and sky, never an invalid document. The two starters (Island, Room) reference placeholder ids `a-seed-*`: replace them with the real library ids when the seed assets are imported. A test checks every template against the shared validator. TRI-44 (template-and-place) can reuse this format as is.

## Library, loading
The Add sheet (`.sheet.library`) searches the library (words, `#tag`, tag chips from the results, More), shows posters only, and fetches no file until a tile is tapped. Placing an asset makes one `GET /library/:id/versions/:v` call (footprint, credit and file link) and one glb download per **distinct** asset; repeated instances clone the cached scene. At most 3 requests run at once. A 429 shows "the library is busy" with Retry (objects stay as boxes); a 404 marks the asset removed (a box you can delete); 401 says to sign in. When the last instance of an asset goes, its GPU memory is freed; the parsed model stays in memory for undo.

## Persistence
- Signed in: the first change creates a world post (`POST /posts {kind: "world", title, license: "CC-BY-4.0"}`, title "Untitled world" until renamed) and the address becomes `/studio/<id>`. Saves are `PUT /posts/:id/scene` (a new immutable version each), 3 s after the last change, at most one per 3 s (the write limit is 60 a minute), identical documents skipped, retried with backoff (5 s up to 60 s) when offline. Status: Saving / Saved / Offline: will retry. On `pagehide` or leaving the page a pending document goes out with `keepalive` (documents over 60 KB rely on the local copy).
- On device: every change also writes `localStorage` `trigram.studio.draft.<postId|local>` (0.4 s debounce). Reopening a draft prefers the local copy when it is newer than the server's (crash recovery). `trigram.studio.last` remembers the latest post for "Continue last draft".
- Signed out: the studio says so, builds locally and never calls a write endpoint ("On this device only"). Publish explains that it needs an account.
- Publish: saves, `POST /posts/:id/publish-scene`, then polls `GET /posts/:id` (`compile`) every 3 s. A failed compile shows the typed error and its suggestion in plain words (`docs/scenes.md`). The Worker answers 501: "Publishing worlds needs the home server".

## How TRI-66 and TRI-67 plug in
- **Panels**: `panels.register({ id, order, visible(ctx), render(el, ctx) })` in `src/studio/registry.ts`; rendered into the strip above the dock on every editor change. The scene outline (TRI-66) is a panel or a sheet opened by a tool. `ctx` gives `editor`, `note(message, tone)` and `refresh()`.
- **Tools**: `tools.register({ id, label, icon, order, run, pressed?, disabled? })` adds a dock button.
- **Numeric transform form**: drive the editor, not the scene. `editor.setTransform(id, { pos, rotY, scale }, { raw: true, coalesce: "form" })` sets absolute values (clamped, merged into one undo step while typing), `editor.nudge(id, ...)` is relative, `editor.rename(id, name)` validates the node name, `editor.select(id)` is the shared selection (`editor.on(fn)` notifies). The outline (`outline.ts`) lists `editor.scene.instances` and calls `select`; panels must update in place (not rebuild) so focus and typing survive an editor change.
- **Properties** (sound, behaviour, tap, colours, sky, music): the document type already carries them on `SceneInstance` and `Scene`; add commands next to `set` in `editor.ts` (the `Patch` type) so they are undoable, and `toWire` in `model.ts` already writes `sound` in the form the validator reads.

## Properties, world and preview (TRI-67)
All of it is reachable without the canvas (labels in `docs/agents.md`, "Driving the studio").

**Properties panel** (selected object, folded on a phone). Built from the ADR-0010 vocabularies, no free text; each field writes one override string on the instance through `editor.setProp(id, key, value)` and the validator's own parsers (`parseBehaviors`, `parseTap`, `parseAmbient`, `parseNear`) accept or refuse it, so the editor never stores what the API would refuse. The serialisers are pure (`props.ts`) and tested to round-trip through those parsers.
- **Movement**: up to three rows, each a kind (spin, bob, sway), an axis and a clamped number (degrees per second, metres or degrees) and, for bob and sway, a period of 0.5 to 60 s. Writes `behavior` (`"spin y 30; bob z 0.3 6"`).
- **Tap action**: sound, effect (pulse, hop, spin) and held loop, each from its list. Writes `sound.tap` (`"sound bell; hop; hold purr"`). Preview plays the tap sound.
- **Ambient sound**: a looping sample, volume 0..1 and radius 0.5..200 m (`sound.ambient`, `"wind 0.6 12"`). Preview loops it for 2.5 s.
- **Nearby sound**: a one-shot and radius 0.5..100 m (`sound.near`, `"bell 4"`).
- **Colours**: one block per named material of the loaded model (the names the compiler accepts as slots, at most 8 slots): eight preset swatches, a hex field (`#abc` and `abc` are accepted, anything else gives a message), a colour picker and "Use asset colour". Writes `colours`.
- **Asset default**: above each field, what the asset's own nodes declare, in words, read from the loaded glb's extras with the same parsers (a windmill: "blades: turns around z at 22 degrees per second"). "Use asset default" removes the override (the key goes, it is not written as `""`). An override is **added** to what the asset's own nodes declare, as the compiler does (an instance override sits on the instance root; `""` does not strip the asset's extras, `docs/scenes.md`), so the asset's blades and creak play without any override and a creator adds to them.
- Each change is an undo step; typing in a field merges into one step per field (800 ms). A reset is always its own step. Previews need a tap: the first one turns sound on (it is off by default in the app) and leaving the studio puts the setting back.

**World panel** (no selection needed, folded). **Music**: mood (none, lofi, piano, marimba), volume, seed (0..65535 shown, Re-roll button), Preview and Stop; the same mood and seed always make the same tune. **Sky and light**: presets Day, Dusk, Night, Overcast, Candy (data in `world.ts`, each a valid `sky`), None, and custom top and bottom colours and fog 0..1. The studio draws the sky as a gradient background and fog in the bottom colour immediately.
- **Light is the sky.** The viewer lights a world with its environment map and the scene format has only `sky`, so the presets stand for lighting too and there is no separate light control. A light field (intensity, tint) would need an ADR-0012 addendum.
- **The feed shows the same sky.** `src/feed/sky.ts` (`readSky`, `findSky`, `applySky`) reads `extras.sky` from the compiled world node: both colours must be `#rrggbb`, fog is clamped to 0..1, anything else is ignored. Studio and viewer draw through the same `applySky`; a world with no sky keeps the default background (seed worlds have none). Fog distance: `far = extent * (3 - 2.5 * fog)`, `near = 0.15 * far`.

**Preview** (dock: Preview, then Back to editing; Escape also leaves). The studio runs the world as the feed runs a world post: the feed's own `Animator` (behaviours, tap effects) and `Soundscape` (ambient, nearby, music) attach to the studio's content, and the instance overrides ride on each instance group as glTF extras would on the compiled node, so nothing is forked. An asset's own declared motion (windmill blades) animates without any override. While previewing: selection and grid are hidden, every editing control, the title, Publish and the menu are disabled, the camera orbits (camera mode only; free-fly is not in the studio), a tap on an object runs its tap action and a press-and-hold plays its held loop. Sound is heard from the orbit target, the point you are looking at. The viewer draws every frame only while previewing (`lease.live`), on demand otherwise. Leaving stops all audio, restores the sound setting, rebuilds the models from their templates (so animated parts return to rest) and frees nothing else, since previewing allocates no GPU memory of its own.

## Remix (TRI-63, TRI-44)
A remix is an ordinary draft world: Feed, More, Remix (`src/feed/remix.ts`) POSTs `/posts/:id/remix` and goes to `/studio/<new id>`, which loads the copied scene like any draft. The studio shows a banner, "Remix of <title> by <author>" with links (`src/studio/remixBanner.ts`), from `remix.forked_from` of `GET /posts/:id`. Saves and publish are unchanged; the server keeps the lineage on every version.

## Asset editor (TRI-103)
`/studio/asset` (new) and `/studio/asset/<post id>` (open an asset, yours to edit or someone else's to copy) build an asset from primitives: a few boxes, cylinders, spheres, cones and prisms with colours. It is its own page (`data-page="studio-asset"`) and lazy chunk (`src/studio/studio-asset.ts`), on the same lent renderer and the same stage / strip / dock layout as the world studio. Create has "Build a new asset". The server side is [assets.md](assets.md).

- **Model** (`src/studio/asset/model.ts`, pure, tested without a browser): `AssetModel` holds an `AssetDoc` (`worker/validate/assetDoc.ts`), the selection and the history. Edits are `addPart`, `removePart`, `duplicatePart`, `mirrorX`, `setNumber` (size, segments, position, rotation), `setPrim`, `setColour`, `setGroup`, `renameAsset`. Every value is clamped to the validator's limits (`ASSET_DOC`), so no edit makes a document invalid by itself; only an empty name, no parts, or a budget over the limit reach `validateAssetDoc`. New parts rest on the ground at the origin. Mirror X copies the part across the YZ plane (x, and the rotations about Y and Z, flip). Groups can be assigned in the model (`setGroup`) but have no UI yet: pivots and behaviours are card 75c.
- **History** (`asset/history.ts`): whole-document snapshots, 200 steps, one step per edit, typing in one field within 800 ms is one step. This is deliberately not the world Editor's command history (`editor.ts`): that one carries instance patches and drag gestures, and reshaping it into a generic `createHistory` was not a small change. The two are separate to keep the studio stable; folding them together is a later cleanup.
- **Meter**: triangles used / `DELIVERED.asset.maxTriangles` and parts n / 64 over the stage, from `countTriangles` (the validator's own count), with `data-state` ok, warn (from 80%) or over. The densest document the editor can build (64 spheres of 32 segments) is 61,440 triangles, inside the 100,000 budget, so in practice the parts limit bites first.
- **Drawing** (`asset/scene.ts`): each part is a mesh from the same `primitiveGeometry` the compiler uses, flat shaded, one shared vertex-colour material, a grid of 1 m squares. One finger orbits, two pinch to zoom, the wheel zooms, a short still tap selects. Dragging parts on the ground is not built; the number fields do it.
- **Controls**: a Parts list (listbox, `aria-selected`, arrows, Home, End, Enter or Space select, Delete deletes), an Add part sheet (five primitives with inline SVG icons), number fields for size (one to three per shape, named in the label), segments (round solids), position and rotation, eight colour swatches and a hex field (`#rrggbb`, validated), and dock buttons Add part, Duplicate, Mirror X, Delete, Undo, Redo. Fields apply while typing when the value is valid and commit on Enter or blur with a message when clamped.
- **Save** (`asset/save.ts`, fetch injected): the button is disabled while `validateAssetDoc` reports problems, which are listed under "Save to library". A new asset first `POST /posts` (`kind: asset`, the chosen licence, default CC-BY-4.0 shown with "draft terms" as the library UI does), then `PUT /assets/a-<id>/doc`, then polls `GET` every 2 s for at most 2 minutes (Stop waiting cancels; the compile carries on). Outcomes: ok (links Place in a world, which opens the studio, and View in library), failed (the server's typed message), timeout, cancelled. Errors in words: 422 issues are listed with the part id, 501 says the deployment needs the optimizer (the Worker has none), 429 says too many saves, 401 says sign in. A post created before a failed PUT is kept, so a retry does not make a second draft. Saving is explicit, never automatic: each save is a compile and `RATE.assetDocsPerHour` is 20.
- **Someone else's asset**: opening `/studio/asset/<their id>` needs a remixable licence (GET doc is 403 otherwise); the page shows "You are making your own copy (credit kept)". The first Save creates a new asset (the PUT answer has `derived: true`), the URL moves to the new post and later saves are versions of it.
- **Draft recovery**: the document is written to localStorage (`trigram.studio.draft.asset:<post id>` or `asset:new`) 400 ms after a change and on leaving. Reopening offers it back ("Recovered the draft saved on this device", with Start over); a draft that was saved successfully is marked synced and not offered over a newer server copy.

## Not in v1
Non-uniform scale, multi-select, shadows, free-fly in preview, particle emitters (`emit`, `burst`) in the studio, and a separate light setting. The studio does not validate budgets (triangles, draw calls, kept nodes): the API does on save and compile, and the error is shown as written.
