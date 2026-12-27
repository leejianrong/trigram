# ADR-0002: A world is either a Gaussian splat or a glTF scene

- Status: Accepted
- Date: 2026-12-27
- Deciders: Jian (F3)

## Context
Worlds come from two supply streams: scans and AI generators (Marble, Luma, Polycam) which export splats, and artists in Blender who export glTF scenes. Supporting only one cuts off a creator group.

## Decision
Accept SPZ/PLY splats and glTF/GLB scenes as `world` posts. Splats are converted to SPZ on upload. Both render in one three.js scene, with Spark for splats. Navigation is the same for both: free-fly camera, no physics.

## Alternatives considered
| Option | Why not |
|--------|---------|
| Splats only | Excludes Blender creators |
| glTF scenes only | Excludes the scan and AI-generation wave, the fastest-growing supply |
| Engine exports (Unity, Unreal WebGL) | Huge payloads, unsafe to host, slow on phones |

## Consequences
Two optimizer paths and two sets of performance budgets. No collision means you can fly through walls, which is acceptable for MVP. Splat size is the biggest performance risk, tested first in V1 and V2.
