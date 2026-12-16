#!/usr/bin/env bash
set -eu
cd -- "$(dirname -- "$0")/.."
cache="${XDG_CACHE_HOME:-$HOME/.cache}/asumi-desktop-pet"
mkdir -p -- "$cache"
temp=$(mktemp "$cache/layer.XXXXXXXX")
trap 'rm -f -- "$temp"' EXIT
cc -O2 -Wall -Wextra electron/pet-layer.c -o "$temp" $(pkg-config --cflags --libs gtk4-layer-shell-0 gtk4) -lm
chmod 700 "$temp"
mv -f -- "$temp" "$cache/pet-layer"
