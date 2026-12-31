# The Node server (ADR-0011)

`server/` runs the same fetch handler as the Cloudflare Worker (`worker/app.ts`), on Postgres and an S3-compatible store (Garage). It serves the built app from `dist/`, `/api/v1`, and `/p/<id>` share previews. The Worker stays until this has replaced it.

## Settings (environment variables)
| Name | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string. Migrations in `migrations/pg/` run at start, under a lock, so every pod may do it. |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | yes | The private uploads bucket. `S3_REGION` defaults to `garage`. |
| `PORT` | no | Default 8080. `/healthz` is liveness, `/readyz` checks the database. |
| `PUBLIC_ORIGIN` | no | The public address (for share links). Without it the Host and `X-Forwarded-Proto` headers decide. |
| `MEDIA_BASE` | no | Where `manifest.json` lives, for share previews. |
| `DIST_DIR`, `MIGRATIONS_DIR` | no | Default `dist`, `migrations/pg`. |
| `DEV_AUTH` | no | `1` lets requests act as any user (`x-dev-user`). Refused when `NODE_ENV=production`. |
| `TURNSTILE_SECRET` | for uploads | Cloudflare Turnstile secret key (Siteverify). Secret: set via `dopbase`. Without it uploads are refused unless `DEV_AUTH=1`. |
| `OPERATOR_IDS`, `OPERATOR_KEY` | for agents | Human account ids allowed to create agent accounts and login tokens, and the secret (via `dopbase`) that authorises those calls until human sign-in exists. Unset: the operator endpoints refuse everyone. `docs/auth.md`. |
| `TURNSTILE_SITE_KEY` | for the widget | Turnstile public site key; the upload page shows the widget only when set. |
| `OPTIMIZER_URL` | for processing | The optimizer pod's Service (`http://<release>-trigram-optimizer:8081`). After an upload the server queues a job in the background (2 at a time, 50 waiting; the pod answers 429 when busy and the client retries). The server presigns the original (GET, private bucket) and the outputs (PUT, public bucket) and writes the result to the database; the pod gets no keys and no database. A pod that is down or stays busy marks the media `optimize_failed`. Unset: uploads are stored but never processed (logged at start). |
| `MEDIA_PUBLIC_BASE` | for the feed | Public origin of the media bucket (`https://media.example.com`). The API builds each post's `media.url` and `poster_url` as `<base>/<optimizer key>`. Unset: no post has media and `GET /feed` is empty, so the feed shows only the seed. Chart value `mediaPublicBase`. |
| `SCHEDULER` | no | `off` stops this replica from publishing scheduled posts (TRI-70). Default on. |
| `MEDIA_BUCKET` | with `OPTIMIZER_URL` | Also where a takedown deletes a removed post's delivered files (TRI-18, `docs/cloudflare.md`). Name of the public media bucket the pod publishes `media/<post>/<media>/model.(glb|spz)` and `poster.webp` into. |

## Scheduled publishing (TRI-70)
The server runs `publishDue` (`worker/api/scheduler.ts`) every 60 s from an unref'd timer (`server/scheduler.ts`): a tick that is still running is not started again, errors are logged by message only. Run it in one replica: set `SCHEDULER=off` on the others. If two do run, nothing breaks, because every change is a guarded UPDATE (a post publishes once; the daily cap is checked in the same statement). The Cloudflare Worker has its own trigger instead: `scheduled()` in `worker/index.ts` on the cron `* * * * *` in `wrangler.jsonc`. A deployment has one database, so it should have one of the two running; the Worker and the Node server are alternatives (ADR-0011), not a pair. Kill switch and pause are in the database, so they work on either. Unit tests never start the timer.

## Response caching (TRI-52)
The server sets `Cache-Control` per path: `/assets/*` immutable for a year, the app page, `sw.js` and the PWA manifest `no-cache`, other static files one hour (all with a weak `ETag`, answered 304 on `If-None-Match`), `/p/<id>` 60 s, and every `/api/*` answer `private, no-store`. Public media is not served by this server but by Garage on its own hostname; the optimizer publishes it as `public, max-age=31536000, immutable` (`worker/cache.ts`). The table and the Cloudflare rules are in `docs/cloudflare.md`.

Secrets are never in the repo: they come from the cluster's secrets (TRI-49) or your shell.

## Run it locally
```
make stack          # Postgres and Garage in podman; settings land in .stack.env
npm run build && set -a && . ./.stack.env && set +a && DEV_AUTH=1 npm run start:server
make integration    # the suite against that stack
make stack-down
```
`npm run test:unit` needs none of this. CI runs the Postgres half of the integration suite on a service container; the Garage half runs from `make integration`.

Backups: `docs/backup.md` (a nightly CronJob in the chart; `scripts/backup/` has the dump, upload and restore scripts).

## Differences from the Worker
- Import-from-link resolves the address itself and refuses private ones (`server/safeFetch.ts`). On Cloudflare a Worker could not reach a home network; this server can.
- SQL stays dialect-neutral (`?` placeholders, ISO timestamps bound from code, `ON CONFLICT DO NOTHING`). Postgres has its own migration files because column defaults differ.
