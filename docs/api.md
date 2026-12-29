# API (TRI-8)

JSON under `/api/v1`, served by the same Worker as the app (`worker/api/`). D1 database `trigram`, binding `DB`, schema in `migrations/`.

| Method and path | Does | Auth |
|---|---|---|
| `POST /posts` | Create a draft post: `kind` (`asset`/`world`), `title`, `license`, optional `description`, `download_allowed` (default false) | signed in |
| `GET /posts/:id` | Read a post. A draft is visible only to its owner | public for published |
| `GET /posts` | Newest published posts (`?limit=`, max 100) | public |
| `POST /posts/:id/media` | Declare an upload: `filename` (`.glb`, `.ply`, `.spz`, `.splat`), `bytes` (at most 100 MB). Returns `media_id`, `upload_url`, `max_bytes` | owner |
| `PUT /media/:id/content` | Send the bytes (needs `Content-Length` equal to the declared size). Streams into the private bucket `trigram-uploads` under `uploads/`; nothing is public or published | owner |

Errors are `{ "error": { "code", "message" } }`. Clients switch on `code`: `unauthenticated` 401, `forbidden` 403, `not_found` 404, `invalid_body` 400, `invalid_license` 400, `price_not_supported` 400, `stale_version` 409, `unsupported_type` 415, `file_too_large` 413, `size_mismatch` 400, `length_required` 411, `already_uploaded` 409, `method_not_allowed` 405, `internal` 500.

Licences: `CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`, `CC-BY-NC-4.0`, `ARR` (all rights reserved). `price_cents` and `currency` exist in the schema (ADR-0004) but sending them is rejected until the store milestone.

**Auth is a stub.** With `DEV_AUTH=1` a request may send `x-dev-user: <id>` and is treated as that user (created on first use). `DEV_AUTH` is set only in `.dev.vars` (local, gitignored) and in tests; production has no way to sign in yet, so every write returns `unauthenticated` there. Real sign-in (TRI-13) replaces `maybeUser` in `worker/api/router.ts`.

Tests run the real migrations on SQLite (`node:sqlite`) behind the D1 interface (`tests/helpers/d1.ts`), so SQL is tested without Cloudflare. Apply migrations to the live database with `npx wrangler d1 migrations apply trigram --remote`.

Uploads and why they stream through the Worker: ADR-0008. Browser helper with progress: `src/upload/client.ts`.
