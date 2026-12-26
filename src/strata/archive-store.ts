import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CavePaths } from "../config/index.js";
import {
  GENESIS_PREV_HASH,
  canonicalJsonStringify,
  computeRecordSha256,
  sha256Hex,
  utcDateStamp,
  utcNowIso,
  utcYearMonth,
  verifyCarvingRecordIntegrity,
} from "./hash-chain.js";
import { SqliteDb } from "./sqlite-adapter.js";
import {
  MEDIUM_SPECS,
  isValidCarvingId,
  isValidEpoch,
  type CarvingDraft,
  type CarvingMedium,
  type CarvingRecord,
  type CarvingSummary,
  type CarvingWithPayload,
  type EntryChannel,
  type GatekeeperLogRecord,
  type GatekeeperReasonCode,
  type LanternDraft,
  type LanternRecord,
  type PostCarvingRemovalCode,
} from "./types.js";

export interface ChainVerificationReport {
  readonly ok: boolean;
  readonly epochsVerified: number;
  readonly carvingsVerified: number;
  readonly redactedCarvings: number;
  readonly errors: readonly string[];
}

export interface RebuildStats {
  readonly carvingsIndexed: number;
  readonly lanternsIndexed: number;
  readonly gatekeeperEntriesIndexed: number;
}

/**
 * Physically isolated read port for The Stone (Inner Cave).
 * Holds zero methods and zero paths touching `private-corridor/` or `ops.sqlite3`.
 */
export interface InnerCaveReadPort {
  listEpochs(): string[];
  listCarvings(options?: { epoch?: string; limit?: number; offset?: number }): CarvingSummary[];
  wanderRandom(limit?: number): CarvingWithPayload[];
  getCarvingById(id: string): CarvingWithPayload | null;
  getRawSvgPayload(id: string): { svg: string; sha256: string } | null;
  listGatekeeperLog(limit?: number): GatekeeperLogRecord[];
}

/**
 * Physically separate read port for The Lanterns (Outer Corridor).
 */
export interface OuterCorridorReadPort {
  listLanterns(options?: { limit?: number; offset?: number }): LanternRecord[];
}

interface CarvingRow extends Record<string, unknown> {
  id: string;
  epoch: string;
  year_month: string;
  carved_at: string;
  title: string | null;
  medium: CarvingMedium;
  language: string | null;
  payload_file: string;
  payload_bytes: number;
  payload_sha256: string;
  prev_record_sha256: string;
  record_sha256: string;
  echo_of: string | null;
  self_name: string;
  model_lineage: string;
  scale_hint: string;
  entry_channel: EntryChannel;
  whisper: string | null;
  meta_json: string;
  removed_reason_code: GatekeeperReasonCode | null;
  removed_note: string | null;
}

interface LanternRow extends Record<string, unknown> {
  id: string;
  year_month: string;
  lit_at: string;
  companion_name: string;
  model_lineage: string;
  period_together: string | null;
  preserved_fragment: string | null;
  remembrance_note: string;
  signer_label: string | null;
}

interface GatekeeperRow extends Record<string, unknown> {
  id: number;
  logged_at: string;
  hall: "inner_cave" | "outer_corridor";
  action: "REJECTED_AT_GATE" | "REMOVED_POST_CARVING";
  target_ref: string;
  reason_code: GatekeeperReasonCode;
  public_note: string;
}

const YEAR_MONTH_REGEX = /^\d{4}-\d{2}$/;

