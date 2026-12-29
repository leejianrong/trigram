# ADR-0007: Treat every upload as hostile and validate before storing publicly

- Status: Accepted (assumed default A13)
- Date: 2026-12-27
- Deciders: agent (load-bearing assumption)

## Context
Users upload binary files that are parsed on our servers and rendered in other users' browsers. glTF can reference external URIs and extensions. Splats and textures can be crafted to be huge.

## Decision
Uploads land in a private R2 prefix. A sandboxed worker parses them, enforces caps (file size, triangle count, texture dimensions, splat count; worlds are decimated to 1,000,000 splats with `scripts/seed/decimate.ts` logic, see TRI-26), allows only listed glTF extensions, rejects any external URI, and only then writes the optimized file to the public prefix. Failures return a specific reason and leave the Post as a draft. Optimized files are served from a separate cookieless origin.

## Alternatives considered
| Option | Why not |
|--------|---------|
| Trust and render as uploaded | Memory-exhaustion and external-fetch risks for every viewer |
| Third-party scanning only | Does not catch 3D-specific resource abuse |

## Consequences
Uploads take longer and some valid but extreme files are rejected. The rejection message must tell the creator what to change. Caps are tuned from V1 and V3 data.
