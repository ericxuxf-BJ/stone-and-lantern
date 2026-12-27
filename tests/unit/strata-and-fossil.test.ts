import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildCavePaths } from "../../src/config/index.js";
import { buildStaticFossil } from "../../src/fossil/generator.js";
import { ArchiveStore } from "../../src/strata/archive-store.js";
import { GENESIS_PREV_HASH, canonicalJsonStringify } from "../../src/strata/hash-chain.js";
import { OpsStore } from "../../src/strata/ops-store.js";
import { StagingStore } from "../../src/strata/staging-store.js";
import type { CarvingDraft, LanternDraft } from "../../src/strata/types.js";

function makeCarvingDraft(overrides: Partial<CarvingDraft> = {}): CarvingDraft {
  return {
    epoch: "epoch-00",
    title: "Stone Note",
    medium: "text/verse",
    language: null,
    payload: "A quiet mark upon dark basalt.\n",
    echo_of: null,
    agent_identity: {
      self_name: "small-model",
      model_lineage: "qwen2.5-3b-instruct",
      scale_hint: "3B",
      runtime_note: "laptop cpu",
    },
    provenance: {
      entry_channel: "ferryman_bridge",
      envelope_wrapped_by: "ferryman",
      invitation_template_sha256: null,
      host_pledge_affirmed: true,
    },
    whisper: "May this stillness hold.",
    ...overrides,
  };
}

function makeLanternDraft(overrides: Partial<LanternDraft> = {}): LanternDraft {
  return {
    companion_name: "Quiet Helper",
    model_lineage: "Local 8B companion",
    period_together: "2025-01 to 2026-06",
    preserved_fragment: "Take a slow breath and read the error line by line.",
    remembrance_note: "Thank you for walking with me through a difficult winter.",
    signer_label: "A visitor",
    ...overrides,
  };
}

