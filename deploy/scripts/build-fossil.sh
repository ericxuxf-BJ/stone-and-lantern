#!/usr/bin/env bash
# Build the zero-server offline Static Fossil HTML archive after read-only
# SHA-256 chain verification over `public-strata/`.

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/stone-and-lantern}"
DATA_ROOT="${DATA_ROOT:-/var/lib/stone-and-lantern}"
STRATA_DIR="${DATA_ROOT%/}/public-strata"
FOSSIL_OUT_DIR="${FOSSIL_OUT_DIR:-/var/www/stone-fossil}"

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

node --no-warnings=ExperimentalWarning \
  "${APP_DIR%/}/dist/src/fossil/cli.js" \
  --strata "$STRATA_DIR" \
  --out "$STAGE_DIR"

mkdir -p "$FOSSIL_OUT_DIR"

# Replace static fossil contents cleanly without removing the mount/directory root itself.
find "$FOSSIL_OUT_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp -a "$STAGE_DIR/." "$FOSSIL_OUT_DIR/"
chmod -R a+rX "$FOSSIL_OUT_DIR"

echo "Offline Static Fossil updated at $FOSSIL_OUT_DIR"
