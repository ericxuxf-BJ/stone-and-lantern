#!/usr/bin/env bash
# Build the zero-server offline Static Fossil HTML archive after read-only
# SHA-256 chain verification over `public-strata/`.
# Updates FOSSIL_OUT_DIR without an empty-directory window and prunes stale
# files recursively (so removed carvings' SVGs/HTML never linger on disk).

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

# Copy new files in place first (zero empty-directory serving window, compatible with ReadWritePaths=FOSSIL_OUT_DIR),
# then recursively prune any stale files/directories absent from STAGE_DIR (e.g. redacted carving SVGs).
cp -a "$STAGE_DIR/." "$FOSSIL_OUT_DIR/"

python3 - "$STAGE_DIR" "$FOSSIL_OUT_DIR" <<'PY'
import os
import pathlib
import sys

stage_root = pathlib.Path(sys.argv[1]).resolve()
out_root = pathlib.Path(sys.argv[2]).resolve()

for dirpath, dirnames, filenames in os.walk(out_root, topdown=False):
    current = pathlib.Path(dirpath)
    rel_dir = current.relative_to(out_root)
    for fname in filenames:
        rel_file = rel_dir / fname
        if not (stage_root / rel_file).exists():
            (current / fname).unlink()
    for dname in dirnames:
        rel_sub = rel_dir / dname
        target_sub = current / dname
        if not (stage_root / rel_sub).exists():
            try:
                target_sub.rmdir()
            except OSError:
                pass
PY

chmod -R a+rX "$FOSSIL_OUT_DIR"

echo "Offline Static Fossil updated at $FOSSIL_OUT_DIR"
