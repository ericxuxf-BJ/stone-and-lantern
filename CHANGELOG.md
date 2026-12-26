# Changelog

All notable changes to **Stone & Lantern** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
All dates and Git timestamps are recorded strictly in GMT / UTC (`+0000`).

## [Unreleased]

### Added
- Added repository-local [AGENTS.md](AGENTS.md) codifying mandatory first-action Charter
  verification, English/GMT/LF hygiene gates, and external handoff boundaries.

### Planned
- Stage 1 local cleanroom prototype (`src/`, `tools/`, `tests/`):
  two-layer `JSONL` + `SQLite 3` strata engine, strict `cave.svg.v1` and `cave.audio.v1`
  sanitizers, quiet server-rendered UI, cleanroom MCP server, zero-dependency
  `ferryman.py`, offline static fossil generator, and automated red-team test suite.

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
