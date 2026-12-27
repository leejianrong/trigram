# ADR-0006: The feed uses posters plus exactly one live WebGL context

- Status: Accepted (assumed default A5, confirmed by V1)
- Date: 2026-12-27
- Deciders: agent (load-bearing assumption)

## Context
Phones allow a few WebGL contexts and limited GPU memory. A feed with several live 3D viewers would crash or stutter.

## Decision
Each feed item shows a static poster. One shared renderer attaches to the item in view, loads its optimized file (prefetching the next item's file), and detaches on scroll. Disposed GPU resources are freed before the next load. A frame-time HUD is available in debug builds for budget tests.

## Alternatives considered
| Option | Why not |
|--------|---------|
| One canvas per item | Context limits, memory blowups on iOS |
| Pre-rendered turntable videos | Cheap, but not interactive. Kept as the fallback if V1 fails |

## Consequences
Smooth scroll and bounded memory, at the cost of a short load after each swipe, hidden by the poster. If V1 shows this cannot hit R1, the fallback is video turntables in the feed, with live 3D only on tap.
