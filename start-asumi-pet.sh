#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ELECTRON_BIN="$SCRIPT_DIR/node_modules/electron/dist/electron"
ENTRY="$SCRIPT_DIR/electron/pet-main.cjs"

if [ ! -d "$SCRIPT_DIR/dist" ]; then
  echo "Building static bundle first..."
  (cd "$SCRIPT_DIR" && npm run build)
fi

EXTRA_FLAGS=()
if [ -n "${WAYLAND_DISPLAY:-}" ]; then
  layer="${XDG_CACHE_HOME:-$HOME/.cache}/asumi-desktop-pet/pet-layer"
  if [[ -n "${NIRI_SOCKET:-}" && ( ! -x "$layer" || "$SCRIPT_DIR/electron/pet-layer.c" -nt "$layer" ) ]]; then
    bash "$SCRIPT_DIR/scripts/build-pet-layer.sh" || echo "Wayland overlay unavailable" >&2
  fi
  EXTRA_FLAGS+=(
    "--ozone-platform=wayland"
    "--enable-features=UseOzonePlatform"
    "--enable-transparent-visuals"
    "--enable-gpu-rasterization"
    "--enable-zero-copy"
    "--ignore-gpu-blocklist"
    "--class=asumi-desktop-pet"
  )
fi

unset ELECTRON_RUN_AS_NODE
PET_ARGS=(--standalone)
if [[ -n "${1:-}" ]]; then PET_ARGS+=("--character=$1"); fi
exec "$ELECTRON_BIN" "${EXTRA_FLAGS[@]}" "$ENTRY" "${PET_ARGS[@]}"
