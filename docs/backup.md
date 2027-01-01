# Backups and restore (TRI-51)

The homelab is the only copy of the data, so a nightly job copies it to a second location. The restore drill at the end is `needs-human`: only someone with a clean cluster can run it, and until it has been run once the launch gate stays open (`docs/ROADMAP.md`).

## What is backed up
| Data | How | Where it lands (`<prefix>` defaults to `trigram`) |
|---|---|---|
| Postgres (accounts, posts, everything the app knows) | `pg_dump -Fc`, checked with `pg_restore --list` | `<bucket>/<prefix>/postgres/trigram-<UTC timestamp>.dump` |
| Garage bucket `uploads` (private originals) | `rclone copy` | `<bucket>/<prefix>/garage/uploads/` |
| Garage bucket `media` (public, optimizer output) | `rclone copy` | `<bucket>/<prefix>/garage/media/` |

Not backed up, on purpose: the chart's Secret (passwords and keys, see "Secrets" below), Garage's layout (rebuilt by the bootstrap job), the tunnel credentials, container images. The seed media in R2 is rebuilt by `scripts/seed/` (`docs/seed.md`).

## How it runs
A CronJob `<release>-trigram-backup` (chart values `backup.*`, off by default). At 03:17 UTC every night an init container (`postgres.image`) runs `scripts/backup/dump.sh` into scratch space, then the main container (pinned `rclone/rclone`) runs `ship.sh`: upload the dump, confirm it is on the off-site target, only then prune dumps beyond `backup.retention` (default 14), then copy both buckets. The scripts are in `scripts/backup/` (a link to `deploy/helm/trigram/files/backup/`, which the chart mounts from a ConfigMap, so what the tests run is what the cluster runs). `concurrencyPolicy: Forbid`, one retry, a two hour deadline, the last 3 successful and 3 failed jobs are kept for `kubectl logs`.

Choices worth knowing:
- **Bucket copies never delete.** A bucket emptied by mistake (or by an attacker with the app key) does not empty the backup. The cost: files the app deleted stay off-site, and the off-site bucket only grows. Prune it by hand or with a lifecycle rule on the provider side if it matters. Dumps are pruned by count, and only names shaped like `trigram-<timestamp>.dump`.
- **Encryption.** Nothing is encrypted before it leaves the box: the job image (`rclone`) has no simple public-key tool, and rclone's `crypt` would make the restore depend on a second secret and a different listing layout. Decision: the off-site bucket must be private with provider-side (server-side) encryption turned on, and its key must be a dedicated write-and-list key that cannot delete the bucket. If you need encryption in transit and at rest under your own key, revisit this (an `age` step in `ship.sh` is the smallest change) and edit this paragraph.
- **Database credentials.** The job uses the existing `postgres-password` through a `secretKeyRef`, for `pg_dump` only. It has no service account token. A NetworkPolicy lets it reach DNS, Postgres (5432), Garage's S3 port (3900) and the off-site endpoint (443, public addresses only unless `backup.offsite.cidrs` lists a LAN target), nothing else.
- **Needs the in-chart Postgres and Garage.** With `postgres.mode=external` or `garage.enabled=false` the chart refuses `backup.enabled`: a managed service has its own backups, so turn those on there.

