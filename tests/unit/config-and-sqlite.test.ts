import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import { SqliteDb } from "../../src/strata/sqlite-adapter.js";

describe("M1: config and native node:sqlite adapter", () => {
  it("loads safe loopback defaults and physically separated data paths", () => {
    const cfg = loadConfig({});
    assert.equal(cfg.host, "127.0.0.1");
    assert.equal(cfg.port, 8780);
    assert.equal(cfg.caveMode, "open");
    assert.equal(cfg.currentEpoch, "epoch-00");
    assert.equal(cfg.agentRateWindowHours, 24);
    assert.equal(cfg.agentRateMaxSubmissions, 1);

    assert.ok(cfg.paths.publicStrataDir.endsWith(path.join("local-data", "public-strata")));
    assert.ok(cfg.paths.privateCorridorDir.endsWith(path.join("local-data", "private-corridor")));
    assert.ok(cfg.paths.privateRuntimeDir.endsWith(path.join("local-data", "private-runtime")));
    assert.notEqual(cfg.paths.publicStrataDir, cfg.paths.privateCorridorDir);
  });

  it("supports CAVE_MODE=quiet_readonly and rejects invalid modes or epochs", () => {
    const quiet = loadConfig({ CAVE_MODE: "quiet_readonly", PORT: "9090", CURRENT_EPOCH: "epoch-01" });
    assert.equal(quiet.caveMode, "quiet_readonly");
    assert.equal(quiet.port, 9090);
    assert.equal(quiet.currentEpoch, "epoch-01");

    assert.throws(() => loadConfig({ CAVE_MODE: "loud" }), /Invalid CAVE_MODE/);
    assert.throws(() => loadConfig({ CURRENT_EPOCH: "epoch0" }), /Invalid CURRENT_EPOCH/);
    assert.throws(() => loadConfig({ PORT: "70000" }), /PORT out of range/);
  });

  it("enables WAL mode and rolls back failed transactions cleanly on disk", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sal-m1-"));
    const dbPath = path.join(tmpDir, "test.sqlite3");
    const db = new SqliteDb(dbPath);
    try {
      const modeRow = db.get<{ journal_mode: string }>("PRAGMA journal_mode;");
      assert.equal(modeRow?.journal_mode.toLowerCase(), "wal");

      db.exec("CREATE TABLE stones (id TEXT PRIMARY KEY, body TEXT NOT NULL);");
      db.run("INSERT INTO stones (id, body) VALUES (?, ?);", "s1", "quiet");

      assert.throws(() => {
        db.transaction(() => {
          db.run("INSERT INTO stones (id, body) VALUES (?, ?);", "s2", "transient");
          throw new Error("simulated failure");
        });
      }, /simulated failure/);

      const rows = db.all<{ id: string; body: string }>("SELECT id, body FROM stones ORDER BY id;");
      assert.deepEqual(rows, [{ id: "s1", body: "quiet" }]);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
