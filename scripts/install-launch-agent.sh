#!/usr/bin/env sh
set -eu

LABEL="local.omnifocus-mcp-bridge"

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
if [ "$#" -gt 1 ]; then
  echo "Usage: $0 [release-folder]" >&2
  exit 1
fi
if [ ! -x "$ROOT_DIR/omnifocus-mcp-bridge" ]; then
  ROOT_DIR="$ROOT_DIR/release/omnifocus-mcp-bridge"
fi
ROOT_DIR="${1:-$ROOT_DIR}"
if [ ! -x "$ROOT_DIR/omnifocus-mcp-bridge" ]; then
  echo "Missing release folder. Build it with mise run release, or pass a release-folder path." >&2
  exit 1
fi
ROOT_DIR="$(CDPATH= cd -- "$ROOT_DIR" && pwd)"
SOURCE_ROOT="$ROOT_DIR"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SERVICE_DIR="$HOME/Library/Application Support/omnifocus-mcp-bridge"
RELEASES_DIR="$SERVICE_DIR/releases"
LOG_DIR="$HOME/Library/Logs/omnifocus-mcp-bridge"
STDOUT_LOG="$LOG_DIR/out.log"
STDERR_LOG="$LOG_DIR/err.log"
GUI_DOMAIN="gui/$(id -u)"
SERVICE_PATH="$PATH"
NEW_RELEASE=""
NEW_CONFIG=""
OLD_ROOT=""
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
CONFIG_DIR="$CONFIG_HOME/omnifocus-mcp-bridge"
CONFIG_FILE="$CONFIG_DIR/config.env"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

render_plist() {
  cp "$ROOT_DIR/launchd/$LABEL.plist.template" "$STAGED_PLIST"
  plutil -replace Label -string "$LABEL" "$STAGED_PLIST"
  plutil -replace WorkingDirectory -string "$ROOT_DIR" "$STAGED_PLIST"
  plutil -remove ProgramArguments.0 "$STAGED_PLIST"
  plutil -insert ProgramArguments.0 -string "$BRIDGE_BIN" "$STAGED_PLIST"
  plutil -replace EnvironmentVariables.OMNIFOCUS_MCP_BRIDGE_ROOT -string "$ROOT_DIR" "$STAGED_PLIST"
  plutil -replace EnvironmentVariables.OMNIFOCUS_MCP_BRIDGE_READY_FILE -string "$ROOT_DIR/launch-agent-url" "$STAGED_PLIST"
  plutil -replace EnvironmentVariables.PATH -string "$SERVICE_PATH" "$STAGED_PLIST"
  plutil -replace EnvironmentVariables.XDG_CONFIG_HOME -string "$CONFIG_HOME" "$STAGED_PLIST"
  plutil -replace StandardOutPath -string "$STDOUT_LOG" "$STAGED_PLIST"
  plutil -replace StandardErrorPath -string "$STDERR_LOG" "$STAGED_PLIST"
}

run_with_service_config() (
  cd "$ROOT_DIR" || exit 1
  exec env -i HOME="$HOME" PATH="$SERVICE_PATH" XDG_CONFIG_HOME="$CONFIG_HOME" "$BRIDGE_BIN" "$@"
)

wait_for_service_removal() {
  attempts=0
  while :; do
    status=0
    launchctl print "$GUI_DOMAIN/$LABEL" >/dev/null 2>&1 || status=$?
    case "$status" in
      0) ;;
      # launchctl can report an absent service as ESRCH or a launchd error.
      3|113) return 0 ;;
      *)
        echo "Could not confirm $LABEL was unloaded (launchctl print exited $status)." >&2
        return 1
        ;;
    esac
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 10 ]; then
      echo "Timed out waiting for $LABEL to stop." >&2
      return 1
    fi
    sleep 1
  done
}

bootstrap_launch_agent() {
  attempts=0
  while ! launchctl bootstrap "$GUI_DOMAIN" "$PLIST"; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 5 ]; then
      echo "Failed to bootstrap $LABEL after $attempts attempts." >&2
      return 1
    fi
    sleep 1
  done
}

require_command launchctl
require_command plutil

if ! RELEASE_VERSION="$("$SOURCE_ROOT/omnifocus-mcp-bridge" --version)"; then
  echo "The bridge executable could not run. This release requires an Apple Silicon Mac." >&2
  exit 1
fi
case "$RELEASE_VERSION" in
  *[!A-Za-z0-9.+_-]*) RELEASE_VERSION="" ;;
esac
if ! printf '%s' "$RELEASE_VERSION" | grep -Eq '^[A-Za-z0-9.+_-]+\+[0-9a-f]{12}$'; then
  echo "The bridge executable reported an invalid release version." >&2
  exit 1
