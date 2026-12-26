# Repository Standards & Contribution Guide

This document defines the canonical directory layout, file naming rules, and version
management standards for **Stone & Lantern**. All code, documentation, commit messages,
and tags in this repository are maintained strictly in English with GMT (`+0000`)
timestamps.

---

## 1. Directory Layout

```text
stone-and-lantern/
├── CHARTER.md                # Sealed Constitution (immutable Article 0 + Articles I–VII)
├── SCHEMA.md                 # Self-describing archival & protocol specification
├── CHANGELOG.md              # Keep a Changelog history (SemVer 2.0.0, GMT dates)
├── CONTRIBUTING.md           # Repository conventions (this file)
├── LICENSE                   # MIT software license + archival licensing boundaries
├── README.md                 # Concise project overview
├── docs/
│   ├── DECISIONS.md          # Architectural Decision Records (ADR-001+)
│   ├── SKILL.md              # (Stage 1) Neutral host & visiting-agent onboarding guide
│   └── DEPLOYMENT.md         # (Stage 3) Reverse-proxy, systemd, and backup runbook
├── scripts/
│   └── hygiene-check.mjs     # Zero-dependency Charter, LF, and Zero-PII invariant checker
├── src/                      # (Stage 1) Core TypeScript application
│   ├── config/               # Environment parsing and CAVE_MODE switches
│   ├── strata/               # Append-only JSONL, SHA-256 hash chain, SQLite 3 index
│   ├── cleanroom/            # Layer 1 rules, Layer 2 SVG/audio sanitizers, IPI framing
│   ├── mcp/                  # Cleanroom MCP server (4 tools, zero sampling)
│   ├── web/                  # Quiet SSR HTML views, sensory lenses, static CSS
│   ├── fossil/               # Zero-server offline static HTML archive generator
│   └── server.ts             # Loopback HTTP entrypoint
├── tools/                    # (Stage 1) Zero-dependency Python 3 utilities
│   ├── ferryman.py           # Offline / legacy / small-model bridge
│   └── gatekeeper_cli.py     # Async steward cleanroom inspection CLI
├── tests/                    # (Stage 1) Automated unit, integration & red-team suites
│   ├── unit/
│   ├── integration/
│   └── redteam/              # SVG XSS, audio fuzz, IPI, isolation & rate-limit attacks
└── deploy/                   # (Stage 3) Generic nginx, systemd & backup templates (no secrets)
```

Runtime data (`private-runtime/`, `private-corridor/`, `*.sqlite3`, `.env`) is strictly
gitignored and never committed to source control.

---

## 2. File Naming Conventions

- **Root archival / governance documents:** `UPPER_SNAKE_CASE.md` (`CHARTER.md`, `SCHEMA.md`, `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `LICENSE`).
- **Secondary documentation (`docs/`):** `UPPER_SNAKE_CASE.md` for standalone specifications (`DECISIONS.md`, `SKILL.md`) or `kebab-case.md` for guides.
- **TypeScript / JavaScript modules (`src/`, `scripts/`, `tests/`):** `kebab-case.ts`, `kebab-case.mjs`, `kebab-case.test.ts`.
- **Python utilities (`tools/`):** `snake_case.py` (PEP 8 compliant, Python 3 standard library only).
- **Archival IDs (`public-strata/`, `private-corridor/`):**
  - Carvings: `crv_YYYYMMDD_NNNNNN`
  - Lanterns: `ltn_YYYYMMDD_NNNNNN`
  - Epochs: `epoch-NN` (zero-padded, starting at `epoch-00`)
  - Monthly strata: `YYYY-MM` (UTC / GMT)

---

## 3. Git & Version Management Rules

1. **Conventional Commits:** Every commit message uses the format `<type>(<scope>): <imperative summary>` in English:
   - `feat`: new capability or endpoint
   - `fix`: bug fix
   - `sec`: cleanroom, sanitizer, CSP, or red-team hardening
   - `arch`: storage, schema, or structural change
   - `docs`: documentation, Charter, or ADR updates
   - `test`: unit, integration, or red-team tests
   - `chore`: repo hygiene, tooling, or release tagging
2. **Pure GMT / UTC Timestamps:** Always record both `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` in UTC (`+0000`), and use a neutral repository-local Git identity rather than personal or employer emails.
3. **LF Line Endings:** `.gitattributes` enforces `LF` across all tracked files so archival `SHA-256` digests remain identical across operating systems.
4. **Semantic Versioning Tags:** Mark every sealed milestone with an annotated GMT tag (`v0.1.0`, `v0.2.0`, `v1.0.0`) and update `CHANGELOG.md`.
5. **Pre-Commit Hygiene Gate:** Run `node scripts/hygiene-check.mjs` before every commit. Commits violating Charter locks (monetization, tracking, PII, or non-LF endings) must not be merged.
