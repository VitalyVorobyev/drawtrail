#!/usr/bin/env bash
# Shared by install.sh, update.sh and uninstall.sh. Sourced, not run.
# Works with the bash 3.2 that ships with macOS.
#
# Everything installed lives under one prefix:
#
#   <prefix>/versions/<version>/bin/drawtrail-server
#   <prefix>/versions/<version>/web/            the built web app
#   <prefix>/current  -> versions/<version>     what the service runs
#   <prefix>/previous -> versions/<version>     what it ran before the last update
#   <prefix>/config.env                         settings; written once, then yours
#   <prefix>/run.sh                             what launchd starts
#   <prefix>/<label>.plist                      the generated LaunchAgent
#
# The library is not under the prefix and no script here ever removes it.

LABEL="dev.drawtrail.server"
PREFIX="${DRAWTRAIL_PREFIX:-$HOME/Library/Application Support/DrawTrail}"
LOG_DIR="${DRAWTRAIL_LOG_DIR:-$HOME/Library/Logs/DrawTrail}"
AGENTS_DIR="${DRAWTRAIL_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
CONFIG="$PREFIX/config.env"
GENERATED_PLIST="$PREFIX/$LABEL.plist"
INSTALLED_PLIST="$AGENTS_DIR/$LABEL.plist"
KEEP_VERSIONS="${DRAWTRAIL_KEEP_VERSIONS:-3}"
# Read by update.sh.
# shellcheck disable=SC2034
KEEP_BACKUPS="${DRAWTRAIL_KEEP_BACKUPS:-10}"
HEALTH_TIMEOUT_SECS="${DRAWTRAIL_HEALTH_TIMEOUT_SECS:-60}"

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# A shell started by launchd or by ssh has a short PATH; the toolchains live here.
PATH="$HOME/.cargo/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export PATH

say() {
  printf 'drawtrail: %s\n' "$*"
}

die() {
  printf 'drawtrail: error: %s\n' "$*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is not installed or not on PATH"
}

# Quotes a value for a file that a shell will source.
shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

# Prints one setting from config.env, or nothing.
config_get() {
  [ -f "$CONFIG" ] || return 0
  (
    set -a
    # shellcheck disable=SC1090
    . "$CONFIG"
    set +a
    eval "printf '%s' \"\${$1:-}\""
  )
}

library_dir() {
  local dir
  dir="$(config_get DRAWTRAIL_LIBRARY)"
  printf '%s' "${dir:-$HOME/DrawTrail/library}"
}

health_url() {
  if [ -n "${DRAWTRAIL_HEALTH_URL:-}" ]; then
    printf '%s' "$DRAWTRAIL_HEALTH_URL"
    return
  fi
  local addr
  addr="$(config_get DRAWTRAIL_ADDR)"
  addr="${addr:-127.0.0.1:4780}"
  # A server listening on every interface is reached through loopback.
  case "$addr" in
    0.0.0.0:*) addr="127.0.0.1:${addr#0.0.0.0:}" ;;
  esac
  printf 'http://%s/api/health' "$addr"
}

