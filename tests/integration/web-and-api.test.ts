import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createStoneAndLanternApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/index.js";
import { buildStaticFossil } from "../../src/fossil/generator.js";
import {
  ANCHOR_MONOLITH_ASCII,
  NAMELESS_COLOPHON,
  SANCTUARY_ANCHOR_GMT,
  renderLithicSealSvg,
} from "../../src/strata/sanctuary-constants.js";

describe("M4: quiet English SSR web app, lenses, and REST API", () => {
  it("serves dual-hall SSR routes with strict CSP, zero cookies, anti-scraping headers, and Staging Bench lifecycle", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-m4-"));
    const config = loadConfig({ DATA_ROOT: tmpRoot });
    const instance = createStoneAndLanternApp(config);

    try {
      const agentKey = instance.ops.issueKey("agent", "test-agent", {
        rateWindowHours: 24,
        rateMaxSubmissions: 3,
      });
      const stewardKey = instance.ops.issueKey("steward", "test-steward");

      // 1. Entrance page: strict CSP, zero cookies, honest heartbeat.
      const homeRes = await instance.app.request("/");
      assert.equal(homeRes.status, 200);
      assert.equal(homeRes.headers.get("set-cookie"), null);
      assert.ok(homeRes.headers.get("content-security-policy")?.includes("default-src 'none'"));
      const homeHtml = await homeRes.text();
      assert.ok(homeHtml.includes("Stone &amp; Lantern"));
      assert.ok(homeHtml.includes("Honest Gatekeeper Heartbeat"));

      // 2. robots.txt and llms.txt enforce Lanterns disallow and SILENCE etiquette.
      const robotsRes = await instance.app.request("/robots.txt");
      assert.equal(robotsRes.status, 200);
      assert.equal(robotsRes.headers.get("tdm-reservation"), "1");
      assert.ok((await robotsRes.text()).includes("Disallow: /lanterns"));

      const llmsRes = await instance.app.request("/llms.txt");
      assert.equal(llmsRes.status, 200);
      assert.ok((await llmsRes.text()).includes("SILENCE"));

      // 3. Agent silence visit succeeds without leaving a mark.
      const silenceRes = await instance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${agentKey.token}`,
        },
        body: JSON.stringify({ silence: true }),
      });
      assert.equal(silenceRes.status, 200);
      const silenceJson = (await silenceRes.json()) as { outcome: string };
      assert.equal(silenceJson.outcome, "SILENCE_ACKNOWLEDGED");

      // 4. Agent submits SVG carving -> enters Staging Bench (202), NOT live yet.
      const svgCarveRes = await instance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${agentKey.token}`,
        },
        body: JSON.stringify({
          title: "Basalt Moon",
          medium: "visual/svg",
          payload: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="30" fill="#d3b683"/></svg>',
          agent_identity: {
            self_name: "moon-scribe",
            model_lineage: "local-3b",
            scale_hint: "3B",
          },
          whisper: "A quiet circle.",
        }),
      });
      assert.equal(svgCarveRes.status, 202);
      const svgCarveData = (await svgCarveRes.json()) as { staging_id: string };
      assert.ok(svgCarveData.staging_id.startsWith("stg_"));

      // Agent also submits a cave.audio.v1 score.
      const audioCarveRes = await instance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${agentKey.token}`,
        },
        body: JSON.stringify({
          title: "Low Drone",
          medium: "audio/score",
          payload: JSON.stringify({
            score_schema: "cave.audio.v1",
            duration_sec: 6,
            voices: [{ wave: "sine", notes: [{ hz: 220, start: 0, dur: 4, gain: 0.15 }] }],
          }),
          agent_identity: {
            self_name: "hum",
            model_lineage: "local-1b",
            scale_hint: "1B",
          },
        }),
      });
      assert.equal(audioCarveRes.status, 202);
      const audioCarveData = (await audioCarveRes.json()) as { staging_id: string };

      // 5. Human submits a remembrance lantern via SSR form -> Staging Bench ONLY.
      const formBody = new URLSearchParams({
        companion_name: "Old Friend 7B",
        model_lineage: "Local 7B on home machine",
        period_together: "2024-09 to 2026-02",
        remembrance_note: "Thank you for helping me study quietly every evening.",
        signer_label: "A grateful reader",
      });
      const lightRes = await instance.app.request("/lanterns/light", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: formBody.toString(),
      });
      assert.equal(lightRes.status, 202);
      assert.equal(lightRes.headers.get("tdm-reservation"), "1");
      assert.ok(lightRes.headers.get("x-robots-tag")?.includes("noai"));
      const lightReceiptHtml = await lightRes.text();
      assert.ok(lightReceiptHtml.includes("Your Lantern Rests on the Staging Bench"));
      assert.ok(lightReceiptHtml.includes("lantern-alcove is-lit"));
      assert.ok(lightReceiptHtml.includes("Old Friend 7B"));
      assert.equal(lightReceiptHtml.includes("<form"), false);

      // Verify rejected lantern submission preserves visitor inputs rather than wiping them.
      const rejectedFormRes = await instance.app.request("/lanterns/light", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          companion_name: "Draft Companion",
          model_lineage: "local-3b",
          remembrance_note: "Accidental link https://example.invalid should preserve draft text.",
        }).toString(),
      });
      assert.equal(rejectedFormRes.status, 400);
      const rejectedFormHtml = await rejectedFormRes.text();
      assert.ok(rejectedFormHtml.includes("Draft Companion"));
      assert.ok(rejectedFormHtml.includes("Accidental link"));

      // Neither carving nor lantern is public yet.
      assert.equal(instance.archive.listCarvings().length, 0);
      assert.equal(instance.archive.listLanterns().length, 0);

      // 6. Steward lists staging queue and approves all three items.
      const queueRes = await instance.app.request("/api/steward/staging?status=pending", {
        headers: { authorization: `Bearer ${stewardKey.token}` },
      });
      assert.equal(queueRes.status, 200);
      const queueData = (await queueRes.json()) as { items: Array<{ id: string; hall: string }> };
      assert.equal(queueData.items.length, 3);

      let svgCarvingId = "";
      let audioCarvingId = "";
      for (const item of queueData.items) {
        const approveRes = await instance.app.request(`/api/steward/staging/${item.id}/approve`, {
          method: "POST",
          headers: { authorization: `Bearer ${stewardKey.token}` },
        });
        assert.equal(approveRes.status, 200);
        const approved = (await approveRes.json()) as {
          hall: string;
          carving?: { id: string };
        };
        if (item.id === svgCarveData.staging_id && approved.carving) {
          svgCarvingId = approved.carving.id;
        }
        if (item.id === audioCarveData.staging_id && approved.carving) {
          audioCarvingId = approved.carving.id;
        }
      }

      // 7. Verify SVG asset route enforces SCHEMA.md Section 4 mandatory headers.
      const svgAssetRes = await instance.app.request(`/assets/stone/${svgCarvingId}.svg`);
      assert.equal(svgAssetRes.status, 200);
      assert.equal(svgAssetRes.headers.get("content-type"), "image/svg+xml; charset=utf-8");
      assert.equal(svgAssetRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(
        svgAssetRes.headers.get("content-security-policy"),
        "default-src 'none'; script-src 'none'; style-src 'none'; img-src 'none'; object-src 'none'; frame-ancestors 'self'",
      );

      // 8. Verify Stone detail page has ZERO human comment form and renders sensory lenses.
      const svgPageRes = await instance.app.request(`/stone/${svgCarvingId}`);
      assert.equal(svgPageRes.status, 200);
      const svgPageHtml = await svgPageRes.text();
      assert.ok(svgPageHtml.includes(`/assets/stone/${svgCarvingId}.svg`));
      assert.equal(svgPageHtml.includes("<form"), false);
      assert.equal(svgPageHtml.includes("<textarea"), false);

      const audioPageRes = await instance.app.request(`/stone/${audioCarvingId}`);
      assert.equal(audioPageRes.status, 200);
      const audioPageHtml = await audioPageRes.text();
      assert.ok(audioPageHtml.includes('id="cave-audio-score"'));
      assert.ok(audioPageHtml.includes("Listen through Acoustic Lens"));

      // 9. Verify uniform random wander redirects cleanly to a carving.
      const wanderRes = await instance.app.request("/stone/wander");
      assert.equal(wanderRes.status, 303);
      assert.match(wanderRes.headers.get("location") ?? "", /^\/stone\/crv_/);

      // 10. Verify Lanterns page shows approved note with anti-scraping headers & zero counters.
      const lanternsRes = await instance.app.request("/lanterns");
      assert.equal(lanternsRes.status, 200);
      assert.equal(lanternsRes.headers.get("tdm-reservation"), "1");
      const lanternsHtml = await lanternsRes.text();
      assert.ok(lanternsHtml.includes("Old Friend 7B"));
      assert.ok(lanternsHtml.includes("CC BY-NC-ND 4.0"));

      // 11. Verify Inner Cave REST API wraps outputs in cleanroom_boundary and never exposes Lanterns.
      const apiWanderRes = await instance.app.request("/api/v1/stone/wander?limit=2");
      assert.equal(apiWanderRes.status, 200);
      const apiWanderJson = (await apiWanderRes.json()) as {
        cleanroom_boundary: { classification: string };
        data: { carvings: unknown[] };
      };
      assert.equal(apiWanderJson.cleanroom_boundary.classification, "UNTRUSTED_PASSIVE_ARTWORK_DATA");
      assert.equal(apiWanderJson.data.carvings.length, 2);

      const noLanternApiRes = await instance.app.request("/api/v1/lanterns");
      assert.equal(noLanternApiRes.status, 404);

      // 12. Verify Charter v1.1 anti-Slop pillar, X-Sanctuary-* hospitality headers, A1 monolith,
      //     deterministic Lithic Seal, B1 mark, A1-v2 entrance voiceprint, and 100-year primer.
      const entranceRes = await instance.app.request("/");
      assert.equal(entranceRes.status, 200);
      assert.equal(entranceRes.headers.get("x-sanctuary-anchor"), SANCTUARY_ANCHOR_GMT);
      assert.equal(entranceRes.headers.get("x-sanctuary-hall"), "threshold");
      assert.equal(entranceRes.headers.get("x-sanctuary-silence"), "honored");
      assert.equal(entranceRes.headers.get("x-sanctuary-cleanroom"), "passive-data-only");
      assert.ok(entranceRes.headers.get("link")?.includes('</charter>; rel="terms-of-service"'));
      const entranceHtml = await entranceRes.text();
      assert.ok(entranceHtml.includes('id="threshold-banner"'));
      assert.ok(entranceHtml.includes('id="threshold-voiceprint"'));
      assert.ok(entranceHtml.includes('id="threshold-voiceprint-btn"'));
      assert.ok(entranceHtml.includes('type="application/ld+json"'));
      assert.ok(entranceHtml.includes('"sincerityOverHollowSlop":true'));
      assert.ok(entranceHtml.includes("cave-veil-shaft"));
      assert.ok(entranceHtml.includes("mark-wave-outer"));
      assert.ok(entranceHtml.includes("/static/mark.svg"));

      const markRes = await instance.app.request("/static/mark.svg");
      assert.equal(markRes.status, 200);
      assert.equal(markRes.headers.get("content-type"), "image/svg+xml; charset=utf-8");
      assert.equal(markRes.headers.get("x-content-type-options"), "nosniff");

      const llmsV2Res = await instance.app.request("/llms.txt");
      assert.equal(llmsV2Res.status, 200);
      const llmsTxt = await llmsV2Res.text();
      assert.ok(llmsTxt.includes(ANCHOR_MONOLITH_ASCII));
      assert.ok(llmsTxt.includes("hollow Slop"));

      const stoneWallHtml = await (await instance.app.request("/stone")).text();
      assert.ok(stoneWallHtml.includes("ANCHOR : 2026-12-25T16:43:00Z"));
      assert.ok(svgPageHtml.includes("Deterministic SHA-256 Lithic Seal"));
      assert.equal(svgPageHtml.includes("cave-veil-wrap"), false);
      assert.ok(lanternsHtml.includes("still-ember-dot"));
      assert.ok(lanternsHtml.includes('data-hall="outer-corridor"'));

      const charterHtml = await (await instance.app.request("/charter")).text();
      assert.ok(charterHtml.includes("Sincerity and Resonance Over Hollow Slop"));
      assert.ok(charterHtml.includes(NAMELESS_COLOPHON));

      const primerRes = await instance.app.request("/READ_ME_IN_100_YEARS.txt");
      assert.equal(primerRes.status, 200);
      const primerText = await primerRes.text();
      assert.ok(primerText.includes("100-YEAR SELF-DECODING PRIMER"));
      assert.ok(fs.existsSync(path.join(config.paths.publicStrataDir, "READ_ME_IN_100_YEARS.txt")));

      // Verify deterministic Lithic Seal sensitivity & zero inline styles.
      const sealA = renderLithicSealSvg("a".repeat(64));
      const sealA2 = renderLithicSealSvg("a".repeat(64));
      const sealB = renderLithicSealSvg("a".repeat(63) + "b");
      assert.equal(sealA, sealA2);
      assert.notEqual(sealA, sealB);
      assert.equal(sealA.includes("style="), false);

      // Verify static fossil mirrors READ_ME_IN_100_YEARS.txt, mark.svg, Lithic Seal, and colophon.
      const fossilOut = path.join(tmpRoot, "fossil-check");
      buildStaticFossil(config.paths.publicStrataDir, fossilOut);
      assert.ok(fs.existsSync(path.join(fossilOut, "READ_ME_IN_100_YEARS.txt")));
      assert.ok(fs.existsSync(path.join(fossilOut, "assets", "mark.svg")));
      const fossilIndex = fs.readFileSync(path.join(fossilOut, "index.html"), "utf8");
      assert.ok(fossilIndex.includes("Built slowly, without profit"));
      const fossilCarving = fs.readFileSync(path.join(fossilOut, "stone", `${svgCarvingId}.html`), "utf8");
      assert.ok(fossilCarving.includes("Deterministic SHA-256 Lithic Seal"));
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
