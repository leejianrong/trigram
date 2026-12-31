# Deploying on k3s (ADR-0011)

The chart in `deploy/helm/trigram` runs the Node server (`docs/server.md`), Postgres, Garage and, if you turn it on, a Cloudflare Tunnel. Defaults fit a single-node k3s with the built-in `local-path` storage.

## Install
1. **Image.** Build it (`make image`) and get it onto the node. Without a registry:
   `podman save trigram:dev | sudo k3s ctr images import -` then install with `--set image.pullPolicy=Never`. With a registry, push it and set `image.repository` and `image.tag`. The optimizer pod has its own image (`make image-optimizer`, `optimizer.image.repository` and `optimizer.image.tag`): import it the same way.
2. **Tunnel (optional).** In the Cloudflare dashboard create a tunnel, copy its token, then:
   `kubectl create namespace trigram && kubectl -n trigram create secret generic cloudflared --from-literal=token=<token>`
   Add two public hostnames in the dashboard: your site to `http://trigram-trigram:8080` and the media site to `http://trigram-trigram-garage:3902` (names assume the release is called `trigram`). The media route needs the HTTP Host Header set to `media.web.garage`, or can be written by the chart instead (`cloudflared.local.*`): see `docs/cloudflare.md`.
3. **Install.**
   ```
   helm install trigram deploy/helm/trigram -n trigram --create-namespace \
     --set image.tag=dev --set publicOrigin=https://trigram.example.com \
     --set cloudflared.enabled=true --set cloudflared.tokenSecret.name=cloudflared
   ```
4. **Check.** `kubectl -n trigram get pods` (app, postgres, garage, tunnel). The `garage-bootstrap` job runs once Garage is up: `kubectl -n trigram logs job/trigram-trigram-garage-bootstrap`. Without a tunnel: `kubectl -n trigram port-forward svc/trigram-trigram 8080:8080`.

## What is where
| Part | Kind | Storage | Notes |
|---|---|---|---|
| app | Deployment | none | `/healthz` live, `/readyz` needs Postgres; runs migrations at start |
| postgres | StatefulSet | 10 Gi | password generated once, kept across upgrades |
| garage | StatefulSet | 1 Gi meta, 50 Gi data | buckets `uploads` (private) and `media` (public website, port 3902) |
| garage-bootstrap | Job (hook) | none | layout, the app's S3 key, buckets; safe to re-run |
| optimizer | Deployment | none (1 Gi scratch) | isolated job runner, `docs/optimizer.md`; build its image with `make image-optimizer` |
| backup | CronJob | 5 Gi scratch | only with `backup.enabled`; Postgres dump and bucket copies to an off-site S3 target, `docs/backup.md` |
| cloudflared | Deployment | none | only with `cloudflared.enabled` |

Passwords and keys live in the `<release>-trigram-secrets` Secret, created on first install and never regenerated (`helm.sh/resource-policy: keep` also keeps it after uninstall, so a reinstall finds its old database password; delete it by hand to start clean). Bring your own with `secrets.existingSecret`.

## Turnstile (TRI-53)
Uploads need a Cloudflare Turnstile widget. Set `TURNSTILE_SECRET` (secret, via `dopbase`) and `TURNSTILE_SITE_KEY` (public) on the app container; see `docs/server.md`. On the Worker they are a secret (`wrangler secret put TURNSTILE_SECRET`) and a var. Until the secret is set, production refuses uploads (`captcha_unavailable`). The chart passes them to the app: `--set turnstile.siteKey=<site key>` and `--set turnstile.secret.name=<Secret>` (key `turnstile.secret.key`, default `secret`; create that Secret yourself, the chart never holds it). `scripts/check-chart.sh` asserts the env is wired. The chart also sets `OPTIMIZER_URL` (the optimizer Service) and `MEDIA_BUCKET` (`mediaBucket`, default `media`) on the app so uploads get processed.

## Moving a part to a cloud provider
Turn the part off and point at the managed one: `postgres.enabled=false` with `postgres.external.existingSecret` (a Secret holding `DATABASE_URL`), and `garage.enabled=false` with `s3.endpoint`, `s3.bucket`, `s3.existingSecret`. Nothing else changes: the app only speaks Postgres and the S3 API.

## Not covered here
Backups and the restore drill: `docs/backup.md` (TRI-51; `backup.enabled` turns on the nightly job). Tunnel routes, DNS, cache rules and the HIT drill for media: `docs/cloudflare.md` (TRI-52). Seed media on Garage is still to do.
