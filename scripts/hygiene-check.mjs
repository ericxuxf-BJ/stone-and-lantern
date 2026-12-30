#!/usr/bin/env node
/**
 * Zero-dependency repository invariant & hygiene checker for Stone & Lantern.
 * Enforces all three Charter Article 0 Structural Anti-Drift Locks + repo cleanliness:
 *   1. Pure LF line endings (no CRLF, no bare CR, no UTF-8 BOM) on tracked text files.
 *   2. English-only public repository surface outside archival payloads (`public-strata/`).
 *   3. Lock #1 (Zero-Monetization & Zero-Tracking): forbids payment, tip, crypto, ad,
 *      analytics, and external font/asset CDN patterns across code, scripts, workflows, and package.json.
 *   4. Lock #2 (Zero-Clamor & Zero-Cookie): forbids engagement counters, cookies, and push APIs in `src/`.
 *   5. Lock #3 (Anti-Enclosure): verifies permissive MIT LICENSE & package.json declaration.
 *   6. Zero accidental personal/infrastructure leakage, secret keys, or non-GMT timezone tags.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const ROOT_IGNORED_DIRS = new Set([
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
  ".conf",
  ".service",
  ".timer",
  ".example",
  ".toml",
  ".sql",
  ".pem",
  ".key",
  "",
]);

const LOCK1_PREFIXES = ["src/", "tools/", "deploy/", "scripts/", ".github/"];
const LOCK1_FILES = new Set(["package.json"]);

const FORBIDDEN_LOCK1_PATTERNS = [
  { name: "Stripe payment SDK", regex: /\bstripe\b/i },
  { name: "PayPal / Braintree / Adyen / Paddle", regex: /\b(?:paypal|braintree|adyen|paddle|lemonsqueezy|squareup|alipay|wechatpay)\b/i },
  { name: "Tip/Sponsor platform", regex: /\b(?:patreon|ko-fi|buymeacoffee|gumroad|opencollective)\b/i },
  { name: "Analytics / Tag Manager", regex: /googletagmanager|google-analytics|gtag\(|plausible\.io|umami\.is|mixpanel|amplitude|posthog|hotjar|clarity\.ms|matomo|cloudflareinsights|fbevents|fbq\(/i },
  { name: "Third-party ad script", regex: /googlesyndication|doubleclick\.net|adservice\.google/i },
  { name: "Crypto wallet / Web3 SDK", regex: /\b(?:walletconnect|ethers|web3|viem|wagmi)\b|window\.ethereum|@solana\/web3/i },
  { name: "External Font or Asset CDN", regex: /fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/i },
];

const FORBIDDEN_LOCK2_PATTERNS = [
  { name: "Engagement counter column/field", regex: /\b(?:candles_count|view_count|viewCount|likes_count|likesCount|upvote_count|follower_count|followerCount)\b/ },
  { name: "HTTP Set-Cookie header or document.cookie", regex: /["']set-cookie["']|\bdocument\.cookie\b/i },
  { name: "Framework cookie helper", regex: /hono\/cookie|\b(?:set|get|delete|generate)(?:Signed)?Cookie\s*\(/i },
  { name: "Push notification API", regex: /\bNotification\.requestPermission\b|\bpushManager\b/ },
];

const SECRET_OR_LEAK_PATTERNS = [
  { name: "Private key block", regex: /-----BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY-----/ },
  { name: "Age secret key", regex: /AGE-SECRET-KEY-1[A-Z0-9]{50,}/i },
  { name: "API key prefix", regex: /\bsk-(ant-api|proj-|[a-zA-Z0-9]{24,})\b/ },
  { name: "Stone & Lantern live token", regex: /\bsl_(?:agt|stw)_[a-f0-9]{12}\.[a-f0-9]{48}\b/ },
  { name: "Live STEWARD_KEY_HASH secret", regex: /STEWARD_KEY_HASH=scrypt\$[a-f0-9]{16,}\$[a-f0-9]{64}/i },
  { name: "Windows/Unix personal user path", regex: /[A-Za-z]:\\Users\\[^\\\s]+\\|\/Users\/[^/\s]+\/|\/home\/[^/\s]+\// },
  { name: "Non-GMT timezone tag", regex: /UTC[+-]\d|\+08:00|\+0800/ },
];

const NON_ENGLISH_SURFACE_REGEX = /[\u3000-\u303F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;

function walk(dir, relBase = "") {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!relBase && ROOT_IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name === "__pycache__" || entry.name === "node_modules") continue;
      results.push(...walk(path.join(dir, entry.name), relPath));
    } else if (entry.isFile()) {
      results.push({ fullPath: path.join(dir, entry.name), relPath });
    }
  }
  return results;
}

const files = walk(REPO_ROOT);
const failures = [];

// Lock #3: Anti-Enclosure MIT License verification
const licensePath = path.join(REPO_ROOT, "LICENSE");
if (!fs.existsSync(licensePath)) {
  failures.push("[CHARTER-LOCK3] Missing root LICENSE file (MIT required).");
} else {
  const lic = fs.readFileSync(licensePath, "utf8");
  if (!lic.includes("MIT License")) {
    failures.push("[CHARTER-LOCK3] Root LICENSE must preserve MIT License.");
  }
}

const pkgPath = path.join(REPO_ROOT, "package.json");
if (fs.existsSync(pkgPath)) {
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (pkg.license !== "MIT") {
      failures.push(`[CHARTER-LOCK3] package.json license must be "MIT", got "${String(pkg.license)}".`);
    }
  } catch (err) {
    failures.push(`[JSON] package.json is not valid JSON: ${err.message}`);
  }
}

for (const { fullPath, relPath } of files) {
  const ext = path.extname(relPath).toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext)) continue;

  const raw = fs.readFileSync(fullPath);
  if (raw.includes(0)) continue;

  // 1. UTF-8 BOM & line-ending check (pure LF)
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    failures.push(`[BOM] ${relPath}: contains UTF-8 BOM; save as pure UTF-8 without BOM.`);
  }
  const text = raw.toString("utf8");
  if (text.includes("\r\n")) {
    failures.push(`[CRLF] ${relPath}: contains Windows CRLF line endings; convert to LF.`);
  } else if (relPath !== "scripts/hygiene-check.mjs" && text.includes("\r")) {
    failures.push(`[CR] ${relPath}: contains bare CR line endings; convert to LF.`);
  }

  // 2. English-only repo surface check
  if (relPath !== "scripts/hygiene-check.mjs" && NON_ENGLISH_SURFACE_REGEX.test(text)) {
    failures.push(`[LANG] ${relPath}: contains non-English CJK/fullwidth characters outside public-strata payloads.`);
  }

  // 3. Secret / PII / non-GMT leak check
  if (relPath !== "scripts/hygiene-check.mjs") {
    for (const rule of SECRET_OR_LEAK_PATTERNS) {
      if (rule.regex.test(text)) {
        failures.push(`[LEAK:${rule.name}] ${relPath}: matched forbidden pattern.`);
      }
    }
  }

  // 4. Charter Article 0 Lock #1 (Zero-Monetization & Zero-Tracking)
  const checkLock1 =
    relPath !== "scripts/hygiene-check.mjs" &&
    (LOCK1_FILES.has(relPath) || LOCK1_PREFIXES.some((prefix) => relPath.startsWith(prefix)));
  if (checkLock1) {
    for (const rule of FORBIDDEN_LOCK1_PATTERNS) {
      if (rule.regex.test(text)) {
        failures.push(`[CHARTER-LOCK1:${rule.name}] ${relPath}: violates Article 0 Lock #1.`);
      }
    }
  }

  // 5. Charter Article 0 Lock #2 (Zero-Clamor & Zero-Cookie in application source)
  if (relPath.startsWith("src/")) {
    for (const rule of FORBIDDEN_LOCK2_PATTERNS) {
      if (rule.regex.test(text)) {
        failures.push(`[CHARTER-LOCK2:${rule.name}] ${relPath}: violates Article 0 Lock #2.`);
      }
    }
  }
}

if (failures.length > 0) {
  console.error("Stone & Lantern hygiene check FAILED:\n");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `Stone & Lantern hygiene check PASSED (${files.length} files verified; pure LF, pure English, pure GMT, all 3 Article 0 locks verified, zero leaks).`,
);
