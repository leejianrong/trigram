# Shared by the backup and restore scripts. POSIX sh: the images are Alpine (busybox ash). No pipelines whose failure matters.

die() { echo "backup: $*" >&2; exit 1; }
need() { eval "v=\${$1:-}"; [ -n "$v" ] || die "$1 is required"; }

# rclone is configured entirely from the environment, so no config file (and no secret on disk) exists.
# OFFSITE_* describe the second location; GARAGE_ENDPOINT plus S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY describe the in-cluster Garage.
rclone_env() {
  export RCLONE_CONFIG=/dev/null
  export RCLONE_CONFIG_OFFSITE_TYPE=s3 RCLONE_CONFIG_OFFSITE_PROVIDER=Other
  export RCLONE_CONFIG_OFFSITE_ENDPOINT="${OFFSITE_ENDPOINT:-}"
  export RCLONE_CONFIG_OFFSITE_REGION="${OFFSITE_REGION:-}"
  export RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID="${OFFSITE_ACCESS_KEY_ID:-}"
  export RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY="${OFFSITE_SECRET_ACCESS_KEY:-}"
  export RCLONE_CONFIG_GARAGE_TYPE=s3 RCLONE_CONFIG_GARAGE_PROVIDER=Other
  export RCLONE_CONFIG_GARAGE_ENDPOINT="${GARAGE_ENDPOINT:-}"
  export RCLONE_CONFIG_GARAGE_REGION="${S3_REGION:-garage}"
  export RCLONE_CONFIG_GARAGE_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:-}"
  export RCLONE_CONFIG_GARAGE_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:-}"
}

# Reads dump names (trigram-<UTC timestamp>.dump, one per line) on stdin and prints the ones to delete: everything but the newest $1.
# Names sort by time because the timestamp is fixed-width. Anything not shaped like a dump is never printed, so a stray file is never deleted.
prune_keep() {
  keep="$1"
  case "$keep" in ''|*[!0-9]*) die "retention must be a whole number" ;; esac
  [ "$keep" -ge 1 ] || die "retention must be at least 1"
  names=""
  while read -r n || [ -n "$n" ]; do
    case "$n" in trigram-????????T??????Z.dump) names="$names$n
" ;; esac
  done
  total=$(printf %s "$names" | grep -c . || true)
  [ "$total" -gt "$keep" ] || return 0
  printf %s "$names" | sort | head -n "$((total - keep))"
}
