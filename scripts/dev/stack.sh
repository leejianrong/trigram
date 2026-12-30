#!/usr/bin/env bash
# Local Postgres + Garage in podman (or docker) for the integration tests and `npm run start:server`.
#   scripts/dev/stack.sh up     start both, create the bucket and key, write .stack.env
#   scripts/dev/stack.sh down   remove them
set -euo pipefail
RT=$(command -v podman || command -v docker)
PG_PORT=${PG_PORT:-55432}; S3_PORT=${S3_PORT:-53900}
cd "$(dirname "$0")/../.."
case "${1:-}" in
up)
  $RT rm -f trigram-pg trigram-garage >/dev/null 2>&1 || true
  $RT run -d --name trigram-pg -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=trigram -p 127.0.0.1:$PG_PORT:5432 docker.io/library/postgres:17-alpine >/dev/null
  TOML=$(mktemp)
  cat >"$TOML" <<CFG
metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "[::]:3901"
rpc_secret = "$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
[s3_api]
s3_region = "garage"
api_bind_addr = "[::]:3900"
[s3_web]
bind_addr = "[::]:3902"
root_domain = ".web.garage"
[admin]
api_bind_addr = "[::]:3903"
admin_token = "dev-admin-token"
CFG
  $RT run -d --name trigram-garage -v "$TOML:/etc/garage.toml:ro,Z" -p 127.0.0.1:$S3_PORT:3900 -p 127.0.0.1:${ADMIN_PORT:-53903}:3903 -p 127.0.0.1:${WEB_PORT:-53902}:3902 docker.io/dxflrs/garage:v1.0.1 >/dev/null
  AK="GK$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"; SK=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  npm run -s build:server
  GARAGE_ADMIN_URL=http://127.0.0.1:${ADMIN_PORT:-53903} GARAGE_ADMIN_TOKEN=dev-admin-token S3_ACCESS_KEY_ID=$AK S3_SECRET_ACCESS_KEY=$SK node dist-server/garage-bootstrap.js
  for i in $(seq 1 40); do $RT exec trigram-pg pg_isready -U postgres >/dev/null 2>&1 && break; sleep 0.5; done
  cat >.stack.env <<ENV
DATABASE_URL=postgres://postgres:dev@127.0.0.1:$PG_PORT/trigram
S3_ENDPOINT=http://127.0.0.1:$S3_PORT
S3_BUCKET=uploads
S3_ACCESS_KEY_ID=$AK
S3_SECRET_ACCESS_KEY=$SK
GARAGE_ADMIN_URL=http://127.0.0.1:${ADMIN_PORT:-53903}
GARAGE_ADMIN_TOKEN=dev-admin-token
ENV
  echo "stack is up; settings in .stack.env (load with: set -a; . ./.stack.env; set +a)"
  ;;
down) $RT rm -f trigram-pg trigram-garage >/dev/null 2>&1 || true; rm -f .stack.env ;;
*) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
