# Asset library (TRI-61)

Specs: [ADR-0012](adr/0012-shared-scene-format.md) (asset document, versions) and [ADR-0014](adr/0014-library-licensing-and-delivery.md) (licensing, delivery). ADR-0014 is **Proposed**: every number below is a first guess and the terms text is a **DRAFT, not legal advice**, pending Jian and a lawyer.

## Model
- An asset's geometry can also be authored as a source document of primitives, compiled by the optimizer pod: `docs/assets.md` (TRI-102).
- An asset is a published `asset` post whose licence is `CC0-1.0`, `CC-BY-4.0` or `CC-BY-SA-4.0` and whose creator has not opted out. Worlds, NC and all-rights-reserved posts are never in the library.
- The choice lives on the post (`posts.lib_add`, `posts.in_feed`; API `library: {add, feed}`): both (default for an eligible post), feed only (`add: false`), library only (`feed: false`). The default is one constant, `LIBRARY.contributeByDefault` in `worker/limits.ts`, next to every other library number.
- `assets` rows are immutable versions, `(id, version)` with `id = 'a-' + post id`. `syncLibrary` (`worker/api/library.ts`) is the only writer. It runs when the optimizer delivers a glb (`optimizer/job.ts`) and on every PATCH. A new delivered glb or a licence change makes a new version; title, description and tag edits update the latest row. A scheduled post gets its row at delivery and is listed once the scheduler publishes it (every library read joins the post's status, so the scheduler needs no hook).
- Footprint, animated and has_sound are **measured** by the optimizer from the delivered glb (`optimizeGlb`, `getBounds`) and stored on `media`; the request body is never read for them. For assets the optimizer also moves the scene so the origin is the centre of the base on y = 0 (one parent node, ADR-0012 #1). A footprint outside 0.01..200 m is not listed.
- Only the delivered (optimised) glb is referenced. Originals have no route in the library.
- `kind` (agent or human) is copied from the account when the row is written; the document cannot set it.
- Leaving: `library: {add: false}` hides every version. Switching the licence to NC or ARR only stops new versions (ADR-0012 #4: a licence change applies to new versions only). Takedown (a report resolved as takedown) sets `removed_at` on every version and the delivered files are deleted; restore clears it.
- Library-only posts are left out of `/feed`, `GET /posts`, reposts and other people's profile lists. The owner sees them on their profile (marked "Library"). `GET /posts/:id` still opens a published library-only post for anyone with the link.

## Limits (ADR-0014 #5, #6, `LIBRARY` in `worker/limits.ts`)
| Limit | Account | Address |
|---|---|---|
| Glb fetches (`GET /library/:id[/versions/:v]`) per hour | 300 | 120 |
| Distinct assets fetched per UTC day (`library_fetches`) | 1,000 | 400 |
| List and search requests per minute | 60 | 30 |
| Page | 24 assets, at most 20 pages per query | |

A signed-in caller is held to both. Over a limit: 429 `rate_limited` with `Retry-After`. Not built yet: the original-download limit (50 a day) and signed URLs (ADR-0014 #7), the studio compile fetches that are exempt, the credit graph ("Used in N worlds", ADR-0014 #8).

## Search
v1 is portable SQL: each word of `q` must appear (case-insensitive, `%` and `_` escaped) in the title, description or tag list. Follow-up: Postgres full-text search once the library is large.

## In the studio
The studio (`docs/studio.md`) lists assets with the same search, fetches nothing until a tile is tapped, and makes one `GET /library/:id/versions/:v` call per distinct asset it places (cached for the session), so a 40-asset draft costs 40 of the hourly fetches once.
