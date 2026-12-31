#!/usr/bin/env bash
# Uploads seed/out/* and seed/manifest.json to the trigram-seed R2 bucket (remote). Needs `wrangler login`.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
BUCKET=${BUCKET:-trigram-seed}
ct() { case "$1" in *.glb) echo model/gltf-binary;; *.spz) echo application/octet-stream;; *.webp) echo image/webp;; *.json) echo application/json;; *) echo application/octet-stream;; esac; }
for f in $(jq -r '.[]|.file,.poster' seed/manifest.json); do
  npx wrangler r2 object put "$BUCKET/$f" --file "seed/out/$f" --content-type "$(ct "$f")" --cache-control "public, max-age=31536000, immutable" --remote >/dev/null
  echo "uploaded $f"
done
npx wrangler r2 object put "$BUCKET/manifest.json" --file seed/manifest.json --content-type application/json --cache-control "public, max-age=60, stale-while-revalidate=300" --remote >/dev/null
echo "uploaded manifest.json"