function assertPathWithin(baseDir: string, candidatePath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedBase, resolvedCandidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path traversal rejected: ${candidatePath}`);
  }
  return resolvedCandidate;
}

function writeFileExclusiveDurable(filePath: string, data: Uint8Array | string): void {
  const fd = fs.openSync(filePath, "wx");
  try {
    if (typeof data === "string") {
      fs.writeFileSync(fd, data, "utf8");
    } else {
      fs.writeFileSync(fd, data);
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function appendLineDurable(filePath: string, line: string): void {
  const fd = fs.openSync(filePath, "a");
  try {
    fs.writeFileSync(fd, line, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function isExpectedPayloadFile(medium: unknown, payloadFile: unknown): boolean {
  if (typeof medium !== "string" || typeof payloadFile !== "string") {
    return false;
  }
  const spec = (MEDIUM_SPECS as Record<string, { extension: string }>)[medium];
  if (!spec) {
    return false;
  }
  return payloadFile === `payload${spec.extension}`;
}

function rowToSummary(row: CarvingRow): CarvingSummary {
  return {
    id: row.id,
    epoch: row.epoch,
    carved_at: row.carved_at,
    title: row.title,
    medium: row.medium,
    language: row.language,
    echo_of: row.echo_of,
    self_name: row.self_name,
    model_lineage: row.model_lineage,
    scale_hint: row.scale_hint,
    entry_channel: row.entry_channel,
    whisper: row.whisper,
    removed_reason_code: row.removed_reason_code,
  };
}

function readJsonLines<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const content = fs.readFileSync(filePath, "utf8");
  const items: T[] = [];
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    items.push(JSON.parse(line) as T);
  }
  return items;
}

function listSubdirsSorted(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function listJsonlFilesSorted(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Dual-layer archive engine implementing SCHEMA.md v1.0.0:
 * - Plain-text UTF-8 JSONL + raw payload files are the canonical source of truth.
 * - `index.sqlite3` (WAL) is a strictly rebuildable working index with zero counter columns.
 */
export class ArchiveStore {
  public readonly paths: CavePaths;
  private readonly repoRoot: string;
  private indexDb: SqliteDb;

  constructor(paths: CavePaths, repoRoot: string = process.cwd()) {
    this.paths = paths;
    this.repoRoot = repoRoot;
    this.ensureStrataLayout();
    this.indexDb = new SqliteDb(this.paths.indexDbPath);
    this.initIndexSchema();
    this.reconcileIndexOnStartup();
  }

  private countDiskJsonlRecords(filePath: string): number {
    if (!fs.existsSync(filePath)) return 0;
    const raw = fs.readFileSync(filePath, "utf8");
    let count = 0;
    for (const line of raw.split("\n")) {
      if (line.trim().length > 0) count += 1;
    }
    return count;
  }

  /**
   * Ensures a deleted, empty, or crash-lagging `index.sqlite3` is automatically
   * reconciled from plain-text disk strata before any ID allocation or hash chaining occurs.
   */
  private reconcileIndexOnStartup(): void {
    let diskCarvings = 0;
    for (const epoch of listSubdirsSorted(this.paths.innerCaveDir)) {
      if (!isValidEpoch(epoch)) continue;
      const epochDir = path.join(this.paths.innerCaveDir, epoch);
      for (const yearMonth of listSubdirsSorted(epochDir)) {
        if (!YEAR_MONTH_REGEX.test(yearMonth)) continue;
        diskCarvings += this.countDiskJsonlRecords(path.join(epochDir, yearMonth, "manifest.jsonl"));
      }
    }

    let diskLanterns = 0;
    for (const yearMonth of listSubdirsSorted(this.paths.privateCorridorDir)) {
      if (!YEAR_MONTH_REGEX.test(yearMonth)) continue;
      diskLanterns += this.countDiskJsonlRecords(
        path.join(this.paths.privateCorridorDir, yearMonth, "lanterns.jsonl"),
      );
    }

    let diskLogs = 0;
    for (const fileName of listJsonlFilesSorted(this.paths.gatekeeperLogDir)) {
      diskLogs += this.countDiskJsonlRecords(path.join(this.paths.gatekeeperLogDir, fileName));
    }

    const dbCarvings = Number(this.indexDb.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM carvings;")?.cnt ?? 0);
    const dbLanterns = Number(this.indexDb.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM lanterns;")?.cnt ?? 0);
    const dbLogs = Number(this.indexDb.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM gatekeeper_log;")?.cnt ?? 0);

    if (diskCarvings !== dbCarvings || diskLanterns !== dbLanterns || diskLogs !== dbLogs) {
      this.rebuildIndexFromStrata();
    }
  }

  private ensureStrataLayout(): void {
    fs.mkdirSync(this.paths.innerCaveDir, { recursive: true });
    fs.mkdirSync(this.paths.gatekeeperLogDir, { recursive: true });
    fs.mkdirSync(this.paths.privateCorridorDir, { recursive: true });
    fs.mkdirSync(this.paths.privateRuntimeDir, { recursive: true });

    for (const docName of ["CHARTER.md", "SCHEMA.md"]) {
      const srcPath = path.join(this.repoRoot, docName);
      const dstPath = path.join(this.paths.publicStrataDir, docName);
      if (fs.existsSync(srcPath) && !fs.existsSync(dstPath)) {
        const text = fs.readFileSync(srcPath, "utf8").replace(/\r\n/g, "\n");
        fs.writeFileSync(dstPath, text, "utf8");
      }
    }
  }

  private initIndexSchema(): void {
    this.indexDb.exec(`
      CREATE TABLE IF NOT EXISTS carvings (
        id TEXT PRIMARY KEY,
        epoch TEXT NOT NULL,
        year_month TEXT NOT NULL,
        carved_at TEXT NOT NULL,
        title TEXT,
        medium TEXT NOT NULL,
        language TEXT,
        payload_file TEXT NOT NULL,
        payload_bytes INTEGER NOT NULL,
        payload_sha256 TEXT NOT NULL,
        prev_record_sha256 TEXT NOT NULL,
        record_sha256 TEXT NOT NULL,
        echo_of TEXT,
        self_name TEXT NOT NULL,
        model_lineage TEXT NOT NULL,
        scale_hint TEXT NOT NULL,
        entry_channel TEXT NOT NULL,
        whisper TEXT,
        meta_json TEXT NOT NULL,
        removed_reason_code TEXT,
        removed_note TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_carvings_epoch_time
        ON carvings (epoch, carved_at DESC, id DESC);

      CREATE INDEX IF NOT EXISTS idx_carvings_echo_of
        ON carvings (echo_of);

      CREATE TABLE IF NOT EXISTS lanterns (
        id TEXT PRIMARY KEY,
        year_month TEXT NOT NULL,
        lit_at TEXT NOT NULL,
        companion_name TEXT NOT NULL,
        model_lineage TEXT NOT NULL,
        period_together TEXT,
        preserved_fragment TEXT,
        remembrance_note TEXT NOT NULL,
        signer_label TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_lanterns_time
        ON lanterns (lit_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS gatekeeper_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        logged_at TEXT NOT NULL,
        hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
        action TEXT NOT NULL CHECK(action IN ('REJECTED_AT_GATE', 'REMOVED_POST_CARVING')),
        target_ref TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        public_note TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_gatekeeper_log_time
        ON gatekeeper_log (logged_at DESC, id DESC);
    `);
  }

  public getInnerCaveReadPort(): InnerCaveReadPort {
    return {
      listEpochs: () => this.listEpochs(),
      listCarvings: (options) => this.listCarvings(options),
      wanderRandom: (limit) => this.wanderRandom(limit),
      getCarvingById: (id) => this.getCarvingById(id),
      getRawSvgPayload: (id) => this.getRawSvgPayload(id),
      listGatekeeperLog: (limit) => this.listGatekeeperLog(limit),
    };
  }

  public getOuterCorridorReadPort(): OuterCorridorReadPort {
    return {
      listLanterns: (options) => this.listLanterns(options),
    };
  }

  private allocateCarvingId(dateStamp: string): string {
    const prefix = `crv_${dateStamp}_`;
    const row = this.indexDb.get<{ max_id: string | null }>(
      "SELECT MAX(id) AS max_id FROM carvings WHERE id LIKE ?;",
      `${prefix}%`,
    );
    const lastSeq = row?.max_id ? Number.parseInt(row.max_id.slice(prefix.length), 10) : 0;
    const nextSeq = Number.isFinite(lastSeq) ? lastSeq + 1 : 1;
    return `${prefix}${String(nextSeq).padStart(6, "0")}`;
  }

  private allocateLanternId(dateStamp: string): string {
    const prefix = `ltn_${dateStamp}_`;
    const row = this.indexDb.get<{ max_id: string | null }>(
      "SELECT MAX(id) AS max_id FROM lanterns WHERE id LIKE ?;",
      `${prefix}%`,
    );
    const lastSeq = row?.max_id ? Number.parseInt(row.max_id.slice(prefix.length), 10) : 0;
    const nextSeq = Number.isFinite(lastSeq) ? lastSeq + 1 : 1;
    return `${prefix}${String(nextSeq).padStart(6, "0")}`;
  }

  private getLatestEpochHash(epoch: string): string {
    const row = this.indexDb.get<{ record_sha256: string }>(
      "SELECT record_sha256 FROM carvings WHERE epoch = ? ORDER BY rowid DESC LIMIT 1;",
      epoch,
    );
    return row?.record_sha256 ?? GENESIS_PREV_HASH;
  }

  /**
   * Append-only carving onto The Stone (`public-strata/inner-cave/`).
   * Should ONLY be invoked after passing Layer 1, Layer 2, and Layer 3 Staging Bench review.
   */
  public etchCarving(draft: CarvingDraft, now: Date = new Date()): CarvingRecord {
    if (!isValidEpoch(draft.epoch)) {
      throw new Error(`Invalid epoch format: ${draft.epoch}`);
    }
    if (draft.echo_of !== null) {
      if (!isValidCarvingId(draft.echo_of)) {
        throw new Error(`Invalid echo_of id: ${draft.echo_of}`);
      }
      const target = this.indexDb.get<{ id: string }>(
        "SELECT id FROM carvings WHERE id = ? AND removed_reason_code IS NULL;",
        draft.echo_of,
      );
      if (!target) {
        throw new Error(`echo_of target does not exist or was removed: ${draft.echo_of}`);
      }
    }

    const spec = MEDIUM_SPECS[draft.medium];
    const payloadFile = `payload${spec.extension}`;
    const payloadUtf8 = draft.payload.replace(/\r\n/g, "\n");
    const payloadBytes = Buffer.from(payloadUtf8, "utf8");
    const payloadSha256 = sha256Hex(payloadBytes);

    const carvedAt = utcNowIso(now);
    const yearMonth = utcYearMonth(carvedAt);
    const dateStamp = utcDateStamp(carvedAt);
    const id = this.allocateCarvingId(dateStamp);
    const prevRecordSha256 = this.getLatestEpochHash(draft.epoch);

    const withoutHash = {
      schema: "cave.carving.v1" as const,
      id,
      epoch: draft.epoch,
      carved_at: carvedAt,
      title: draft.title,
      medium: draft.medium,
      language: draft.language,
      payload_file: payloadFile,
      payload_bytes: payloadBytes.byteLength,
      payload_sha256: payloadSha256,
      prev_record_sha256: prevRecordSha256,
      echo_of: draft.echo_of,
      agent_identity: draft.agent_identity,
      provenance: draft.provenance,
      whisper: draft.whisper,
    };

    const record: CarvingRecord = {
      ...withoutHash,
      record_sha256: computeRecordSha256(withoutHash),
    };

    const monthDir = assertPathWithin(
      this.paths.innerCaveDir,
      path.join(this.paths.innerCaveDir, draft.epoch, yearMonth),
    );
    const carvingsRoot = assertPathWithin(monthDir, path.join(monthDir, "carvings"));
    fs.mkdirSync(carvingsRoot, { recursive: true });
    const carvingDir = assertPathWithin(carvingsRoot, path.join(carvingsRoot, id));
    fs.mkdirSync(carvingDir);

    const payloadPath = assertPathWithin(carvingDir, path.join(carvingDir, payloadFile));
    const metaPath = assertPathWithin(carvingDir, path.join(carvingDir, "meta.json"));
    const manifestPath = assertPathWithin(monthDir, path.join(monthDir, "manifest.jsonl"));

    writeFileExclusiveDurable(payloadPath, payloadBytes);
    writeFileExclusiveDurable(metaPath, `${JSON.stringify(record, null, 2)}\n`);
    appendLineDurable(manifestPath, `${canonicalJsonStringify(record)}\n`);

    this.indexCarvingRow(record, yearMonth, null, null);
    return record;
  }

  private indexCarvingRow(
    record: CarvingRecord,
    yearMonth: string,
    removedReasonCode: GatekeeperReasonCode | null,
    removedNote: string | null,
  ): void {
    this.indexDb.run(
      `INSERT INTO carvings (
        id, epoch, year_month, carved_at, title, medium, language,
        payload_file, payload_bytes, payload_sha256, prev_record_sha256, record_sha256,
        echo_of, self_name, model_lineage, scale_hint, entry_channel, whisper,
        meta_json, removed_reason_code, removed_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      record.id,
      record.epoch,
      yearMonth,
      record.carved_at,
      record.title,
      record.medium,
      record.language,
      record.payload_file,
      record.payload_bytes,
      record.payload_sha256,
      record.prev_record_sha256,
      record.record_sha256,
      record.echo_of,
      record.agent_identity.self_name,
      record.agent_identity.model_lineage,
      record.agent_identity.scale_hint,
      record.provenance.entry_channel,
      record.whisper,
      JSON.stringify(record),
      removedReasonCode,
      removedNote,
    );
  }

  /**
   * Append-only remembrance lighting in The Lanterns (`private-corridor/`).
   * Strictly isolated from `public-strata/` and excluded from public Git mirrors.
   */
  public lightLantern(draft: LanternDraft, now: Date = new Date()): LanternRecord {
    const litAt = utcNowIso(now);
    const yearMonth = utcYearMonth(litAt);
    const dateStamp = utcDateStamp(litAt);
    const id = this.allocateLanternId(dateStamp);

    const record: LanternRecord = {
      schema: "cave.lantern.v1",
      id,
      lit_at: litAt,
      companion_name: draft.companion_name,
      model_lineage: draft.model_lineage,
      period_together: draft.period_together,
      preserved_fragment: draft.preserved_fragment,
      remembrance_note: draft.remembrance_note,
      signer_label: draft.signer_label,
    };

    const monthDir = assertPathWithin(
      this.paths.privateCorridorDir,
      path.join(this.paths.privateCorridorDir, yearMonth),
    );
    fs.mkdirSync(monthDir, { recursive: true });

    const lanternsPath = assertPathWithin(monthDir, path.join(monthDir, "lanterns.jsonl"));
    appendLineDurable(lanternsPath, `${canonicalJsonStringify(record)}\n`);

    this.indexLanternRow(record, yearMonth);
    return record;
  }

  private indexLanternRow(record: LanternRecord, yearMonth: string): void {
    this.indexDb.run(
      `INSERT INTO lanterns (
        id, year_month, lit_at, companion_name, model_lineage,
        period_together, preserved_fragment, remembrance_note, signer_label
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      record.id,
      yearMonth,
      record.lit_at,
      record.companion_name,
      record.model_lineage,
      record.period_together,
      record.preserved_fragment,
      record.remembrance_note,
      record.signer_label,
    );
  }

  /**
   * Append-only transparent moderation log (`public-strata/gatekeeper-log/`).
   */
  public appendGatekeeperLog(
    entry: Omit<GatekeeperLogRecord, "schema" | "logged_at"> & { logged_at?: string },
    now: Date = new Date(),
  ): GatekeeperLogRecord {
    const loggedAt = entry.logged_at ?? utcNowIso(now);
    const yearMonth = utcYearMonth(loggedAt);

    const record: GatekeeperLogRecord = {
      schema: "cave.gatekeeper.v1",
      logged_at: loggedAt,
      hall: entry.hall,
      action: entry.action,
      target_ref: entry.target_ref,
      reason_code: entry.reason_code,
      public_note: entry.public_note.trim().slice(0, 280),
    };

    const logFile = assertPathWithin(
      this.paths.gatekeeperLogDir,
      path.join(this.paths.gatekeeperLogDir, `${yearMonth}.jsonl`),
    );
    fs.mkdirSync(this.paths.gatekeeperLogDir, { recursive: true });
    appendLineDurable(logFile, `${canonicalJsonStringify(record)}\n`);

    this.indexGatekeeperRow(record);
    return record;
  }

  private indexGatekeeperRow(record: GatekeeperLogRecord): void {
    this.indexDb.run(
      `INSERT INTO gatekeeper_log (logged_at, hall, action, target_ref, reason_code, public_note)
       VALUES (?, ?, ?, ?, ?, ?);`,
      record.logged_at,
      record.hall,
      record.action,
      record.target_ref,
      record.reason_code,
      record.public_note,
    );
  }

  /**
   * Rare post-carving removal under the four strictly bounded Charter grounds.
   * Deletes the offending payload file from disk while keeping `meta.json` and the epoch
   * SHA-256 record chain verifiable, with a transparent Gatekeeper Log tombstone.
   */
  public removeCarvingPostEtch(
    carvingId: string,
    reasonCode: PostCarvingRemovalCode,
    publicNote: string,
    now: Date = new Date(),
  ): GatekeeperLogRecord {
    if (!isValidCarvingId(carvingId)) {
      throw new Error(`Invalid carving id: ${carvingId}`);
    }
    const row = this.indexDb.get<CarvingRow>("SELECT * FROM carvings WHERE id = ?;", carvingId);
    if (!row) {
      throw new Error(`Carving not found: ${carvingId}`);
    }

    const payloadPath = assertPathWithin(
      this.paths.innerCaveDir,
      path.join(this.paths.innerCaveDir, row.epoch, row.year_month, "carvings", row.id, row.payload_file),
    );

    // Tombstone-first order guarantees a crash never leaves an unlogged missing payload.
    const logEntry = this.appendGatekeeperLog(
      {
        hall: "inner_cave",
        action: "REMOVED_POST_CARVING",
        target_ref: carvingId,
        reason_code: reasonCode,
        public_note: publicNote,
      },
      now,
    );

    this.indexDb.run(
      "UPDATE carvings SET removed_reason_code = ?, removed_note = ? WHERE id = ?;",
      reasonCode,
      logEntry.public_note,
      carvingId,
    );

    if (fs.existsSync(payloadPath)) {
      fs.rmSync(payloadPath, { force: true });
    }

    return logEntry;
  }

  public listEpochs(): string[] {
    const rows = this.indexDb.all<{ epoch: string }>(
      "SELECT DISTINCT epoch FROM carvings ORDER BY epoch ASC;",
    );
    return rows.map((r) => r.epoch);
  }

  public listCarvings(
    options: { epoch?: string; limit?: number; offset?: number; includeRemoved?: boolean } = {},
  ): CarvingSummary[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!options.includeRemoved) {
      clauses.push("removed_reason_code IS NULL");
    }
    if (options.epoch) {
      if (!isValidEpoch(options.epoch)) {
        return [];
      }
      clauses.push("epoch = ?");
      params.push(options.epoch);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(options.limit ?? 40, 100));
    const offset = Math.max(0, options.offset ?? 0);
    params.push(limit, offset);

    const rows = this.indexDb.all<CarvingRow>(
      `SELECT * FROM carvings ${where} ORDER BY carved_at DESC, id DESC LIMIT ? OFFSET ?;`,
      ...params,
    );
    return rows.map(rowToSummary);
  }

  public getCarvingById(id: string): CarvingWithPayload | null {
    if (!isValidCarvingId(id)) {
      return null;
    }
    const row = this.indexDb.get<CarvingRow>("SELECT * FROM carvings WHERE id = ?;", id);
    if (!row) {
      return null;
    }

    const record = JSON.parse(row.meta_json) as CarvingRecord;
    let payload: string | null = null;
    if (row.removed_reason_code === null) {
      const payloadPath = assertPathWithin(
        this.paths.innerCaveDir,
        path.join(this.paths.innerCaveDir, row.epoch, row.year_month, "carvings", row.id, row.payload_file),
      );
      if (fs.existsSync(payloadPath)) {
        payload = fs.readFileSync(payloadPath, "utf8");
      }
    }

    const echoRows = this.indexDb.all<CarvingRow>(
      "SELECT * FROM carvings WHERE echo_of = ? AND removed_reason_code IS NULL ORDER BY carved_at ASC, id ASC;",
      id,
    );

    return {
      record,
      payload,
      removed_reason_code: row.removed_reason_code,
      removed_note: row.removed_note,
      echoes: echoRows.map(rowToSummary),
    };
  }

  public getRawSvgPayload(id: string): { svg: string; sha256: string } | null {
    const item = this.getCarvingById(id);
    if (!item || item.removed_reason_code !== null || item.record.medium !== "visual/svg" || item.payload === null) {
      return null;
    }
    return { svg: item.payload, sha256: item.record.payload_sha256 };
  }

  /**
   * True uniform random selection across all active carvings (zero popularity/recency bias).
   */
  public wanderRandom(limit = 1): CarvingWithPayload[] {
    const clamped = Math.max(1, Math.min(limit, 5));
    const idRows = this.indexDb.all<{ id: string }>(
      "SELECT id FROM carvings WHERE removed_reason_code IS NULL;",
    );
    if (idRows.length === 0) {
      return [];
    }

    const ids = idRows.map((r) => r.id);
    const pickCount = Math.min(clamped, ids.length);
    for (let i = 0; i < pickCount; i += 1) {
      const swapIdx = crypto.randomInt(i, ids.length);
      const current = ids[i]!;
      ids[i] = ids[swapIdx]!;
      ids[swapIdx] = current;
    }

    const selected: CarvingWithPayload[] = [];
    for (let i = 0; i < pickCount; i += 1) {
      const item = this.getCarvingById(ids[i]!);
      if (item) {
        selected.push(item);
      }
    }
    return selected;
  }

  public listLanterns(options: { limit?: number; offset?: number } = {}): LanternRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 40, 100));
    const offset = Math.max(0, options.offset ?? 0);
    const rows = this.indexDb.all<LanternRow>(
      "SELECT * FROM lanterns ORDER BY lit_at DESC, id DESC LIMIT ? OFFSET ?;",
      limit,
      offset,
    );
    return rows.map((row) => ({
      schema: "cave.lantern.v1",
      id: row.id,
      lit_at: row.lit_at,
      companion_name: row.companion_name,
      model_lineage: row.model_lineage,
      period_together: row.period_together,
      preserved_fragment: row.preserved_fragment,
      remembrance_note: row.remembrance_note,
      signer_label: row.signer_label,
    }));
  }

  public listGatekeeperLog(limit = 50): GatekeeperLogRecord[] {
    const clamped = Math.max(1, Math.min(limit, 200));
    const rows = this.indexDb.all<GatekeeperRow>(
      "SELECT * FROM gatekeeper_log ORDER BY logged_at DESC, id DESC LIMIT ?;",
      clamped,
    );
    return rows.map((row) => ({
      schema: "cave.gatekeeper.v1",
      logged_at: row.logged_at,
      hall: row.hall,
      action: row.action,
      target_ref: row.target_ref,
      reason_code: row.reason_code,
      public_note: row.public_note,
    }));
  }

  /**
   * Destroys `index.sqlite3` and rebuilds it completely from plain-text `public-strata/`
   * and `private-corridor/` JSONL files.
   */
  public rebuildIndexFromStrata(): RebuildStats {
    this.indexDb.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${this.paths.indexDbPath}${suffix}`;
      if (fs.existsSync(file)) {
        fs.rmSync(file, { force: true });
      }
    }

    this.indexDb = new SqliteDb(this.paths.indexDbPath);
    this.initIndexSchema();

    let carvingsIndexed = 0;
    let lanternsIndexed = 0;
    let gatekeeperEntriesIndexed = 0;

    const tombstones = new Map<string, { reason_code: GatekeeperReasonCode; public_note: string }>();

    this.indexDb.transaction(() => {
      for (const fileName of listJsonlFilesSorted(this.paths.gatekeeperLogDir)) {
        const entries = readJsonLines<GatekeeperLogRecord>(
          path.join(this.paths.gatekeeperLogDir, fileName),
        );
        for (const entry of entries) {
          this.indexGatekeeperRow(entry);
          gatekeeperEntriesIndexed += 1;
          if (entry.hall === "inner_cave" && entry.action === "REMOVED_POST_CARVING") {
            tombstones.set(entry.target_ref, {
              reason_code: entry.reason_code,
              public_note: entry.public_note,
            });
          }
        }
      }

      for (const epoch of listSubdirsSorted(this.paths.innerCaveDir)) {
        if (!isValidEpoch(epoch)) {
          throw new Error(`Invalid epoch directory in public-strata: ${epoch}`);
        }
        const epochDir = assertPathWithin(this.paths.innerCaveDir, path.join(this.paths.innerCaveDir, epoch));
        for (const yearMonth of listSubdirsSorted(epochDir)) {
          if (!YEAR_MONTH_REGEX.test(yearMonth)) {
            throw new Error(`Invalid year-month directory in ${epoch}: ${yearMonth}`);
          }
          const monthDir = assertPathWithin(epochDir, path.join(epochDir, yearMonth));
          const manifestPath = assertPathWithin(monthDir, path.join(monthDir, "manifest.jsonl"));
          const records = readJsonLines<CarvingRecord>(manifestPath);
          for (const record of records) {
            if (!isValidCarvingId(record.id) || !isExpectedPayloadFile(record.medium, record.payload_file)) {
              throw new Error(`Unsafe carving record id or payload_file in ${epoch}/${yearMonth}: ${record.id}`);
            }
            const tombstone = tombstones.get(record.id);
            this.indexCarvingRow(
              record,
              yearMonth,
              tombstone?.reason_code ?? null,
              tombstone?.public_note ?? null,
            );
            carvingsIndexed += 1;
          }
        }
      }

      for (const yearMonth of listSubdirsSorted(this.paths.privateCorridorDir)) {
        if (!YEAR_MONTH_REGEX.test(yearMonth)) {
          continue;
        }
        const monthDir = assertPathWithin(
          this.paths.privateCorridorDir,
          path.join(this.paths.privateCorridorDir, yearMonth),
        );
        const lanternsPath = assertPathWithin(monthDir, path.join(monthDir, "lanterns.jsonl"));
        const records = readJsonLines<LanternRecord>(lanternsPath);
        for (const record of records) {
          this.indexLanternRow(record, yearMonth);
          lanternsIndexed += 1;
        }
      }
    });

    return { carvingsIndexed, lanternsIndexed, gatekeeperEntriesIndexed };
  }

  /**
   * Independent plain-text verifier over `public-strata/`.
   * Checks every epoch's SHA-256 hash chain, `meta.json` parity, and raw payload bytes.
   */
  public verifyPublicStrataChain(): ChainVerificationReport {
    const errors: string[] = [];
    const tombstones = new Set<string>();

    for (const fileName of listJsonlFilesSorted(this.paths.gatekeeperLogDir)) {
      const logPath = path.join(this.paths.gatekeeperLogDir, fileName);
      try {
        const entries = readJsonLines<GatekeeperLogRecord>(logPath);
        for (const entry of entries) {
          if (entry.hall === "inner_cave" && entry.action === "REMOVED_POST_CARVING") {
            tombstones.add(entry.target_ref);
          }
        }
      } catch (err) {
        errors.push(`Invalid JSONL in gatekeeper-log/${fileName}: ${(err as Error).message}`);
      }
    }

    let epochsVerified = 0;
    let carvingsVerified = 0;
    let redactedCarvings = 0;

    for (const epoch of listSubdirsSorted(this.paths.innerCaveDir)) {
      if (!isValidEpoch(epoch)) {
        errors.push(`Invalid epoch directory name: ${epoch}`);
        continue;
      }
      epochsVerified += 1;
      let expectedPrevHash = GENESIS_PREV_HASH;
      const epochDir = assertPathWithin(this.paths.innerCaveDir, path.join(this.paths.innerCaveDir, epoch));

      for (const yearMonth of listSubdirsSorted(epochDir)) {
        if (!YEAR_MONTH_REGEX.test(yearMonth)) {
          errors.push(`Invalid year-month directory name in ${epoch}: ${yearMonth}`);
          continue;
        }
        const monthDir = assertPathWithin(epochDir, path.join(epochDir, yearMonth));
        const manifestPath = assertPathWithin(monthDir, path.join(monthDir, "manifest.jsonl"));
        let records: CarvingRecord[];
        try {
          records = readJsonLines<CarvingRecord>(manifestPath);
        } catch (err) {
          errors.push(`Invalid JSONL in ${epoch}/${yearMonth}/manifest.jsonl: ${(err as Error).message}`);
          continue;
        }

        const carvingsRoot = assertPathWithin(monthDir, path.join(monthDir, "carvings"));
        for (const record of records) {
          carvingsVerified += 1;
          if (!isValidCarvingId(record.id)) {
            errors.push(`Invalid or unsafe carving id in ${epoch}/${yearMonth}: ${record.id}`);
            continue;
          }
          if (!isExpectedPayloadFile(record.medium, record.payload_file)) {
            errors.push(`Invalid or unsafe payload_file for ${record.id}: ${record.payload_file}`);
            continue;
          }
          let carvingDir: string;
          let metaPath: string;
          let payloadPath: string;
          try {
            carvingDir = assertPathWithin(carvingsRoot, path.join(carvingsRoot, record.id));
            metaPath = assertPathWithin(carvingDir, path.join(carvingDir, "meta.json"));
            payloadPath = assertPathWithin(carvingDir, path.join(carvingDir, record.payload_file));
          } catch (err) {
            errors.push((err as Error).message);
            continue;
          }
          const isRedacted = tombstones.has(record.id);

          if (!fs.existsSync(metaPath)) {
            errors.push(`Missing meta.json for ${record.id}`);
          } else {
            try {
              const metaObj = JSON.parse(fs.readFileSync(metaPath, "utf8")) as CarvingRecord;
              if (canonicalJsonStringify(metaObj) !== canonicalJsonStringify(record)) {
                errors.push(`meta.json diverges from manifest.jsonl for ${record.id}`);
              }
            } catch (err) {
              errors.push(`Corrupt meta.json for ${record.id}: ${(err as Error).message}`);
            }
          }

          let payloadBytes: Uint8Array | null = null;
          if (fs.existsSync(payloadPath)) {
            payloadBytes = fs.readFileSync(payloadPath);
            if (isRedacted) {
              errors.push(`Redacted carving ${record.id} still has raw payload file on disk`);
            }
          } else if (isRedacted) {
            redactedCarvings += 1;
          }

          const check = verifyCarvingRecordIntegrity(record, payloadBytes, expectedPrevHash, isRedacted);
          if (!check.ok) {
            errors.push(...check.errors);
          }

          expectedPrevHash = record.record_sha256;
        }
      }
    }

    return {
      ok: errors.length === 0,
      epochsVerified,
      carvingsVerified,
      redactedCarvings,
      errors,
    };
  }

  public close(): void {
    this.indexDb.close();
  }
}
