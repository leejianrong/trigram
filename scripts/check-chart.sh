#!/usr/bin/env bash
# Lints the Helm chart and validates what it renders against the Kubernetes schemas, for the default and the variant settings.
set -euo pipefail
cd "$(dirname "$0")/.."
CHART=deploy/helm/trigram
helm lint "$CHART"
for args in \
  "" \
  "--set cloudflared.enabled=true,cloudflared.tokenSecret.name=cf,ingress.enabled=true,ingress.host=x.example,ingress.tls.enabled=true,ingress.tls.secretName=tls" \
  "--set garage.enabled=false,s3.endpoint=https://s3.example,s3.existingSecret=s3s,postgres.mode=external,postgres.external.existingSecret=pg,networkPolicy.enabled=false" \
  "--set garage.enabled=false,s3.endpoint=https://s3.example,s3.existingSecret=s3s"; do
  # shellcheck disable=SC2086
  helm template rel "$CHART" $args | kubeconform -strict -summary -kubernetes-version 1.31.0
done
# A bad combination must fail loudly, not render something broken.
if helm template rel "$CHART" --set garage.enabled=false >/dev/null 2>&1; then echo "garage off without an external S3 should fail" >&2; exit 1; fi
if helm template rel "$CHART" --set cloudflared.enabled=true >/dev/null 2>&1; then echo "tunnel without a token secret should fail" >&2; exit 1; fi

