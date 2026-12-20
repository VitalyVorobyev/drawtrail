#!/usr/bin/env bash
# Builds DrawTrail and installs it as a per-user service on this Mac.
# Safe to run again: settings are kept, a new version is installed next to the old ones.
#
# usage: scripts/install.sh [--role primary|replica] [--primary-url URL]
#                           [--library DIR] [--addr HOST:PORT] [--allowed-hosts HOSTS]
#                           [--no-build] [--no-service]
#
#   --role           primary (default) or replica; also DRAWTRAIL_ROLE
#   --primary-url    for a replica: the primary's address; also DRAWTRAIL_PRIMARY_URL
#   --library        library directory (default ~/DrawTrail/library)
#   --addr           listen address (default 127.0.0.1:4780)
#   --allowed-hosts  extra comma-separated Host names (for example drawtrail.vitavision.dev);
#                    also DRAWTRAIL_ALLOWED_HOSTS
#   --no-build       install what is already built in the repository
#   --no-service     install the files only: no LaunchAgent, nothing started
#
# Role, primary URL, library, address and allowed hosts are written to config.env only when
# that file does not exist yet. Afterwards edit the file. DRAWTRAIL_PREFIX moves the whole
# installation (default ~/Library/Application Support/DrawTrail). See docs/DEPLOYMENT.md.
set -euo pipefail
umask 077

# shellcheck source=scripts/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

role="${DRAWTRAIL_ROLE:-primary}"
primary_url="${DRAWTRAIL_PRIMARY_URL:-}"
allowed_hosts="${DRAWTRAIL_ALLOWED_HOSTS:-}"
library="$HOME/DrawTrail/library"
addr="127.0.0.1:4780"
do_build=1
do_service=1

while [ "$#" -gt 0 ]; do
  case "$1" in
    --role) role="${2:?--role needs a value}"; shift 2 ;;
    --primary-url) primary_url="${2:?--primary-url needs a value}"; shift 2 ;;
    --library) library="${2:?--library needs a value}"; shift 2 ;;
    --addr) addr="${2:?--addr needs a value}"; shift 2 ;;
    --allowed-hosts) allowed_hosts="${2:?--allowed-hosts needs a value}"; shift 2 ;;
    --no-build) do_build=0; shift ;;
    --no-service) do_service=0; shift ;;
    -h | --help) sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1 (see --help)" ;;
  esac
done

case "$role" in
  primary) ;;
  replica)
    if [ ! -f "$CONFIG" ]; then
      case "$primary_url" in
        http://* | https://*) ;;
        *) die "a replica needs --primary-url http(s)://..." ;;
      esac
    fi
    ;;
  *) die "--role must be primary or replica" ;;
esac
if [ "$do_service" -eq 1 ]; then
  require_launchd
  need curl
fi

if [ "$do_build" -eq 1 ]; then
  build
fi

mkdir -p "$PREFIX/versions"
version="$(install_version)"
say "installed version $version"
write_config "$role" "$primary_url" "$library" "$addr" "$allowed_hosts"
write_runner
write_plist
activate "$version" remember
prune_versions

if [ "$do_service" -eq 0 ]; then
  say "files installed under $PREFIX; no service was installed or started (--no-service)"
  exit 0
fi

service_install
say "service $LABEL loaded; waiting for $(health_url)"
if wait_healthy; then
  say "running. Library: $(library_dir). Logs: $LOG_DIR"
else
  die "the server did not answer within $HEALTH_TIMEOUT_SECS s; see $LOG_DIR/server.err.log"
fi
