#!/usr/bin/env bash
# Updates an installed DrawTrail to the latest commit of this checkout's branch:
# pull, build, snapshot the database, install, restart, check, and go back if it fails.
#
# usage: scripts/update.sh [--no-pull] [--no-build] [--no-service] [--no-health-check]
#
#   --no-pull          use the checkout as it is
#   --no-build         install what is already built in the repository
#   --no-service       do not restart the LaunchAgent (the server is run some other way)
#   --no-health-check  do not wait for the server after the restart
#
# The database snapshot goes to backups/ next to the library directory; the newest
# DRAWTRAIL_KEEP_BACKUPS (default 10) are kept. If the new version does not answer its
# health check, the previous version is put back and the script fails. A version that
# changed the database layout before failing cannot be undone by the old program alone:
# the message then names the snapshot to put back. See docs/DEPLOYMENT.md.
set -euo pipefail
umask 077

# shellcheck source=scripts/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

do_pull=1
do_build=1
do_service=1
do_health=1
original_args=("$@")

while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-pull) do_pull=0; shift ;;
    --no-build) do_build=0; shift ;;
    --no-service) do_service=0; shift ;;
    --no-health-check) do_health=0; shift ;;
    -h | --help) sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1 (see --help)" ;;
  esac
done

[ -f "$CONFIG" ] || die "nothing is installed under $PREFIX; run scripts/install.sh first"
[ -n "$(current_version)" ] || die "no current version under $PREFIX; run scripts/install.sh first"
if [ "$do_service" -eq 1 ]; then
  require_launchd
fi
if [ "$do_health" -eq 1 ]; then
  need curl
fi

if [ "$do_pull" -eq 1 ]; then
  need git
  say "pulling"
  (cd "$REPO" && git pull --ff-only)
  # The pull may have changed this very script: start over with the new one.
  exec bash "${BASH_SOURCE[0]}" --no-pull ${original_args[@]+"${original_args[@]}"}
fi

if [ "$do_build" -eq 1 ]; then
  build
fi

# A consistent copy of the database, taken while the old version is still running.
library="$(library_dir)"
backup=""
if [ -f "$library/drawtrail.sqlite" ]; then
  backups="$(dirname "$library")/backups"
  mkdir -p "$backups"
  chmod 700 "$backups"
  backup="$backups/drawtrail-$(date +%Y%m%d-%H%M%S).sqlite"
  DRAWTRAIL_LIBRARY="$library" "$(built_binary)" snapshot --out "$backup" >/dev/null \
    || die "could not snapshot the database; nothing was changed"
  chmod 600 "$backup"
  say "database snapshot: $backup"
  count=0
  while IFS= read -r old; do
    [ -n "$old" ] || continue
    count=$((count + 1))
    if [ "$count" -gt "$KEEP_BACKUPS" ]; then
      rm -f "$old"
    fi
  done <<EOF
$(find "$backups" -maxdepth 1 -type f -name 'drawtrail-*.sqlite' | sort -r)
EOF
else
  say "no database at $library yet; no snapshot taken"
fi

was="$(current_version)"
version="$(install_version)"
write_runner
write_plist
activate "$version" remember
say "installed version $version (was $was)"

restart() {
  if [ "$do_service" -eq 1 ]; then
    service_restart
  fi
}

restart
if [ "$do_health" -eq 0 ]; then
  prune_versions
  say "updated to $version; health check skipped"
  exit 0
fi

say "waiting for $(health_url)"
if wait_healthy; then
  prune_versions
  say "updated to $version and running"
  exit 0
fi

say "version $version did not answer within $HEALTH_TIMEOUT_SECS s; going back to $was"
activate "$was"
restart
if wait_healthy; then
  die "update failed; version $was is running again. The failed version is kept in $PREFIX/versions/$version"
fi
if [ -n "$backup" ]; then
  die "update failed and version $was does not start either. The database from before the update is $backup; see 'If an update fails' in docs/DEPLOYMENT.md"
fi
die "update failed and version $was does not start either; see $LOG_DIR/server.err.log"