# Waits until the server answers its health check. Fails after HEALTH_TIMEOUT_SECS.
wait_healthy() {
  local url waited=0
  url="$(health_url)"
  while [ "$waited" -lt "$HEALTH_TIMEOUT_SECS" ]; do
    if curl -fsS --max-time 2 "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

# Builds the release binary and the web app in the repository.
build() {
  need cargo
  need bun
  say "building the server (release)"
  (cd "$REPO" && cargo build --release --locked -p drawtrail-server)
  say "building the web app"
  (cd "$REPO" && bun install --frozen-lockfile && bun run build)
}

built_binary() {
  printf '%s' "$REPO/target/release/drawtrail-server"
}

# Copies what was built into a new version directory and prints its name.
install_version() {
  local binary web version target
  binary="$(built_binary)"
  web="$REPO/apps/web/dist"
  [ -x "$binary" ] || die "no built server at $binary (run without --no-build)"
  [ -f "$web/index.html" ] || die "no built web app at $web (run without --no-build)"
  version="$(date +%Y%m%d-%H%M%S)-$(cd "$REPO" && git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  target="$PREFIX/versions/$version"
  mkdir -p "$target/bin"
  cp "$binary" "$target/bin/drawtrail-server"
  cp -R "$web" "$target/web"
  printf '%s' "$version"
}

current_version() {
  if [ -L "$PREFIX/current" ]; then
    basename "$(readlink "$PREFIX/current")"
  fi
}

previous_version() {
  if [ -L "$PREFIX/previous" ]; then
    basename "$(readlink "$PREFIX/previous")"
  fi
}

# Points `current` at a version. With "remember", the version it replaces becomes `previous`.
activate() {
  local version="$1" was
  [ -d "$PREFIX/versions/$version" ] || die "version $version is not installed"
  was="$(current_version)"
  if [ "${2:-}" = "remember" ] && [ -n "$was" ] && [ "$was" != "$version" ]; then
    ln -sfn "versions/$was" "$PREFIX/previous"
  fi
  ln -sfn "versions/$version" "$PREFIX/current"
}

# Removes old versions, keeping the newest KEEP_VERSIONS and whatever is current or previous.
prune_versions() {
  local keep_a keep_b count=0 name
  keep_a="$(current_version)"
  keep_b="$(previous_version)"
  [ -d "$PREFIX/versions" ] || return 0
  # Version names start with a timestamp, so reverse name order is newest first.
  while IFS= read -r name; do
    count=$((count + 1))
    if [ "$count" -le "$KEEP_VERSIONS" ] || [ "$name" = "$keep_a" ] || [ "$name" = "$keep_b" ]; then
      continue
    fi
    rm -rf "${PREFIX:?}/versions/${name:?}"
  done <<EOF
$(find "$PREFIX/versions" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | sort -r)
EOF
}

# Writes what launchd starts: read the settings, run the current version.
write_runner() {
  cat >"$PREFIX/run.sh" <<'EOF'
#!/bin/bash
# Started by launchd (see the LaunchAgent next to this file). Written by install.sh.
set -euo pipefail
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
set -a
# shellcheck disable=SC1091
. "$here/config.env"
set +a
cd "$here"
exec "$here/current/bin/drawtrail-server"
EOF
  chmod 700 "$PREFIX/run.sh"
}

# Writes config.env unless there is one already. Arguments: role, primary URL, library, address, allowed hosts.
write_config() {
  local role="$1" primary_url="$2" library="$3" addr="$4" allowed_hosts="${5:-}"
  if [ -f "$CONFIG" ]; then
    say "keeping the existing settings in $CONFIG"
    return 0
  fi
  {
    echo "# DrawTrail settings, read at every start of the service."
    echo "# Written once by scripts/install.sh; edit freely, then restart the service."
    echo
    echo "# primary: the one writable library. replica: a read-only copy of a primary."
    echo "DRAWTRAIL_ROLE=$(shell_quote "$role")"
    echo "# Where the library lives: the database and every original."
    echo "DRAWTRAIL_LIBRARY=$(shell_quote "$library")"
    echo "# Loopback by default, with Cloudflare Tunnel in front (docs/DEPLOYMENT.md)."
    echo "DRAWTRAIL_ADDR=$(shell_quote "$addr")"
    echo "# The built web app of the installed version."
    echo "DRAWTRAIL_WEB_DIR=$(shell_quote "$PREFIX/current/web")"
    echo "# Extra host names allowed besides localhost, IPs and *.local (comma-separated)."
    if [ -n "$allowed_hosts" ]; then
      echo "DRAWTRAIL_ALLOWED_HOSTS=$(shell_quote "$allowed_hosts")"
    else
      echo "#DRAWTRAIL_ALLOWED_HOSTS='drawtrail.vitavision.dev'"
    fi
    echo "# Optional: comma-separated Cloudflare Access emails allowed to add/edit drawings."
    echo "# When set, all other visitors are strictly read-only (direct localhost stays writable)."
    echo "#DRAWTRAIL_WRITER_EMAILS='parent@example.com,artist@example.com'"
    echo "# Optional: Cloudflare Access service token Client IDs allowed to write (full API)."
    echo "#DRAWTRAIL_WRITER_SERVICE_TOKENS=''"
    echo "# Optional: Cloudflare Access service token Client IDs allowed only to upload (e.g. iOS Shortcut)."
    echo "#DRAWTRAIL_UPLOAD_SERVICE_TOKENS=''"
    echo "# Optional: Cloudflare Access service token Client IDs allowed only to sync (Mac mini replica)."
    echo "#DRAWTRAIL_REPLICA_SERVICE_TOKENS=''"
    echo "# Optional (recommended behind Cloudflare Access): verify Cf-Access-Jwt-Assertion RS256 JWTs."
    echo "#DRAWTRAIL_CF_ACCESS_TEAM=''"
    echo "#DRAWTRAIL_CF_ACCESS_AUD=''"
    echo "# For a replica: the address of the primary, seconds between pulls, and optional"
    echo "# Cloudflare Access service token headers (keep this file mode 600)."
    if [ "$role" = "replica" ]; then
      echo "DRAWTRAIL_PRIMARY_URL=$(shell_quote "$primary_url")"
      echo "DRAWTRAIL_SYNC_INTERVAL_SECS='300'"
      echo "#DRAWTRAIL_CF_ACCESS_CLIENT_ID=''"
      echo "#DRAWTRAIL_CF_ACCESS_CLIENT_SECRET=''"
    else
      echo "#DRAWTRAIL_PRIMARY_URL='https://drawtrail.vitavision.dev'"
      echo "#DRAWTRAIL_SYNC_INTERVAL_SECS='300'"
      echo "#DRAWTRAIL_CF_ACCESS_CLIENT_ID=''"
      echo "#DRAWTRAIL_CF_ACCESS_CLIENT_SECRET=''"
    fi
  } >"$CONFIG"
  chmod 600 "$CONFIG"
  say "wrote settings to $CONFIG"
}

# Writes the LaunchAgent definition under the prefix.
write_plist() {
  cat >"$GENERATED_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(xml_escape "$PREFIX/run.sh")</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$PREFIX")</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG_DIR/server.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG_DIR/server.err.log")</string>
</dict>
</plist>
EOF
}

service_domain() {
  printf 'gui/%s' "$(id -u)"
}

require_launchd() {
  [ "$(uname -s)" = "Darwin" ] || die "the service is a macOS LaunchAgent; on other systems use --no-service"
  need launchctl
}

service_loaded() {
  launchctl print "$(service_domain)/$LABEL" >/dev/null 2>&1
}

# Installs the LaunchAgent and (re)loads it.
service_install() {
  require_launchd
  mkdir -p "$AGENTS_DIR" "$LOG_DIR"
  cp "$GENERATED_PLIST" "$INSTALLED_PLIST"
  if service_loaded; then
    launchctl bootout "$(service_domain)/$LABEL" || true
  fi
  launchctl bootstrap "$(service_domain)" "$INSTALLED_PLIST"
}

# Restarts the running service so that it picks up `current`.
service_restart() {
  require_launchd
  if service_loaded; then
    launchctl kickstart -k "$(service_domain)/$LABEL"
  else
    service_install
  fi
}

service_remove() {
  require_launchd
  if service_loaded; then
    launchctl bootout "$(service_domain)/$LABEL" || true
  fi
  rm -f "$INSTALLED_PLIST"
}
