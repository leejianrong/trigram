#!/usr/bin/env bash
# Lints the Helm chart and validates what it renders against the Kubernetes schemas, for the default and the variant settings.
set -euo pipefail
cd "$(dirname "$0")/.."
CHART=deploy/helm/trigram
helm lint "$CHART"
for args in \
  "" \
  "--set cloudflared.enabled=true,cloudflared.tokenSecret.name=cf,ingress.enabled=true,ingress.host=x.example,ingress.tls.enabled=true,ingress.tls.secretName=tls" \
  "--set garage.enabled=false,s3.endpoint=https://s3.example,s3.existingSecret=s3s,postgres.enabled=false,postgres.external.existingSecret=pg,networkPolicy.enabled=false" \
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
ts=$(helm template rel "$CHART" --set turnstile.siteKey=site123,turnstile.secret.name=ts | awk -v RS='\n---\n' '$0 ~ "kind: Deployment\n" && $0 ~ "component: app\n"')
grep -qF 'name: TURNSTILE_SITE_KEY, value: "site123"' <<<"$ts" || fail "app lacks TURNSTILE_SITE_KEY"
grep -A1 'name: TURNSTILE_SECRET' <<<"$ts" | grep -qF 'secretKeyRef: { name: "ts", key: "secret" }' || fail "TURNSTILE_SECRET must come from a secretKeyRef"
echo "chart ok"
