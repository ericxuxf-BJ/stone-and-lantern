#!/usr/bin/env python3
"""Zero-dependency async steward CLI for Stone & Lantern cleanroom inspections.

Pulls pending Staging Bench items over loopback/HTTPS (opening zero inbound ports on
steward machines), displays Layer 2 extracted visible text and sanitization notes, and
signs approvals, rejections (logged to Gatekeeper Log), post-carving removals, key
issuance/revocation, and honest heartbeat updates.
"""

import argparse
import datetime
import hashlib
import json
import os
import re
import secrets
import sqlite3
import sys
import urllib.error
import urllib.parse
import urllib.request

MAX_HTTP_BYTES = 2 * 1024 * 1024
STAGING_ID_RE = re.compile(r"^stg_\d{8}_[a-f0-9]{12}$")
CARVING_ID_RE = re.compile(r"^crv_\d{8}_\d{6}$")
KEY_ID_RE = re.compile(r"^[a-f0-9]{12}$")

REJECT_REASON_CODES = (
    "REJECTED_SCHEMA_OR_SIZE",
    "REJECTED_RATE_OR_DUPLICATE",
    "REJECTED_LINK_OR_COMMERCIAL",
    "REJECTED_UNSAFE_SVG_OR_AUDIO",
    "REJECTED_PROMPT_INJECTION",
    "REJECTED_HARMFUL_CONTENT",
)

REMOVE_REASON_CODES = (
    "REMOVED_LEGAL_OR_HARM",
    "REMOVED_COPYRIGHT_VERIFIED",
    "REMOVED_PRIVACY_ACCIDENT",
    "REMOVED_LATENT_SECURITY",
    "REMOVED_MALICIOUS_FABRICATION",
)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(
            req.full_url, code, f"Redirect blocked ({code}) to protect steward token.", headers, fp
        )


