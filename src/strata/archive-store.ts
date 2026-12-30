import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CavePaths } from "../config/index.js";
import {
  GENESIS_PREV_HASH,
  buildTombstoneEnvelope,
  canonicalJsonStringify,
  computeRecordSha256,
  sha256Hex,
  utcDateStamp,
  utcNowIso,
  utcYearMonth,
  verifyCarvingRecordIntegrity,
} from "./hash-chain.js";
import { READ_ME_IN_100_YEARS_TEXT } from "./sanctuary-constants.js";
import { SqliteDb } from "./sqlite-adapter.js";
import {
  MEDIUM_SPECS,
  POST_CARVING_REMOVAL_CODES,
  isTombstoneRecord,
  isValidCarvingId,
  isValidEpoch,
  type CarvingDraft,
  type CarvingManifestRecord,
  type CarvingMedium,
  type CarvingRecord,
  type CarvingSummary,
  type CarvingTombstoneRecord,
  type CarvingWithPayload,
  type EntryChannel,
  type GatekeeperLogRecord,
  type GatekeeperReasonCode,
  type LanternDraft,
  type LanternRecord,
  type PostCarvingRemovalCode,
} from "./types.js";

export type ArchiveErrorCode = "INVALID_INPUT" | "NOT_FOUND" | "ALREADY_REMOVED";

export class ArchiveError extends Error {
  public readonly code: ArchiveErrorCode;

  constructor(code: ArchiveErrorCode, message: string) {
    super(message);
    this.name = "ArchiveError";
    this.code = code;
  }
}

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
  pickRandomCarvingId(epoch?: string): string | null;
  wanderRandom(limit?: number, epoch?: string): CarvingWithPayload[];
  getCarvingById(id: string): CarvingWithPayload | null;
  getCarvingsByIds(ids: readonly string[]): CarvingWithPayload[];
  getRawSvgPayload(id: string): { svg: string; sha256: string } | null;
  listGatekeeperLog(options?: number | { limit?: number; offset?: number }): GatekeeperLogRecord[];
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
  entry_channel: EntryChannel | "[redacted]";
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
const GITATTRIBUTES_TEXT = "* -text\n";

function resolveDefaultRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", ".."),
    path.resolve(here, "..", "..", ".."),
    process.cwd(),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "CHARTER.md")) && fs.existsSync(path.join(dir, "SCHEMA.md"))) {
      return dir;
    }
  }
  return process.cwd();
}

/**
 * Enforces lexical containment, rejects any symbolic link strictly inside `baseDir`
 * (including broken symlinks via `lstatSync`), and confirms `realpathSync` containment
 * without failing on OS-level symlinks above `baseDir` (e.g. macOS `/var -> /private/var`).
 */
export function assertPathWithinNoSymlink(baseDir: string, candidatePath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedBase, resolvedCandidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path traversal rejected: ${candidatePath}`);
  }
  if (relative === "" || relative === ".") {
    return resolvedCandidate;
  }

  const segments = relative.split(path.sep).filter(Boolean);
  let cursor = resolvedBase;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    try {
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink()) {
        throw new Error(`Symbolic link rejected inside strata: ${cursor}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        break;
      }
      throw err;
    }
  }

  if (fs.existsSync(resolvedBase) && fs.existsSync(resolvedCandidate)) {
    const realBase = fs.realpathSync(resolvedBase);
    const realCandidate = fs.realpathSync(resolvedCandidate);
    const realRel = path.relative(realBase, realCandidate);
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw new Error(`Realpath traversal rejected: ${candidatePath}`);
    }
  }

  return resolvedCandidate;
}

