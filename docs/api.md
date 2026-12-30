# API (TRI-8)

JSON under `/api/v1`, served by the same Worker as the app (`worker/api/`). D1 database `trigram`, binding `DB`, schema in `migrations/`.

| Method and path | Does | Auth |
|---|---|---|
| `POST /posts` | Create a draft post: `kind` (`asset`/`world`), `title`, `license`, optional `description`, optional `tags` (list of strings), `download_allowed` (default false) | signed in |
| `GET /posts/:id` | Read a post. A draft is visible only to its owner | public for published |
| `GET /posts` | Newest published posts (`?limit=`, max 100) | public |
| `POST /posts/:id/media` | Declare an upload: `filename` (`.glb`, `.ply`, `.spz`, `.splat`), `bytes` (at most 100 MB). Returns `media_id`, `upload_url`, `max_bytes` | owner |
| `PUT /media/:id/content` | Send the bytes (needs `Content-Length` equal to the declared size). Streams into the private bucket `trigram-uploads` under `uploads/`; nothing is public or published | owner |

`tags` are normalised on write by `src/feed/tags.ts`: lowercase, no `#`, letters, digits and hyphens, at most 30 characters each, duplicates dropped, first 10 kept. Stored as a JSON array in a TEXT column (`migrations/0003_tags.sql` and the Postgres twin) and returned as an array.

Errors are `{ "error": { "code", "message" } }`. Clients switch on `code`: `unauthenticated` 401, `forbidden` 403, `not_found` 404, `invalid_body` 400, `invalid_license` 400, `price_not_supported` 400, `stale_version` 409, `unsupported_type` 415, `file_too_large` 413, `size_mismatch` 400, `length_required` 411, `already_uploaded` 409, `method_not_allowed` 405, `internal` 500.

Licences: `CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`, `CC-BY-NC-4.0`, `ARR` (all rights reserved). `price_cents` and `currency` exist in the schema (ADR-0004) but sending them is rejected until the store milestone.

**Auth is a stub.** With `DEV_AUTH=1` a request may send `x-dev-user: <id>` and is treated as that user (created on first use). `DEV_AUTH` is set only in `.dev.vars` (local, gitignored) and in tests; production has no way to sign in yet, so every write returns `unauthenticated` there. Real sign-in (TRI-13) replaces `maybeUser` in `worker/api/router.ts`.

Tests run the real migrations on SQLite (`node:sqlite`) behind the D1 interface (`tests/helpers/d1.ts`), so SQL is tested without Cloudflare. Apply migrations to the live database with `npx wrangler d1 migrations apply trigram --remote`.

Uploads and why they stream through the Worker: ADR-0008. Browser helper with progress: `src/upload/client.ts`.

## Validation (TRI-10)

`worker/validate/` checks every upload and is pure TypeScript, so the Worker (first bytes only, `early`) and the optimizer (whole file) share it. Caps live in `worker/validate/limits.ts`: 100 MB per original, 1M triangles, 4096 px textures, 64 images, 8M splats (accepted worlds are later decimated to 1M), glTF extension allowlist (no Draco), `data:` URIs only (no outside addresses). A rejected upload is deleted from the private bucket, its code is saved on the media row, and the PUT returns 422 with one of: `not_a_glb`, `truncated_file`, `json_too_large`, `invalid_gltf`, `unsupported_extension`, `external_uri`, `too_many_triangles`, `texture_too_large`, `too_many_textures`, `not_a_splat`, `unsupported_format`, `too_many_splats` (plus 413 `file_too_large`, 415 `unsupported_type`). The Worker skips a glTF JSON chunk over 2 MB (free-plan CPU), leaving that to the optimizer.

## Import from a link (TRI-19)

`POST /posts/:id/media/import {url}` (owner). The Worker fetches a public file link and handles it like an upload: same caps, same validator, same private bucket.

- Only `https`, port 443, no username or password, and the path must end in `.glb`, `.ply`, `.spz` or `.splat` (a signature in the query string is fine).
- Refused (`blocked_url`): localhost and `.local`, `.internal`, `.localdomain` names, single-label names, every IPv6 literal, and private, loopback, link-local, carrier-grade and multicast IPv4 ranges, in any spelling (`2130706433`, `0x7f.1` and so on).
- Redirects are followed by hand, at most 3, and every hop is checked again, so a public link cannot bounce the Worker to a private address.
- The server must send `Content-Length` (up to 100 MB). A server that sends more than it declared is cut off. An HTML page is refused (`unsupported_link`).
- Not covered: a hostname whose DNS points at a private address. The Worker runs on Cloudflare's network, which has no route to private ranges, so there is nothing internal to reach; if the fetcher ever moves to a VM (TRI-36), resolve and check the address there.

### Providers
| Service | Import | Why |
|---|---|---|
| World Labs Marble | Yes, with the export download link (`.spz` or `.ply`) | The export API returns a signed file URL; world pages are viewers and are refused with a hint. Free plan cannot export |
| Polycam | No | Share links open a viewer; no documented file download for anyone but the owner. Export `.glb` or `.ply` and upload |
| Luma | No | Links open a viewer and Luma has paused splat uploads. Export and upload |
| Any host (Drive, Dropbox, R2, your own server) | Yes | If the link is a direct file download |

The import ends when the file is stored and checked. Publishing still waits for the optimizer host (TRI-36), so "published within 2 minutes" cannot be shown yet.