## Setting it up (needs-human: Jian)
1. Pick the second location: any S3-compatible bucket that is not on the homelab (Backblaze B2, Cloudflare R2, a friend's MinIO). Make it private, turn on server-side encryption, give it an application key limited to that bucket.
2. Create the Secret, with the key set by `dopbase` (never paste it into chat or a file). It needs the keys `access-key-id` and `secret-access-key`:
   `kubectl -n trigram create secret generic offsite-backup --from-literal=access-key-id=... --from-literal=secret-access-key=...`
3. Upgrade the release:
   ```
   helm upgrade trigram deploy/helm/trigram -n trigram --reuse-values \
     --set backup.enabled=true --set backup.offsite.endpoint=https://<endpoint> \
     --set backup.offsite.bucket=<bucket> --set backup.offsite.secretName=offsite-backup
   ```
4. Run it once now: `kubectl -n trigram create job --from=cronjob/trigram-trigram-backup backup-first` and read `kubectl -n trigram logs job/backup-first -c ship`. It must end with `backup: done`.
5. Alert on failure: a red job is the only signal today. Look at `kubectl -n trigram get jobs` weekly, or add a dead-man's-switch ping later.

## Verify a backup (monthly, or after changing the schema)
A backup you have not restored is a hope. Into a scratch database, never the live one:
```
kubectl -n trigram port-forward svc/trigram-trigram-postgres 5433:5432 &
export PGPASSWORD=$(kubectl -n trigram get secret trigram-trigram-secrets -o jsonpath='{.data.postgres-password}' | base64 -d)
psql -h 127.0.0.1 -p 5433 -U trigram -d trigram -c 'CREATE DATABASE restore_check'
export OFFSITE_ENDPOINT=... OFFSITE_BUCKET=... OFFSITE_ACCESS_KEY_ID=... OFFSITE_SECRET_ACCESS_KEY=...   # from your password manager / dopbase
RESTORE_DATABASE_URL=postgres://trigram:$PGPASSWORD@127.0.0.1:5433/restore_check scripts/backup/restore.sh --db-only
psql -h 127.0.0.1 -p 5433 -U trigram -d restore_check -c 'SELECT count(*) FROM posts' -c 'SELECT count(*) FROM users' -c 'SELECT count(*) FROM media' -c 'SELECT max(created_at) FROM posts'
psql -h 127.0.0.1 -p 5433 -U trigram -d trigram -c 'DROP DATABASE restore_check'
```
Compare the counts with the live database (a little behind is right: the dump is from last night). For the buckets, list the off-site prefix (`rclone lsf offsite:<bucket>/<prefix>/garage/media | head`) and spot-check that one file downloads and opens. `scripts/backup/restore.sh --dry-run` prints what a restore would do without touching anything.

## RPO and RTO (estimates, not measured)
- **RPO** (data you can lose): up to 24 hours for the database and for uploads, since the job runs nightly. Lower it by changing `backup.schedule`; a dump of a small database takes seconds.
- **RTO** (time to be back): estimated 1 to 3 hours with a prepared machine: installing the chart and restoring the database are minutes; the bucket copy is bounded by the download speed (50 Gi at 100 Mbit/s is about 1.2 hours). The first drill replaces these guesses with measured numbers: write them here.

## Restore onto a clean cluster (runbook)
Do these in order. The drill below is this same runbook.
1. **Cluster and tools.** A k3s node with `kubectl`, `helm`, and this repo checked out at the commit that was deployed. Build and import the images (`docs/deploy.md` step 1). Have `rclone` and `pg_restore` (postgresql-client 17) on your workstation.
2. **Secrets first.** Create the namespace. Recreate the Secrets you keep outside the chart: the off-site credentials (`offsite-backup`), the tunnel Secret, Turnstile. The chart's own Secret is generated fresh; that is fine, since passwords and Garage keys are not in the backup and nothing in the data depends on them.
3. **Install the chart** with your usual values (`docs/deploy.md`). Wait for Postgres and Garage to be ready. The app may restart-loop until the database has its schema: it runs the migrations at start, which is harmless.
4. **Restore the database.** `kubectl -n trigram port-forward svc/trigram-trigram-postgres 5433:5432`, then with `PGPASSWORD` from the new Secret (see "Verify" for the command) and the `OFFSITE_*` variables set: `RESTORE_DATABASE_URL=postgres://trigram:$PGPASSWORD@127.0.0.1:5433/trigram scripts/backup/restore.sh --db-only`. Run it with `--dry-run` first. Restarting the app afterwards (`kubectl -n trigram rollout restart deploy/trigram-trigram`) makes it pick up the restored data.
5. **Garage keys and buckets.** The bootstrap job (a Helm hook) has already created the layout, the app's S3 key and the buckets `uploads` and `media` on the empty Garage. If it did not run or failed, re-run it: `helm upgrade ... ` again, and read `kubectl -n trigram logs job/trigram-trigram-garage-bootstrap`. Then copy the data back, through a port-forward of Garage's S3 port with the app's key from the new Secret:
   ```
   kubectl -n trigram port-forward svc/trigram-trigram-garage 3900:3900 &
   export GARAGE_ENDPOINT=http://127.0.0.1:3900
   export S3_ACCESS_KEY_ID=$(kubectl -n trigram get secret trigram-trigram-secrets -o jsonpath='{.data.s3-access-key-id}' | base64 -d)
   export S3_SECRET_ACCESS_KEY=$(kubectl -n trigram get secret trigram-trigram-secrets -o jsonpath='{.data.s3-secret-access-key}' | base64 -d)
   scripts/backup/restore.sh --buckets-only
   ```
   (`--dry-run` first.) The restored objects belong to the new key, so no other step is needed.
6. **Tunnel and DNS.** Point the tunnel at the new cluster (`docs/cloudflare.md`); the old connector must be down first.
7. **Smoke test.** `kubectl -n trigram get pods` all Ready; `/readyz` answers 200; the feed loads and a world post opens (media comes from the restored `media` bucket); sign in with an existing account; upload a small file and see it processed; the media URL answers with `cache-control: public, max-age=31536000, immutable`. Then run the backup job once (step 4 of "Setting it up") so the new cluster is protected from the first hour.
8. Write down the elapsed time and what surprised you, and update this file.

## Quarterly restore drill (needs-human: Jian)
Not done yet. The card (TRI-51) closes when this has been run once and the box below is ticked in a PR.
- [ ] Choose a spare machine or VM with a fresh k3s, not the production node.
- [ ] Run the restore runbook above from step 1 with only the off-site credentials and this repo. Time each step.
- [ ] Smoke test passes (step 7), counts match the verification query within a night's difference.
- [ ] Record measured RPO and RTO in this file, replacing the estimates.
- [ ] Anything missing from the runbook (a Secret, a value, a tool) is fixed in this file in the same PR.
- [ ] Tear the drill cluster down. Repeat every quarter and after any change to the backup job or the schema tooling.