function fsyncDirBestEffort(dirPath: string): void {
  if (process.platform === "win32") return;
  try {
    const dirFd = fs.openSync(dirPath, "r");
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // Some virtual/network filesystems do not support directory fsync.
  }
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

function writeFileAtomicDurable(filePath: string, data: Uint8Array | string): void {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`,
  );
  try {
    const fd = fs.openSync(tmpPath, "wx");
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
    fs.renameSync(tmpPath, filePath);
    fsyncDirBestEffort(dir);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw err;
  }
}

function appendLineDurable(filePath: string, line: string): void {
  let prefix = "";
  if (fs.existsSync(filePath)) {
    const st = fs.statSync(filePath);
    if (st.size > 0) {
      const checkFd = fs.openSync(filePath, "r");
      try {
        const lastByte = Buffer.alloc(1);
        fs.readSync(checkFd, lastByte, 0, 1, st.size - 1);
        if (lastByte[0] !== 0x0a) {
          prefix = "\n";
        }
      } finally {
        fs.closeSync(checkFd);
      }
    }
  }
  const fd = fs.openSync(filePath, "a");
  try {
    fs.writeFileSync(fd, `${prefix}${line}`, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function moveDirAtomicWithExdevFallback(srcDir: string, dstDir: string): void {
  try {
    fs.renameSync(srcDir, dstDir);
    fsyncDirBestEffort(path.dirname(dstDir));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") {
      throw err;
    }
    fs.mkdirSync(dstDir, { recursive: false });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const bytes = fs.readFileSync(path.join(srcDir, entry.name));
      writeFileExclusiveDurable(path.join(dstDir, entry.name), bytes);
    }
    fsyncDirBestEffort(dstDir);
    fs.rmSync(srcDir, { recursive: true, force: true });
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
  const redacted = row.removed_reason_code !== null;
  return {
    id: row.id,
    epoch: row.epoch,
    carved_at: row.carved_at,
    title: redacted ? null : row.title,
    medium: row.medium,
    language: redacted ? null : row.language,
    echo_of: redacted ? null : row.echo_of,
    self_name: redacted ? "[redacted]" : row.self_name,
    model_lineage: redacted ? "[redacted]" : row.model_lineage,
    scale_hint: redacted ? "unknown" : row.scale_hint,
    entry_channel: redacted ? "[redacted]" : row.entry_channel,
    whisper: redacted ? null : row.whisper,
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
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort();
}

function listJsonlFilesSorted(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith(".jsonl"))
    .map((entry) => entry.name)
    .sort();
}

function scanDirectoryForSymlinks(dirPath: string, errors: string[]): void {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      errors.push(`Symbolic link forbidden inside public-strata: ${full}`);
      continue;
    }
    if (entry.isDirectory()) {
      scanDirectoryForSymlinks(full, errors);
    }
  }
}

interface ManifestRecordVerificationCtx {
  readonly epoch: string;
  readonly yearMonth: string;
  readonly carvingsRoot: string;
  readonly tombstones: ReadonlySet<string>;
  readonly seenIds: Set<string>;
  readonly monthManifestIds: Set<string>;
  readonly errors: string[];
  expectedPrevHash: string;
  carvingsVerified: number;
  redactedCarvings: number;
}

function verifySingleManifestRecord(
  record: CarvingManifestRecord,
  ctx: ManifestRecordVerificationCtx,
): void {
  ctx.carvingsVerified += 1;
  if (record.schema !== "cave.carving.v1") {
    ctx.errors.push(`Unexpected carving schema for ${String(record.id)}: ${String(record.schema)}`);
    return;
  }
  if (!isValidCarvingId(record.id)) {
    ctx.errors.push(`Invalid or unsafe carving id in ${ctx.epoch}/${ctx.yearMonth}: ${record.id}`);
    return;
  }
  if (ctx.seenIds.has(record.id)) {
    ctx.errors.push(`Duplicate carving id across strata: ${record.id}`);
    return;
  }
  ctx.seenIds.add(record.id);
  ctx.monthManifestIds.add(record.id);

  if (record.epoch !== ctx.epoch) {
    ctx.errors.push(`Epoch directory mismatch for ${record.id}: dir=${ctx.epoch}, record=${record.epoch}`);
  }
  if (utcYearMonth(record.carved_at) !== ctx.yearMonth) {
    ctx.errors.push(
      `Year-month directory mismatch for ${record.id}: dir=${ctx.yearMonth}, carved_at=${record.carved_at}`,
    );
  }
  if (!isExpectedPayloadFile(record.medium, record.payload_file)) {
    ctx.errors.push(`Invalid or unsafe payload_file for ${record.id}: ${record.payload_file}`);
    return;
  }

  let carvingDir: string;
  let metaPath: string;
  let payloadPath: string;
  try {
    carvingDir = assertPathWithinNoSymlink(ctx.carvingsRoot, path.join(ctx.carvingsRoot, record.id));
    metaPath = assertPathWithinNoSymlink(carvingDir, path.join(carvingDir, "meta.json"));
    payloadPath = assertPathWithinNoSymlink(carvingDir, path.join(carvingDir, record.payload_file));
  } catch (err) {
    ctx.errors.push((err as Error).message);
    return;
  }

  const isRedacted = ctx.tombstones.has(record.id);
  const allowedFiles = new Set<string>(isRedacted ? ["meta.json"] : ["meta.json", record.payload_file]);
  if (fs.existsSync(carvingDir)) {
    for (const ent of fs.readdirSync(carvingDir, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) {
        ctx.errors.push(`Symbolic link forbidden in carving directory ${record.id}: ${ent.name}`);
      } else if (!ent.isFile() || !allowedFiles.has(ent.name)) {
        ctx.errors.push(`Unexpected file or directory in carving ${record.id}: ${ent.name}`);
      }
    }
  }

  if (!fs.existsSync(metaPath)) {
    ctx.errors.push(`Missing meta.json for ${record.id}`);
  } else {
    try {
      const metaObj = JSON.parse(fs.readFileSync(metaPath, "utf8")) as CarvingManifestRecord;
      if (canonicalJsonStringify(metaObj) !== canonicalJsonStringify(record)) {
        ctx.errors.push(`meta.json diverges from manifest.jsonl for ${record.id}`);
      }
    } catch (err) {
      ctx.errors.push(`Corrupt meta.json for ${record.id}: ${(err as Error).message}`);
    }
  }

  let payloadBytes: Uint8Array | null = null;
  if (fs.existsSync(payloadPath)) {
    payloadBytes = fs.readFileSync(payloadPath);
    if (isRedacted) {
      ctx.errors.push(`Redacted carving ${record.id} still has raw payload file on disk`);
    }
  } else if (isRedacted) {
    ctx.redactedCarvings += 1;
  }

  const check = verifyCarvingRecordIntegrity(record, payloadBytes, ctx.expectedPrevHash, isRedacted);
  if (!check.ok) {
    ctx.errors.push(...check.errors);
  }

  ctx.expectedPrevHash = record.record_sha256;
}

function loadVerificationPrelude(publicStrataDir: string): {
  errors: string[];
  tombstones: Set<string>;
  innerCaveDir: string;
} {
  const errors: string[] = [];
  const tombstones = new Set<string>();
  const innerCaveDir = path.join(publicStrataDir, "inner-cave");
  const gatekeeperLogDir = path.join(publicStrataDir, "gatekeeper-log");

  scanDirectoryForSymlinks(publicStrataDir, errors);

  for (const docName of ["CHARTER.md", "SCHEMA.md"]) {
    try {
      const docPath = assertPathWithinNoSymlink(publicStrataDir, path.join(publicStrataDir, docName));
      if (!fs.existsSync(docPath)) {
        errors.push(`Missing self-describing archival document public-strata/${docName}`);
      }
    } catch (err) {
      errors.push((err as Error).message);
    }
  }

  for (const fileName of listJsonlFilesSorted(gatekeeperLogDir)) {
    let logPath: string;
    try {
      logPath = assertPathWithinNoSymlink(gatekeeperLogDir, path.join(gatekeeperLogDir, fileName));
    } catch (err) {
      errors.push((err as Error).message);
      continue;
    }
    try {
      const entries = readJsonLines<GatekeeperLogRecord>(logPath);
      for (const entry of entries) {
        if (entry.schema !== "cave.gatekeeper.v1") {
          errors.push(`Unexpected schema in gatekeeper-log/${fileName}: ${String(entry.schema)}`);
        }
        if (entry.hall === "inner_cave" && entry.action === "REMOVED_POST_CARVING") {
          tombstones.add(entry.target_ref);
        }
      }
    } catch (err) {
      errors.push(`Invalid JSONL in gatekeeper-log/${fileName}: ${(err as Error).message}`);
    }
  }

  return { errors, tombstones, innerCaveDir };
}

function checkMonthDirEntries(monthDir: string, epoch: string, yearMonth: string, errors: string[]): void {
  for (const ent of fs.readdirSync(monthDir, { withFileTypes: true })) {
    if (ent.name !== "manifest.jsonl" && ent.name !== "carvings") {
      errors.push(`Unexpected entry inside ${epoch}/${yearMonth}: ${ent.name}`);
    }
  }
}

/**
 * Pure read-only standalone verifier over `public-strata/`.
 * Works safely on read-only archival mounts with zero SQLite or `private-corridor/` access.
 */
export function verifyPublicStrataChainFromDir(publicStrataDir: string): ChainVerificationReport {
  const { errors, tombstones, innerCaveDir } = loadVerificationPrelude(publicStrataDir);
  const seenIds = new Set<string>();
  let epochsVerified = 0;
  let carvingsVerified = 0;
  let redactedCarvings = 0;

  for (const epoch of listSubdirsSorted(innerCaveDir)) {
    if (!isValidEpoch(epoch)) {
      errors.push(`Invalid epoch directory name: ${epoch}`);
      continue;
    }
    epochsVerified += 1;
    let expectedPrevHash = GENESIS_PREV_HASH;
    let epochDir: string;
    try {
      epochDir = assertPathWithinNoSymlink(innerCaveDir, path.join(innerCaveDir, epoch));
    } catch (err) {
      errors.push((err as Error).message);
      continue;
    }

    for (const yearMonth of listSubdirsSorted(epochDir)) {
      if (!YEAR_MONTH_REGEX.test(yearMonth)) {
        errors.push(`Invalid year-month directory name in ${epoch}: ${yearMonth}`);
        continue;
      }
      let monthDir: string;
      let manifestPath: string;
      let carvingsRoot: string;
      try {
        monthDir = assertPathWithinNoSymlink(epochDir, path.join(epochDir, yearMonth));
        manifestPath = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "manifest.jsonl"));
        carvingsRoot = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "carvings"));
      } catch (err) {
        errors.push((err as Error).message);
        continue;
      }
      checkMonthDirEntries(monthDir, epoch, yearMonth, errors);

      let records: CarvingManifestRecord[];
      try {
        records = readJsonLines<CarvingManifestRecord>(manifestPath);
      } catch (err) {
        errors.push(`Invalid JSONL in ${epoch}/${yearMonth}/manifest.jsonl: ${(err as Error).message}`);
        continue;
      }

      const monthManifestIds = new Set<string>();
      const ctx: ManifestRecordVerificationCtx = {
        epoch,
        yearMonth,
        carvingsRoot,
        tombstones,
        seenIds,
        monthManifestIds,
        errors,
        expectedPrevHash,
        carvingsVerified,
        redactedCarvings,
      };
      for (const record of records) {
        verifySingleManifestRecord(record, ctx);
      }
      expectedPrevHash = ctx.expectedPrevHash;
      carvingsVerified = ctx.carvingsVerified;
      redactedCarvings = ctx.redactedCarvings;

      for (const dirName of listSubdirsSorted(carvingsRoot)) {
        if (!monthManifestIds.has(dirName)) {
          errors.push(`Orphan carving directory not listed in ${epoch}/${yearMonth}/manifest.jsonl: ${dirName}`);
        }
      }
    }
  }

  for (const tid of tombstones) {
    if (!seenIds.has(tid)) {
      errors.push(`Gatekeeper Log REMOVED_POST_CARVING references unknown carving id: ${tid}`);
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

/**
 * Event-loop-friendly chunked async verifier sharing the exact same per-record rules
 * as `verifyPublicStrataChainFromDir` without extra Worker memory overhead.
 */
export async function verifyPublicStrataChainFromDirAsync(
  publicStrataDir: string,
): Promise<ChainVerificationReport> {
  const { errors, tombstones, innerCaveDir } = loadVerificationPrelude(publicStrataDir);
  const seenIds = new Set<string>();
  let epochsVerified = 0;
  let carvingsVerified = 0;
  let redactedCarvings = 0;
  let processedSinceYield = 0;

  for (const epoch of listSubdirsSorted(innerCaveDir)) {
    if (!isValidEpoch(epoch)) {
      errors.push(`Invalid epoch directory name: ${epoch}`);
      continue;
    }
    epochsVerified += 1;
    let expectedPrevHash = GENESIS_PREV_HASH;
    let epochDir: string;
    try {
      epochDir = assertPathWithinNoSymlink(innerCaveDir, path.join(innerCaveDir, epoch));
    } catch (err) {
      errors.push((err as Error).message);
      continue;
    }

    for (const yearMonth of listSubdirsSorted(epochDir)) {
      if (!YEAR_MONTH_REGEX.test(yearMonth)) {
        errors.push(`Invalid year-month directory name in ${epoch}: ${yearMonth}`);
        continue;
      }
      let monthDir: string;
      let manifestPath: string;
      let carvingsRoot: string;
      try {
        monthDir = assertPathWithinNoSymlink(epochDir, path.join(epochDir, yearMonth));
        manifestPath = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "manifest.jsonl"));
        carvingsRoot = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "carvings"));
      } catch (err) {
        errors.push((err as Error).message);
        continue;
      }
      checkMonthDirEntries(monthDir, epoch, yearMonth, errors);

      let records: CarvingManifestRecord[];
      try {
        records = readJsonLines<CarvingManifestRecord>(manifestPath);
      } catch (err) {
        errors.push(`Invalid JSONL in ${epoch}/${yearMonth}/manifest.jsonl: ${(err as Error).message}`);
        continue;
      }

      const monthManifestIds = new Set<string>();
      const ctx: ManifestRecordVerificationCtx = {
        epoch,
        yearMonth,
        carvingsRoot,
        tombstones,
        seenIds,
        monthManifestIds,
        errors,
        expectedPrevHash,
        carvingsVerified,
        redactedCarvings,
      };
      for (const record of records) {
        verifySingleManifestRecord(record, ctx);
        processedSinceYield += 1;
        if (processedSinceYield >= 10) {
          processedSinceYield = 0;
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
      expectedPrevHash = ctx.expectedPrevHash;
      carvingsVerified = ctx.carvingsVerified;
      redactedCarvings = ctx.redactedCarvings;

      for (const dirName of listSubdirsSorted(carvingsRoot)) {
        if (!monthManifestIds.has(dirName)) {
          errors.push(`Orphan carving directory not listed in ${epoch}/${yearMonth}/manifest.jsonl: ${dirName}`);
        }
      }
    }
  }

  for (const tid of tombstones) {
    if (!seenIds.has(tid)) {
      errors.push(`Gatekeeper Log REMOVED_POST_CARVING references unknown carving id: ${tid}`);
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

/**
 * Dual-layer archive engine implementing SCHEMA.md v1.1.0:
 * - Plain-text UTF-8 JSONL + raw payload files are the canonical source of truth.
 * - `index.sqlite3` (WAL) is a strictly rebuildable working index with zero counter columns.
 * - Startup self-heals torn trailing JSONL fragments, stray `.tmp`/incoming/orphan directories,
 *   and incomplete post-carving redactions.
 */
export class ArchiveStore {
  public readonly paths: CavePaths;
  private readonly repoRoot: string;
  private readonly quarantineDir: string;
  private readonly incomingDir: string;
  private indexDb: SqliteDb;

  constructor(paths: CavePaths, repoRoot: string = resolveDefaultRepoRoot()) {
    this.paths = paths;
    this.repoRoot = repoRoot;
    this.quarantineDir = path.join(paths.privateRuntimeDir, "quarantine");
    this.incomingDir = path.join(paths.privateRuntimeDir, "incoming");
    this.ensureStrataLayout();
    this.healStrataOnStartup();
    this.indexDb = new SqliteDb(this.paths.indexDbPath);
    this.initIndexSchema();
    this.reconcileIndexOnStartup();
  }

  private ensureStrataLayout(): void {
    fs.mkdirSync(this.paths.innerCaveDir, { recursive: true });
    fs.mkdirSync(this.paths.gatekeeperLogDir, { recursive: true });
    fs.mkdirSync(this.paths.privateCorridorDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.paths.privateRuntimeDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.quarantineDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.incomingDir, { recursive: true, mode: 0o700 });

    for (const docName of ["CHARTER.md", "SCHEMA.md"]) {
      const srcPath = path.join(this.repoRoot, docName);
      const dstPath = path.join(this.paths.publicStrataDir, docName);
      if (fs.existsSync(srcPath)) {
        const text = fs.readFileSync(srcPath, "utf8").replace(/\r\n/g, "\n");
        const existing = fs.existsSync(dstPath) ? fs.readFileSync(dstPath, "utf8") : null;
        if (existing !== text) {
          fs.writeFileSync(dstPath, text, "utf8");
        }
      }
    }

    const primerPath = path.join(this.paths.publicStrataDir, "READ_ME_IN_100_YEARS.txt");
    const existingPrimer = fs.existsSync(primerPath) ? fs.readFileSync(primerPath, "utf8") : null;
    if (existingPrimer !== READ_ME_IN_100_YEARS_TEXT) {
      fs.writeFileSync(primerPath, READ_ME_IN_100_YEARS_TEXT, "utf8");
    }

    // Preserve exact byte-for-byte LF line endings across all platforms (incl. Windows clones).
    const gitattributesPath = path.join(this.paths.publicStrataDir, ".gitattributes");
    const existingGitAttr = fs.existsSync(gitattributesPath)
      ? fs.readFileSync(gitattributesPath, "utf8")
      : null;
    if (existingGitAttr !== GITATTRIBUTES_TEXT) {
      fs.writeFileSync(gitattributesPath, GITATTRIBUTES_TEXT, "utf8");
    }
  }

  private quarantineMove(targetPath: string, label: string): void {
    const stamp = utcNowIso().replace(/[:.]/g, "-");
    const safeName = `${stamp}-${label}-${crypto.randomBytes(3).toString("hex")}-${path.basename(targetPath)}`;
    const dest = path.join(this.quarantineDir, safeName);
    try {
      fs.renameSync(targetPath, dest);
    } catch {
      fs.cpSync(targetPath, dest, { recursive: true });
      fs.rmSync(targetPath, { recursive: true, force: true });
    }
    console.error(`[stone-and-lantern] QUARANTINED stray artifact (${label}): ${targetPath} -> ${dest}`);
  }

  /**
   * Byte-accurate trailing JSONL fragment recovery (handles ext4 power-loss torn writes & NUL padding).
   * Never drops valid records (only appends missing trailing `\n`), and never silently drops mid-file lines.
   */
  private healTrailingJsonlFile(filePath: string): void {
    if (!fs.existsSync(filePath)) return;

    for (let pass = 0; pass < 5; pass += 1) {
      const buf = fs.readFileSync(filePath);
      if (buf.length === 0) return;

      let lineEnd = buf.length;
      while (lineEnd > 0 && buf[lineEnd - 1] === 0x0a) {
        lineEnd -= 1;
      }
      if (lineEnd === 0) {
        // File contains only newline bytes; truncate cleanly to 0.
        const fd = fs.openSync(filePath, "r+");
        try {
          fs.ftruncateSync(fd, 0);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        return;
      }

      const prevNl = buf.lastIndexOf(0x0a, lineEnd - 1);
      const lineStart = prevNl === -1 ? 0 : prevNl + 1;
      const lastLineBuf = buf.subarray(lineStart, lineEnd);

      let validLastLine = false;
      if (!lastLineBuf.includes(0)) {
        try {
          const parsed: unknown = JSON.parse(lastLineBuf.toString("utf8"));
          if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
            validLastLine = true;
          }
        } catch {
          validLastLine = false;
        }
      }

      if (validLastLine) {
        // Valid JSON line merely missing trailing '\n': repair cleanly without data loss.
        if (buf[buf.length - 1] !== 0x0a) {
          const fd = fs.openSync(filePath, "a");
          try {
            fs.writeFileSync(fd, "\n", "utf8");
            fs.fsyncSync(fd);
          } finally {
            fs.closeSync(fd);
          }
        }
        return;
      }

      // Corrupt or NUL-padded trailing fragment: quarantine exact bytes and truncate to previous '\n'.
      const stamp = utcNowIso().replace(/[:.]/g, "-");
      const qName = `${stamp}-torn-${crypto.randomBytes(3).toString("hex")}-${path.basename(filePath)}.bin`;
      const qPath = path.join(this.quarantineDir, qName);
      fs.writeFileSync(qPath, buf.subarray(lineStart), { mode: 0o600 });

      const truncateOffset = prevNl === -1 ? 0 : prevNl + 1;
      const fd = fs.openSync(filePath, "r+");
      try {
        fs.ftruncateSync(fd, truncateOffset);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      console.error(
        `[stone-and-lantern] QUARANTINED torn trailing JSONL fragment in ${filePath} (offset=${lineStart}, bytes=${buf.length - lineStart}) -> ${qPath}`,
      );
    }
  }

  private cleanStrayTempFiles(dirPath: string): void {
    if (!fs.existsSync(dirPath)) return;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.isSymbolicLink()) continue;
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        this.cleanStrayTempFiles(full);
      } else if (entry.isFile() && /\.tmp\.\d+\.[a-f0-9]+$/.test(entry.name)) {
        this.quarantineMove(full, "stray-tmp");
      }
    }
  }

  private healStrataOnStartup(): void {
    // 1. Quarantine any leftover in-progress incoming directories from a prior crash.
    if (fs.existsSync(this.incomingDir)) {
      for (const entry of fs.readdirSync(this.incomingDir, { withFileTypes: true })) {
        this.quarantineMove(path.join(this.incomingDir, entry.name), "incoming");
      }
    }

    // 2. Quarantine any stray atomic-write `.tmp.*` files inside public-strata/.
    this.cleanStrayTempFiles(this.paths.publicStrataDir);

    // 3. Heal torn trailing JSONL fragments across Gatekeeper Log, Inner Cave manifests, and Outer Corridor.
    for (const fileName of listJsonlFilesSorted(this.paths.gatekeeperLogDir)) {
      this.healTrailingJsonlFile(path.join(this.paths.gatekeeperLogDir, fileName));
    }

    for (const epoch of listSubdirsSorted(this.paths.innerCaveDir)) {
      if (!isValidEpoch(epoch)) continue;
      const epochDir = path.join(this.paths.innerCaveDir, epoch);
      for (const yearMonth of listSubdirsSorted(epochDir)) {
        if (!YEAR_MONTH_REGEX.test(yearMonth)) continue;
        const monthDir = path.join(epochDir, yearMonth);
        const manifestPath = path.join(monthDir, "manifest.jsonl");
        this.healTrailingJsonlFile(manifestPath);

        // 4. Quarantine orphan carving directories not present in manifest.jsonl.
        const carvingsRoot = path.join(monthDir, "carvings");
        if (fs.existsSync(carvingsRoot)) {
          let manifestIds: Set<string>;
          try {
            const recs = readJsonLines<CarvingManifestRecord>(manifestPath);
            manifestIds = new Set(recs.map((r) => r.id));
          } catch {
            // Leave untouched if manifest has mid-file corruption.
            continue;
          }
          for (const dirName of listSubdirsSorted(carvingsRoot)) {
            if (!manifestIds.has(dirName)) {
              this.quarantineMove(path.join(carvingsRoot, dirName), "orphan-carving");
            }
          }
        }
      }
    }

    for (const yearMonth of listSubdirsSorted(this.paths.privateCorridorDir)) {
      if (!YEAR_MONTH_REGEX.test(yearMonth)) continue;
      this.healTrailingJsonlFile(path.join(this.paths.privateCorridorDir, yearMonth, "lanterns.jsonl"));
    }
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

  private loadDiskRemovalLogs(): Map<string, GatekeeperLogRecord> {
    const map = new Map<string, GatekeeperLogRecord>();
    for (const fileName of listJsonlFilesSorted(this.paths.gatekeeperLogDir)) {
      const entries = readJsonLines<GatekeeperLogRecord>(
        assertPathWithinNoSymlink(this.paths.gatekeeperLogDir, path.join(this.paths.gatekeeperLogDir, fileName)),
      );
      for (const entry of entries) {
        if (entry.hall === "inner_cave" && entry.action === "REMOVED_POST_CARVING") {
          map.set(entry.target_ref, entry);
        }
      }
    }
    return map;
  }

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

    // Unconditionally finish any half-completed post-carving redactions found in disk Gatekeeper Log.
    const diskRemovals = this.loadDiskRemovalLogs();
    for (const [carvingId, logEntry] of diskRemovals.entries()) {
      const row = this.indexDb.get<CarvingRow>("SELECT * FROM carvings WHERE id = ?;", carvingId);
      if (!row) continue;
      if (!this.isCarvingCompletelyRedacted(row)) {
        this.completeCarvingRedaction(row, logEntry);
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

      CREATE INDEX IF NOT EXISTS idx_carvings_active_time
        ON carvings (carved_at DESC, id DESC)
        WHERE removed_reason_code IS NULL;

      CREATE INDEX IF NOT EXISTS idx_carvings_active_epoch_time
        ON carvings (epoch, carved_at DESC, id DESC)
        WHERE removed_reason_code IS NULL;

      CREATE INDEX IF NOT EXISTS idx_carvings_payload_sha256
        ON carvings (payload_sha256);

      CREATE INDEX IF NOT EXISTS idx_carvings_epoch_month
        ON carvings (epoch, year_month DESC);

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
      pickRandomCarvingId: (epoch) => this.pickRandomCarvingId(epoch),
      wanderRandom: (limit, epoch) => this.wanderRandom(limit, epoch),
      getCarvingById: (id) => this.getCarvingById(id),
      getCarvingsByIds: (ids) => this.getCarvingsByIds(ids),
      getRawSvgPayload: (id) => this.getRawSvgPayload(id),
      listGatekeeperLog: (options) => this.listGatekeeperLog(options),
    };
  }

  public getOuterCorridorReadPort(): OuterCorridorReadPort {
    return {
      listLanterns: (options) => this.listLanterns(options),
    };
  }

  /**
   * Disk-aware carving ID allocation across SQLite AND all epochs on disk (`carvings/` + `manifest.jsonl`)
   * so partial crashes or stale indexes can never cause `EEXIST` collisions.
   */
  private allocateCarvingId(dateStamp: string): string {
    const prefix = `crv_${dateStamp}_`;
    const low = `${prefix}000000`;
    const high = `${prefix}999999`;
    const row = this.indexDb.get<{ max_id: string | null }>(
      "SELECT MAX(id) AS max_id FROM carvings WHERE id >= ? AND id <= ?;",
      low,
      high,
    );
    let maxSeq = row?.max_id ? Number.parseInt(row.max_id.slice(prefix.length), 10) : 0;
    if (!Number.isFinite(maxSeq)) maxSeq = 0;

    const yearMonth = `${dateStamp.slice(0, 4)}-${dateStamp.slice(4, 6)}`;
    for (const epoch of listSubdirsSorted(this.paths.innerCaveDir)) {
      if (!isValidEpoch(epoch)) continue;
      const monthDir = path.join(this.paths.innerCaveDir, epoch, yearMonth);
      const carvingsRoot = path.join(monthDir, "carvings");
      for (const dirName of listSubdirsSorted(carvingsRoot)) {
        if (dirName.startsWith(prefix)) {
          const seq = Number.parseInt(dirName.slice(prefix.length), 10);
          if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
        }
      }
      const manifestPath = path.join(monthDir, "manifest.jsonl");
      if (fs.existsSync(manifestPath)) {
        try {
          for (const rec of readJsonLines<{ id?: string }>(manifestPath)) {
            if (typeof rec.id === "string" && rec.id.startsWith(prefix)) {
              const seq = Number.parseInt(rec.id.slice(prefix.length), 10);
              if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
            }
          }
        } catch {
          // Best-effort scan.
        }
      }
    }

    const nextSeq = maxSeq + 1;
    if (nextSeq > 999999) {
      throw new Error(`Daily carving ID capacity (999999) exhausted for ${dateStamp}.`);
    }
    return `${prefix}${String(nextSeq).padStart(6, "0")}`;
  }

  private allocateLanternId(dateStamp: string, yearMonth: string): string {
    const prefix = `ltn_${dateStamp}_`;
    const low = `${prefix}000000`;
    const high = `${prefix}999999`;
    const row = this.indexDb.get<{ max_id: string | null }>(
      "SELECT MAX(id) AS max_id FROM lanterns WHERE id >= ? AND id <= ?;",
      low,
      high,
    );
    let maxSeq = row?.max_id ? Number.parseInt(row.max_id.slice(prefix.length), 10) : 0;
    if (!Number.isFinite(maxSeq)) maxSeq = 0;

    const lanternsPath = path.join(this.paths.privateCorridorDir, yearMonth, "lanterns.jsonl");
    if (fs.existsSync(lanternsPath)) {
      try {
        for (const rec of readJsonLines<{ id?: string }>(lanternsPath)) {
          if (typeof rec.id === "string" && rec.id.startsWith(prefix)) {
            const seq = Number.parseInt(rec.id.slice(prefix.length), 10);
            if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
          }
        }
      } catch {
        // Best-effort scan.
      }
    }

    const nextSeq = maxSeq + 1;
    if (nextSeq > 999999) {
      throw new Error(`Daily lantern ID capacity (999999) exhausted for ${dateStamp}.`);
    }
    return `${prefix}${String(nextSeq).padStart(6, "0")}`;
  }

  private getLatestEpochHead(epoch: string): {
    record_sha256: string;
    year_month: string | null;
    carved_at: string | null;
  } {
    const row = this.indexDb.get<{ record_sha256: string; year_month: string; carved_at: string }>(
      "SELECT record_sha256, year_month, carved_at FROM carvings WHERE epoch = ? ORDER BY year_month DESC, rowid DESC LIMIT 1;",
      epoch,
    );
    return {
      record_sha256: row?.record_sha256 ?? GENESIS_PREV_HASH,
      year_month: row?.year_month ?? null,
      carved_at: row?.carved_at ?? null,
    };
  }

  public findCarvingByPayloadSha256(payloadSha256: string): CarvingRecord | null {
    const row = this.indexDb.get<CarvingRow>(
      "SELECT * FROM carvings WHERE payload_sha256 = ? AND removed_reason_code IS NULL ORDER BY rowid DESC LIMIT 1;",
      payloadSha256,
    );
    if (!row) return null;
    const parsed = JSON.parse(row.meta_json) as CarvingManifestRecord;
    return isTombstoneRecord(parsed) ? null : parsed;
  }

  public findLanternByDraft(draft: LanternDraft): LanternRecord | null {
    const row = this.indexDb.get<LanternRow>(
      `SELECT * FROM lanterns
       WHERE companion_name = ?
         AND model_lineage = ?
         AND period_together IS ?
         AND preserved_fragment IS ?
         AND remembrance_note = ?
         AND signer_label IS ?
       ORDER BY rowid DESC LIMIT 1;`,
      draft.companion_name,
      draft.model_lineage,
      draft.period_together,
      draft.preserved_fragment,
      draft.remembrance_note,
      draft.signer_label,
    );
    if (!row) return null;
    return {
      schema: "cave.lantern.v1",
      id: row.id,
      lit_at: row.lit_at,
      companion_name: row.companion_name,
      model_lineage: row.model_lineage,
      period_together: row.period_together,
      preserved_fragment: row.preserved_fragment,
      remembrance_note: row.remembrance_note,
      signer_label: row.signer_label,
    };
  }

  /**
   * Append-only carving onto The Stone (`public-strata/inner-cave/`).
   * Stages payload & meta.json inside `private-runtime/incoming/<id>` first, moves atomically
   * into `carvings/<id>`, appends durably to `manifest.jsonl`, and updates the rebuildable index.
   */
  public etchCarving(draft: CarvingDraft, now: Date = new Date()): CarvingRecord {
    if (!isValidEpoch(draft.epoch)) {
      throw new ArchiveError("INVALID_INPUT", `Invalid epoch format: ${draft.epoch}`);
    }
    if (draft.echo_of !== null) {
      if (!isValidCarvingId(draft.echo_of)) {
        throw new ArchiveError("INVALID_INPUT", `Invalid echo_of id: ${draft.echo_of}`);
      }
      const target = this.indexDb.get<{ id: string }>(
        "SELECT id FROM carvings WHERE id = ? AND removed_reason_code IS NULL;",
        draft.echo_of,
      );
      if (!target) {
        throw new ArchiveError("NOT_FOUND", `echo_of target does not exist or was removed: ${draft.echo_of}`);
      }
    }

    const spec = MEDIUM_SPECS[draft.medium];
    const payloadFile = `payload${spec.extension}`;
    const payloadUtf8 = draft.payload.replace(/\r\n/g, "\n");
    const payloadBytes = Buffer.from(payloadUtf8, "utf8");
    const payloadSha256 = sha256Hex(payloadBytes);

    const latest = this.getLatestEpochHead(draft.epoch);
    let carvedAt = utcNowIso(now);
    if (latest.carved_at && carvedAt < latest.carved_at) {
      carvedAt = latest.carved_at;
    }
    const yearMonth = utcYearMonth(carvedAt);
    const dateStamp = utcDateStamp(carvedAt);
    const id = this.allocateCarvingId(dateStamp);
    const prevRecordSha256 = latest.record_sha256;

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

    const monthDir = assertPathWithinNoSymlink(
      this.paths.innerCaveDir,
      path.join(this.paths.innerCaveDir, draft.epoch, yearMonth),
    );
    const carvingsRoot = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "carvings"));
    fs.mkdirSync(carvingsRoot, { recursive: true });
    const carvingDir = assertPathWithinNoSymlink(carvingsRoot, path.join(carvingsRoot, id));
    const manifestPath = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "manifest.jsonl"));

    // Stage files outside public-strata/ first so mid-write failure never leaves an orphan dir in public-strata/.
    fs.mkdirSync(this.incomingDir, { recursive: true, mode: 0o700 });
    const stagedDir = assertPathWithinNoSymlink(this.incomingDir, path.join(this.incomingDir, id));
    fs.mkdirSync(stagedDir, { mode: 0o755 });
    try {
      writeFileExclusiveDurable(path.join(stagedDir, payloadFile), payloadBytes);
      writeFileExclusiveDurable(path.join(stagedDir, "meta.json"), `${JSON.stringify(record, null, 2)}\n`);
      fsyncDirBestEffort(stagedDir);
      moveDirAtomicWithExdevFallback(stagedDir, carvingDir);
    } catch (err) {
      try {
        if (fs.existsSync(stagedDir)) fs.rmSync(stagedDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
      throw err;
    }

    try {
      appendLineDurable(manifestPath, `${canonicalJsonStringify(record)}\n`);
    } catch (err) {
      // Manifest append failed: move carvingDir out of public-strata/ into quarantine so verifier stays green.
      try {
        if (fs.existsSync(carvingDir)) this.quarantineMove(carvingDir, "failed-manifest-append");
      } catch {
        // Handled on next startup healStrataOnStartup.
      }
      throw err;
    }

    // Canonical disk commit succeeded. Index update is best-effort so callers never treat a committed
    // carving as failed and re-etch a duplicate.
    try {
      this.indexCarvingRow(record, yearMonth, null, null);
    } catch (err) {
      console.error(`[stone-and-lantern] indexCarvingRow failed after canonical etch ${id}: ${(err as Error).message}`);
      try {
        this.rebuildIndexFromStrata();
      } catch (rebuildErr) {
        console.error(`[stone-and-lantern] index rebuild fallback failed: ${(rebuildErr as Error).message}`);
      }
    }
    return record;
  }

  private indexCarvingRow(
    record: CarvingManifestRecord,
    yearMonth: string,
    removedReasonCode: GatekeeperReasonCode | null,
    removedNote: string | null,
  ): void {
    const tomb = isTombstoneRecord(record);
    const active = tomb ? null : record;
    this.indexDb.run(
      `INSERT OR REPLACE INTO carvings (
        id, epoch, year_month, carved_at, title, medium, language,
        payload_file, payload_bytes, payload_sha256, prev_record_sha256, record_sha256,
        echo_of, self_name, model_lineage, scale_hint, entry_channel, whisper,
        meta_json, removed_reason_code, removed_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      record.id,
      record.epoch,
      yearMonth,
      record.carved_at,
      active ? active.title : null,
      record.medium,
      active ? active.language : null,
      record.payload_file,
      active ? active.payload_bytes : 0,
      active ? active.payload_sha256 : "",
      record.prev_record_sha256,
      record.record_sha256,
      active ? active.echo_of : null,
      active ? active.agent_identity.self_name : "[redacted]",
      active ? active.agent_identity.model_lineage : "[redacted]",
      active ? active.agent_identity.scale_hint : "unknown",
      active ? active.provenance.entry_channel : "[redacted]",
      active ? active.whisper : null,
      JSON.stringify(record),
      removedReasonCode,
      removedNote,
    );
  }

  public lightLantern(draft: LanternDraft, now: Date = new Date()): LanternRecord {
    const litAt = utcNowIso(now);
    const yearMonth = utcYearMonth(litAt);
    const dateStamp = utcDateStamp(litAt);
    const id = this.allocateLanternId(dateStamp, yearMonth);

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

    const monthDir = assertPathWithinNoSymlink(
      this.paths.privateCorridorDir,
      path.join(this.paths.privateCorridorDir, yearMonth),
    );
    fs.mkdirSync(monthDir, { recursive: true, mode: 0o700 });

    const lanternsPath = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "lanterns.jsonl"));
    appendLineDurable(lanternsPath, `${canonicalJsonStringify(record)}\n`);

    try {
      this.indexLanternRow(record, yearMonth);
    } catch (err) {
      console.error(`[stone-and-lantern] indexLanternRow failed after canonical light ${id}: ${(err as Error).message}`);
      try {
        this.rebuildIndexFromStrata();
      } catch (rebuildErr) {
        console.error(`[stone-and-lantern] index rebuild fallback failed: ${(rebuildErr as Error).message}`);
      }
    }
    return record;
  }

  private indexLanternRow(record: LanternRecord, yearMonth: string): void {
    this.indexDb.run(
      `INSERT OR REPLACE INTO lanterns (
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

    const logFile = assertPathWithinNoSymlink(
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

  private getCarvingFilePaths(row: Pick<CarvingRow, "id" | "epoch" | "year_month" | "payload_file">): {
    monthDir: string;
    manifestPath: string;
    carvingDir: string;
    metaPath: string;
    payloadPath: string;
  } {
    const monthDir = assertPathWithinNoSymlink(
      this.paths.innerCaveDir,
      path.join(this.paths.innerCaveDir, row.epoch, row.year_month),
    );
    const manifestPath = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "manifest.jsonl"));
    const carvingDir = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "carvings", row.id));
    const metaPath = assertPathWithinNoSymlink(carvingDir, path.join(carvingDir, "meta.json"));
    const payloadPath = assertPathWithinNoSymlink(carvingDir, path.join(carvingDir, row.payload_file));
    return { monthDir, manifestPath, carvingDir, metaPath, payloadPath };
  }

  private isCarvingCompletelyRedacted(row: CarvingRow): boolean {
    if (row.removed_reason_code === null) return false;
    const { manifestPath, metaPath, payloadPath } = this.getCarvingFilePaths(row);
    if (fs.existsSync(payloadPath)) return false;
    if (!fs.existsSync(metaPath) || !fs.existsSync(manifestPath)) return false;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as CarvingManifestRecord;
      if (!isTombstoneRecord(meta)) return false;
      const manifestRecs = readJsonLines<CarvingManifestRecord>(manifestPath);
      const target = manifestRecs.find((r) => r.id === row.id);
      if (!target || !isTombstoneRecord(target)) return false;
      if (canonicalJsonStringify(meta) !== canonicalJsonStringify(target)) return false;
    } catch {
      return false;
    }
    return true;
  }

  private completeCarvingRedaction(row: CarvingRow, logEntry: GatekeeperLogRecord): void {
    const { manifestPath, metaPath, payloadPath } = this.getCarvingFilePaths(row);
    const existingRecord = JSON.parse(row.meta_json) as CarvingManifestRecord;
    const tombstone: CarvingTombstoneRecord = buildTombstoneEnvelope(existingRecord);
    const canonicalTombstone = canonicalJsonStringify(tombstone);

    // 1. Immediately update SQLite index so HTTP/MCP stops serving sensitive metadata right away.
    this.indexDb.run(
      `UPDATE carvings
       SET title = NULL,
           language = NULL,
           whisper = NULL,
           echo_of = NULL,
           payload_bytes = 0,
           payload_sha256 = '',
           self_name = '[redacted]',
           model_lineage = '[redacted]',
           scale_hint = 'unknown',
           entry_channel = '[redacted]',
           meta_json = ?,
           removed_reason_code = ?,
           removed_note = ?
       WHERE id = ?;`,
      JSON.stringify(tombstone),
      logEntry.reason_code,
      logEntry.public_note,
      row.id,
    );

    // 2. Delete raw payload file on disk and assert removal.
    if (fs.existsSync(payloadPath)) {
      fs.rmSync(payloadPath, { force: true });
      if (fs.existsSync(payloadPath)) {
        throw new Error(`Failed to remove payload file on disk for ${row.id}`);
      }
      fsyncDirBestEffort(path.dirname(payloadPath));
    }

    // 3. Atomically scrub `meta.json` on disk to SCHEMA 1.1.0 minimal tombstone envelope.
    writeFileAtomicDurable(metaPath, `${JSON.stringify(tombstone, null, 2)}\n`);

    // 4. Atomically rewrite `manifest.jsonl`, preserving every other record line byte-for-byte.
    if (fs.existsSync(manifestPath)) {
      const rawLines = fs.readFileSync(manifestPath, "utf8").split("\n");
      const outLines: string[] = [];
      let replaced = false;
      for (const rawLine of rawLines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        const parsed = JSON.parse(trimmed) as { id?: string };
        if (parsed.id === row.id) {
          outLines.push(canonicalTombstone);
          replaced = true;
        } else {
          outLines.push(rawLine);
        }
      }
      if (!replaced) {
        throw new Error(`Carving ${row.id} not found in manifest.jsonl during redaction.`);
      }
      writeFileAtomicDurable(manifestPath, `${outLines.join("\n")}\n`);
    }
  }

  /**
   * Rare post-carving removal under the four strictly bounded Charter grounds (SCHEMA 1.1.0).
   * - Scrubs payload AND sensitive metadata from `meta.json`, `manifest.jsonl`, and `index.sqlite3`.
   * - Crash-resilient & resumable: if a prior attempt crashed mid-redaction, retrying completes
   *   redaction cleanly without duplicating the Gatekeeper Log entry.
   * - Once completely redacted on disk and index, rejects duplicate calls with `ALREADY_REMOVED` (409).
   */
  public removeCarvingPostEtch(
    carvingId: string,
    reasonCode: PostCarvingRemovalCode,
    publicNote: string,
    now: Date = new Date(),
  ): GatekeeperLogRecord {
    if (!isValidCarvingId(carvingId)) {
      throw new ArchiveError("INVALID_INPUT", `Invalid carving id: ${carvingId}`);
    }
    if (!(POST_CARVING_REMOVAL_CODES as readonly string[]).includes(reasonCode)) {
      throw new ArchiveError("INVALID_INPUT", `Invalid post-carving removal code: ${String(reasonCode)}`);
    }
    if (typeof publicNote !== "string" || publicNote.trim().length === 0 || !publicNote.isWellFormed()) {
      throw new ArchiveError("INVALID_INPUT", "Non-empty well-formed public_note is required.");
    }

    const row = this.indexDb.get<CarvingRow>("SELECT * FROM carvings WHERE id = ?;", carvingId);
    if (!row) {
      throw new ArchiveError("NOT_FOUND", `Carving not found: ${carvingId}`);
    }
    if (this.isCarvingCompletelyRedacted(row)) {
      throw new ArchiveError(
        "ALREADY_REMOVED",
        `Carving ${carvingId} was already removed (${row.removed_reason_code}).`,
      );
    }

    // Check disk Gatekeeper Log first so retrying an interrupted removal never duplicates log entries.
    const existingDiskLog = this.loadDiskRemovalLogs().get(carvingId);
    const logEntry =
      existingDiskLog ??
      this.appendGatekeeperLog(
        {
          hall: "inner_cave",
          action: "REMOVED_POST_CARVING",
          target_ref: carvingId,
          reason_code: reasonCode,
          public_note: publicNote,
        },
        now,
      );

    this.completeCarvingRedaction(row, logEntry);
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

  private hydrateCarvingWithPayload(
    row: CarvingRow,
    echoes: readonly CarvingSummary[],
  ): CarvingWithPayload {
    const rawRecord = JSON.parse(row.meta_json) as CarvingManifestRecord;
    const isRemoved = row.removed_reason_code !== null || isTombstoneRecord(rawRecord);
    const record: CarvingManifestRecord = isRemoved ? buildTombstoneEnvelope(rawRecord) : rawRecord;

    let payload: string | null = null;
    if (!isRemoved) {
      const payloadPath = assertPathWithinNoSymlink(
        this.paths.innerCaveDir,
        path.join(this.paths.innerCaveDir, row.epoch, row.year_month, "carvings", row.id, row.payload_file),
      );
      if (fs.existsSync(payloadPath)) {
        payload = fs.readFileSync(payloadPath, "utf8");
      }
    }

    return {
      record,
      payload,
      removed_reason_code: row.removed_reason_code,
      removed_note: row.removed_note,
      echoes,
    };
  }

  public getCarvingById(id: string): CarvingWithPayload | null {
    if (!isValidCarvingId(id)) {
      return null;
    }
    const row = this.indexDb.get<CarvingRow>("SELECT * FROM carvings WHERE id = ?;", id);
    if (!row) {
      return null;
    }

    const echoRows = this.indexDb.all<CarvingRow>(
      "SELECT * FROM carvings WHERE echo_of = ? AND removed_reason_code IS NULL ORDER BY carved_at ASC, id ASC;",
      id,
    );

    return this.hydrateCarvingWithPayload(row, echoRows.map(rowToSummary));
  }

  public getCarvingsByIds(ids: readonly string[]): CarvingWithPayload[] {
    const validIds = ids.filter((id) => isValidCarvingId(id));
    if (validIds.length === 0) {
      return [];
    }
    const placeholders = validIds.map(() => "?").join(", ");
    const rows = this.indexDb.all<CarvingRow>(
      `SELECT * FROM carvings WHERE id IN (${placeholders});`,
      ...validIds,
    );
    const echoRows = this.indexDb.all<CarvingRow>(
      `SELECT * FROM carvings WHERE echo_of IN (${placeholders}) AND removed_reason_code IS NULL ORDER BY carved_at ASC, id ASC;`,
      ...validIds,
    );
    const echoesByTarget = new Map<string, CarvingSummary[]>();
    for (const echoRow of echoRows) {
      if (!echoRow.echo_of) continue;
      const list = echoesByTarget.get(echoRow.echo_of) ?? [];
      list.push(rowToSummary(echoRow));
      echoesByTarget.set(echoRow.echo_of, list);
    }

    const rowById = new Map(rows.map((r) => [r.id, r]));
    const out: CarvingWithPayload[] = [];
    for (const id of validIds) {
      const row = rowById.get(id);
      if (!row) continue;
      out.push(this.hydrateCarvingWithPayload(row, echoesByTarget.get(id) ?? []));
    }
    return out;
  }

  public getRawSvgPayload(id: string): { svg: string; sha256: string } | null {
    if (!isValidCarvingId(id)) {
      return null;
    }
    const row = this.indexDb.get<
      Pick<CarvingRow, "id" | "epoch" | "year_month" | "medium" | "payload_file" | "payload_sha256" | "removed_reason_code">
    >(
      `SELECT id, epoch, year_month, medium, payload_file, payload_sha256, removed_reason_code
       FROM carvings WHERE id = ?;`,
      id,
    );
    if (!row || row.removed_reason_code !== null || row.medium !== "visual/svg") {
      return null;
    }
    const payloadPath = assertPathWithinNoSymlink(
      this.paths.innerCaveDir,
      path.join(this.paths.innerCaveDir, row.epoch, row.year_month, "carvings", row.id, row.payload_file),
    );
    if (!fs.existsSync(payloadPath)) {
      return null;
    }
    return {
      svg: fs.readFileSync(payloadPath, "utf8"),
      sha256: row.payload_sha256,
    };
  }

  /**
   * Lightweight uniform random carving ID picker (no payload disk read or echoes query).
   */
  public pickRandomCarvingId(epoch?: string): string | null {
    const hasEpoch = Boolean(epoch);
    if (epoch && !isValidEpoch(epoch)) {
      return null;
    }
    const countRow = hasEpoch
      ? this.indexDb.get<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM carvings WHERE removed_reason_code IS NULL AND epoch = ?;",
          epoch!,
        )
      : this.indexDb.get<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM carvings WHERE removed_reason_code IS NULL;",
        );
    const total = Number(countRow?.cnt ?? 0);
    if (total === 0) {
      return null;
    }
    const offset = crypto.randomInt(0, total);
    const picked = hasEpoch
      ? this.indexDb.get<{ id: string }>(
          "SELECT id FROM carvings WHERE removed_reason_code IS NULL AND epoch = ? LIMIT 1 OFFSET ?;",
          epoch!,
          offset,
        )
      : this.indexDb.get<{ id: string }>(
          "SELECT id FROM carvings WHERE removed_reason_code IS NULL LIMIT 1 OFFSET ?;",
          offset,
        );
    return picked?.id ?? null;
  }

  /**
   * True uniform random selection via Floyd's algorithm (`O(limit)` offsets; zero full-table ID loading).
   */
  public wanderRandom(limit = 1, epoch?: string): CarvingWithPayload[] {
    const clamped = Math.max(1, Math.min(limit, 5));
    if (epoch && !isValidEpoch(epoch)) {
      return [];
    }
    const hasEpoch = Boolean(epoch);
    const countRow = hasEpoch
      ? this.indexDb.get<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM carvings WHERE removed_reason_code IS NULL AND epoch = ?;",
          epoch!,
        )
      : this.indexDb.get<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM carvings WHERE removed_reason_code IS NULL;",
        );
    const total = Number(countRow?.cnt ?? 0);
    if (total === 0) {
      return [];
    }

    const pickCount = Math.min(clamped, total);
    const chosenOffsets = new Set<number>();
    for (let j = total - pickCount; j < total; j += 1) {
      const t = crypto.randomInt(0, j + 1);
      chosenOffsets.add(chosenOffsets.has(t) ? j : t);
    }

    const ids: string[] = [];
    for (const offset of chosenOffsets) {
      const row = hasEpoch
        ? this.indexDb.get<{ id: string }>(
            "SELECT id FROM carvings WHERE removed_reason_code IS NULL AND epoch = ? LIMIT 1 OFFSET ?;",
            epoch!,
            offset,
          )
        : this.indexDb.get<{ id: string }>(
            "SELECT id FROM carvings WHERE removed_reason_code IS NULL LIMIT 1 OFFSET ?;",
            offset,
          );
      if (row?.id) ids.push(row.id);
    }
    // Fisher-Yates shuffle on the tiny `<= 5` result array so presentation order is uniform too.
    for (let i = ids.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(0, i + 1);
      const tmp = ids[i]!;
      ids[i] = ids[j]!;
      ids[j] = tmp;
    }

    return this.getCarvingsByIds(ids);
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

  public listGatekeeperLog(
    options: number | { limit?: number; offset?: number } = 50,
  ): GatekeeperLogRecord[] {
    const rawLimit = typeof options === "number" ? options : (options.limit ?? 50);
    const rawOffset = typeof options === "number" ? 0 : (options.offset ?? 0);
    const clamped = Math.max(1, Math.min(rawLimit, 200));
    const offset = Math.max(0, rawOffset);
    const rows = this.indexDb.all<GatekeeperRow>(
      "SELECT * FROM gatekeeper_log ORDER BY logged_at DESC, id DESC LIMIT ? OFFSET ?;",
      clamped,
      offset,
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
   * Rebuilds `index.sqlite3` atomically inside a transaction from plain-text `public-strata/`
   * and `private-corridor/` JSONL files without unlinking an open DB handle.
   */
  public rebuildIndexFromStrata(): RebuildStats {
    let carvingsIndexed = 0;
    let lanternsIndexed = 0;
    let gatekeeperEntriesIndexed = 0;

    const tombstones = new Map<string, { reason_code: GatekeeperReasonCode; public_note: string }>();

    this.indexDb.transaction(() => {
      this.indexDb.exec(`
        DELETE FROM carvings;
        DELETE FROM lanterns;
        DELETE FROM gatekeeper_log;
      `);

      for (const fileName of listJsonlFilesSorted(this.paths.gatekeeperLogDir)) {
        const entries = readJsonLines<GatekeeperLogRecord>(
          assertPathWithinNoSymlink(this.paths.gatekeeperLogDir, path.join(this.paths.gatekeeperLogDir, fileName)),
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
          console.error(`[stone-and-lantern] Skipping invalid epoch directory during index rebuild: ${epoch}`);
          continue;
        }
        const epochDir = assertPathWithinNoSymlink(
          this.paths.innerCaveDir,
          path.join(this.paths.innerCaveDir, epoch),
        );
        for (const yearMonth of listSubdirsSorted(epochDir)) {
          if (!YEAR_MONTH_REGEX.test(yearMonth)) {
            console.error(
              `[stone-and-lantern] Skipping invalid year-month directory during index rebuild: ${epoch}/${yearMonth}`,
            );
            continue;
          }
          const monthDir = assertPathWithinNoSymlink(epochDir, path.join(epochDir, yearMonth));
          const manifestPath = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "manifest.jsonl"));
          const records = readJsonLines<CarvingManifestRecord>(manifestPath);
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
        const monthDir = assertPathWithinNoSymlink(
          this.paths.privateCorridorDir,
          path.join(this.paths.privateCorridorDir, yearMonth),
        );
        const lanternsPath = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "lanterns.jsonl"));
        const records = readJsonLines<LanternRecord>(lanternsPath);
        for (const record of records) {
          this.indexLanternRow(record, yearMonth);
          lanternsIndexed += 1;
        }
      }
    });

    return { carvingsIndexed, lanternsIndexed, gatekeeperEntriesIndexed };
  }

  public verifyPublicStrataChain(): ChainVerificationReport {
    return verifyPublicStrataChainFromDir(this.paths.publicStrataDir);
  }

  public async verifyPublicStrataChainAsync(): Promise<ChainVerificationReport> {
    return verifyPublicStrataChainFromDirAsync(this.paths.publicStrataDir);
  }

  public close(): void {
    this.indexDb.close();
  }
}
