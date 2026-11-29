#!/usr/bin/env bash
# Removes the DrawTrail service and its installed files from this Mac.
# The library (database and originals), its backups and the logs are never touched.
#
# usage: scripts/uninstall.sh [--no-service] [--keep-config]
#
#   --no-service   do not touch launchd (the installation was made with --no-service)
#   --keep-config  leave config.env in place
set -euo pipefail

# shellcheck source=scripts/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

do_service=1
keep_config=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-service) do_service=0; shift ;;
    --keep-config) keep_config=1; shift ;;
    -h | --help) sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1 (see --help)" ;;
  esac
done

library="$(library_dir)"

if [ "$do_service" -eq 1 ]; then
  service_remove
  say "service $LABEL removed"
fi

# Only what install.sh put there, by name: never a blanket removal of the prefix.
rm -rf "${PREFIX:?}/versions"
rm -f "$PREFIX/current" "$PREFIX/previous" "$PREFIX/run.sh" "$GENERATED_PLIST"
if [ "$keep_config" -eq 0 ]; then
  rm -f "$CONFIG"
fi
rmdir "$PREFIX" 2>/dev/null || true

say "application files removed from $PREFIX"
say "kept: the library at $library, its backups, and the logs in $LOG_DIR"
