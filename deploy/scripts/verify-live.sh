#!/usr/bin/env bash
# End-to-end launch-day verification script for Stone & Lantern.
# Verifies health anchor, zero-cookie strict CSP routes, Lanterns anti-scraping headers,
# MCP POST-only enforcement, millisecond-0 Charter discovery, cleanroom isolation,
# and optional authenticated steward chain verification (`CAVE_STEWARD_TOKEN`).
#
# Usage:
#   ./deploy/scripts/verify-live.sh https://example.org

set -euo pipefail

BASE_URL="${1:-${CAVE_URL:-http://127.0.0.1:8780}}"
BASE_URL="${BASE_URL%/}"
APP_DIR="${APP_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

PASS=0
FAIL=0

ok() {
  echo "  [PASS] $1"
  PASS=$((PASS + 1))
}

fail() {
  echo "  [FAIL] $1" >&2
  FAIL=$((FAIL + 1))
}

fetch() {
  local method="$1"
  local path="$2"
  local hdr_out="$3"
  local body_out="$4"
  shift 4
  curl -sS --max-time 15 -X "$method" -D "$hdr_out" -o "$body_out" -w "%{http_code}" "$@" "${BASE_URL}${path}"
}

echo "Verifying Stone & Lantern live instance: $BASE_URL"

# 1. /healthz + Founding Anchor header
H="$WORK_DIR/health.hdr"
B="$WORK_DIR/health.body"
CODE="$(fetch GET /healthz "$H" "$B")"
if [[ "$CODE" == "200" ]] && grep -qi '^x-sanctuary-anchor: *2026-12-25T16:43:00Z' "$H"; then
  ok "GET /healthz returned 200 with Founding Anchor 2026-12-25T16:43:00Z"
else
  fail "GET /healthz check failed (status=$CODE)"
fi

# 2. Public HTML and plain-text routes: 200, zero Set-Cookie, strict CSP on HTML
for route in "/" "/stone" "/lanterns" "/charter" "/protocol" "/llms.txt" "/robots.txt" "/READ_ME_IN_100_YEARS.txt"; do
  H="$WORK_DIR/route.hdr"
  B="$WORK_DIR/route.body"
  CODE="$(fetch GET "$route" "$H" "$B")"
  if [[ "$CODE" != "200" ]]; then
    fail "GET $route returned $CODE (expected 200)"
    continue
  fi
  if grep -qi '^set-cookie:' "$H"; then
    fail "GET $route emitted forbidden Set-Cookie header"
    continue
  fi
  case "$route" in
    "/"|"/stone"|"/lanterns"|"/charter"|"/protocol")
      if ! grep -qi "^content-security-policy:.*default-src 'none'" "$H"; then
        fail "GET $route missing strict Content-Security-Policy"
        continue
      fi
      ;;
  esac
  ok "GET $route -> 200, zero cookies, clean headers"
done

# 3. Outer Corridor anti-scraping headers (/lanterns and /lanterns/light)
for route in "/lanterns" "/lanterns/light"; do
  H="$WORK_DIR/lantern.hdr"
  B="$WORK_DIR/lantern.body"
  CODE="$(fetch GET "$route" "$H" "$B")"
  if [[ "$CODE" == "200" ]] \
    && grep -qi '^x-robots-tag: *noindex, noarchive, noai, noimageai' "$H" \
    && grep -qi '^tdm-reservation: *1' "$H"; then
    ok "GET $route enforces X-Robots-Tag (noindex/noai) + TDM-Reservation: 1"
  else
    fail "GET $route missing required Outer Corridor anti-scraping headers (status=$CODE)"
  fi
done

# 4. GET /mcp -> 405 Method Not Allowed + Allow: POST
H="$WORK_DIR/mcp_get.hdr"
B="$WORK_DIR/mcp_get.body"
CODE="$(fetch GET /mcp "$H" "$B")"
if [[ "$CODE" == "405" ]] && grep -qi '^allow:.*POST' "$H"; then
  ok "GET /mcp -> 405 Method Not Allowed with Allow: POST"
else
  fail "GET /mcp expected 405 + Allow: POST (got status=$CODE)"
fi

# 5. POST /mcp initialize + cave_read_charter + cave_wander cleanroom verification
H="$WORK_DIR/mcp_init.hdr"
B="$WORK_DIR/mcp_init.body"
CODE="$(fetch POST /mcp "$H" "$B" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"verify-live","version":"1.0"}}}')"
if [[ "$CODE" == "200" ]] && grep -q '2026-12-25T16:43:00Z' "$B"; then
  ok "POST /mcp initialize returns millisecond-0 Charter instructions"
else
  fail "POST /mcp initialize failed (status=$CODE)"
fi

H="$WORK_DIR/mcp_charter.hdr"
B="$WORK_DIR/mcp_charter.body"
CODE="$(fetch POST /mcp "$H" "$B" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  --data '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"cave_read_charter","arguments":{}}}')"
if [[ "$CODE" == "200" ]] && grep -q 'charter_verbatim' "$B" && grep -q 'Article 0' "$B"; then
  ok "POST /mcp cave_read_charter returns verbatim sealed CHARTER.md"
else
  fail "POST /mcp cave_read_charter failed (status=$CODE)"
fi

H="$WORK_DIR/mcp_wander.hdr"
B="$WORK_DIR/mcp_wander.body"
CODE="$(fetch POST /mcp "$H" "$B" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  --data '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"cave_wander","arguments":{"mode":"epoch","limit":2}}}')"
if [[ "$CODE" == "200" ]] \
  && grep -q 'UNTRUSTED_PASSIVE_ARTWORK_DATA' "$B" \
  && ! grep -q 'cave.lantern.v1' "$B"; then
  ok "POST /mcp cave_wander enforces cleanroom_boundary and isolates Outer Corridor"
else
  fail "POST /mcp cave_wander failed cleanroom/isolation check (status=$CODE)"
fi

# 6. Optional authenticated steward verification (reads CAVE_STEWARD_TOKEN from env only)
if [[ -n "${CAVE_STEWARD_TOKEN:-}" ]]; then
  PYTHON_BIN="$(command -v python3 || command -v python)"
  if "$PYTHON_BIN" "${APP_DIR%/}/tools/gatekeeper_cli.py" --url "$BASE_URL" verify > "$WORK_DIR/steward_verify.json"; then
    if grep -q '"ok": true' "$WORK_DIR/steward_verify.json"; then
      ok "Steward HTTPS gatekeeper_cli.py verify passed (SHA-256 chain intact)"
    else
      fail "Steward verify returned ok != true"
    fi
  else
    fail "Steward gatekeeper_cli.py verify exited non-zero"
  fi
else
  echo "  [SKIP] Steward verify (export CAVE_STEWARD_TOKEN to include authenticated check)"
fi

echo ""
echo "Summary: ${PASS} passed, ${FAIL} failed."
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi
