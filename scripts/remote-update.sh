#!/usr/bin/env bash
# Updates DrawTrail on another machine over SSH: runs scripts/update.sh there.
# This is how the MacBook updates the Mac mini.
#
# usage: scripts/remote-update.sh <ssh-host> [repo-path]
#
#   ssh-host    anything ssh accepts: a host from ~/.ssh/config, user@host, a Tailscale name
#   repo-path   the DrawTrail checkout on that machine, absolute or relative to the home
#               directory there (default: drawtrail)
#
# Needs Remote Login (SSH) enabled on the other machine and the checkout, Rust and Bun
# installed there. Push your changes first: the other machine pulls from the remote.
set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
fi
case "$1" in
  -h | --help) sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
  -*) echo "drawtrail: error: the first argument is the ssh host" >&2; exit 2 ;;
esac

host="$1"
repo="${2:-drawtrail}"

# The path travels as an argument to a shell on the other side, quoted for it.
quoted="'$(printf '%s' "$repo" | sed "s/'/'\\\\''/g")'"
echo "drawtrail: updating $host ($repo)"
# shellcheck disable=SC2029
ssh "$host" "cd $quoted && exec bash ./scripts/update.sh"
