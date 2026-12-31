#!/bin/sh
# Restore from the off-site target. Run from a workstation or a toolbox pod that has rclone and pg_restore and can reach the new cluster
# (kubectl port-forward). Steps are in docs/backup.md. Nothing runs without a plan: use --dry-run first.
#
#   restore.sh [--dry-run] [--db-only | --buckets-only] [--dump trigram-<timestamp>.dump]
#
# Environment: OFFSITE_ENDPOINT, OFFSITE_BUCKET, OFFSITE_ACCESS_KEY_ID, OFFSITE_SECRET_ACCESS_KEY, [OFFSITE_PREFIX, OFFSITE_REGION]
#   database: RESTORE_DATABASE_URL (an empty or scratch database, never the live one)
#   buckets:  GARAGE_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, [RESTORE_BUCKETS=uploads,media]
set -eu
. "$(dirname "$0")/lib.sh"
dry=0; do_db=1; do_buckets=1; dump=latest
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --db-only) do_buckets=0 ;;
    --buckets-only) do_db=0 ;;
    --dump) [ $# -ge 2 ] || die "--dump needs a name"; dump="$2"; shift ;;
    *) die "unknown option $1" ;;
  esac
  shift
done
case "$dump" in latest|trigram-????????T??????Z.dump) ;; *) die "--dump must be latest or trigram-<timestamp>.dump" ;; esac
need OFFSITE_BUCKET
need OFFSITE_ENDPOINT
prefix="${OFFSITE_PREFIX:-trigram}"
src="offsite:$OFFSITE_BUCKET/$prefix"
buckets="${RESTORE_BUCKETS:-uploads,media}"
# Print a URL without its credentials.
redact() { echo "$1" | sed 's#//[^/@]*@#//***@#'; }

if [ "$do_db" = 1 ]; then need RESTORE_DATABASE_URL; fi
if [ "$do_buckets" = 1 ]; then need GARAGE_ENDPOINT; fi

echo "restore plan"
echo "  source: $OFFSITE_ENDPOINT bucket $OFFSITE_BUCKET prefix $prefix"
if [ "$do_db" = 1 ]; then
  echo "  1. database: pg_restore $dump from $src/postgres/ into $(redact "$RESTORE_DATABASE_URL") (--clean --if-exists --no-owner)"
fi
if [ "$do_buckets" = 1 ]; then
  for b in $(echo "$buckets" | tr ',' ' '); do echo "  2. bucket $b: copy $src/garage/$b/ to $GARAGE_ENDPOINT"; done
fi
if [ "$dry" = 1 ]; then echo "dry run: nothing was changed"; exit 0; fi

need OFFSITE_ACCESS_KEY_ID
need OFFSITE_SECRET_ACCESS_KEY
rclone_env
if [ "$do_db" = 1 ]; then
  if [ "$dump" = latest ]; then
    dump=$(rclone lsf "$src/postgres/" | grep -E '^trigram-[0-9]{8}T[0-9]{6}Z\.dump$' | sort | tail -n 1 || true)
    [ -n "$dump" ] || die "no dump found under $src/postgres/"
  fi
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  rclone copyto "$src/postgres/$dump" "$tmp/$dump"
  pg_restore --list "$tmp/$dump" > /dev/null || die "$dump is not a readable dump"
  pg_restore --clean --if-exists --no-owner --dbname "$RESTORE_DATABASE_URL" "$tmp/$dump"
  echo "restore: database restored from $dump"
fi
if [ "$do_buckets" = 1 ]; then
  need S3_ACCESS_KEY_ID
  need S3_SECRET_ACCESS_KEY
  for b in $(echo "$buckets" | tr ',' ' '); do
    rclone copy "$src/garage/$b" "garage:$b" --transfers 4 --checksum
    echo "restore: bucket $b restored"
  done
fi
echo "restore: done"
