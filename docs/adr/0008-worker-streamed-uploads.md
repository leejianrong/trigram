# ADR-0008: Uploads stream through the Worker into a private bucket for now

- Status: Accepted (amends the "signed direct-to-R2" wording of ADR-0007)
- Date: 2026-12-30
- Deciders: Claude (TRI-9), to be confirmed by Jian

## Context
ADR-0007 wants large files kept off the API. A browser can upload straight to R2 only with a presigned S3 URL, which needs an R2 API token (access key and secret). Those are credentials only Jian can set (`dopbase`). Nothing else in V3 should wait for them.

## Decision
The browser declares the file (`POST /api/v1/posts/:id/media`), then `PUT`s the bytes to `/api/v1/media/:id/content`. The Worker checks the owner, the declared size and `Content-Length`, and streams the body into the private bucket `trigram-uploads` through an R2 binding. The body is never buffered or parsed, and the public seed bucket is not bound to the API. Originals live under `uploads/<post>/<media>/` only. The free plan's 100 MB request-body limit is the hard cap, above the 60 MB world cap.

## Alternatives considered
| Option | Why not now |
|--------|-------------|
| Presigned S3 URLs to R2 | Needs credentials from Jian; no way to test end to end today |
| Resumable multipart uploads | More moving parts; caps fit in one request |

## Consequences
Upload bytes use Worker request time, not browser-to-R2 bandwidth. If caps rise above 100 MB, or Worker CPU time shows up in measurements, switch to presigned URLs (card TRI-35); the client API (`src/upload/client.ts`) and the media table stay the same.
