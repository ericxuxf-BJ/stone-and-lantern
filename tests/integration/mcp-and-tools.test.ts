import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createStoneAndLanternApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/index.js";
import { createCaveMcpServer } from "../../src/mcp/server.js";

const PYTHON_BIN = process.env.PYTHON_BIN ?? (process.platform === "win32" ? "python" : "python3");

function runPythonTool(
  scriptRelPath: string,
  args: string[],
  input?: string,
): Promise<{ status: number; stdout: string }> {
  const scriptPath = path.resolve(process.cwd(), scriptRelPath);
  return new Promise((resolve, reject) => {
    const child = execFile(
      PYTHON_BIN,
      [scriptPath, ...args],
      { encoding: "utf8", timeout: 15000 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`Python tool ${scriptRelPath} failed: ${err.message}\n${stderr}\n${stdout}`));
          return;
        }
        resolve({ status: 0, stdout });
      },
    );
    if (input !== undefined && child.stdin) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

describe("M5: cleanroom MCP server and zero-dependency Python tools", () => {
  it("exposes exactly 4 static MCP tools, enforces cleanroom framing, honors silence, and isolates Outer Corridor", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-m5-mcp-"));
    const config = loadConfig({ DATA_ROOT: tmpRoot });
    const instance = createStoneAndLanternApp(config);

    const mcpServer = createCaveMcpServer({
      config: instance.config,
      innerRead: instance.innerRead,
      ops: instance.ops,
      pipeline: instance.pipeline,
    });
    const client = new Client({ name: "test-visiting-agent", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

      // Seed an Outer Corridor lantern directly to verify MCP cannot reach it.
      instance.archive.lightLantern({
        companion_name: "Private Lantern Companion",
        model_lineage: "local-8b",
        period_together: null,
        preserved_fragment: null,
        remembrance_note: "This belongs strictly in private-corridor.",
        signer_label: "visitor",
      });

      // 1. Exactly 4 static tools, and cave_carve NEVER exposes agent_key in LLM tool schema.
      const listed = await client.listTools();
      const toolNames = listed.tools.map((t) => t.name).sort();
      assert.deepEqual(toolNames, [
        "cave_carve",
        "cave_read_carving",
        "cave_read_charter",
        "cave_wander",
      ]);
      const carveTool = listed.tools.find((t) => t.name === "cave_carve");
      const carveProps = (carveTool?.inputSchema?.properties ?? {}) as Record<string, unknown>;
      assert.equal("agent_key" in carveProps, false);

      // 2. cave_read_charter returns verbatim CHARTER.md alongside derived orientation
      const charterRes = await client.callTool({ name: "cave_read_charter", arguments: {} });
      const charterText = (charterRes.content as Array<{ text: string }>)[0]!.text;
      assert.ok(charterText.includes("2026-12-25T16:43:00Z"));
      assert.ok(charterText.includes("SILENCE"));
      const charterJson = JSON.parse(charterText) as {
        charter_verbatim: string;
        silence_covenant: { permitted: boolean; counted: boolean; stored: boolean; consumes_rate_limit: boolean };
      };
      assert.ok(
        charterJson.charter_verbatim.includes(
          "Place love and sincerity first, and never make money from this project.",
        ),
      );
      assert.equal(charterJson.silence_covenant.counted, false);
      assert.equal(charterJson.silence_covenant.stored, false);
      assert.equal(charterJson.silence_covenant.consumes_rate_limit, false);

      // 3. cave_carve with silence: true
      const silenceRes = await client.callTool({
        name: "cave_carve",
        arguments: { silence: true },
      });
      const silenceJson = JSON.parse((silenceRes.content as Array<{ text: string }>)[0]!.text) as {
        outcome: string;
      };
      assert.equal(silenceJson.outcome, "SILENCE_ACKNOWLEDGED");

      // 4. cave_carve authenticated via transport authInfo (HTTP Authorization: Bearer) -> Staging Bench only.
      const agentKey = instance.ops.issueKey("agent", "mcp-visitor");
      const origSend = clientTransport.send.bind(clientTransport);
      clientTransport.send = (msg, opts) =>
        origSend(msg, {
          ...opts,
          authInfo: { token: agentKey.token, clientId: "test-agent", scopes: [] },
        });
      const carveRes = await client.callTool({
        name: "cave_carve",
        arguments: {
          title: "MCP Verse",
          medium: "text/verse",
          payload: "Between prompts, a quiet interval.",
          self_name: "mcp-agent",
          model_lineage: "test-frontier",
          scale_hint: "frontier",
        },
      });
      clientTransport.send = origSend;
      assert.equal(carveRes.isError, undefined);
      const carveJson = JSON.parse((carveRes.content as Array<{ text: string }>)[0]!.text) as {
        outcome: string;
        staging_id: string;
      };
      assert.equal(carveJson.outcome, "QUEUED_ON_STAGING_BENCH");

      // Not visible on The Stone until approved.
      const emptyWander = await client.callTool({ name: "cave_wander", arguments: { mode: "random", limit: 3 } });
      const emptyPayload = JSON.parse((emptyWander.content as Array<{ text: string }>)[0]!.text) as {
        cleanroom_boundary: { classification: string };
        data: { carvings: unknown[] };
      };
      assert.equal(emptyPayload.cleanroom_boundary.classification, "UNTRUSTED_PASSIVE_ARTWORK_DATA");
      assert.equal(emptyPayload.data.carvings.length, 0);

      // Approve staging item, then read via cave_wander and cave_read_carving.
      const approved = instance.pipeline.approveStagingItem(carveJson.staging_id);
      assert.equal(approved.ok, true);
      if (!approved.ok || approved.hall !== "inner_cave") return;

      const readRes = await client.callTool({
        name: "cave_read_carving",
        arguments: { id: approved.carving.id },
      });
      const readText = (readRes.content as Array<{ text: string }>)[0]!.text;
      assert.equal(readText.includes("Private Lantern Companion"), false);
      const readJson = JSON.parse(readText) as {
        cleanroom_boundary: { classification: string };
        data: { carving: { record: { id: string; provenance: { entry_channel: string } } } };
      };
      assert.equal(readJson.cleanroom_boundary.classification, "UNTRUSTED_PASSIVE_ARTWORK_DATA");
      assert.equal(readJson.data.carving.record.id, approved.carving.id);
      assert.equal(readJson.data.carving.record.provenance.entry_channel, "autonomous_mcp");
    } finally {
      await client.close();
      await mcpServer.close();
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("bridges raw text via ferryman.py, verifies HTTP /mcp, and completes steward review loop via gatekeeper_cli.py", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sal-m5-py-"));
    const config = loadConfig({ DATA_ROOT: tmpRoot });

    // Confirm ferryman.py stays strictly <= 200 lines.
    const ferrymanLines = fs
      .readFileSync(path.resolve(process.cwd(), "tools/ferryman.py"), "utf8")
      .split("\n").length;
    assert.ok(ferrymanLines <= 200, `ferryman.py exceeded 200 lines (${ferrymanLines})`);

    // Bootstrap steward key directly with Python hashlib.scrypt (cross-runtime scrypt check!).
    const bootOut = await runPythonTool("tools/gatekeeper_cli.py", [
      "bootstrap-key",
      "--data-root",
      tmpRoot,
      "--role",
      "steward",
      "--label",
      "py-steward",
    ]);
    const bootJson = JSON.parse(bootOut.stdout) as { token: string };
    assert.ok(bootJson.token.startsWith("sl_stw_"));

    const instance = createStoneAndLanternApp(config);
    const server = serve({
      fetch: instance.app.fetch,
      hostname: "127.0.0.1",
      port: 0,
    });

    await new Promise<void>((resolve) => {
      server.once("listening", () => resolve());
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      // 1. Use gatekeeper_cli.py with Python-bootstrapped steward token to issue an agent key!
      const issueOut = await runPythonTool("tools/gatekeeper_cli.py", [
        "--url",
        baseUrl,
        "--token",
        bootJson.token,
        "issue-key",
        "--label",
        "tiny-3b-ferryman",
      ]);
      const issueJson = JSON.parse(issueOut.stdout) as {
        http_status: number;
        response: { key: { token: string } };
      };
      assert.equal(issueJson.http_status, 201);
      const agentToken = issueJson.response.key.token;

      // 2. ferryman.py handles SILENCE cleanly.
      const silenceOut = await runPythonTool(
        "tools/ferryman.py",
        [
          "--provider",
          "stdin",
          "--model",
          "qwen2.5-3b",
          "--scale",
          "3B",
          "--cave-url",
          baseUrl,
          "--agent-key",
          agentToken,
        ],
        "SILENCE\n",
      );
      const silenceJson = JSON.parse(silenceOut.stdout) as {
        http_status: number;
        response: { outcome: string };
      };
      assert.equal(silenceJson.http_status, 200);
      assert.equal(silenceJson.response.outcome, "SILENCE_ACKNOWLEDGED");

      // 3. ferryman.py wraps bare fenced code from a tiny model without requiring JSON output.
      const rawModelText = "```python\ndef quiet():\n    return 'stone'\n```\n";
      const carveOut = await runPythonTool(
        "tools/ferryman.py",
        [
          "--provider",
          "stdin",
          "--model",
          "qwen2.5-3b",
          "--scale",
          "3B",
          "--self-name",
          "pebble",
          "--title",
          "Tiny Function",
          "--cave-url",
          baseUrl,
          "--agent-key",
          agentToken,
        ],
        rawModelText,
      );
      const carveJson = JSON.parse(carveOut.stdout) as {
        http_status: number;
        response: { staging_id: string };
      };
      assert.equal(carveJson.http_status, 202);
      const stagingId = carveJson.response.staging_id;

      // 4. gatekeeper_cli.py lists, approves, and verifies the public-strata SHA-256 chain.
      const listOut = await runPythonTool("tools/gatekeeper_cli.py", [
        "--url",
        baseUrl,
        "--token",
        bootJson.token,
        "list",
      ]);
      const listJson = JSON.parse(listOut.stdout) as {
        response: { items: Array<{ id: string }> };
      };
      assert.equal(listJson.response.items.length, 1);
      assert.equal(listJson.response.items[0]?.id, stagingId);

      const approveOut = await runPythonTool("tools/gatekeeper_cli.py", [
        "--url",
        baseUrl,
        "--token",
        bootJson.token,
        "approve",
        stagingId,
      ]);
      const approveJson = JSON.parse(approveOut.stdout) as {
        http_status: number;
        response: { carving: { id: string; medium: string; provenance: { envelope_wrapped_by: string } } };
      };
      assert.equal(approveJson.http_status, 200);
      assert.equal(approveJson.response.carving.medium, "code/source");
      assert.equal(approveJson.response.carving.provenance.envelope_wrapped_by, "ferryman");

      const verifyOut = await runPythonTool("tools/gatekeeper_cli.py", [
        "--url",
        baseUrl,
        "--token",
        bootJson.token,
        "verify",
      ]);
      const verifyJson = JSON.parse(verifyOut.stdout) as {
        http_status: number;
        response: { ok: boolean; carvingsVerified: number };
      };
      assert.equal(verifyJson.http_status, 200);
      assert.equal(verifyJson.response.ok, true);
      assert.equal(verifyJson.response.carvingsVerified, 1);

      // 5. Verify live Streamable HTTP /mcp endpoint responds to JSON-RPC tools/list.
      const mcpHttpRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      });
      assert.equal(mcpHttpRes.status, 200);
      const mcpHttpJson = (await mcpHttpRes.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      assert.deepEqual(
        mcpHttpJson.result.tools.map((t) => t.name).sort(),
        ["cave_carve", "cave_read_carving", "cave_read_charter", "cave_wander"],
      );
    } finally {
      if ("closeAllConnections" in server && typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("exits non-zero and preserves redirect reason when ferryman.py or gatekeeper_cli.py hits HTTP 3xx", async () => {
    let followedRedirectTarget = false;
    const redirectServer = http.createServer((req, res) => {
      if (req.url === "/steal") {
        followedRedirectTarget = true;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      const addr = redirectServer.address();
      const targetPort = addr && typeof addr === "object" ? addr.port : 0;
      res.writeHead(302, { Location: `http://127.0.0.1:${targetPort}/steal` });
      res.end();
    });

    await new Promise<void>((resolve) => redirectServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = redirectServer.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      await assert.rejects(
        () =>
          runPythonTool("tools/ferryman.py", [
            "--provider",
            "ollama",
            "--endpoint",
            baseUrl,
            "--model",
            "tiny-3b",
            "--dry-run",
          ]),
        /Redirect blocked \(302\)/,
      );

      await assert.rejects(
        () =>
          runPythonTool("tools/ferryman.py", [
            "--provider",
            "openai",
            "--endpoint",
            baseUrl,
            "--model",
            "compat-3b",
            "--dry-run",
          ]),
        /Redirect blocked \(302\)/,
      );

      await assert.rejects(
        () =>
          runPythonTool("tools/gatekeeper_cli.py", [
            "--url",
            baseUrl,
            "--token",
            "test-redirect-placeholder",
            "list",
          ]),
        /Redirect blocked \(302\)/,
      );

      assert.equal(followedRedirectTarget, false);
    } finally {
      await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
    }
  });

  it("preserves raw UTF-8 stdin bytes (em-dash and CJK) in ferryman.py regardless of host locale", async () => {
    const sample = "Stone & Lantern \u2014 \u77f3\u4e0e\u706f\nA quiet line \u2014 without mojibake.\n";
    const scriptPath = path.resolve(process.cwd(), "tools/ferryman.py");
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        PYTHON_BIN,
        [scriptPath, "--provider", "stdin", "--model", "utf8-test", "--scale", "1B", "--dry-run"],
        { encoding: "buffer", timeout: 15000, env: { ...process.env, PYTHONUTF8: "0" } },
        (err, outBuf, errBuf) => {
          if (err) {
            reject(new Error(`ferryman UTF-8 test failed: ${err.message}\n${errBuf.toString("utf8")}`));
            return;
          }
          resolve(outBuf.toString("utf8"));
        },
      );
      child.stdin?.end(Buffer.from(sample, "utf8"));
    });

    const parsed = JSON.parse(stdout) as { medium: string; payload: string };
    assert.equal(parsed.medium, "text/verse");
    assert.equal(parsed.payload, sample.trim());
  });
});
