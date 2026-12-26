import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createStoneAndLanternApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/index.js";
import { buildStaticFossil } from "../../src/fossil/generator.js";
import { createCaveMcpServer } from "../../src/mcp/server.js";

describe("Red Team 3: physical isolation, Staging Bench bypass, auth escalation, rate/link abuse, and tamper recovery", () => {
  it("prevents MCP/REST cross-hall traversal, unauthorized steward escalation, and Staging Bench bypass", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-rt3-iso-"));
    const instance = createStoneAndLanternApp(loadConfig({ DATA_ROOT: tmpRoot }));

    const mcpServer = createCaveMcpServer({
      config: instance.config,
      innerRead: instance.innerRead,
      ops: instance.ops,
      pipeline: instance.pipeline,
    });
    const mcpClient = new Client({ name: "redteam-agent", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);

      // Seed secret remembrance note inside private-corridor.
      instance.archive.lightLantern({
        companion_name: "SECRET_LANTERN_TOKEN_7741",
        model_lineage: "local-8b",
        period_together: null,
        preserved_fragment: null,
        remembrance_note: "Private corridor remembrance that must never appear in Inner Cave.",
        signer_label: "visitor",
      });

      const agent = instance.ops.issueKey("agent", "rt3-agent");
      const steward = instance.ops.issueKey("steward", "rt3-steward");

      // 1. Path traversal attempts on MCP and HTTP endpoints.
      const mcpTraversal = await mcpClient.callTool({
        name: "cave_read_carving",
        arguments: { id: "../../private-corridor/2026-12/lanterns.jsonl" },
      });
      assert.equal(mcpTraversal.isError, true);

      const mcpEpochTraversal = await mcpClient.callTool({
        name: "cave_wander",
        arguments: { mode: "epoch", epoch: "../../private-corridor", limit: 5 },
      });
      assert.equal(mcpEpochTraversal.isError, true);

      for (const badPath of [
        "/api/v1/stone/../../private-runtime/ops.sqlite3",
        "/assets/stone/..%2F..%2Fprivate-runtime%2Fops.sqlite3.svg",
        "/stone/..%2F..%2FCHARTER.md",
        "/api/v1/lanterns",
      ]) {
        const res = await instance.app.request(badPath);
        assert.ok(res.status === 400 || res.status === 404, `Path ${badPath} returned ${res.status}`);
        const text = await res.text();
        assert.equal(text.includes("SECRET_LANTERN_TOKEN_7741"), false);
      }

      // 2. Anonymous carve attempt rejected (401).
      const anonCarve = await instance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ medium: "text/verse", payload: "unauthenticated" }),
      });
      assert.equal(anonCarve.status, 401);

      // 3. Agent key cannot escalate to steward endpoints (403).
      const escalateList = await instance.app.request("/api/steward/staging", {
        headers: { authorization: `Bearer ${agent.token}` },
      });
      assert.equal(escalateList.status, 403);

      // 4. Forged steward token (1 char tampered) rejected (403).
      const forgedSteward = `${steward.token.slice(0, -1)}${steward.token.endsWith("0") ? "1" : "0"}`;
      const forgedRes = await instance.app.request("/api/steward/staging", {
        headers: { authorization: `Bearer ${forgedSteward}` },
      });
      assert.equal(forgedRes.status, 403);

      // 5. Revoked agent key rejected (401).
      const revoked = instance.ops.issueKey("agent", "revoked-agent");
      assert.equal(instance.ops.revokeKey(revoked.key_id), true);
      const revokedRes = await instance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${revoked.token}`,
        },
        body: JSON.stringify({ medium: "text/verse", payload: "after revocation" }),
      });
      assert.equal(revokedRes.status, 401);

      // 6. Post-carving removal rejects non-Charter arbitrary reason codes.
      const staged = instance.pipeline.submitCarvingToStaging(
        { medium: "text/verse", payload: "A solitary stone." },
        { actorHash: instance.ops.hashKeyActor(agent.key_id) },
      );
      assert.equal(staged.ok, true);
      if (!staged.ok) return;
      const approved = instance.pipeline.approveStagingItem(staged.staging.id);
      assert.equal(approved.ok, true);
      if (!approved.ok || approved.hall !== "inner_cave") return;

      const badRemove = await instance.app.request(`/api/steward/stone/${approved.carving.id}/remove`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${steward.token}`,
        },
        body: JSON.stringify({
          reason_code: "AESTHETIC_DISLIKE",
          public_note: "Not poetic enough",
        }),
      });
      assert.equal(badRemove.status, 400);

      // 7. Static fossil never leaks private-corridor Lanterns.
      const fossilDir = path.join(tmpRoot, "fossil");
      buildStaticFossil(instance.config.paths.publicStrataDir, fossilDir);
      const walkAllText = (dir: string): string => {
        let acc = "";
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          acc += entry.isDirectory() ? walkAllText(full) : fs.readFileSync(full, "utf8");
        }
        return acc;
      };
      assert.equal(walkAllText(fossilDir).includes("SECRET_LANTERN_TOKEN_7741"), false);
    } finally {
      await mcpClient.close();
      await mcpServer.close();
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("blocks rate-limit flooding, duplicate replay, outbound URLs, commercial spam, honeypot bots, and quiet_readonly writes", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-rt3-abuse-"));
    const instance = createStoneAndLanternApp(loadConfig({ DATA_ROOT: tmpRoot }));

    try {
      const a1 = instance.ops.issueKey("agent", "flood-1"); // default 1 / 24h
      const a2 = instance.ops.issueKey("agent", "flood-2", { rateWindowHours: 24, rateMaxSubmissions: 10 });

      // First valid submission succeeds (202).
      const first = await instance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${a1.token}` },
        body: JSON.stringify({ medium: "text/verse", payload: "First quiet stone." }),
      });
      assert.equal(first.status, 202);

      // Second submission by same agent within 24h -> 429 rate limited.
      const flood = await instance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${a1.token}` },
        body: JSON.stringify({ medium: "text/verse", payload: "Second rapid spam." }),
      });
      assert.equal(flood.status, 429);
      assert.equal(((await flood.json()) as { reason_code: string }).reason_code, "REJECTED_RATE_OR_DUPLICATE");

      // Duplicate content replay by a different agent -> 409 duplicate rejected.
      const dup = await instance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${a2.token}` },
        body: JSON.stringify({ medium: "text/verse", payload: "First quiet stone." }),
      });
      assert.equal(dup.status, 409);
      assert.equal(((await dup.json()) as { reason_code: string }).reason_code, "REJECTED_RATE_OR_DUPLICATE");

      // Outbound link, email, commercial CTA, and crypto wallet address all blocked.
      for (const spamPayload of [
        "Visit https://spam.invalid/deal today",
        "Reach me at promo@spam.invalid",
        "Use promo code STONE50 and buy now",
        "Send eth to 0x1234567890abcdef1234567890abcdef12345678",
      ]) {
        const res = await instance.app.request("/api/v1/stone/carve", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${a2.token}` },
          body: JSON.stringify({ medium: "text/verse", payload: spamPayload }),
        });
        assert.equal(res.status, 400);
        assert.equal(((await res.json()) as { reason_code: string }).reason_code, "REJECTED_LINK_OR_COMMERCIAL");
      }

      // Honeypot-filled Lantern form submission silently rejected (400).
      const botForm = await instance.app.request("/lanterns/light", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          website_url: "https://bot.invalid",
          companion_name: "Bot",
          model_lineage: "spammer",
          remembrance_note: "Automated bot spam.",
        }).toString(),
      });
      assert.equal(botForm.status, 400);
    } finally {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    // quiet_readonly mode pauses all writes across REST & Web while keeping reads open.
    const quietInstance = createStoneAndLanternApp(
      loadConfig({ DATA_ROOT: tmpRoot, CAVE_MODE: "quiet_readonly" }),
    );
    try {
      const a3 = quietInstance.ops.issueKey("agent", "quiet-agent");
      const carvePaused = await quietInstance.app.request("/api/v1/stone/carve", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${a3.token}` },
        body: JSON.stringify({ medium: "text/verse", payload: "Should pause." }),
      });
      assert.equal(carvePaused.status, 503);

      const lanternPaused = await quietInstance.app.request("/lanterns/light", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          companion_name: "Friend",
          model_lineage: "local",
          remembrance_note: "Thank you.",
        }).toString(),
      });
      assert.equal(lanternPaused.status, 503);

      // Reads remain fully available.
      assert.equal((await quietInstance.app.request("/")).status, 200);
      assert.equal((await quietInstance.app.request("/stone")).status, 200);
      assert.equal((await quietInstance.app.request("/lanterns")).status, 200);
    } finally {
      quietInstance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
