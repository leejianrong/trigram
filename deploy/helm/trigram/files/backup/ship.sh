#!/bin/sh
# Main container (rclone image): upload the dump, prune old dumps, then copy the Garage buckets to the off-site target.
# Copies, never syncs: a bucket emptied by mistake or by an attacker does not empty the backup. The off-site bucket only grows; see docs/backup.md.
set -eu
. "$(dirname "$0")/lib.sh"
need OFFSITE_BUCKET
need OFFSITE_ENDPOINT
need OFFSITE_ACCESS_KEY_ID
need OFFSITE_SECRET_ACCESS_KEY
rclone_env
dir="${BACKUP_DIR:-/backup}"
dest="offsite:$OFFSITE_BUCKET/${OFFSITE_PREFIX:-trigram}"

found=0
for f in "$dir"/trigram-*.dump; do
  [ -f "$f" ] || continue
  found=1
  name=$(basename "$f")
  rclone copyto "$f" "$dest/postgres/$name"
  # Prune only once the new dump is confirmed off-site.
  rclone lsf "$dest/postgres/" | grep -qxF "$name" || die "$name is not on the off-site target after upload"
  echo "backup: $name uploaded"
done
[ "$found" = 1 ] || die "no dump found in $dir"

rclone lsf "$dest/postgres/" > "$dir/list"
prune_keep "${BACKUP_RETENTION:-14}" < "$dir/list" > "$dir/old"
while read -r old; do
  rclone deletefile "$dest/postgres/$old"
  echo "backup: pruned $old"
done < "$dir/old"

# BACKUP_BUCKETS is comma separated (uploads,media).
if [ -n "${BACKUP_BUCKETS:-}" ]; then
  need GARAGE_ENDPOINT
  need S3_ACCESS_KEY_ID
  need S3_SECRET_ACCESS_KEY
  for b in $(echo "$BACKUP_BUCKETS" | tr ',' ' '); do
    rclone copy "garage:$b" "$dest/garage/$b" --transfers 4 --checksum
    echo "backup: bucket $b copied"
  done
fi
echo "backup: done"
