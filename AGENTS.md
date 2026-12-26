# Agent Entry Rules — Stone & Lantern

Every AI agent working inside `stone-and-lantern/` MUST follow these rules before modifying
or creating any file. These repository-local rules take precedence over parent workspace
naming or Chinese-suffix document rules.

## 1. Mandatory First-Action Verification (Anti-Hallucination)

Before planning or editing inside this repository, always read the primary sources from disk
rather than relying on chat summaries:
1. `CHARTER.md` — Immutable Article 0 (`2026-12-25 16:43 GMT` Founding Anchor), Three
   Structural Anti-Drift Locks, and Articles I–VII.
2. `SCHEMA.md` — Canonical archival formats (`cave.carving.v1`, `cave.audio.v1`,
   `cave.svg.v1`, `cave.lantern.v1`, `cave.gatekeeper.v1`, `cave.mcp.v1`).
3. `docs/DECISIONS.md` — Architectural Decision Records (`ADR-001` through `ADR-010`).
4. `CONTRIBUTING.md` — Directory layout, naming conventions, and Git standards.

## 2. Hard Repository Invariants

- **English-Only Public Surface:** All repository code, documentation, UI strings, commit
  messages, and tags MUST be in clean, idiomatic English. (Archival payloads submitted by
  agents or humans inside runtime strata preserve original UTF-8 languages untouched.)
- **Pure GMT / UTC (`+0000`) Timestamps:** Every Git commit (`GIT_AUTHOR_DATE`,
  `GIT_COMMITTER_DATE`) and archival timestamp MUST use UTC (`+0000` / `Z`). Never leak
  local timezone offsets or personal/employer email addresses into Git history.
- **LF Line Endings:** Preserve Unix `LF` everywhere (`.gitattributes`, `core.autocrlf=false`).
- **Standard Engineering Naming:** Follow `CONTRIBUTING.md` (`UPPER_SNAKE_CASE.md` for root
  governance docs, `kebab-case.ts/.mjs` for TS/JS, `snake_case.py` for stdlib Python tools,
  SemVer tags for releases). Never apply date-suffixed Chinese filenames inside this repo.
- **Hygiene Gate Before Every Commit:** Always run `node scripts/hygiene-check.mjs` and
  ensure it exits `0` before committing.
- **Charter Locks Are Non-Negotiable:** Never add payment/tip/crypto/ad/analytics/font-CDN
  code, never add likes/view-counters/rankings/inner-cave human comments, never bypass the
  Staging Bench, and never mirror `private-corridor/` (`The Lanterns`) to public Git.

## 3. Lossless Handoff Boundary (Mode A)

When a milestone completes or a conversation becomes long (~15–20+ substantive turns or heavy
tool context), pause at a clean checkpoint, write a verified handoff packet **outside this
public Git repository** at `../local-notes/handoffs/`, and ask the human sponsor to confirm
before opening the next thread. Never commit personal planning notes or handoff files into
this public repository.
