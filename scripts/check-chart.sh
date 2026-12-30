#!/usr/bin/env bash
# Lints the Helm chart and validates what it renders against the Kubernetes schemas, for the default and the variant settings.
set -euo pipefail
cd "$(dirname "$0")/.."
CHART=deploy/helm/trigram
helm lint "$CHART"
for args in \
  "" \
  "--set cloudflared.enabled=true,cloudflared.tokenSecret.name=cf,ingress.enabled=true,ingress.host=x.example,ingress.tls.enabled=true,ingress.tls.secretName=tls" \
  "--set garage.enabled=false,s3.endpoint=https://s3.example,s3.existingSecret=s3s,postgres.enabled=false,postgres.external.existingSecret=pg,networkPolicy.enabled=false"; do
  # shellcheck disable=SC2086
  helm template rel "$CHART" $args | kubeconform -strict -summary -kubernetes-version 1.31.0
done
# A bad combination must fail loudly, not render something broken.
if helm template rel "$CHART" --set garage.enabled=false >/dev/null 2>&1; then echo "garage off without an external S3 should fail" >&2; exit 1; fi
if helm template rel "$CHART" --set cloudflared.enabled=true >/dev/null 2>&1; then echo "tunnel without a token secret should fail" >&2; exit 1; fi
echo "chart ok"
