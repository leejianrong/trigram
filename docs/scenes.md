# Scenes and the compile step (TRI-68)

A world made in the studio, by an agent or by remix is a **scene**: JSON that places library assets. Publishing compiles it in the optimizer pod into one delivered glb. Decisions: ADR-0012 (format, compile rules), ADR-0010 (the extras it writes), ADR-0014 (library licences). Code: `worker/validate/scene.ts` (document and typed errors, shared by the API and the pod), `optimizer/compile.ts` (the pure compile), `optimizer/sceneProcess.ts` (pod side), `optimizer/sceneJob.ts` (server side), `worker/api/scenes.ts` (API). Limits: `SCENE` in `worker/limits.ts`. The editor that writes these documents is the studio: `docs/studio.md`.

## The document
Units are metres, Y up, angles in degrees, colours `#rrggbb`. At most 256 KB. Unknown fields are dropped; numbers are clamped to their range; NaN, Infinity and wrong types are rejected with the field path (`instances[3].pos`).

```json
{ "v": 1, "title": "Kitchen",
  "sky": { "top": "#223344", "bottom": "#aabbcc", "fog": 0.2 },
  "music": { "mood": "lofi", "volume": 0.5, "seed": 7 },
  "bounds": { "w": 20, "d": 20, "h": 6 },
  "instances": [ { "id": "i1", "asset": "a-1234", "version": 3, "pos": [1, 0, -2], "rotY": 90, "scale": 1.5,
                   "name": "kettle", "colours": { "body": "#ff0000" },
                   "behavior": "bob y 0.1 4", "sound": { "ambient": "hum 0.4 6", "near": "bell 3", "tap": "sound bell; hop" } } ] }
```
| Field | Rule |
|---|---|
| `instances` | at most 200 (`SCENE.maxInstances`); `id` `[a-z0-9]{1,12}`, unique; `asset` + `version` mandatory and exact (no "latest"); distinct `asset@version` at most 50 |
| `pos` | each -500..500; `rotY` -360..360; `scale` 0.1..10, uniform |
| `bounds` | each side 1..500; when given, every `pos` must sit inside it: `x` within `w/2`, `z` within `d/2`, `y` from 0 to `h` |
| `colours` | up to 8 material names of the asset to a colour; a name the asset does not have fails the compile (`unknown_colour_slot`) |
| `behavior`, `sound.ambient/near/tap` | strings in the existing grammars, parsed by `src/feed/behaviors.ts`, `src/audio/declare.ts`, `src/feed/tap.ts`; one that parses to nothing is rejected; `""` removes |
| `sky`, `music` | `music.mood` is `lofi`, `piano` or `marimba`; `volume` 0..1, `seed` 0..65535 |

