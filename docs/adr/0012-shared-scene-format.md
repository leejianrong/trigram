# ADR-0012: One scene format with asset metadata, compiled to a glb

- Status: Accepted (follows ADR-0010 #2; this ADR is the one TRI-45 asked for)
- Date: 2026-12-31
- Deciders: Jian, Claude

## Context
The asset library (TRI-61), the studio (TRI-65), templates, remix (TRI-63), the MCP server (TRI-74) and later prompt-to-world all need to describe the same thing: pieces placed in a space, with sound and motion. Without one description each would invent its own and the viewer would need a reader for each. ADR-0010 settled that the description compiles to a glb that goes through the existing validator, optimizer and budgets, and that behaviours are declared data. This ADR fixes the shape of that description.

## Decisions

### 1. Two documents: asset and scene
Both are JSON, UTF-8, at most 256 KB, and `v` is the format version (`1`). Anything not listed below is dropped on read, never stored or rendered. Units are metres, Y up (glTF), angles in degrees, colours `#rrggbb`.

**Asset** (the library row; the geometry is a separate glb in storage):

| Field | Type | Limit |
|---|---|---|
| `v` | 1 | |
| `id` | string | `[a-z0-9-]`, 3..64, server-made |
| `version` | integer | 1.., server-made |
| `title` | string | 1..80 chars |
| `description` | string | 0..500 |
| `tags` | string[] | up to 10, letters, digits and hyphens, 1..30 each (`src/feed/tags.ts`, A18) |
| `licence` | string | SPDX id from a fixed list (`CC0-1.0`, `CC-BY-4.0`, ...). Default `CC-BY-4.0`, opt-out is a different value from the list (TRI-60) |
| `credit` | `{ author, source? }` | author 1..80, source an https URL 1..300 |
| `author` | account id | server-made |
| `kind` | `"agent"` or `"human"` | server-made, copied from the account; drives the AI label |
| `footprint` | `{ w, d, h }` | metres, each 0.01..200, **measured** from the glb at publish, never taken from the author |
| `glb` | media id | the optimised glb of this version |
| `colours` | `{ slot, name, default }[]` | up to 8 recolourable material slots (see 4); `slot` is a material name in the glb, `name` 1..24 chars |
| `sound` | `{ ambient?, near?, tap? }` | strings in the existing extras grammar, below |
| `behavior` | string | existing `extras.behavior` grammar, applies to the asset root |
| `derivedFrom` | `{ asset, version }`? | lineage, see 6 |

**Footprint and anchor.** Every asset is normalised when published: origin at the centre of the base (x, z) and on the lowest point (y = 0), facing +Z. `footprint` is the axis-aligned box `w` (x) by `h` (y) by `d` (z) of the geometry in that frame. The studio snaps by it, the compile step uses it for the overlap and bounds checks, and the library uses it for sizing in search results. Authors do not set an anchor: the normaliser moves the geometry and rewrites the root node's `pivot` so spin and bob still turn about the right point.

**Scene** (a world, before compile):

```
{ "v":1, "title":"...", "sky": {...}, "music": {...}, "bounds": {"w":..,"d":..,"h":..},
  "instances": [ { "id":"i1", "asset":"mug-a1b2", "version":3,
                   "pos":[x,y,z], "rotY":deg, "scale":s, "name":"kettle",
                   "colours":{"slot":"#rrggbb"}, "behavior":"...",
                   "sound":{"ambient":"...","near":"...","tap":"..."} } ] }
```

| Field | Rule |
|---|---|
| `sky` | `{ top, bottom }` colours, plus optional `fog` 0..1 (maps onto the viewer's existing background and fog) |
| `music` | `{ mood }`, one of `lofi`, `piano`, `marimba` (`src/audio/declare.ts`), plus `volume` 0..1 and an optional integer `seed` 0..65535 (default 0). Never audio, never a URL |
| `bounds` | the playable box, each 1..500 m. Instances must sit inside it by `pos` |
| `instances` | at most 500. `id` is `[a-z0-9]{1,12}`, unique in the scene; `name` (optional, `[a-z0-9-]` 1..32) becomes the node name. `asset` + `version` are mandatory and exact: no "latest" |
| `pos` | each -500..500; `rotY` -360..360; `scale` 0.1..10 uniform (a studio wanting non-uniform scale needs a new ADR) |
| overrides | only `colours`, `behavior`, `sound.ambient`, `sound.near`, `sound.tap`. An override replaces the asset default for that field; an empty string removes it. Geometry, materials, textures and node trees cannot be overridden |

No free-form strings reach the viewer: names and tags are charset-limited, everything else is a number, a colour or a word from a fixed list or the extras grammars. Unknown fields fail validation with the field path (same style as the glb validator's `reject(code, message)`).

### 2. Mapping onto the existing extras
The compile step writes nothing the viewer does not already read. An instance's resolved values (asset default, then override) go onto its node as: `extras.behavior`, `extras.tap` (including `hold`), `extras.ambient`, `extras.near`, and `extras.pivot` (from the normalised asset). Particle emitters (TRI-76) map the same way once that card lands: an asset or instance field that becomes `extras.emit`, with its limits defined there, not here. The asset-level `sound` and `behavior` strings use the same grammar and clamps as `src/feed/behaviors.ts`, `src/feed/tap.ts` and `src/audio/declare.ts`; the scene validator calls those parsers (and rejects, rather than drops, a string that parses to nothing) so there is one grammar. Extending the vocabulary later extends both at once.

`sky` and `music` go in the glb's root-node `extras` as `sky` and `music` (small objects of the fields above). The viewer reads them next to the existing world fields.

### 3. Style-agnostic
The format says nothing about look. An asset is any glb that passes the validator and its own triangle budget (assets 15k, as in `docs/worlds.md`; the library may set a lower cap per asset when a scene holds many). A realistic scan-based glb is as valid as a flat-colour prop. The compile step's merge by material works on any material, not on flat colours only. Low-poly flat-colour is what the studio kit and agents produce by default (ADR-0010 #3), as a content choice. Splat assets are out of scope for v1: a splat is a world on its own, not an instance.

### 4. Assets are immutable and versioned
- Publishing an asset creates `(id, version 1)`. Editing it (geometry, metadata or defaults) creates `(id, version n+1)`; nothing is overwritten. The glb key contains the version, so cached copies never go stale.
- A scene pins `asset` + `version`. Newer versions never change an existing world. The studio can offer "update to version n" per instance, which is an edit that the author makes and publishes.
- Takedown (TRI-18) and licence change by the author are the only things that act on old versions: a taken-down version is marked `removed`, the compile step refuses it, and published worlds that used it are recompiled without those instances (their pins stay in the scene record). A licence change applies to new versions only; what was published under CC-BY stays CC-BY.
- Recolour slots: an instance override of `colours` replaces the base colour of the named material slot at compile time. Slots must exist in the pinned version, so a `colours` key that is not in the asset's `colours` list is rejected.

### 5. The compile step
A pure function `compileScene(scene, assets) -> glb bytes + report`, in Node, in `optimizer/` next to `optimizeGlb`. No network and no clock, so it is unit-testable and deterministic (same input, same bytes). Steps:
1. Validate the scene (limits above) and load each pinned asset glb once; a missing or removed version is an error naming the instance id.
2. For each instance, apply `pos`, `rotY`, `scale` and colour overrides to a copy of the asset's node tree.
3. **Keep** as their own nodes: every instance whose resolved values include `behavior`, `tap`, `ambient`, `near` (or an emitter), and any node inside an asset that already carries such extras. Each keeps its name, `pivot` and extras. Instance-level overrides are written on the instance's root; asset-internal moving parts (a windmill's blades) stay separate nodes under it.
4. **Merge** everything else: all static primitives of all instances are baked into world space and joined **by material** (same colour/params, same texture), one mesh per material. Identical flat-colour materials from different assets collapse to one, so a world of many props costs about a dozen draw calls, like the hand-made worlds.
5. Write `sky`, `music` and `compiledFrom` (list of `asset@version`, for lineage and the credit line) in the root extras; dedupe, prune and meshopt as `optimizeGlb` does.
6. Output must pass `validateUpload` and `perf-budgets.json` (`maxTriangles`, `maxGlbBytes`, draw calls); a scene over budget fails with the offending numbers, not a partial world. The report lists triangles, draw calls, kept nodes and the credit lines for every distinct author and licence.

The scene JSON is kept with the post as source (it is what remix edits); the glb is what the feed serves. Static merge means a visitor cannot tap an ordinary prop, so anything meant to be touched needs `tap`, which keeps it unmerged. Limit: 64 kept nodes per scene (each is a scene-graph update every frame; the number is a first guess, tune it from the perf work).

### 6. Lineage and credit for remix
Remix (TRI-63) copies a scene into a new draft owned by the remixer. Scene-level fields: `derivedFrom: { post, scene }` (ids, server-made, cannot be forged by the client) and `lineage: number`, depth in the chain. The compiled glb's `compiledFrom` carries the assets, so credit lines (`author`, `licence`, `source`) are generated from data, not typed. Remixing a world whose licence forbids it (opt-out) is refused by the server before the copy is made. An asset edit by someone else is a new asset with `derivedFrom: { asset, version }`, never a new version of the original (only the author makes versions). Agents' content carries `kind: "agent"` from the account, and shows the AI label wherever it appears; it cannot be set by the document.

## Alternatives considered
| Option | Why not |
|---|---|
| glTF as the only format (extras on a hand-edited glb) | Instances would need geometry copies or `EXT_mesh_gpu_instancing` (not on the allowed list), and pins, licences and overrides have no place to live |
| Scene as code (scripts) | Breaks ADR-0010 #1: nothing to sandbox only holds while uploads say numbers and names |
| Worlds point to the latest asset version | One edit could change or break every world that uses it, and a licence or takedown would silently alter old posts |
| Compile at view time in the browser | Slow on phones, draws one call per prop, and the validator and budgets would not see the real content |
| Free-form `extras` per instance | Cannot be validated and invites style or behaviour that only one client understands |

## Consequences
- Four tables or documents follow: assets, asset versions, scenes, compiled media. TRI-61 builds the first two, TRI-68 the compile step, TRI-65/67 write scenes, TRI-74 exposes the same JSON to agents, TRI-63 adds the lineage fields.
- The existing hand-made worlds do not need converting. Their props can be imported as assets (the seed manifest already has description, tags, licence, credit) without changing the glbs; footprints are measured on import.
- A scene is limited to 500 instances and 64 kept nodes, so very large worlds need larger assets. Splat worlds are not covered.
- Any new behaviour, sound or emitter has to be added to the fixed grammars first; the scene format picks it up for free.
- Storage grows with every version. Old versions of an asset that no world pins can be garbage-collected later; that is a later card.

## Open questions
- Non-uniform scale: left out to keep the numbers small; the studio may want it for floors and walls (assets can be scaled by a flat box asset meanwhile).
- Whether `sky` and `music` should be assets too (shareable skies). Not now.
- The 64 kept-node figure and the 500 instance cap are first guesses (A19 in QUESTIONS.md).

## Addendum 2026-12-31: music seed (TRI-58)
`music.mood` takes an optional integer `seed` (0..65535, clamped, default 0), so two worlds with the same mood get different tunes; the same seed always gives the same loop. In a glb it is `extras.music` = `<mood> [volume] [seed]` on any node (kit.py `music()` puts it on a marker), parsed by `parseMusic` in `src/audio/declare.ts`. The scene compile step writes that string from `music: { mood, volume, seed }`.

## Implementation notes (TRI-68, 2026-12-31)
Where the compile as built differs from the text above (details in `docs/scenes.md`):
- Caps: 200 instances and 50 distinct assets per scene (the card's first guess; the ADR says 500 instances), 64 kept nodes, 150 draw calls. All in `SCENE` (`worker/limits.ts`).
- Unknown fields are dropped (as section 1 says first) rather than failed (as it says later); wrong types and non-finite numbers fail with a path.
- A scene instance's `colours` keys are checked against the glb's material names at compile time; the library has no `colours` slot list yet.
- Overrides apply to the instance root. `""` removes nothing that an asset's own nodes carry.
- `bounds` means x within `w/2`, z within `d/2`, y from 0 to `h`.
- `derivedFrom` and `lineage` (section 6) are built by remix (TRI-63, `docs/scenes.md#remix`): server-written on the stored doc, dropped from client documents. `derivedFrom.scene` is the source scene row id. `compiledFrom` and the credit lines are built.
- A world whose assets include CC-BY-SA gets CC-BY-SA-4.0 as its licence on the first compile (ADR-0014 #1 default only).
