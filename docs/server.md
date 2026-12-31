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
| `TURNSTILE_SITE_KEY` | for the widget | Turnstile public site key; the upload page shows the widget only when set. |

Secrets are never in the repo: they come from the cluster's secrets (TRI-49) or your shell.

## Run it locally
```
make stack          # Postgres and Garage in podman; settings land in .stack.env
npm run build && set -a && . ./.stack.env && set +a && DEV_AUTH=1 npm run start:server
make integration    # the suite against that stack
make stack-down
```
`npm run test:unit` needs none of this. CI runs the Postgres half of the integration suite on a service container; the Garage half runs from `make integration`.

## Differences from the Worker
- Import-from-link resolves the address itself and refuses private ones (`server/safeFetch.ts`). On Cloudflare a Worker could not reach a home network; this server can.
- SQL stays dialect-neutral (`?` placeholders, ISO timestamps bound from code, `ON CONFLICT DO NOTHING`). Postgres has its own migration files because column defaults differ.
