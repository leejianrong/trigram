#!/bin/sh
# Init container (postgres image): custom-format dump of the app database into $BACKUP_DIR. Read-only on the database.
# Connection comes from the standard PGHOST, PGUSER, PGDATABASE and PGPASSWORD variables.
set -eu
dir="${BACKUP_DIR:-/backup}"
name="trigram-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump -Fc --no-owner -f "$dir/$name.part"
# A dump that pg_restore cannot list is not a backup: fail now so the job goes red instead of shipping it.
pg_restore --list "$dir/$name.part" > /dev/null
mv "$dir/$name.part" "$dir/$name"
echo "backup: dumped $name ($(wc -c < "$dir/$name") bytes)"
