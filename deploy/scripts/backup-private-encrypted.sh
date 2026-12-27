#!/usr/bin/env bash
# Daily asymmetric encrypted backup for `private-corridor/` (The Lanterns) and
# consistent WAL-safe snapshots of `private-runtime/*.sqlite3`.
#
# Security guarantees (Charter Article VII / ADR-007 / ADR-008):
#   - Uses `age` PUBLIC-KEY encryption only (`AGE_RECIPIENT=age1...`).
#   - Refuses to run if a private key (`AGE-SECRET-KEY-`) is supplied on the server.
#   - Takes online WAL-safe SQLite backups via Python 3 stdlib `sqlite3.Connection.backup()`.
#   - Streams tarball directly through `age` so no plaintext archive is written to BACKUP_OUT_DIR.
#   - Supports both pull-only local backups (default, zero cloud keys on VPS) and optional
#     rclone ciphertext push (e.g. Cloudflare R2 free tier).

set -euo pipefail

DATA_ROOT="${DATA_ROOT:-/var/lib/stone-and-lantern}"
BACKUP_OUT_DIR="${BACKUP_OUT_DIR:-/var/backups/stone-and-lantern}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
AGE_RECIPIENT="${AGE_RECIPIENT:-}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"

if ! command -v age >/dev/null 2>&1; then
  echo "Missing 'age' encryption binary. Install on Ubuntu 24.04 with: sudo apt install age" >&2
  exit 1
fi

if [[ -z "$AGE_RECIPIENT" ]]; then
  echo "AGE_RECIPIENT is empty. Set an 'age1...' public key in /etc/stone-and-lantern/env." >&2
  exit 1
fi

if [[ "$AGE_RECIPIENT" == AGE-SECRET-KEY-* ]]; then
  echo "ABORT: AGE_RECIPIENT contains a secret key. Never place age private keys on the server." >&2
  exit 1
fi

if [[ "$AGE_RECIPIENT" != age1* ]]; then
  echo "ABORT: AGE_RECIPIENT must be a valid age public key starting with 'age1'." >&2
  exit 1
fi

CORRIDOR_DIR="${DATA_ROOT%/}/private-corridor"
RUNTIME_DIR="${DATA_ROOT%/}/private-runtime"

mkdir -p "$BACKUP_OUT_DIR"
chmod 0700 "$BACKUP_OUT_DIR"

WORK_DIR="$(mktemp -d)"
chmod 0700 "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT

mkdir -p "$WORK_DIR/private-corridor" "$WORK_DIR/private-runtime"

# Copy Outer Corridor JSONL records if present
if [[ -d "$CORRIDOR_DIR" ]]; then
  cp -a "$CORRIDOR_DIR/." "$WORK_DIR/private-corridor/"
fi

# Take consistent WAL-safe snapshots of live SQLite databases via Python 3 stdlib
python3 - "$RUNTIME_DIR" "$WORK_DIR/private-runtime" <<'PY'
import pathlib
import sqlite3
import sys

src_dir = pathlib.Path(sys.argv[1])
dst_dir = pathlib.Path(sys.argv[2])
for name in ("ops.sqlite3", "staging.sqlite3", "index.sqlite3"):
    src_db = src_dir / name
    if not src_db.exists():
        continue
    dst_db = dst_dir / name
    with sqlite3.connect(str(src_db), timeout=15.0) as src_conn:
        with sqlite3.connect(str(dst_db)) as dst_conn:
            src_conn.backup(dst_conn)
PY

GMT_STAMP="$(TZ=UTC date -u +"%Y%m%dT%H%M%SZ")"
ARCHIVE_NAME="lantern-vault-${GMT_STAMP}.tar.gz.age"
ARCHIVE_PATH="${BACKUP_OUT_DIR%/}/${ARCHIVE_NAME}"
TMP_CIPHER="${ARCHIVE_PATH}.tmp"

# Stream compressed tar directly into `age` public-key encryption (no plaintext tarball on disk).
tar -C "$WORK_DIR" -czf - private-corridor private-runtime | age -r "$AGE_RECIPIENT" -o "$TMP_CIPHER"
chmod 0600 "$TMP_CIPHER"
mv -f "$TMP_CIPHER" "$ARCHIVE_PATH"

# Maintain SHA-256 verification ledger alongside ciphertext archives.
(
  cd "$BACKUP_OUT_DIR"
  sha256sum "$ARCHIVE_NAME" >> SHA256SUMS.txt
  chmod 0600 SHA256SUMS.txt
)

# Prune local daily archives older than BACKUP_RETENTION_DAYS while preserving 1st-of-month archives.
find "$BACKUP_OUT_DIR" -maxdepth 1 -type f -name "lantern-vault-*.tar.gz.age" \
  ! -name "lantern-vault-??????01T*.tar.gz.age" \
  -mtime +"$BACKUP_RETENTION_DAYS" -delete

echo "Encrypted private backup written: $ARCHIVE_PATH"

if [[ -n "$RCLONE_REMOTE" ]]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo "RCLONE_REMOTE is set but 'rclone' is not installed." >&2
    exit 1
  fi
  rclone copy "$BACKUP_OUT_DIR" "$RCLONE_REMOTE" \
    --include "lantern-vault-*.tar.gz.age" \
    --include "SHA256SUMS.txt"
  echo "Synced encrypted vault to off-site remote: $RCLONE_REMOTE"
fi
