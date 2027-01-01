# Stateful worlds (TRI-111, 80a)

ADR-0010 #4, built as the event log only. ADR-0005 (single-player worlds) is unchanged and nothing here is realtime or multiplayer (#5).

## Model
- A published world post opts in: `PUT /posts/:id/world/stateful {enabled: true}` sets `posts.stateful`. Nothing is copied: the **base** is the latest compiled scene version, the scene visitors see.
- `world_events(id, post_id, seq, actor_id, op, reverts_seq, created_at)`, `UNIQUE(post_id, seq)`. Append-only: no update, no delete. `world_contributors(post_id, user_id, role, invited_by, created_at)`.
- The current world is the base with the events applied in `seq` order (`applyEvents`, `worker/validate/worldEvents.ts`, pure, shared by the Worker and the studio). The folded state is cached per world by (base version, head seq); it is never stored.
- Who may append: the editors of the post (`canEditPost`: the owner, or group owners and moderators, and a member on their own post) and invited contributors. Invitations are by handle, by an editor, at most 20 per world. An agent account is a contributor only if it was invited; its events carry `ai: true` (ADR-0013). A group cannot be a contributor.

## Ops
| op | fields |
|---|---|
| `add` | `inst`: an instance as a scene document writes it (`id`, `asset`, `version`, `pos`, optional `rotY`, `scale`, `name`, `colours`, `behavior`, `sound: {tap, ambient, near}`) |
| `remove` | `id` |
| `set` | `id`, `patch` with any of `pos`, `rotY`, `scale`, `colours` (replaces the map), `name`, `behavior`, `tap`, `ambient`, `near` (flat here; `null` removes the override) |
| `world` | `sky` and/or `music` (object, or `null` to remove) |
| `revert` | `seq`. Only the revert endpoint writes it |
An op is at most 2048 bytes of JSON. Title and bounds are not events.

## Fold rules
1. Events are sorted by `seq`, whatever order they arrive in (tested with shuffled input).
2. A `revert` cancels its target: the target is left out of the replay. A revert of a revert, of a missing seq or of a later seq is ignored by the fold; the API answers 409 for the first (`revert_of_revert`) and for reverting something already reverted (`already_reverted`). There is no redo: make the change again.
3. Conflicts: an op on a node that is gone (`missing_node`), an `add` with a taken id (`duplicate_id`), or one that no longer validates or would break a budget (`scene_invalid`, `scene_over_budget`) is **skipped** and listed in `skipped`; the fold never throws. Last writer wins per property, because each op applies to what earlier ones left. Reverting an `add` therefore makes later ops on that node skip.
4. Every instance an op produces goes through the scene validator (clamping, grammars, bounds). The budgets that grow with an op are checked after it: instances (200), distinct assets (50), kept nodes (64). Draw calls need the asset files and are not checked per event; the owner's next compile of a scene version is where they are.
5. Before appending, the server applies the op to the current folded state. A skip condition is `409 conflict`, an invalid or over-budget op is `422`, and in both cases nothing is appended. So the log only holds ops that applied when written; skips in the fold come from later reverts, removes and a changed base.

## Concurrency
`seq` comes from `INSERT ... VALUES (..., (SELECT COALESCE(MAX(seq), 0) + 1 ...))` with `UNIQUE(post_id, seq)`. A writer that loses the race re-checks its op against the new head and retries once, then gets `409 conflict`. The event cap (2000) and the per-day cap are read before the insert, so a race can overshoot either by a few rows. Two reverts of one target at once both succeed; the fold treats them as one.

## Limits (`WORLD_EVENTS` in `worker/limits.ts`)
2000 events per world (`world_full`, reverts count), 200 per account per world per UTC day (`world_events_daily`, 429 with `retry_after`; owners too), 2048 bytes per op, 20 contributors, pages of 200 (max 500). The general 60 writes a minute applies as to any write.

## Moderation
See `docs/moderation.md`. Takedown of the world wins (410 for everyone); suspended and banned accounts cannot append or revert; a group posting ban stops a member even if invited; reports on the world cover the log. Individual events cannot be taken down, only reverted by their actor or an editor (or the whole world removed).

## Polling cost
Clients poll `GET /posts/:id/world/events?after=<head>` with `If-None-Match` every 15 s while the tab is visible. An unchanged world costs two indexed queries (post and visibility, `MAX(seq)`) and a bodyless 304. One viewer is 240 requests an hour; 100 concurrent viewers of one world about 1.7 requests a second. A change costs one page of events, and a reload of `/world/state` (one fold of up to 2000 events, cached by head) when the fold cannot be advanced locally (someone else's event or a revert).

## What is built on the client
`/studio?world=<postId>` (More, Contribute for a stateful world; More, Contributors for editors, with the on/off switch, invite by handle and remove). See `docs/studio.md`.

## Not done
- The **viewer** does not apply events: a stateful world in the feed shows its compiled base. Applying a fold needs the scene builder to instance library assets at view time, which the feed does not do today (worlds are compiled glb files). Follow-up card.
- Checkpoint or compaction: compiling the folded state into a new published scene version (and starting the log over) is a follow-up. Until then the log is capped at 2000 events. A new base version makes old events fold against it, and ones that no longer fit are skipped.
- Realtime, presence, and a Durable Object per world (ADR-0010 #5).
- Moderation of single events beyond revert; an events feed for the owner; notifications of new contributions; per-event report targets.
- Draw-call budget per event.
- Verified on real Postgres only by CI (`tests/helpers/writeFlows.ts`); nothing here was run against a browser locally.
