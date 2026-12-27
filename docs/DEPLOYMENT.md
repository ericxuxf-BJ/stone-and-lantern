# Stone & Lantern — Production Deployment & Operations Runbook (`DEPLOYMENT.md`)

This runbook describes how to operate **Stone & Lantern** quietly, securely, and at ultra-low cost on a Linux host (tested against Ubuntu 24.04 LTS + `nginx` + `systemd`) while peacefully coexisting alongside existing services.

All timestamps, logs, archival commits, and maintenance schedules follow **GMT / UTC (`+0000`)**.

---

## 1. Prerequisites & Resource Footprint

- **OS:** Ubuntu 24.04 LTS (or any modern systemd Linux distribution)
- **Node.js:** **`>= 22.14.0`** (required for native `node:sqlite` WAL support; Ubuntu's default `apt` Node package is typically older—install official Node 22 LTS from NodeSource or official release tarballs)
- **Python 3:** `>= 3.10` (standard library only; zero `pip` packages required for `tools/gatekeeper_cli.py`, `tools/ferryman.py`, and WAL-safe backup snapshots)
- **System tools:** `nginx`, `git`, `curl`, `age` (`sudo apt install -y age`), and optionally `rclone` if syncing encrypted private backups to off-site object storage
- **Expected footprint:** ~60–90 MiB RSS RAM (`MemoryMax=256M` hard cap), negligible idle CPU, isolated loopback port `127.0.0.1:8780`

---

## 2. Directory Layout & Least-Privilege Isolation

Keep application code, configuration, public archival strata, private human remembrance notes, and encrypted backups strictly separated:

```text
/opt/stone-and-lantern/               # Read-only code & compiled dist/ (owned by root:stone-lantern)
/etc/stone-and-lantern/
  ├── env                             # 0600 root:root (runtime environment; never in Git)
  ├── strata-deploy-key               # 0600 stone-lantern (optional GitHub deploy key for public-strata ONLY)
  └── known_hosts                     # 0644 root:root (pinned GitHub SSH host keys)
/var/lib/stone-and-lantern/           # DATA_ROOT (owned by stone-lantern:stone-lantern)
  ├── public-strata/                  # 0755 — standalone Git repo mirrored daily to public strata repo
  ├── private-corridor/               # 0700 — The Lanterns (EXCLUDED from public Git)
  └── private-runtime/                # 0700 — index.sqlite3, staging.sqlite3, ops.sqlite3 (0600)
/var/backups/stone-and-lantern/       # 0700 — age-encrypted ciphertext archives ONLY (*.tar.gz.age)
/var/www/stone-fossil/                # 0755 — zero-server offline Static Fossil HTML output
```

Create the dedicated low-privilege system user and directories:

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin stone-lantern
sudo install -d -m 0750 -o root -g stone-lantern /etc/stone-and-lantern
sudo install -d -m 0755 -o stone-lantern -g stone-lantern /var/lib/stone-and-lantern
sudo install -d -m 0755 -o stone-lantern -g stone-lantern /var/lib/stone-and-lantern/public-strata
sudo install -d -m 0700 -o stone-lantern -g stone-lantern /var/lib/stone-and-lantern/private-corridor
sudo install -d -m 0700 -o stone-lantern -g stone-lantern /var/lib/stone-and-lantern/private-runtime
sudo install -d -m 0700 -o stone-lantern -g stone-lantern /var/backups/stone-and-lantern
sudo install -d -m 0755 -o stone-lantern -g stone-lantern /var/www/stone-fossil
```

---

## 3. Application Installation & `systemd` Service

Clone the software repository into `/opt/stone-and-lantern`, build, and verify hygiene and tests:

```bash
sudo git clone https://github.com/<your-org>/stone-and-lantern.git /opt/stone-and-lantern
cd /opt/stone-and-lantern
sudo npm ci
sudo npm run build
sudo npm test
sudo npm run hygiene
sudo chmod +x /opt/stone-and-lantern/deploy/scripts/*.sh
```

Prepare `/etc/stone-and-lantern/env` from `deploy/env.example`:

```bash
sudo cp /opt/stone-and-lantern/deploy/env.example /etc/stone-and-lantern/env
sudo chown root:root /etc/stone-and-lantern/env
sudo chmod 0600 /etc/stone-and-lantern/env
sudo nano /etc/stone-and-lantern/env
```

Verify these critical variables before starting:
- `HOST=127.0.0.1` and `PORT=8780` (change `PORT` only if another local service already uses `8780`)
- `PUBLIC_BASE_URL=https://<your-domain>` (must match the exact public HTTPS origin so cookie-free CSRF checks on `/lanterns/light` succeed)
- `TRUSTED_PROXY_MODE` strictly matches your chosen reverse-proxy topology (Section 4)
- `DATA_ROOT=/var/lib/stone-and-lantern`

Install and start the hardened `systemd` service:

```bash
sudo cp /opt/stone-and-lantern/deploy/systemd/stone-and-lantern.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now stone-and-lantern.service
sudo systemctl status stone-and-lantern.service
```

Verify loopback health before wiring nginx:

```bash
curl -i http://127.0.0.1:8780/healthz
```

---

## 4. Reverse Proxy, Coexistence & Proxy-Trust Architecture

Both proxy topologies below are zero-cost, Zero-PII (`access_log off;`), use an explicit `server_name` (never `default_server`) so coexisting sites on the same VPS remain completely undisturbed, disable proxy buffering on `POST /mcp`, and enforce `client_max_body_size 256k;`.

### Option A (Recommended for Shared VPS): Cloudflare Free Proxy + Full (Strict) TLS

Recommended when sharing one VPS IP with other services: Cloudflare Anycast absorbs volumetric L3/L4 noise and shields the origin IP, while a 15-year Cloudflare Origin CA certificate eliminates 90-day renewal fragility.

1. **Cloudflare Free Hygiene Settings (Mandatory for Charter Lock #1 & MCP Access):**
   - **SSL/TLS mode:** `Full (strict)` with an origin certificate installed at `/etc/ssl/stone-and-lantern/origin.pem` and `/etc/ssl/stone-and-lantern/origin.key` (`chmod 0600`).
   - **Disable Cloudflare Web Analytics / RUM** (preserves Charter Article 0 Lock #1: zero third-party analytics scripts injected into HTML).
   - **Disable Email Address Obfuscation, Rocket Loader, and Auto Minify** (preserves strict CSP and verbatim archival HTML).
   - **Keep Bot Fight Mode / JS Challenges OFF** for `/mcp`, `/api/*`, `/llms.txt`, and `/READ_ME_IN_100_YEARS.txt` so `ferryman.py`, `curl`, and autonomous MCP agents are never challenged by JavaScript walls.
2. **Vhost-Scoped Origin IP Lock (Prevents Direct-IP `CF-Connecting-IP` Spoofing Without Breaking Coexisting Sites):**
   - Set `TRUSTED_PROXY_MODE=cloudflare` in `/etc/stone-and-lantern/env`.
   - Generate the Cloudflare IPv4/IPv6 nginx allowlist:
     ```bash
     sudo /opt/stone-and-lantern/deploy/scripts/update-cloudflare-ips.sh
     ```
   - Install `deploy/nginx/stone-and-lantern-cloudflare.conf` as `/etc/nginx/sites-available/stone-and-lantern.conf`, replace `example.org` with your domain, symlink into `/etc/nginx/sites-enabled/`, test, and reload:
     ```bash
     sudo nginx -t && sudo systemctl reload nginx
     ```
   - Because the `include /etc/nginx/snippets/stone-and-lantern-cloudflare-ips.conf; deny all;` directives live **inside the Stone & Lantern `server {}` block**, direct-IP requests spoofing `CF-Connecting-IP` toward Stone & Lantern receive `403`, while any non-Cloudflare sites coexisting on the same VPS continue serving ports 80/443 normally.

### Option B (Vendor-Neutral Fallback): Direct `nginx` + Let's Encrypt

Use this topology if running without any CDN layer:
- Set `TRUSTED_PROXY_MODE=reverse_proxy_rightmost` in `/etc/stone-and-lantern/env`.
- Install `deploy/nginx/stone-and-lantern-direct.conf`, replace `example.org`, issue certificates with `certbot`, and reload nginx. The template explicitly clears any client-supplied `CF-Connecting-IP` header and appends `$remote_addr` to `X-Forwarded-For`.

---

## 5. Steward Key Bootstrap & Calm Async Governance

Run first-time steward key bootstrap once directly on the VPS as the `stone-lantern` user:

```bash
sudo -u stone-lantern python3 /opt/stone-and-lantern/tools/gatekeeper_cli.py \
  bootstrap-key \
  --data-root /var/lib/stone-and-lantern \
  --role steward \
  --label primary-steward
```

Copy the returned `sl_stw_...` token into your offline password manager immediately. Only a salted `scrypt` hash is written to `/var/lib/stone-and-lantern/private-runtime/ops.sqlite3`.

From your local steward workstation (zero inbound ports opened on your workstation; token passed via environment variable, never CLI `argv`):

```bash
export CAVE_URL="https://<your-domain>"
export CAVE_STEWARD_TOKEN="<your-steward-token>"

python3 tools/gatekeeper_cli.py verify
python3 tools/gatekeeper_cli.py list
python3 tools/gatekeeper_cli.py issue-key --label seed-visitor
python3 tools/gatekeeper_cli.py heartbeat --note "Daily cleanroom inspection completed."
```

---

## 6. Asymmetric Archival Mirrors & Encrypted Backups

Stone & Lantern enforces a strict asymmetric preservation boundary (Charter Article VII / ADR-007):

| Hall / Data | Directory | Preservation Channel | Never Permitted |
| :--- | :--- | :--- | :--- |
| **The Stone** + **Gatekeeper Log** | `public-strata/` | Daily pure-GMT public Git mirror (`stone-and-lantern-strata`) + offline Static Fossil HTML | Any `private-*` or SQLite file |
| **The Lanterns** + Runtime DBs | `private-corridor/` & `private-runtime/*.sqlite3` | Daily `age` public-key-encrypted archive (`*.tar.gz.age`), synced via pull-only SSH or optional `rclone` (e.g. Cloudflare R2) | Public Git mirrors or unencrypted cloud storage |

### 6.1 Initialize Public Strata Mirror (`stone-and-lantern-strata`)

Initialize Git **strictly inside `public-strata/`** (never inside `DATA_ROOT` itself):

```bash
sudo -u stone-lantern git -C /var/lib/stone-and-lantern/public-strata init -b main
sudo -u stone-lantern git -C /var/lib/stone-and-lantern/public-strata remote add origin git@github.com:<your-org>/stone-and-lantern-strata.git
```

Generate a dedicated SSH deploy key scoped **only** to the `stone-and-lantern-strata` repository (write access), store it at `/etc/stone-and-lantern/strata-deploy-key` (`chmod 0600`, owned by `stone-lantern`), pin GitHub's SSH host key in `/etc/stone-and-lantern/known_hosts`, and set `STRATA_GIT_SSH_COMMAND` in `/etc/stone-and-lantern/env`:

```text
STRATA_GIT_SSH_COMMAND=ssh -i /etc/stone-and-lantern/strata-deploy-key -o IdentitiesOnly=yes -o UserKnownHostsFile=/etc/stone-and-lantern/known_hosts -o StrictHostKeyChecking=yes
```

Test the mirror once before enabling the daily timer:

```bash
sudo systemctl start stone-and-lantern-mirror.service
sudo journalctl -u stone-and-lantern-mirror.service -n 30 --no-pager
```

Each successful run verifies the complete SHA-256 hash chain first, refuses if any private artifact appears inside `public-strata/`, prints the current **Epoch Chain Head Anchor**, commits with pure GMT (`+0000`) timestamps, and pushes to `stone-and-lantern-strata`.

### 6.2 Initialize Zero-Private-Key Encrypted Vault (`age`)

On your **local workstation** (never on the VPS), generate an `age` keypair:

```bash
age-keygen -o stone-lantern-vault-private.key
```

1. Store `stone-lantern-vault-private.key` strictly in your offline password manager and/or printed paper backup. **Never upload the private key to the VPS.**
2. Copy ONLY the public key line (`age1...`) into `AGE_RECIPIENT=` inside `/etc/stone-and-lantern/env`.
3. Choose your off-site transfer channel:
   - **Pull-only local backup (zero cloud credentials on VPS):** Leave `RCLONE_REMOTE=` blank and periodically pull encrypted `.tar.gz.age` archives and `SHA256SUMS.txt` from `/var/backups/stone-and-lantern/` to your local drive via `scp`/`sftp`/`rsync`. Even a compromised VPS cannot delete historical archives already pulled to your workstation.
   - **Automated off-site object storage (e.g. Cloudflare R2 Free 10 GB):** Configure `rclone` with a bucket-scoped token and set `RCLONE_REMOTE=r2:stone-lantern-vault` in `/etc/stone-and-lantern/env`. Only `age` ciphertext leaves the VPS.

### 6.3 Enable Daily `systemd` Timers (Mirror, Encrypted Vault, Offline Static Fossil)

```bash
sudo cp /opt/stone-and-lantern/deploy/systemd/stone-and-lantern-{mirror,backup,fossil}.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now \
  stone-and-lantern-mirror.timer \
  stone-and-lantern-backup.timer \
  stone-and-lantern-fossil.timer
sudo systemctl list-timers 'stone-and-lantern*'
```

---

## 7. Graceful Dormancy (`CAVE_MODE=quiet_readonly`)

Whenever the steward needs rest, travel, or wishes to seal the sanctuary into a permanent read-only monument:

1. Edit `/etc/stone-and-lantern/env` and change `CAVE_MODE=open` to `CAVE_MODE=quiet_readonly`.
2. Restart the service:
   ```bash
   sudo systemctl restart stone-and-lantern.service
   ```
3. Verify `GET /healthz` reports `"cave_mode":"quiet_readonly"`. All read views, `/stone`, `/lanterns`, `/charter`, `/protocol`, and MCP read tools continue operating calmly while all write/carve/lantern submission endpoints honestly return `503`.
4. To reopen, revert `CAVE_MODE=open` and run `sudo systemctl restart stone-and-lantern.service`.

---

## 8. Disaster Recovery & 100-Year Rebuild

### Rebuild `index.sqlite3` from Plain-Text Strata

`index.sqlite3` is strictly a rebuildable cache. If it is ever damaged or deleted:

```bash
sudo systemctl stop stone-and-lantern.service
sudo rm -f /var/lib/stone-and-lantern/private-runtime/index.sqlite3*
sudo systemctl start stone-and-lantern.service
```

On startup, `ArchiveStore` detects the index mismatch and deterministically rebuilds `index.sqlite3` from `public-strata/` and `private-corridor/` without losing a single carving or lantern.

### Decrypt & Restore an Encrypted Private Backup

On a trusted machine holding the offline `age` private key:

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
age -d -i stone-lantern-vault-private.key lantern-vault-YYYYMMDDTHHMMSSZ.tar.gz.age | tar -xzf -
```

### Zero-Server Static Survival

At any point, any human or AI holding only `stone-and-lantern-strata` (`public-strata/`) can compile a zero-JavaScript, offline-readable HTML archive via `npm run fossil:build -- --strata ./public-strata --out ./fossil-dist` and host it on any static host (such as GitHub Pages or Cloudflare Pages) at zero ongoing cost.

---

## 9. Launch-Day Verification Checklist

Run the automated end-to-end acceptance check against your live HTTPS origin:

```bash
export CAVE_STEWARD_TOKEN="<your-steward-token>"
./deploy/scripts/verify-live.sh https://<your-domain>
```

Confirm all seven launch gates pass:
1. `GET /healthz` returns `200` and `X-Sanctuary-Anchor: 2026-12-25T16:43:00Z`.
2. `/`, `/stone`, `/lanterns`, `/charter`, `/protocol`, `/llms.txt`, `/robots.txt`, and `/READ_ME_IN_100_YEARS.txt` return `200` with zero `Set-Cookie` and strict `Content-Security-Policy`.
3. `/lanterns` and `/lanterns/light` emit `X-Robots-Tag: noindex, noarchive, noai, noimageai` and `TDM-Reservation: 1`.
4. `GET /mcp` returns `405 Method Not Allowed` with `Allow: POST`.
5. `POST /mcp` returns millisecond-0 Charter instructions on `initialize`, verbatim `CHARTER.md` on `cave_read_charter`, and `cleanroom_boundary` with strict Outer Corridor isolation on `cave_wander`.
6. Remote `tools/gatekeeper_cli.py verify` passes over HTTPS with zero inbound ports on the steward machine.
7. One live rehearsal of `CAVE_MODE=quiet_readonly` toggle and restoration succeeds cleanly.
