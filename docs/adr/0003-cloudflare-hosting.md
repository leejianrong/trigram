# ADR-0003: Host on Cloudflare (R2, Workers, D1, Queues)

- Status: Superseded by ADR-0011
- Date: 2026-12-27
- Deciders: Jian (F5)

## Context
3D files are large and viewed repeatedly, so egress dominates cost. The API is small. Jian's approval is needed for spend.

## Decision
Store files in R2 (served through the Cloudflare CDN), metadata in D1, API and optimizer orchestration in Workers and Queues. Start on free or lowest tiers. Any paid plan needs Jian's approval first. Secrets live in `dopbase`.

## Alternatives considered
| Option | Why not |
|--------|---------|
| Supabase (Postgres, Storage) | Egress charges scale with 3D file size |
| AWS S3 plus CloudFront | More ops work for a small team, egress charges |

## Consequences
Cheap delivery of large files, one vendor. D1 is SQLite, so heavy analytics or feed ranking may outgrow it. The optimizer (gltf-transform, splat conversion) might exceed Worker CPU limits, so be ready to run it in a Cloudflare container or a small external worker. This is checked in V3. Vendor lock-in is partly mitigated by keeping the API behind `/api/v1`.