# The optimizer pod runs hostile files (TRI-50): it must hold no secrets and reach nothing but Garage and DNS. A live cluster enforces the
# policy; this guards the manifest from drifting.
doc() { awk -v RS='\n---\n' -v kind="$1" -v name="$2" '$0 ~ "kind: " kind "\n" && $0 ~ "name: rel-trigram-" name "\n"' ; }
fail() { echo "optimizer isolation: $1" >&2; exit 1; }
rendered=$(helm template rel "$CHART")
pod=$(doc Deployment optimizer <<<"$rendered")
policy=$(doc NetworkPolicy optimizer <<<"$rendered")
[ -n "$pod" ] && [ -n "$policy" ] || fail "optimizer Deployment or NetworkPolicy is missing"
for bad in secretKeyRef envFrom DATABASE_URL POSTGRES S3_SECRET S3_ACCESS; do grep -q "$bad" <<<"$pod" && fail "pod mentions $bad"; done
for want in "automountServiceAccountToken: false" "readOnlyRootFilesystem: true" "drop: [ALL]" "RuntimeDefault" "runAsNonRoot: true" "memory:" "cpu:" "ephemeral-storage:"; do grep -qF "$want" <<<"$pod" || fail "pod lacks $want"; done
grep -qF "policyTypes: [Ingress, Egress]" <<<"$policy" || fail "policy must restrict egress"
egress=$(sed -n '/^  egress:/,$p' <<<"$policy")
grep -qF "port: 3900" <<<"$egress" || fail "egress to Garage's S3 port missing"
grep -qF "port: 53" <<<"$egress" || fail "egress to DNS missing"
for bad in 5432 8080 6443 ipBlock 0.0.0.0; do grep -q "$bad" <<<"$egress" && fail "egress allows $bad"; done
[ "$(grep -o 'port: [0-9]*' <<<"$egress" | wc -l)" = 3 ] || fail "egress must be DNS (udp, tcp) and Garage only"
# With an external S3 the pod may reach public addresses on 443 only, never private ranges.
ext=$(helm template rel "$CHART" --set garage.enabled=false,s3.endpoint=https://s3.example,s3.existingSecret=s3s | doc NetworkPolicy optimizer)
for range in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 127.0.0.0/8; do grep -qF "$range" <<<"$ext" || fail "external egress must exclude $range"; done
# The app gets the optimizer's address and the media bucket, and Turnstile only from a secretKeyRef (never a literal secret).
app=$(awk -v RS='\n---\n' '$0 ~ "kind: Deployment\n" && $0 ~ "component: app\n"' <<<"$rendered")
for want in "name: OPTIMIZER_URL, value: \"http://rel-trigram-optimizer:8081\"" "name: MEDIA_BUCKET, value: \"media\""; do grep -qF "$want" <<<"$app" || fail "app lacks $want"; done
grep -q TURNSTILE <<<"$app" && fail "turnstile env must be absent until configured"
grep -q OPERATOR <<<"$app" && fail "operator env must be absent until configured"
ts=$(helm template rel "$CHART" --set turnstile.siteKey=site123,turnstile.secret.name=ts | awk -v RS='\n---\n' '$0 ~ "kind: Deployment\n" && $0 ~ "component: app\n"')
grep -qF 'name: TURNSTILE_SITE_KEY, value: "site123"' <<<"$ts" || fail "app lacks TURNSTILE_SITE_KEY"
op=$(helm template rel "$CHART" --set operator.ids=jian,operator.secret.name=opk | awk -v RS='\n---\n' '$0 ~ "kind: Deployment\n" && $0 ~ "component: app\n"')
grep -qF 'name: OPERATOR_IDS, value: "jian"' <<<"$op" || fail "app lacks OPERATOR_IDS"
grep -A1 'name: OPERATOR_KEY' <<<"$op" | grep -qF 'secretKeyRef: { name: "opk", key: "secret" }' || fail "OPERATOR_KEY must come from a secretKeyRef"
grep -A1 'name: TURNSTILE_SECRET' <<<"$ts" | grep -qF 'secretKeyRef: { name: "ts", key: "secret" }' || fail "TURNSTILE_SECRET must come from a secretKeyRef"
# Locally managed tunnel (TRI-52): the routes come from the chart; the media route rewrites Host to Garage's website name, and the app route
# never points at Garage. Token mode keeps TUNNEL_TOKEN and has no config.
LOCAL="--set cloudflared.enabled=true,cloudflared.local.enabled=true,cloudflared.local.tunnelId=abc,cloudflared.local.credentialsSecret.name=creds,cloudflared.local.hostnames.app=t.example,cloudflared.local.hostnames.media=media.t.example"
helm template rel "$CHART" $LOCAL | kubeconform -strict -summary -kubernetes-version 1.31.0
cfg=$(helm template rel "$CHART" $LOCAL | doc ConfigMap cloudflared)
for want in "hostname: \"t.example\"" "service: http://rel-trigram:8080" "hostname: \"media.t.example\"" "service: http://rel-trigram-garage:3902" "httpHostHeader: \"media.web.garage\"" "service: http_status:404"; do grep -qF "$want" <<<"$cfg" || fail "tunnel config lacks $want"; done
grep -q TUNNEL_TOKEN <<<"$(helm template rel "$CHART" $LOCAL | doc Deployment cloudflared)" && fail "local tunnel must not use a token"
helm template rel "$CHART" --set cloudflared.enabled=true,cloudflared.tokenSecret.name=cf | doc Deployment cloudflared | grep -q TUNNEL_TOKEN || fail "token tunnel lost its token"
if helm template rel "$CHART" --set cloudflared.enabled=true,cloudflared.local.enabled=true >/dev/null 2>&1; then fail "local tunnel without an id, credentials and hostname should fail"; fi
# Backups (TRI-51): off by default; when on, one CronJob that cannot overlap, hardened, limited, holding no secret values, with egress to
# DNS, Postgres, Garage and the off-site endpoint only.
[ -z "$(doc CronJob backup <<<"$rendered")" ] || fail "backup renders while disabled"
BK=(--set "backup.enabled=true,backup.offsite.endpoint=https://s3.offsite.example,backup.offsite.bucket=bk,backup.offsite.secretName=offsite-creds,backup.schedule=5 4 * * *")
helm template rel "$CHART" "${BK[@]}" | kubeconform -strict -summary -kubernetes-version 1.31.0
bk=$(helm template rel "$CHART" "${BK[@]}")
job=$(doc CronJob backup <<<"$bk")
bpol=$(doc NetworkPolicy backup <<<"$bk")
[ -n "$job" ] && [ -n "$bpol" ] || fail "backup CronJob or NetworkPolicy is missing"
for want in 'schedule: "5 4 * * *"' "concurrencyPolicy: Forbid" "successfulJobsHistoryLimit:" "automountServiceAccountToken: false" "readOnlyRootFilesystem: true" "drop: [ALL]" "runAsNonRoot: true" "memory:" "cpu:" "ephemeral-storage:" "pg_dump" ; do
  [ "$want" = pg_dump ] && { grep -qF "dump.sh" <<<"$job" || fail "backup lacks the dump step"; continue; }
  grep -qF "$want" <<<"$job" || fail "backup lacks $want"
done
grep -qF "OFFSITE_ACCESS_KEY_ID" <<<"$job" && grep -A1 "name: OFFSITE_ACCESS_KEY_ID" <<<"$job" | grep -qF 'secretKeyRef: { name: "offsite-creds"' || fail "off-site key must come from a secretKeyRef"
grep -A1 "name: OFFSITE_SECRET_ACCESS_KEY" <<<"$job" | grep -qF "secretKeyRef" || fail "off-site secret must come from a secretKeyRef"
grep -qF "name: PGPASSWORD" <<<"$job" && grep -A1 "name: PGPASSWORD" <<<"$job" | grep -qF "secretKeyRef" || fail "database password must come from a secretKeyRef"
# No generated or supplied secret value may appear in the job or its scripts: every value-carrying env is a literal name or a secretKeyRef.
grep -E 'name: (PGPASSWORD|S3_SECRET_ACCESS_KEY|S3_ACCESS_KEY_ID|OFFSITE_[A-Z_]*KEY[A-Z_]*)' -A1 <<<"$job" | grep -E 'value:' && fail "backup env holds a literal secret"
egress=$(sed -n '/^  egress:/,$p' <<<"$bpol")
grep -qF "policyTypes: [Ingress, Egress]" <<<"$bpol" || fail "backup policy must restrict egress"
for want in "port: 53" "port: 5432" "port: 3900" "port: 443" 10.0.0.0/8; do grep -qF "$want" <<<"$egress" || fail "backup egress lacks $want"; done
for bad in 8080 6443 8081 3903; do grep -q "$bad" <<<"$egress" && fail "backup egress allows $bad"; done
grep -qF "component: backup" <<<"$(doc NetworkPolicy postgres <<<"$bk")" || fail "postgres must admit the backup job"
grep -qF "component: backup" <<<"$(doc NetworkPolicy garage <<<"$bk")" || fail "garage must admit the backup job"
lan=$(helm template rel "$CHART" "${BK[@]}" --set 'backup.offsite.cidrs={192.168.1.20/32}',backup.offsite.port=9000 | doc NetworkPolicy backup)
grep -qF "192.168.1.20/32" <<<"$lan" && grep -qF "port: 9000" <<<"$lan" || fail "LAN off-site target not honoured"
if helm template rel "$CHART" --set backup.enabled=true >/dev/null 2>&1; then fail "backup without an off-site target should fail"; fi
if helm template rel "$CHART" --set backup.enabled=true,backup.offsite.endpoint=e,backup.offsite.bucket=b >/dev/null 2>&1; then fail "backup without an off-site secret should fail"; fi
if helm template rel "$CHART" "${BK[@]}" --set postgres.mode=external,postgres.external.existingSecret=pg >/dev/null 2>&1; then fail "backup with external Postgres should fail"; fi
# The scripts in the ConfigMap are the files in scripts/backup (a symlink to the chart's copy).
[ "$(readlink scripts/backup)" = ../deploy/helm/trigram/files/backup ] || fail "scripts/backup must link to the chart's files/backup"
for f in lib dump ship restore; do grep -qF "$(sed -n 2p "$CHART/files/backup/$f.sh")" <<<"$(doc ConfigMap backup-scripts <<<"$bk")" || fail "$f.sh missing from the ConfigMap"; done
# The homelab values (TRI-116): what Argo CD renders. The CRD (CNPG Cluster) has no schema here, so missing schemas are skipped; chart-lint
# enforces the AppProject and pod-security rules (no cluster-scoped kinds, no Secret, restricted pods, limits). The digest rule is advisory
# until the homelab agent pins the database image (TODO-digest in values-homelab.yaml).
HL=(-f "$CHART/values-homelab.yaml")
helm template rel "$CHART" "${HL[@]}" | kubeconform -strict -summary -ignore-missing-schemas -kubernetes-version 1.31.0
helm template rel "$CHART" "${HL[@]}" | node scripts/chart-lint.mjs --homelab
if digest=$(helm template rel "$CHART" "${HL[@]}" | node scripts/chart-lint.mjs --require-digest 2>&1); then :; else echo "note: $digest" | grep digest || true; fi
hl=$(helm template rel "$CHART" "${HL[@]}")
cl=$(awk -v RS='\n---\n' '$0 ~ "kind: Cluster\n"' <<<"$hl")
grep -qF "Prune=false,Delete=false" <<<"$cl" || fail "CNPG Cluster must not be pruned or deleted by Argo CD"
grep -A1 "name: DATABASE_URL" <<<"$hl" | grep -qF 'name: trigram-db-app, key: uri' || fail "app must read DATABASE_URL from trigram-db-app"
grep -qF "maxUnavailable: 0" <<<"$hl" || fail "app rollout must keep maxUnavailable 0"
grep -qF "cnpg-system" <<<"$hl" && grep -qF "port: 9187" <<<"$hl" || fail "database policy lacks the operator and monitoring rules"
grep -qE "kind: (PersistentVolumeClaim|StatefulSet|CronJob)" <<<"$hl" && fail "homelab values must not render the chart's own Postgres, Garage or backup"
# Cloudflare R2 (homelab): Garage off, buckets named, the endpoint read from the Secret's optional S3_ENDPOINT, and the app and optimizer may reach
# public addresses on 443 only (a private range is excepted), never a Garage port.
grep -qF 'secretKeyRef: { name: trigram-s3, key: S3_ENDPOINT, optional: true }' <<<"$hl" || fail "app must take S3_ENDPOINT from the Secret (optional)"
for want in 'name: S3_BUCKET, value: "trigram-uploads"' 'name: S3_REGION, value: "auto"' 'name: MEDIA_BUCKET, value: "trigram-media"'; do grep -qF "$want" <<<"$hl" || fail "homelab lacks $want"; done
hopt=$(helm template rel "$CHART" "${HL[@]}" | doc Deployment optimizer)
grep -c secretKeyRef <<<"$hopt" | grep -qx 1 && grep -qF 'key: S3_ENDPOINT, optional: true' <<<"$hopt" || fail "optimizer may read only S3_ENDPOINT from the Secret"
hpol=$(helm template rel "$CHART" "${HL[@]}" | doc NetworkPolicy optimizer)
hegress=$(sed -n '/^  egress:/,$p' <<<"$hpol")
for want in "port: 443" "port: 53" 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16; do grep -qF "$want" <<<"$hegress" || fail "homelab optimizer egress lacks $want"; done
grep -qE "port: (3900|5432|8080)" <<<"$hegress" && fail "homelab optimizer egress allows an internal port"
if helm template rel "$CHART" --set postgres.mode=cnpg >/dev/null 2>&1; then fail "cnpg without an image should fail"; fi
if helm template rel "$CHART" --set postgres.mode=bogus >/dev/null 2>&1; then fail "an unknown postgres.mode should fail"; fi
echo "chart ok"