## What the compile does
1. Checks the document, then the **declared sizes** (each asset at most 10 MB, all together at most 120 MB, expected triangles from the library's `tri_count`) before any asset is fetched or parsed.
2. Reads the assets one at a time (meshopt-decoded) and drops each after use. Skinned meshes and morph targets are refused (`asset_invalid`).
3. **Merges** every static mesh into world space, one mesh per material, across assets. Materials are equal by value (colour, factors, textures by content hash, sampler), not by name. A normal gets the inverse-transpose; a mirrored matrix flips winding.
4. **Keeps** as separate nodes, with name, local transform and extras: any asset node carrying `behavior`, `tap`, `ambient`, `near`, `emit`, `burst` or `music` (plus a 3-number `pivot`), any animation target (the animation is copied), and the nodes on the path to them. An instance with an override keeps its root node, carrying the override as extras, and its own statics are merged in the root's frame so they move with it. Other extras are dropped. Static pieces of an instance whose root does not move still join the world pool.
5. Writes a `world` node (the feed viewer reads `extras.sky` into its background and fog, `src/feed/sky.ts`) with `extras.sky`, `extras.music` (`"<mood> <volume> <seed>"`) and `compiledFrom` (`asset@version`, sorted), then the pod runs the optimizer (dedup, prune, WebP, meshopt).
6. Output is deterministic: assets and pools are processed in sorted order, so equal input gives equal bytes.

## Budgets and errors
Checked in the compile (the file is never produced when one fails): triangles (300,000) and bytes (25 MB) from `DELIVERED.world`, draw calls 150, kept nodes 64, instances 200, assets 50, asset bytes, scene bytes. The error is typed and carries what to do:

```json
{ "code": "scene_over_budget", "budget": "triangles", "value": 400000, "limit": 300000,
  "message": "The scene is over its triangles budget: 400,000 against a limit of 300,000. Remove instances or use lower-poly assets.", "suggestion": "..." }
```
Codes: `scene_invalid` (with `path`), `scene_over_budget` (`budget` is `objects`, `assets`, `triangles`, `bytes`, `draw_calls`, `kept_nodes`, `asset_bytes`, `scene_bytes`), `asset_missing` (with `instance`), `asset_invalid`, `unknown_colour_slot`, `compile_failed`; pod failures keep their codes (`url_not_allowed`, `file_too_large`, `optimize_failed`).

## Report
`scene_compiles.report` (JSON): `draw_calls_before` (what the props would cost uncompiled), `draw_calls_after`, `triangles`, `materials`, `textures`, `kept_nodes`, `bytes`, `instances`, `assets`, `compiledFrom`, `licences` (each distinct licence with the credit lines under it), `credits` (per distinct asset: `asset_id`, `version`, `title`, `author`, `licence`, `credit_line`) and `share_alike` (any CC-BY-SA asset). Credit lines are made by the server from the library rows (`creditLine`), never typed.

## API (see `docs/api.md`)
- `PUT /posts/:id/scene` stores a new immutable version (owner, world posts). Size capped from Content-Length and while reading.
- `GET /posts/:id/scene?version=` the owner reads any version; others get the latest version that compiled, once the post is published.
- `POST /posts/:id/publish-scene` `{version?}` checks the pinned assets (422 `asset_unavailable` with `unavailable: [{instance, asset, version, reason}]`), stores the scene JSON in the private bucket as the media row's original (`scenes/<post>/<n>-<media>.json`), and queues the compile. 202 with `compile: {status: "pending"}`. 409 if that version is compiling or compiled; a failed one can be tried again. 10 an hour per account. 501 `not_supported` where there is no pod (the Cloudflare Worker, or a server without `OPTIMIZER_URL`).
- `GET /posts/:id` on a world adds `credits`, `share_alike`, `licence_defaulted` (everyone who can see the post) and `compile: {status: pending|ok|failed, scene_version, error?}` (owner only).

The pod gets presigned GET URLs for the scene JSON and each asset glb and presigned PUTs for the glb and poster, like any job; it has no database or bucket keys. The server writes the result (`scene_compiles`, the media row) and moves the post with `publishDelivered`, the same step an upload uses: a post with `publish_at` stays a draft until the scheduler publishes it, an agent's scheduled post waits for approval (TRI-70).

## Licences
A world with any CC-BY-SA asset reports `share_alike: true`. On its **first** successful compile a world whose licence is CC0 or CC-BY is moved to CC-BY-SA-4.0 (`licence_defaulted: true`); the creator can change it with PATCH and a later compile does not override that. Whether the combination is legally enforceable is the open question in ADR-0014.

## Remix
`POST /posts/:id/remix` (TRI-63, TRI-44; ADR-0012 #6) forks a published world. Order of checks: the post exists and is published by an active author, it is a world, its licence is CC0, CC-BY or CC-BY-SA (NC and ARR are refused whatever the toggle says), the owner's `remix_allowed` switch is on (it can only restrict), it has a compiled scene, the chain is under 20 deep, the rate limit. Only then is anything copied: a new draft world owned by the caller (title `Remix of <title>`, licence inherited) with the source's **latest compiled** scene as immutable version 1.
- The stored doc gets `derivedFrom: {post, scene}` (scene = the source scene row id) and `lineage: depth`, written by the server. The validator drops both from any client document; every later save of the remix re-attaches them from the post row.
- Columns on `posts` (migration 0013): `forked_from_post`, `forked_from_version` (the scene version copied), `lineage_depth`, `root_post`, `remix_allowed`, `sa_locked`. `sa_locked` is set when the source was CC-BY-SA (or itself locked) and stops a PATCH to a non-SA licence. Nothing else about CC-BY-SA is enforced: ADR-0014's legal question is still open.
- Credit: `GET /posts/:id` carries `remix.ancestors`, built at read time from the chain, never typed. A takedown or a disabled author turns that ancestor into `{removed: true}`; the remix keeps working because it holds its own copy.
- **Limit: a world uploaded as one piece cannot be remixed** (422 `not_remixable`). The card says to clone it as one opaque piece, but scene instances are library assets only (ADR-0012 #1) and the format is not extended here. Follow-up: an opaque-instance kind, or a "start from this glb" template.
- A CC-BY remix can later be set to CC0 (the card only asks for the SA lock); the credits stay in `remix.ancestors` either way.

## Known limits
Materials keep base colour, metal/rough, emissive, alpha, double-sided, unlit and five textures; other material extensions and `KHR_texture_transform` are dropped. Only triangle primitives and attributes `POSITION`, `NORMAL`, `TEXCOORD_0`, `COLOR_0` are kept. Overriding with `""` does not strip extras that the asset's own nodes carry. The poster needs Chromium in the pod, so only the cluster proves the full path; tests use a fake poster.
