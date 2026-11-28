#!/usr/bin/env sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"

mise run --cd "$ROOT_DIR" build

export OMNIFOCUS_MCP_BRIDGE_ROOT="$ROOT_DIR"
export OMNIFOCUS_MCP_TAILSCALE_SERVE=true
exec "$ROOT_DIR/scripts/omnifocus-mcp-bridge.sh" "$@"
