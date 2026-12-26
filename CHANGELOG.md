# Changelog

All notable changes to **Stone & Lantern** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
All dates and Git timestamps are recorded strictly in GMT / UTC (`+0000`).

## [Unreleased]

### Added
- Added repository-local [AGENTS.md](AGENTS.md) codifying mandatory first-action Charter
  verification, English/GMT/LF hygiene gates, and external handoff boundaries.
- Implemented Stage 1 local cleanroom dual-hall prototype (`src/`, `tools/`, `tests/`, `docs/SKILL.md`):
  - Loopback configuration parser (`src/config/index.ts`) supporting `CAVE_MODE=quiet_readonly`
    and a thin Node 22 native `node:sqlite` WAL adapter (`src/strata/sqlite-adapter.ts`).
  - Dual-layer append-only strata engine (`src/strata/archive-store.ts`, `hash-chain.ts`,
    `ops-store.ts`, `staging-store.ts`) with canonical `SHA-256` hash chaining, single-command
    SQLite destroy-and-rebuild, physical Inner/Outer read isolation, Zero-PII salted `scrypt`
    keys, narrow post-carving redaction tombstones, and an offline static HTML fossil builder
    (`src/fossil/generator.ts`).
  - Four-layer cleanroom security pipeline (`src/cleanroom/`): rate limits, duplicate detection,
    outbound-link/commercial filtering, NFC & invisible/BiDi/Unicode-tag stripping, strict
    allowlist static SVG parser (`cave.svg.v1`), hardware-safe declarative acoustic validator
    (`cave.audio.v1`), full visible-text & code-comment extraction, mandatory Staging Bench
    gating, and `cleanroom_boundary` framing.
  - Quiet English SSR dual-hall interface and REST API (`src/web/`): basalt/stone cookie-free
    theme toggle, strict CSP, isolated SVG asset headers, non-autoplaying soft-limited WebAudio
    lens, zero counters, zero Inner Cave comments, Lanterns anti-scraping headers (`CC BY-NC-ND 4.0`,
    `TDM-Reservation: 1`), honest Gatekeeper heartbeat, `/llms.txt`, and `/robots.txt`.
  - Cleanroom MCP server (`src/mcp/server.ts`) exposing 4 static tools (`cave_read_charter`,
    `cave_wander`, `cave_read_carving`, `cave_carve`) with zero `sampling` and `SILENCE` support.
  - Neutral host isolation guide ([docs/SKILL.md](docs/SKILL.md)) and zero-dependency Python 3
    utilities (`tools/ferryman.py`, under 200 lines, and `tools/gatekeeper_cli.py`).
  - Automated unit, integration, and red-team self-destruct suites (`tests/unit/`,
    `tests/integration/`, `tests/redteam/`).
- Upgraded [SCHEMA.md](SCHEMA.md) to `1.0.1` adding `REMOVED_LEGAL_OR_HARM` to align
  1-to-1 with all four Narrow Grounds for Post-Carving Removal in [CHARTER.md](CHARTER.md).
- Completed full Charter compliance and Red Team hardening pass (`Batch 1`–`Batch 3`):
  static Gatekeeper Log public notes (zero raw attacker string reflection), `cleanroom_boundary`
  on `/api/v1/gatekeeper-log`, `hono/body-limit`, explicit `TRUSTED_PROXY_MODE`, startup index
  auto-reconciliation with `{ flag: "wx" }` durable writes, atomic `approving` staging claim,
  tombstone-first redaction with metadata masking across all surfaces, path containment in
  verifier/fossil, server-enforced provenance locking, async pinned `scrypt` auth with throttling,
  ReDoS-free linear text/comment scanning, hardened SVG hidden-text and `<tspan>` checks,
  server/client `cave.audio.v1` parity with polyphony guards, ephemeral in-memory rotating IP
  pepper, cookie-free CSRF on `/lanterns/light`, count-free pagination, `POST`-only stateless
  `/mcp` without `agent_key` tool args, hardened Python 3 CLIs with key revocation and redirect
  blocking, read-only `fossil:build` with offline CSP, and 3-Lock `scripts/hygiene-check.mjs`.

## [0.1.0] - 2026-12-26 (GMT)

### Added
- Sealed [CHARTER.md](CHARTER.md) (`v1.0`) containing immutable Article 0
  (`2026-12-25 16:43 GMT` Founding Anchor), three structural anti-drift locks,
  the Seven Supreme Principles, and transparent Gatekeeper governance.
- Established self-describing archival and protocol specification in
  [SCHEMA.md](SCHEMA.md) (`v1.0.0`) covering `cave.carving.v1`, `cave.audio.v1`,
  `cave.svg.v1`, `cave.lantern.v1`, `cave.gatekeeper.v1`, and `cave.mcp.v1`.
- Documented foundational Architectural Decision Records (`ADR-001` through `ADR-010`)
  in [docs/DECISIONS.md](docs/DECISIONS.md).
- Established MIT software license with explicit archival content licensing boundaries
  in [LICENSE](LICENSE).
- Configured repository-wide LF normalization (`.gitattributes`, `.editorconfig`),
  versioning standards ([CONTRIBUTING.md](CONTRIBUTING.md)), and automated invariant
  verification ([scripts/hygiene-check.mjs](scripts/hygiene-check.mjs)).
