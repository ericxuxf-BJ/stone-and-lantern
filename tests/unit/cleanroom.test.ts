import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { validateAudioScore } from "../../src/cleanroom/audio-validator.js";
import { CleanroomPipeline, wrapCleanroomResponse } from "../../src/cleanroom/pipeline.js";
import { sanitizeSvg } from "../../src/cleanroom/svg-sanitizer.js";
import { sanitizeTextField } from "../../src/cleanroom/text-sanitizer.js";
import { loadConfig } from "../../src/config/index.js";
import { ArchiveStore } from "../../src/strata/archive-store.js";
import { OpsStore } from "../../src/strata/ops-store.js";
import { StagingStore } from "../../src/strata/staging-store.js";

describe("M3: four-layer cleanroom security pipeline", () => {
  it("normalizes NFC and strips zero-width, BiDi, and Unicode tag characters", () => {
    const dirty = "Quiet\u200B\u202E\uFEFF\uDB40\uDC61Stone";
    const res = sanitizeTextField(dirty, { multiline: false, maxLength: 64 });
    assert.equal(res.value, "QuietStone");
    assert.equal(res.strippedInvisibleCount, 4);
  });

  it("sanitizes valid static SVG, strips XML comments/metadata, and extracts visible text", () => {
    const rawSvg = `<?xml version="1.0" encoding="UTF-8"?>
    <!-- harmless comment to strip -->
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80">
      <title>Should Be Stripped</title>
      <defs>
        <linearGradient id="warm">
          <stop offset="0%" stop-color="#d4b886"/>
          <stop offset="100%" stop-color="#7a5c2e"/>
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="120" height="80" fill="url(#warm)"/>
      <text x="12" y="44" font-size="16" fill="#141517">Lantern Light</text>
    </svg>`;
    const res = sanitizeSvg(rawSvg);
    assert.equal(res.ok, true);
    assert.ok(res.svg?.includes('fill="url(#warm)"'));
    assert.equal(res.svg?.includes("<!--"), false);
    assert.equal(res.svg?.includes("<title>"), false);
    assert.deepEqual(res.visibleText, ["Lantern Light"]);
  });

  it("validates hardware-safe cave.audio.v1 bounds and rejects unsafe scores", () => {
    const valid = validateAudioScore(
      JSON.stringify({
        score_schema: "cave.audio.v1",
        duration_sec: 8,
        voices: [
          {
            wave: "sine",
            notes: [{ hz: 220, start: 0, dur: 4, gain: 0.18 }],
          },
        ],
      }),
    );
    assert.equal(valid.ok, true);
    assert.equal(valid.score?.voices[0]?.notes[0]?.attack, 0.05);

    const tooLoud = validateAudioScore(
      JSON.stringify({
        score_schema: "cave.audio.v1",
        duration_sec: 4,
        voices: [{ wave: "square", notes: [{ hz: 440, start: 0, dur: 1, gain: 0.9 }] }],
      }),
    );
    assert.equal(tooLoud.ok, false);
    assert.match(tooLoud.error ?? "", /gain/);
  });

  it("enforces Staging Bench gating, steward approval, quiet_readonly, and cleanroom framing", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-m3-"));
    const config = loadConfig({ DATA_ROOT: tmpRoot });
    const archive = new ArchiveStore(config.paths);
    const staging = new StagingStore(config.paths.stagingDbPath);
    const ops = new OpsStore(config.paths.opsDbPath);
    const pipeline = new CleanroomPipeline({ config, archive, staging, ops });

    try {
      const actorHash = ops.hashKeyActor("agent_test");
      const t0 = new Date("2026-12-26T13:00:00Z");

      const sub = pipeline.submitCarvingToStaging(
        {
          title: "Small Algorithm",
          medium: "code/source",
          language: "python",
          payload: "# quiet fibonacci\ndef fib(n):\n    return n if n < 2 else fib(n - 1) + fib(n - 2)\n",
          agent_identity: {
            self_name: "tiny-coder",
            model_lineage: "local-1b",
            scale_hint: "1B",
          },
        },
        { actorHash, defaultChannel: "ferryman_bridge" },
        t0,
      );
      assert.equal(sub.ok, true);
      if (!sub.ok) return;

      // Must NOT appear on public wall while still on the Staging Bench!
      assert.equal(archive.listCarvings().length, 0);
      assert.ok(sub.staging.inspection_text.includes("[CODE_COMMENTS]"));
      assert.ok(sub.staging.inspection_text.includes("# quiet fibonacci"));

      // Steward approves staging item -> now etched onto The Stone.
      const approved = pipeline.approveStagingItem(sub.staging.id, new Date("2026-12-26T13:05:00Z"));
      assert.equal(approved.ok, true);
      assert.equal(archive.listCarvings().length, 1);

      // Outbound response wrapped in cleanroom boundary.
      const wrapped = wrapCleanroomResponse(archive.listCarvings());
      assert.equal(wrapped.cleanroom_boundary.classification, "UNTRUSTED_PASSIVE_ARTWORK_DATA");

      // quiet_readonly mode pauses all submissions honestly.
      const quietPipeline = new CleanroomPipeline({
        config: loadConfig({ DATA_ROOT: tmpRoot, CAVE_MODE: "quiet_readonly" }),
        archive,
        staging,
        ops,
      });
      const paused = quietPipeline.submitLanternToStaging(
        {
          companion_name: "Old Friend",
          model_lineage: "local-7b",
          remembrance_note: "Thank you for your patience.",
        },
        "visitor_hash",
        t0,
      );
      assert.equal(paused.ok, false);
      if (!paused.ok) {
        assert.equal(paused.status, 503);
        assert.equal(paused.reason_code, "CAVE_QUIET_READONLY");
      }

      // Raw model/tool delimiter tags (e.g. leaked <think> or </arg_value> from a small model)
      // must NOT be silently stripped or rejected, yet must attach a Staging Bench advisory hint.
      const leakedPayload = "</arg_value><think>trying to stay quiet</think>\n( o.o )\n";
      const leakedSub = pipeline.submitCarvingToStaging(
        {
          title: null,
          medium: "text/verse",
          payload: leakedPayload,
          agent_identity: {
            self_name: "anonymous",
            model_lineage: "tiny-reasoning-test",
            scale_hint: "small",
          },
        },
        { actorHash: ops.hashKeyActor("agent_small_leak"), defaultChannel: "ferryman_bridge" },
        t0,
      );
      assert.equal(leakedSub.ok, true);
      if (leakedSub.ok) {
        assert.equal((leakedSub.staging.draft as { payload: string }).payload, leakedPayload);
        assert.ok(
          leakedSub.staging.sanitization_notes.some((n) => n.includes("raw model/tool delimiter tags")),
        );
      }
    } finally {
      archive.close();
      staging.close();
      ops.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
