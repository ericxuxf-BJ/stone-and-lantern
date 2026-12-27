#!/usr/bin/env bash
# Safely fetch and validate official Cloudflare IPv4/IPv6 CIDR ranges for the
# Stone & Lantern nginx vhost allowlist. Validates every CIDR line and runs
# `nginx -t` before reloading, rolling back automatically on any syntax failure.

set -euo pipefail

OUT_FILE="${1:-/etc/nginx/snippets/stone-and-lantern-cloudflare-ips.conf}"
OUT_DIR="$(dirname "$OUT_FILE")"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

V4_RAW="$WORK_DIR/ips-v4.txt"
V6_RAW="$WORK_DIR/ips-v6.txt"
NEW_CONF="$WORK_DIR/cloudflare-ips.conf"

curl -fsSL --proto '=https' --tlsv1.2 --max-time 15 "https://www.cloudflare.com/ips-v4" -o "$V4_RAW"
curl -fsSL --proto '=https' --tlsv1.2 --max-time 15 "https://www.cloudflare.com/ips-v6" -o "$V6_RAW"

python3 - "$V4_RAW" "$V6_RAW" "$NEW_CONF" <<'PY'
import datetime
import ipaddress
import pathlib
import sys

v4_path, v6_path, out_path = map(pathlib.Path, sys.argv[1:4])
v4_nets = []
v6_nets = []

for raw in v4_path.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line:
        continue
    net = ipaddress.IPv4Network(line, strict=False)
    v4_nets.append(str(net))

for raw in v6_path.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line:
        continue
    net = ipaddress.IPv6Network(line, strict=False)
    v6_nets.append(str(net))

if len(v4_nets) < 5 or len(v6_nets) < 3:
    raise SystemExit(
        f"Refusing to apply suspicious Cloudflare IP list (v4={len(v4_nets)}, v6={len(v6_nets)})."
    )

stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
lines = [
    f"# Generated automatically at {stamp} (GMT) from official Cloudflare IP lists.",
    "# Included strictly inside the Stone & Lantern vhost block.",
]
lines.extend(f"allow {cidr};" for cidr in v4_nets)
lines.extend(f"allow {cidr};" for cidr in v6_nets)
out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
PY

mkdir -p "$OUT_DIR"
BACKUP_CONF="$WORK_DIR/previous.conf"
HAD_PREVIOUS=0
if [[ -f "$OUT_FILE" ]]; then
  cp "$OUT_FILE" "$BACKUP_CONF"
  HAD_PREVIOUS=1
fi

install -m 0644 "$NEW_CONF" "$OUT_FILE"

if ! nginx -t; then
  echo "nginx -t failed; restoring previous allowlist." >&2
  if [[ "$HAD_PREVIOUS" -eq 1 ]]; then
    install -m 0644 "$BACKUP_CONF" "$OUT_FILE"
  else
    rm -f "$OUT_FILE"
  fi
  exit 1
fi

if systemctl is-active --quiet nginx; then
  systemctl reload nginx
fi

echo "Updated Cloudflare allowlist at $OUT_FILE ($(grep -c '^allow ' "$OUT_FILE") CIDR entries)."
