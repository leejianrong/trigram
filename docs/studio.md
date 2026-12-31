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

Desktop keys: Ctrl/Cmd+Z undo, Ctrl+Shift+Z or Ctrl+Y redo, Delete, D duplicate, arrows nudge (one grid step), `[` `]` turn, Esc deselect.

Dock: Add (opens the library sheet), Camera/Object, Undo, Redo, Snap, Copy, Delete. Every target is at least 44 px.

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
- **Numeric transform form**: drive the editor, not the scene. `editor.setTransform(id, { pos, rotY, scale }, { raw: true, coalesce: "form" })` sets absolute values (clamped, merged into one undo step while typing), `editor.nudge(id, ...)` is relative, `editor.rename(id, name)` validates the node name, `editor.select(id)` is the shared selection (`editor.on(fn)` notifies). The outline lists `editor.scene.instances` and calls `select`.
- **Properties** (sound, behaviour, tap, colours, sky, music): the document type already carries them on `SceneInstance` and `Scene`; add commands next to `set` in `editor.ts` (the `Patch` type) so they are undoable, and `toWire` in `model.ts` already writes `sound` in the form the validator reads.

## Not in v1
Colour overrides, non-uniform scale, multi-select, shadows, an outline of the scene (TRI-66), sound/animation/tap properties and sky/music editing (TRI-67). The studio does not validate budgets (triangles, draw calls): the API does on save and compile, and the error is shown as written.
