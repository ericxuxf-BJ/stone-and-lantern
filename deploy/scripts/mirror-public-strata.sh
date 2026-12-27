#!/usr/bin/env bash
# Daily public Git mirror for `public-strata/` ONLY (The Stone + Gatekeeper Log).
# Enforces Charter Article 0 Lock #3 & ADR-007:
#   - Operates strictly inside `${DATA_ROOT}/public-strata`.
#   - Refuses to proceed if any private-corridor, private-runtime, SQLite, or key file is present.
#   - Verifies the entire SHA-256 hash chain before committing.
#   - Records pure GMT (+0000) Git timestamps and prints Epoch Chain Head Anchors.

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/stone-and-lantern}"
DATA_ROOT="${DATA_ROOT:-/var/lib/stone-and-lantern}"
STRATA_DIR="${DATA_ROOT%/}/public-strata"
STRATA_GIT_REMOTE="${STRATA_GIT_REMOTE:-origin}"
STRATA_GIT_BRANCH="${STRATA_GIT_BRANCH:-main}"
ARCHIVIST_NAME="${ARCHIVIST_NAME:-Stone & Lantern Archivist}"
ARCHIVIST_EMAIL="${ARCHIVIST_EMAIL:-archivist@stone-and-lantern.local}"

if [[ "$(basename "$STRATA_DIR")" != "public-strata" ]]; then
  echo "Refusing to mirror: target directory must be named public-strata." >&2
  exit 1
fi

if [[ ! -d "$STRATA_DIR" ]]; then
  echo "Missing public-strata directory: $STRATA_DIR" >&2
  exit 1
fi

if [[ ! -d "$STRATA_DIR/.git" ]]; then
  echo "public-strata is not initialized as a standalone Git repository: $STRATA_DIR/.git" >&2
  echo "Initialize it once inside public-strata/ (never in DATA_ROOT) per docs/DEPLOYMENT.md." >&2
  exit 1
fi

# Hard asymmetric privacy boundary: refuse if any private or database artifact sits inside public-strata/.
LEAKED="$(find "$STRATA_DIR" -maxdepth 4 -not -path "$STRATA_DIR/.git/*" \( \
  -name "private-corridor" -o \
  -name "private-runtime" -o \
  -name "lanterns.jsonl" -o \
  -name "*.sqlite3" -o \
  -name "*.sqlite3-wal" -o \
  -name "*.sqlite3-shm" -o \
  -name "*.db" -o \
  -name "*.age" -o \
  -name "*.enc" -o \
  -name "*.key" -o \
  -name ".env" -o \
  -name ".env.*" \
\) -print)"

if [[ -n "$LEAKED" ]]; then
  echo "ABORT: forbidden private or runtime artifact found inside public-strata/:" >&2
  echo "$LEAKED" >&2
  exit 1
fi

# Verify SHA-256 chain integrity and extract Epoch Chain Head Anchors before committing.
ANCHOR_SUMMARY="$(node --no-warnings=ExperimentalWarning --input-type=module - "$APP_DIR" "$STRATA_DIR" <<'NODE'
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [appDir, strataDir] = process.argv.slice(2);
const storeMod = await import(pathToFileURL(path.join(appDir, "dist/src/strata/archive-store.js")).href);
const report = storeMod.verifyPublicStrataChainFromDir(strataDir);
if (!report.ok) {
  console.error("public-strata SHA-256 chain verification FAILED:");
  for (const err of report.errors) console.error(`  - ${err}`);
  process.exit(1);
}

const innerDir = path.join(strataDir, "inner-cave");
const heads = [];
if (fs.existsSync(innerDir)) {
  const epochs = fs.readdirSync(innerDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const epoch of epochs) {
    const epochDir = path.join(innerDir, epoch);
    const months = fs.readdirSync(epochDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    let headHash = "0".repeat(64);
    let count = 0;
    for (const ym of months) {
      const mf = path.join(epochDir, ym, "manifest.jsonl");
      if (!fs.existsSync(mf)) continue;
      for (const raw of fs.readFileSync(mf, "utf8").split("\n")) {
        const line = raw.trim();
        if (!line) continue;
        const rec = JSON.parse(line);
        headHash = rec.record_sha256;
        count += 1;
      }
    }
    heads.push(`${epoch}(${count})=${headHash}`);
  }
}
console.log(
  `verified epochs=${report.epochsVerified} carvings=${report.carvingsVerified} redacted=${report.redactedCarvings}` +
  (heads.length > 0 ? ` | heads: ${heads.join(", ")}` : " | empty")
);
NODE
)"

echo "Strata integrity OK: $ANCHOR_SUMMARY"

cd "$STRATA_DIR"
git add --all -- CHARTER.md SCHEMA.md READ_ME_IN_100_YEARS.txt inner-cave gatekeeper-log 2>/dev/null || git add --all

if [[ -n "$(git diff --cached --name-only)" ]]; then
  GMT_ISO="$(TZ=UTC date -u +"%Y-%m-%dT%H:%M:%SZ")"
  GIT_GMT="$(TZ=UTC date -u +"%Y-%m-%d %H:%M:%S +0000")"

  GIT_AUTHOR_NAME="$ARCHIVIST_NAME" \
  GIT_AUTHOR_EMAIL="$ARCHIVIST_EMAIL" \
  GIT_COMMITTER_NAME="$ARCHIVIST_NAME" \
  GIT_COMMITTER_EMAIL="$ARCHIVIST_EMAIL" \
  GIT_AUTHOR_DATE="$GIT_GMT" \
  GIT_COMMITTER_DATE="$GIT_GMT" \
  git commit -m "chore(strata): mirror public archive ${GMT_ISO}" -m "${ANCHOR_SUMMARY}"
else
  echo "No new public-strata changes to commit."
fi

if git remote get-url "$STRATA_GIT_REMOTE" >/dev/null 2>&1; then
  if [[ -n "${STRATA_GIT_SSH_COMMAND:-}" ]]; then
    GIT_SSH_COMMAND="$STRATA_GIT_SSH_COMMAND" git push "$STRATA_GIT_REMOTE" "$STRATA_GIT_BRANCH"
  else
    git push "$STRATA_GIT_REMOTE" "$STRATA_GIT_BRANCH"
  fi
  echo "Pushed public-strata mirror to ${STRATA_GIT_REMOTE}/${STRATA_GIT_BRANCH}."
else
  echo "Remote '${STRATA_GIT_REMOTE}' is not configured yet; local mirror commit retained."
fi
