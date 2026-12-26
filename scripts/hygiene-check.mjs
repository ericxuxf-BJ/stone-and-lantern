#!/usr/bin/env node
/**
 * Zero-dependency repository invariant & hygiene checker for Stone & Lantern.
 * Verifies:
 *   1. Pure LF line endings on all tracked text files (critical for cross-OS SHA-256 consistency).
 *   2. English-only public repository surface outside archival payloads (`public-strata/`).
 *   3. Charter Article 0 structural locks in application source (`src/`, `tools/`, `deploy/`):
 *      no payment SDKs, crypto wallets, ad trackers, or third-party analytics.
 *   4. Zero accidental personal/infrastructure leakage or secret tokens.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "local-data",
  "fossil-dist",
  "private-runtime",
  "private-corridor",
  "public-strata",
  "__pycache__",
  ".venv",
]);

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonl",
  ".py",
  ".html",
  ".css",
  ".svg",
  ".yml",
  ".yaml",
  ".sh",
  ".txt",
  "",
]);

const CODE_PREFIXES = ["src/", "tools/", "deploy/"];

const FORBIDDEN_CODE_PATTERNS = [
  { name: "Stripe payment SDK", regex: /\bstripe\b/i },
  { name: "PayPal payment SDK", regex: /\bpaypal\b/i },
  { name: "Google Analytics / Tag Manager", regex: /googletagmanager|google-analytics|gtag\(/i },
  { name: "Third-party ad script", regex: /googlesyndication|doubleclick\.net/i },
  { name: "Crypto wallet connect", regex: /walletconnect|ethers\.js|web3\.js/i },
  { name: "External Google Fonts CDN", regex: /fonts\.googleapis\.com|fonts\.gstatic\.com/i },
];

const SECRET_OR_LEAK_PATTERNS = [
  { name: "Private key block", regex: /-----BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY-----/ },
  { name: "API key prefix", regex: /\bsk-(ant-api|proj-|[a-zA-Z0-9]{24,})\b/ },
  { name: "Windows personal user path", regex: /[A-Za-z]:\\Users\\[^\\\s]+\\/ },
  { name: "Non-GMT timezone tag", regex: /UTC[+-]\d|\+08:00|\+0800/ },
];

const CJK_REGEX = /[\u3400-\u9FFF\uF900-\uFAFF]/;

function walk(dir, relBase = "") {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walk(fullPath, relPath));
    } else if (entry.isFile()) {
      results.push({ fullPath, relPath });
    }
  }
  return results;
}

const files = walk(REPO_ROOT);
const failures = [];

for (const { fullPath, relPath } of files) {
  const ext = path.extname(relPath).toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext)) continue;

  const raw = fs.readFileSync(fullPath);
  if (raw.includes(0)) continue; // skip unexpected binary

  const text = raw.toString("utf8");

  // 1. LF check
  if (text.includes("\r\n")) {
    failures.push(`[CRLF] ${relPath}: contains Windows CRLF line endings; convert to LF.`);
  }

  // 2. English-only repo surface check (excludes hygiene-check.mjs regex literal itself)
  if (relPath !== "scripts/hygiene-check.mjs" && CJK_REGEX.test(text)) {
    failures.push(`[LANG] ${relPath}: contains CJK characters outside public-strata payloads.`);
  }

  // 3. Secret / PII / non-GMT leak check (skip self pattern definitions)
  if (relPath !== "scripts/hygiene-check.mjs") {
    for (const rule of SECRET_OR_LEAK_PATTERNS) {
      if (rule.regex.test(text)) {
        failures.push(`[LEAK:${rule.name}] ${relPath}: matched forbidden pattern.`);
      }
    }
  }

  // 4. Charter Article 0 code-level anti-monetization & anti-tracking lock
  if (CODE_PREFIXES.some((prefix) => relPath.startsWith(prefix))) {
    for (const rule of FORBIDDEN_CODE_PATTERNS) {
      if (rule.regex.test(text)) {
        failures.push(`[CHARTER-LOCK:${rule.name}] ${relPath}: violates Article 0 lock.`);
      }
    }
  }
}

if (failures.length > 0) {
  console.error("Stone & Lantern hygiene check FAILED:\n");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(`Stone & Lantern hygiene check PASSED (${files.length} files verified; pure LF, pure English, pure GMT, zero leaks).`);