fi
case "$CONFIG_HOME" in
  /*) ;;
  *) echo "XDG_CONFIG_HOME must be an absolute path." >&2; exit 1 ;;
esac

mkdir -p "$RELEASES_DIR"
chmod 700 "$RELEASES_DIR"
LOCK_DIR="$SERVICE_DIR/.install.lock"
if ! mkdir "$LOCK_DIR"; then
  echo "Another install is running, or $LOCK_DIR is stale." >&2
  exit 1
fi
cleanup() {
  if [ -n "$NEW_RELEASE" ]; then rm -rf "$NEW_RELEASE"; fi
  if [ -n "$NEW_CONFIG" ]; then rm -f "$NEW_CONFIG"; fi
  rmdir "$LOCK_DIR"
}
trap cleanup EXIT

echo "Installing bridge $RELEASE_VERSION."
ROOT_DIR="$(mktemp -d "$RELEASES_DIR/$RELEASE_VERSION.XXXXXX")"
NEW_RELEASE="$ROOT_DIR"
BRIDGE_BIN="$ROOT_DIR/omnifocus-mcp-bridge"
STAGED_PLIST="$ROOT_DIR/launch-agent.plist"
for entry in omnifocus-mcp-bridge scripts launchd README.md .env.example package.json NODE-LICENSE.txt THIRD_PARTY_NOTICES.txt; do
  cp -R "$SOURCE_ROOT/$entry" "$ROOT_DIR/"
done

if [ -f "$PLIST" ]; then
  OLD_ROOT="$(plutil -extract EnvironmentVariables.OMNIFOCUS_MCP_BRIDGE_ROOT raw "$PLIST" 2>/dev/null || true)"
fi
if [ ! -e "$CONFIG_FILE" ] && [ ! -L "$CONFIG_FILE" ]; then
  MIGRATE_ENV=""
  if [ -n "$OLD_ROOT" ] && { [ -e "$OLD_ROOT/.env" ] || [ -L "$OLD_ROOT/.env" ]; }; then
    MIGRATE_ENV="$OLD_ROOT/.env"
  elif [ -e "$SOURCE_ROOT/.env" ] || [ -L "$SOURCE_ROOT/.env" ]; then
    MIGRATE_ENV="$SOURCE_ROOT/.env"
  fi
  if [ -n "$MIGRATE_ENV" ]; then
    if [ ! -f "$MIGRATE_ENV" ] || [ -L "$MIGRATE_ENV" ]; then
      echo "Previous .env must be a regular file." >&2
      exit 1
    fi
    "$BRIDGE_BIN" token --check-migration "$MIGRATE_ENV"
    mkdir -p -m 700 "$CONFIG_DIR"
    if [ -L "$CONFIG_DIR" ] || [ "$(stat -f '%u:%Lp' "$CONFIG_DIR")" != "$(id -u):700" ]; then
      echo "Config directory must be owned by the current user and have mode 0700. Symlinks are rejected." >&2
      exit 1
    fi
    umask 077
    NEW_CONFIG="$CONFIG_FILE"
    install -m 600 "$MIGRATE_ENV" "$CONFIG_FILE"
  fi
fi

# Validate and choose the mode from the installed agent's working directory.
TAILSCALE_SERVE="$(run_with_service_config token --check-launch-agent)"
if [ "$TAILSCALE_SERVE" = "true" ]; then
  require_command tailscale
  TAILSCALE_PATH="$(command -v tailscale)"
  SERVICE_PATH="$(dirname "$TAILSCALE_PATH"):$PATH"
fi
render_plist
plutil -lint "$STAGED_PLIST" >/dev/null

mkdir -p "$HOME/Library/LaunchAgents" "$SERVICE_DIR" "$LOG_DIR"
launchctl bootout "$GUI_DOMAIN/$LABEL" >/dev/null 2>&1 || true
wait_for_service_removal

cp "$STAGED_PLIST" "$PLIST"
NEW_RELEASE=""
NEW_CONFIG=""

echo "Starting $LABEL."
bootstrap_launch_agent
launchctl enable "$GUI_DOMAIN/$LABEL"
launchctl kickstart "$GUI_DOMAIN/$LABEL"
attempts=0
until launchctl print "$GUI_DOMAIN/$LABEL" | grep -q 'state = running'; do
  attempts=$((attempts + 1))
  if [ "$attempts" -ge 10 ]; then
    echo "Timed out waiting for $LABEL to run; previous releases were kept." >&2
    exit 1
  fi
  sleep 1
done

if ! run_with_service_config check --launch-agent; then
  echo "The LaunchAgent is installed, but verification failed. Previous releases were kept." >&2
  echo "Logs: $LOG_DIR" >&2
  exit 1
fi

for old_release in "$RELEASES_DIR"/*; do
  if [ "$old_release" != "$ROOT_DIR" ] && [ -d "$old_release" ] \
    && [ ! -L "$old_release" ] && [ -f "$old_release/package.json" ] \
    && { [ -x "$old_release/omnifocus-mcp-bridge" ] || [ -f "$old_release/dist/tailscale-start.js" ]; }; then
    rm -rf "$old_release"
  fi
done

echo "Installed and verified $LABEL."
echo "Release: $ROOT_DIR"
echo "Plist: $PLIST"
echo "Logs:  $LOG_DIR"