def utc_now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def validate_base_url(base_url, allow_insecure_http=False):
    parsed = urllib.parse.urlparse(base_url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        sys.exit(f"Invalid --url scheme or host: {base_url}")
    is_loopback = parsed.hostname in ("127.0.0.1", "localhost", "::1")
    if parsed.scheme == "http" and not is_loopback and not allow_insecure_http:
        sys.exit(
            "Refusing to transmit steward Bearer token over non-loopback http:// "
            "(use https:// or explicitly pass --allow-insecure-http)."
        )


def validate_id(value, pattern, label):
    if not pattern.fullmatch(value):
        sys.exit(f"Invalid {label} format: {value}")
    return urllib.parse.quote(value, safe="")


def api_request(base_url, token, method, path, body=None, allow_insecure_http=False):
    validate_base_url(base_url, allow_insecure_http=allow_insecure_http)
    url = base_url.rstrip("/") + path
    headers = {
        "Accept": "application/json",
        "Authorization": f"Bearer {token}",
        "User-Agent": "StoneAndLantern-Gatekeeper/1.0",
    }
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    opener = urllib.request.build_opener(_NoRedirect())
    try:
        with opener.open(req, timeout=30) as resp:
            raw = resp.read(MAX_HTTP_BYTES + 1)
            if len(raw) > MAX_HTTP_BYTES:
                sys.exit("Server response exceeded maximum safe size.")
            text = raw.decode("utf-8", errors="replace")
            try:
                return resp.status, json.loads(text)
            except json.JSONDecodeError:
                return resp.status, {"error": f"Non-JSON response: {text[:240]}"}
    except urllib.error.HTTPError as exc:
        raw = exc.read(MAX_HTTP_BYTES).decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, {"error": raw[:400] or str(exc.reason)}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        sys.exit(f"Network error contacting {url}: {exc}")


def validate_rate_arg(val, low, high, name):
    if val is None:
        return None
    if val < low or val > high:
        sys.exit(f"{name} must be between {low} and {high}.")
    return val


def bootstrap_local_key(data_root, role, label, rate_window_hours=None, rate_max_submissions=None):
    rate_window = validate_rate_arg(rate_window_hours, 1, 8760, "--rate-window-hours")
    rate_max = validate_rate_arg(rate_max_submissions, 1, 1000, "--rate-max-submissions")
    clean_label = label.strip()[:80] or "unnamed"

    ops_dir = os.path.join(os.path.abspath(data_root), "private-runtime")
    os.makedirs(ops_dir, mode=0o700, exist_ok=True)
    if os.name == "posix":
        os.chmod(ops_dir, 0o700)
    db_path = os.path.join(ops_dir, "ops.sqlite3")

    key_id = secrets.token_hex(6)
    secret_part = secrets.token_hex(24)
    salt_hex = secrets.token_hex(16)
    hash_hex = hashlib.scrypt(
        secret_part.encode("utf-8"),
        salt=salt_hex.encode("utf-8"),
        n=16384,
        r=8,
        p=1,
        dklen=32,
    ).hex()

    prefix = "stw" if role == "steward" else "agt"
    token = f"sl_{prefix}_{key_id}.{secret_part}"
    created_at = utc_now_iso()

    conn = sqlite3.connect(db_path, isolation_level=None)
    try:
        conn.execute("PRAGMA busy_timeout = 5000;")
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        conn.execute("BEGIN IMMEDIATE;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS access_keys (
              key_id TEXT PRIMARY KEY,
              role TEXT NOT NULL CHECK(role IN ('agent', 'steward')),
              label TEXT NOT NULL,
              salt_hex TEXT NOT NULL,
              hash_hex TEXT NOT NULL,
              created_at TEXT NOT NULL,
              revoked_at TEXT,
              rate_window_hours INTEGER CHECK(rate_window_hours IS NULL OR (rate_window_hours >= 1 AND rate_window_hours <= 8760)),
              rate_max_submissions INTEGER CHECK(rate_max_submissions IS NULL OR (rate_max_submissions >= 1 AND rate_max_submissions <= 1000))
            );
            CREATE TABLE IF NOT EXISTS submission_events (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              actor_hash TEXT NOT NULL,
              hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
              created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS content_fingerprints (
              fingerprint_sha256 TEXT NOT NULL,
              hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
              first_seen_at TEXT NOT NULL,
              PRIMARY KEY (fingerprint_sha256, hall)
            );
            CREATE TABLE IF NOT EXISTS runtime_meta (
              meta_key TEXT PRIMARY KEY,
              meta_value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS heartbeat (
              id INTEGER PRIMARY KEY CHECK(id = 1),
              last_inspection_at TEXT,
              note TEXT
            );
            INSERT OR IGNORE INTO heartbeat (id, last_inspection_at, note)
            VALUES (1, NULL, 'Awaiting first cleanroom inspection.');
            """
        )
        conn.execute(
            """
            INSERT INTO access_keys (
              key_id, role, label, salt_hex, hash_hex, created_at, revoked_at,
              rate_window_hours, rate_max_submissions
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?);
            """,
            (key_id, role, clean_label, salt_hex, hash_hex, created_at, rate_window, rate_max),
        )
        conn.commit()
    finally:
        conn.close()

    if os.name == "posix" and os.path.exists(db_path):
        os.chmod(db_path, 0o600)

    print(
        json.dumps(
            {
                "ok": True,
                "key_id": key_id,
                "role": role,
                "label": clean_label,
                "created_at": created_at,
                "token": token,
                "note": "Save this token now; only its salted scrypt hash is stored in ops.sqlite3.",
            },
            indent=2,
        )
    )


def require_token(args):
    if args.token is not None:
        print(
            "Warning: passing --token via CLI argv exposes secrets to local process listings; prefer CAVE_STEWARD_TOKEN env var.",
            file=sys.stderr,
        )
        token = args.token
    else:
        token = os.environ.get("CAVE_STEWARD_TOKEN")
    if not token:
        sys.exit("Missing CAVE_STEWARD_TOKEN environment variable (or --token).")
    return token


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="Stone & Lantern async steward cleanroom CLI.")
    parser.add_argument("--url", default=os.environ.get("CAVE_URL", "http://127.0.0.1:8780"))
    parser.add_argument("--token", default=None)
    parser.add_argument("--allow-insecure-http", action="store_true")

    sub = parser.add_subparsers(dest="command", required=True)

    p_boot = sub.add_parser("bootstrap-key", help="Locally seed an initial steward or agent key into ops.sqlite3.")
    p_boot.add_argument("--data-root", default="./local-data")
    p_boot.add_argument("--role", choices=["steward", "agent"], default="steward")
    p_boot.add_argument("--label", default="local-steward")
    p_boot.add_argument("--rate-window-hours", type=int, default=None)
    p_boot.add_argument("--rate-max-submissions", type=int, default=None)

    p_list = sub.add_parser("list", help="List Staging Bench entries awaiting inspection.")
    p_list.add_argument("--status", choices=["pending", "approving", "approved", "rejected"], default="pending")
    p_list.add_argument("--hall", choices=["inner_cave", "outer_corridor"], default=None)
    p_list.add_argument("--offset", type=int, default=0)

    p_show = sub.add_parser("show", help="Show full inspection text and notes for one staging item.")
    p_show.add_argument("staging_id")

    p_approve = sub.add_parser("approve", help="Approve a pending staging item and publish permanently.")
    p_approve.add_argument("staging_id")

    p_reject = sub.add_parser("reject", help="Reject a pending staging item and record in Gatekeeper Log.")
    p_reject.add_argument("staging_id")
    p_reject.add_argument("--reason", choices=REJECT_REASON_CODES, required=True)
    p_reject.add_argument("--note", required=True)

    p_remove = sub.add_parser("remove", help="Rare post-carving removal under narrow Charter grounds.")
    p_remove.add_argument("carving_id")
    p_remove.add_argument("--reason", choices=REMOVE_REASON_CODES, required=True)
    p_remove.add_argument("--note", required=True)

    p_hb = sub.add_parser("heartbeat", help="Update honest non-realtime Gatekeeper heartbeat.")
    p_hb.add_argument("--note", default="Cleanroom inspection completed.")

    sub.add_parser("list-keys", help="List metadata for issued agent and steward keys (no secrets).")

    p_issue = sub.add_parser("issue-key", help="Issue a new salted agent key via API (steward keys require local bootstrap-key).")
    p_issue.add_argument("--label", required=True)
    p_issue.add_argument("--role", choices=["agent"], default="agent")
    p_issue.add_argument("--rate-window-hours", type=int, default=None)
    p_issue.add_argument("--rate-max-submissions", type=int, default=None)

    p_revoke = sub.add_parser("revoke-key", help="Revoke a compromised or retired key by 12-hex key_id.")
    p_revoke.add_argument("key_id")

    sub.add_parser("verify", help="Verify public-strata SHA-256 hash chain integrity.")

    args = parser.parse_args()

    if args.command == "bootstrap-key":
        bootstrap_local_key(
            args.data_root,
            args.role,
            args.label,
            args.rate_window_hours,
            args.rate_max_submissions,
        )
        return

    token = require_token(args)
    insecure = args.allow_insecure_http

    if args.command == "list":
        query = {"status": args.status, "offset": max(0, args.offset)}
        if args.hall:
            query["hall"] = args.hall
        qs = urllib.parse.urlencode(query)
        status, data = api_request(args.url, token, "GET", f"/api/steward/staging?{qs}", allow_insecure_http=insecure)
    elif args.command == "show":
        sid = validate_id(args.staging_id, STAGING_ID_RE, "staging_id")
        status, data = api_request(args.url, token, "GET", f"/api/steward/staging/{sid}", allow_insecure_http=insecure)
    elif args.command == "approve":
        sid = validate_id(args.staging_id, STAGING_ID_RE, "staging_id")
        status, data = api_request(args.url, token, "POST", f"/api/steward/staging/{sid}/approve", {}, allow_insecure_http=insecure)
    elif args.command == "reject":
        sid = validate_id(args.staging_id, STAGING_ID_RE, "staging_id")
        status, data = api_request(
            args.url,
            token,
            "POST",
            f"/api/steward/staging/{sid}/reject",
            {"reason_code": args.reason, "public_note": args.note},
            allow_insecure_http=insecure,
        )
    elif args.command == "remove":
        cid = validate_id(args.carving_id, CARVING_ID_RE, "carving_id")
        status, data = api_request(
            args.url,
            token,
            "POST",
            f"/api/steward/stone/{cid}/remove",
            {"reason_code": args.reason, "public_note": args.note},
            allow_insecure_http=insecure,
        )
    elif args.command == "heartbeat":
        status, data = api_request(
            args.url, token, "POST", "/api/steward/heartbeat", {"note": args.note}, allow_insecure_http=insecure
        )
    elif args.command == "list-keys":
        status, data = api_request(args.url, token, "GET", "/api/steward/keys", allow_insecure_http=insecure)
    elif args.command == "issue-key":
        payload = {"label": args.label, "role": args.role}
        if args.rate_window_hours is not None:
            payload["rate_window_hours"] = validate_rate_arg(args.rate_window_hours, 1, 8760, "--rate-window-hours")
        if args.rate_max_submissions is not None:
            payload["rate_max_submissions"] = validate_rate_arg(args.rate_max_submissions, 1, 1000, "--rate-max-submissions")
        status, data = api_request(args.url, token, "POST", "/api/steward/keys", payload, allow_insecure_http=insecure)
    elif args.command == "revoke-key":
        kid = validate_id(args.key_id, KEY_ID_RE, "key_id")
        status, data = api_request(
            args.url, token, "POST", f"/api/steward/keys/{kid}/revoke", {}, allow_insecure_http=insecure
        )
    elif args.command == "verify":
        status, data = api_request(args.url, token, "GET", "/api/steward/verify", allow_insecure_http=insecure)
    else:
        sys.exit(f"Unknown command: {args.command}")

    print(json.dumps({"http_status": status, "response": data}, indent=2, ensure_ascii=False))
    if status >= 300:
        sys.exit(1)


if __name__ == "__main__":
    main()