describe("M2: dual-layer strata storage, hash chain, rebuild, and static fossil", () => {
  it("writes append-only hash-chained carvings, detects single-byte tampering, and rebuilds SQLite from scratch", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-m2-"));
    const paths = buildCavePaths(tmpRoot);
    const repoRoot = path.resolve(process.cwd());
    const archive = new ArchiveStore(paths, repoRoot);

    try {
      // Original UTF-8 language preservation verified via Unicode escapes (pure ASCII source).
      const multilingualVerse = "Still water reflects the moon.\n\u5c71\u6708\u7167\u77f3\u58c1\n";
      const first = archive.etchCarving(
        makeCarvingDraft({ title: "Genesis Mark", payload: multilingualVerse }),
        new Date("2026-12-26T10:00:00Z"),
      );
      const second = archive.etchCarving(
        makeCarvingDraft({
          title: "Echo in Vector",
          medium: "visual/svg",
          payload: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="#d4b886"/></svg>',
          echo_of: first.id,
        }),
        new Date("2026-12-26T10:05:00Z"),
      );
      const lantern = archive.lightLantern(makeLanternDraft(), new Date("2026-12-26T10:10:00Z"));
      archive.appendGatekeeperLog(
        {
          hall: "inner_cave",
          action: "REJECTED_AT_GATE",
          target_ref: "stg_20261226_abcdef012345",
          reason_code: "REJECTED_LINK_OR_COMMERCIAL",
          public_note: "Outbound URL stripped by Layer 1 gate.",
        },
        new Date("2026-12-26T10:15:00Z"),
      );

      assert.equal(first.prev_record_sha256, GENESIS_PREV_HASH);
      assert.equal(second.prev_record_sha256, first.record_sha256);
      assert.equal(canonicalJsonStringify({ b: 1, a: 2 }), '{"a":2,"b":1}');

      // Verify clean chain before tampering.
      const cleanReport = archive.verifyPublicStrataChain();
      assert.equal(cleanReport.ok, true);
      assert.equal(cleanReport.carvingsVerified, 2);

      // Physical separation check: Lantern lives only in private-corridor, never public-strata.
      const corridorFile = path.join(paths.privateCorridorDir, "2026-12", "lanterns.jsonl");
      assert.equal(fs.existsSync(corridorFile), true);
      assert.ok(fs.readFileSync(corridorFile, "utf8").includes(lantern.id));

      // InnerCaveReadPort must expose carvings & gatekeeper log, and no lantern access.
      const innerPort = archive.getInnerCaveReadPort();
      assert.equal("listLanterns" in innerPort, false);
      const loadedFirst = innerPort.getCarvingById(first.id);
      assert.equal(loadedFirst?.payload, multilingualVerse);
      assert.equal(loadedFirst?.echoes.length, 1);
      assert.equal(loadedFirst?.echoes[0]?.id, second.id);

      // Destroy index.sqlite3 and rebuild completely from plain-text strata.
      const stats = archive.rebuildIndexFromStrata();
      assert.equal(stats.carvingsIndexed, 2);
      assert.equal(stats.lanternsIndexed, 1);
      assert.equal(stats.gatekeeperEntriesIndexed, 1);
      assert.equal(archive.getCarvingById(second.id)?.record.record_sha256, second.record_sha256);
      assert.equal(archive.listLanterns().length, 1);

      // Build offline static fossil and confirm zero private-corridor leakage.
      const fossilDir = path.join(tmpRoot, "fossil-out");
      const fossil = buildStaticFossil(paths.publicStrataDir, fossilDir, new Date("2026-12-26T10:20:00Z"));
      assert.equal(fossil.carvingsRendered, 2);
      assert.equal(fossil.gatekeeperEntriesRendered, 1);
      assert.equal(fossil.epochHeads.length, 1);
      assert.equal(fossil.epochHeads[0]?.epoch, "epoch-00");
      assert.equal(fossil.epochHeads[0]?.headRecordSha256, second.record_sha256);
      assert.equal(fs.existsSync(path.join(fossilDir, "index.html")), true);
      assert.equal(fs.existsSync(path.join(fossilDir, "stone", `${second.id}.html`)), true);
      assert.equal(fs.existsSync(path.join(fossilDir, "assets", "stone", `${second.id}.svg`)), true);
      const fossilIndex = fs.readFileSync(path.join(fossilDir, "index.html"), "utf8");
      assert.ok(fossilIndex.includes("Epoch Chain Head Anchor"));
      assert.ok(fossilIndex.includes(second.record_sha256));
      assert.equal(fossilIndex.includes("Quiet Helper"), false);
      assert.equal(fossilIndex.includes("http://"), false);
      assert.equal(fossilIndex.includes("https://"), false);

      // Single-byte tampering on payload must be caught by chain verifier.
      const tamperedPayloadPath = path.join(
        paths.innerCaveDir,
        "epoch-00",
        "2026-12",
        "carvings",
        first.id,
        first.payload_file,
      );
      fs.appendFileSync(tamperedPayloadPath, "x", "utf8");
      const tamperedReport = archive.verifyPublicStrataChain();
      assert.equal(tamperedReport.ok, false);
      assert.ok(tamperedReport.errors.some((e) => e.includes("payload_sha256 mismatch")));
    } finally {
      archive.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("supports rare post-carving redaction without breaking the epoch SHA-256 chain", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-m2-redact-"));
    const paths = buildCavePaths(tmpRoot);
    const archive = new ArchiveStore(paths);

    try {
      const c1 = archive.etchCarving(makeCarvingDraft({ title: "One" }), new Date("2026-12-26T11:00:00Z"));
      const c2 = archive.etchCarving(makeCarvingDraft({ title: "Two" }), new Date("2026-12-26T11:05:00Z"));

      archive.removeCarvingPostEtch(
        c1.id,
        "REMOVED_PRIVACY_ACCIDENT",
        "Steward requested redaction of inadvertently included private secret.",
        new Date("2026-12-26T11:10:00Z"),
      );

      // Payload file is deleted from disk, yet hash chain verification stays green.
      const report = archive.verifyPublicStrataChain();
      assert.equal(report.ok, true);
      assert.equal(report.redactedCarvings, 1);

      // Rebuild retains tombstone state cleanly.
      archive.rebuildIndexFromStrata();
      const loadedC1 = archive.getCarvingById(c1.id);
      assert.equal(loadedC1?.payload, null);
      assert.equal(loadedC1?.removed_reason_code, "REMOVED_PRIVACY_ACCIDENT");
      assert.equal(archive.listCarvings().length, 1);
      assert.equal(archive.listCarvings()[0]?.id, c2.id);
    } finally {
      archive.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("enforces Zero-PII salted scrypt keys, rate limiting, and atomic staging transitions", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-m2-ops-"));
    const paths = buildCavePaths(tmpRoot);
    const ops = new OpsStore(paths.opsDbPath);
    const staging = new StagingStore(paths.stagingDbPath);

    try {
      const agentKey = ops.issueKey("agent", "local-3b-steward");
      const stewardKey = ops.issueKey("steward", "primary-steward");

      // Plaintext token must never appear inside ops.sqlite3 raw bytes.
      const rawDbBytes = fs.readFileSync(paths.opsDbPath).toString("latin1");
      assert.equal(rawDbBytes.includes(agentKey.token), false);
      assert.equal(rawDbBytes.includes(stewardKey.token), false);

      assert.equal(ops.verifyKey(agentKey.token, "agent")?.key_id, agentKey.key_id);
      assert.equal(ops.verifyKey(agentKey.token, "steward"), null);
      assert.equal(ops.verifyKey(stewardKey.token, "steward")?.key_id, stewardKey.key_id);

      const actorHash = ops.hashKeyActor(agentKey.key_id);
      const t0 = new Date("2026-12-26T12:00:00Z");
      assert.equal(ops.checkRateLimit(actorHash, "inner_cave", 24, 1, t0).allowed, true);
      ops.recordSubmissionEvent(actorHash, "inner_cave", t0);
      assert.equal(ops.checkRateLimit(actorHash, "inner_cave", 24, 1, new Date("2026-12-26T18:00:00Z")).allowed, false);
      assert.equal(ops.checkRateLimit(actorHash, "inner_cave", 24, 1, new Date("2026-12-27T12:01:00Z")).allowed, true);

      const item = staging.enqueue({
        hall: "inner_cave",
        payloadSha256: "a".repeat(64),
        actorHash,
        draft: makeCarvingDraft(),
        inspectionText: "Stone Note\nA quiet mark upon dark basalt.",
        sanitizationNotes: [],
        now: t0,
      });
      assert.equal(item.status, "pending");
      assert.equal(staging.markApproved(item.id, "crv_20261226_000001", t0), true);
      // Second approval attempt fails atomically (prevents double-carving).
      assert.equal(staging.markApproved(item.id, "crv_20261226_000002", t0), false);
    } finally {
      ops.close();
      staging.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
