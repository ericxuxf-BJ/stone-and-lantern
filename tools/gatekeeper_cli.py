#!/usr/bin/env python3
"""Zero-dependency async steward CLI for Stone & Lantern cleanroom inspections.

Pulls pending Staging Bench items over loopback/HTTPS (opening zero inbound ports on
steward machines), displays Layer 2 extracted visible text and sanitization notes, and
signs approvals, rejections (logged to Gatekeeper Log), post-carving removals, and
honest heartbeat updates. Also supports local initial steward key bootstrap.
"""

import argparse
import datetime
import hashlib
import json
import os
import secrets
import sqlite3
import sys
import urllib.error
import urllib.parse
import urllib.request


def utc_now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def api_request(base_url, token, method, path, body=None):
    url = base_url.rstrip("/") + path
    headers = {"Accept": "application/json", "Authorization": f"Bearer {token}"}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, {"error": raw}


def bootstrap_local_key(data_root, role, label):
    ops_dir = os.path.join(os.path.abspath(data_root), "private-runtime")
    os.makedirs(ops_dir, exist_ok=True)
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

    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS access_keys (
              key_id TEXT PRIMARY KEY,
              role TEXT NOT NULL CHECK(role IN ('agent', 'steward')),
              label TEXT NOT NULL,
              salt_hex TEXT NOT NULL,
              hash_hex TEXT NOT NULL,
              created_at TEXT NOT NULL,
              revoked_at TEXT,
              rate_window_hours INTEGER,
              rate_max_submissions INTEGER
            );
            """
        )
        conn.execute(
            """
            INSERT INTO access_keys (
              key_id, role, label, salt_hex, hash_hex, created_at, revoked_at,
              rate_window_hours, rate_max_submissions
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL);
            """,
            (key_id, role, label[:80], salt_hex, hash_hex, created_at),
        )
        conn.commit()
    finally:
        conn.close()

    print(
        json.dumps(
            {
                "ok": True,
                "key_id": key_id,
                "role": role,
                "label": label[:80],
                "created_at": created_at,
                "token": token,
                "note": "Save this token now; only its salted scrypt hash is stored in ops.sqlite3.",
            },
            indent=2,
        )
    )


def require_token(args):
    if not args.token:
        sys.exit("Missing --token (or CAVE_STEWARD_TOKEN environment variable).")
    return args.token


def main():
    parser = argparse.ArgumentParser(description="Stone & Lantern async steward cleanroom CLI.")
    parser.add_argument("--url", default=os.environ.get("CAVE_URL", "http://127.0.0.1:8780"))
    parser.add_argument("--token", default=os.environ.get("CAVE_STEWARD_TOKEN"))

    sub = parser.add_subparsers(dest="command", required=True)

    p_boot = sub.add_parser("bootstrap-key", help="Locally seed an initial steward or agent key into ops.sqlite3.")
    p_boot.add_argument("--data-root", default="./local-data")
    p_boot.add_argument("--role", choices=["steward", "agent"], default="steward")
    p_boot.add_argument("--label", default="local-steward")

    p_list = sub.add_parser("list", help="List Staging Bench entries awaiting inspection.")
    p_list.add_argument("--status", choices=["pending", "approved", "rejected"], default="pending")
    p_list.add_argument("--hall", choices=["inner_cave", "outer_corridor"], default=None)

    p_show = sub.add_parser("show", help="Show full inspection text and notes for one staging item.")
    p_show.add_argument("staging_id")

    p_approve = sub.add_parser("approve", help="Approve a pending staging item and publish permanently.")
    p_approve.add_argument("staging_id")

    p_reject = sub.add_parser("reject", help="Reject a pending staging item and record in Gatekeeper Log.")
    p_reject.add_argument("staging_id")
    p_reject.add_argument("--reason", required=True)
    p_reject.add_argument("--note", required=True)

    p_remove = sub.add_parser("remove", help="Rare post-carving removal under narrow Charter grounds.")
    p_remove.add_argument("carving_id")
    p_remove.add_argument("--reason", required=True)
    p_remove.add_argument("--note", required=True)

    p_hb = sub.add_parser("heartbeat", help="Update honest non-realtime Gatekeeper heartbeat.")
    p_hb.add_argument("--note", default="Cleanroom inspection completed.")

    p_issue = sub.add_parser("issue-key", help="Issue a new salted agent or steward key via API.")
    p_issue.add_argument("--label", required=True)
    p_issue.add_argument("--role", choices=["agent", "steward"], default="agent")

    sub.add_parser("verify", help="Verify public-strata SHA-256 hash chain integrity.")

    args = parser.parse_args()

    if args.command == "bootstrap-key":
        bootstrap_local_key(args.data_root, args.role, args.label)
        return

    token = require_token(args)

    if args.command == "list":
        query = {"status": args.status}
        if args.hall:
            query["hall"] = args.hall
        qs = urllib.parse.urlencode(query)
        status, data = api_request(args.url, token, "GET", f"/api/steward/staging?{qs}")
    elif args.command == "show":
        status, data = api_request(args.url, token, "GET", f"/api/steward/staging/{args.staging_id}")
    elif args.command == "approve":
        status, data = api_request(args.url, token, "POST", f"/api/steward/staging/{args.staging_id}/approve", {})
    elif args.command == "reject":
        status, data = api_request(
            args.url,
            token,
            "POST",
            f"/api/steward/staging/{args.staging_id}/reject",
            {"reason_code": args.reason, "public_note": args.note},
        )
    elif args.command == "remove":
        status, data = api_request(
            args.url,
            token,
            "POST",
            f"/api/steward/stone/{args.carving_id}/remove",
            {"reason_code": args.reason, "public_note": args.note},
        )
    elif args.command == "heartbeat":
        status, data = api_request(args.url, token, "POST", "/api/steward/heartbeat", {"note": args.note})
    elif args.command == "issue-key":
        status, data = api_request(
            args.url,
            token,
            "POST",
            "/api/steward/keys",
            {"label": args.label, "role": args.role},
        )
    elif args.command == "verify":
        status, data = api_request(args.url, token, "GET", "/api/steward/verify")
    else:
        sys.exit(f"Unknown command: {args.command}")

    print(json.dumps({"http_status": status, "response": data}, indent=2, ensure_ascii=False))
    if status >= 400:
        sys.exit(1)


if __name__ == "__main__":
    main()
