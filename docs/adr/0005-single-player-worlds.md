# ADR-0005: Worlds are single-player, with no realtime backend

- Status: Accepted
- Date: 2026-12-27
- Deciders: Jian (F4)

## Context
Mozilla Hubs shut down in 2024 after reportedly seeing demand shift away from 3D virtual worlds. Multiplayer needs presence servers, avatars, voice and moderation of live behaviour. The feed loop (scroll, enter, leave) works without any of it.

## Decision
Entering a world gives a solo free-fly camera. No avatars, presence or realtime channel in MVP.

## Alternatives considered
| Option | Why not |
|--------|---------|
| Presence only ("3 people here") | Needs a realtime service, little value without avatars |
| Full multiplayer | Largest cost in the plan, and it is an unproven loop |

## Consequences
Cheaper, simpler, and phone-friendly. Less "social" inside worlds, so the social layer is likes, comments and follows. Multiplayer can be added later via Durable Objects without changing the Post model.
