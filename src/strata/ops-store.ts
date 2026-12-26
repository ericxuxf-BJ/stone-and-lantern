import crypto from "node:crypto";
import { SqliteDb } from "./sqlite-adapter.js";
import { utcNowIso } from "./hash-chain.js";
import type { GatekeeperHall, HeartbeatStatus } from "./types.js";

export type AccessKeyRole = "agent" | "steward";

export interface IssuedKey {
  readonly key_id: string;
  readonly role: AccessKeyRole;
  readonly label: string;
  readonly token: string;
  readonly created_at: string;
}

export interface VerifiedAccessKey {
  readonly key_id: string;
  readonly role: AccessKeyRole;
  readonly label: string;
  readonly rate_window_hours: number | null;
  readonly rate_max_submissions: number | null;
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly countInWindow: number;
  readonly limit: number;
  readonly windowHours: number;
}

const SCRYPT_KEYLEN = 32;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;
const MAX_TOKEN_LENGTH = 128;
const MAX_INMEMORY_BUCKETS = 2048;
const EPHEMERAL_PEPPER_ROTATE_MS = 24 * 3600 * 1000;

export function hashSecretScrypt(secret: string, saltHex?: string): { saltHex: string; hashHex: string } {
  const salt = (saltHex ?? crypto.randomBytes(16).toString("hex")).toLowerCase();
  const derived = crypto.scryptSync(secret, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS).toString("hex");
  return { saltHex: salt, hashHex: derived };
}

export function verifySecretScrypt(secret: string, saltHex: string, expectedHashHex: string): boolean {
  const derived = crypto.scryptSync(secret, saltHex.toLowerCase(), SCRYPT_KEYLEN, SCRYPT_OPTIONS);
  const expected = Buffer.from(expectedHashHex.toLowerCase(), "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

export async function verifySecretScryptAsync(
  secret: string,
  saltHex: string,
  expectedHashHex: string,
): Promise<boolean> {
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(secret, saltHex.toLowerCase(), SCRYPT_KEYLEN, SCRYPT_OPTIONS, (err, key) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(key);
    });
  });
  const expected = Buffer.from(expectedHashHex.toLowerCase(), "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

export function parseEnvScryptHash(encoded: string): { saltHex: string; hashHex: string } | null {
  const parts = encoded.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return null;
  }
  const saltHex = parts[1];
  const hashHex = parts[2];
  if (!saltHex || !hashHex || !/^[a-f0-9]{16,64}$/i.test(saltHex) || !/^[a-f0-9]{64}$/i.test(hashHex)) {
    return null;
  }
  return { saltHex: saltHex.toLowerCase(), hashHex: hashHex.toLowerCase() };
}

function parseToken(rawToken: string): { prefix: "agt" | "stw"; keyId: string; secret: string } | null {
  const match = /^sl_(agt|stw)_([a-f0-9]{12})\.([a-f0-9]{48})$/.exec(rawToken.trim());
  if (!match) {
    return null;
  }
  const prefix = match[1] as "agt" | "stw";
  const keyId = match[2];
  const secret = match[3];
  if (!keyId || !secret) {
    return null;
  }
  return { prefix, keyId, secret };
}

function validateOptionalRateBound(value: number | undefined, min: number, max: number, name: string): number | null {
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

/**
 * Operational store (`private-runtime/ops.sqlite3`).
 * Strictly Zero-PII:
 * - Steward/agent keys are stored solely as salted scrypt hashes.
 * - Transient visitor IP hashing uses an ephemeral IN-MEMORY rotating pepper (never persisted
 *   on disk), preventing offline IPv4 reversal from database backups, and rolls smoothly across
 *   UTC midnight without a 2x boundary burst.
 * - Expired submission_events are pruned automatically.
 */
export class OpsStore {
  private readonly db: SqliteDb;
  private readonly envStewardHash: { saltHex: string; hashHex: string } | null;
  private readonly keyActorPepper: string;
  private ephemeralCurrentPepper: string;
  private ephemeralPrevPepper: string | null = null;
  private ephemeralPepperRotatedAtMs: number;
  private readonly authFailureBuckets = new Map<string, { count: number; resetAtMs: number }>();
  private readonly rejectionLogBuckets = new Map<string, number>();

  constructor(dbPath: string, envStewardKeyHash: string | null = null) {
    this.db = new SqliteDb(dbPath);
    if (envStewardKeyHash) {
      const parsed = parseEnvScryptHash(envStewardKeyHash);
      if (!parsed) {
        this.db.close();
        throw new Error("Invalid envStewardKeyHash format passed to OpsStore.");
      }
      this.envStewardHash = parsed;
    } else {
      this.envStewardHash = null;
    }
    this.initSchema();
    this.keyActorPepper = this.loadOrCreateKeyPepper();
    this.ephemeralCurrentPepper = crypto.randomBytes(32).toString("hex");
    this.ephemeralPepperRotatedAtMs = Date.now();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS access_keys (
        key_id TEXT PRIMARY KEY,
        role TEXT NOT NULL CHECK(role IN ('agent', 'steward')),
        label TEXT NOT NULL,
        salt_hex TEXT NOT NULL,
        hash_hex TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        rate_window_hours INTEGER CHECK(rate_window_hours IS NULL OR (rate_window_hours >= 1 AND rate_window_hours <= 8760)),
        rate_max_submissions INTEGER CHECK(rate_max_submissions IS NULL OR (rate_max_submissions >= 1 AND rate_max_submissions <= 1000))
      );

      CREATE TABLE IF NOT EXISTS submission_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_hash TEXT NOT NULL,
        hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_submission_events_actor_hall_time
        ON submission_events (actor_hash, hall, created_at);

      CREATE INDEX IF NOT EXISTS idx_submission_events_time
        ON submission_events (created_at);

      CREATE TABLE IF NOT EXISTS content_fingerprints (
        fingerprint_sha256 TEXT NOT NULL,
        hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
        first_seen_at TEXT NOT NULL,
        PRIMARY KEY (fingerprint_sha256, hall)
      );

      CREATE TABLE IF NOT EXISTS runtime_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS heartbeat (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        last_inspection_at TEXT,
        note TEXT
      );

      INSERT OR IGNORE INTO heartbeat (id, last_inspection_at, note)
      VALUES (1, NULL, 'Awaiting first cleanroom inspection.');
    `);

    // Migrate legacy single-column PK on content_fingerprints if present.
    const pkCols = this.db
      .all<{ name: string; pk: number }>("PRAGMA table_info(content_fingerprints);")
      .filter((col) => col.pk > 0);
    if (pkCols.length === 1 && pkCols[0]?.name === "fingerprint_sha256") {
      this.db.transaction(() => {
        this.db.exec(`
          ALTER TABLE content_fingerprints RENAME TO content_fingerprints_legacy;
          CREATE TABLE content_fingerprints (
            fingerprint_sha256 TEXT NOT NULL,
            hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
            first_seen_at TEXT NOT NULL,
            PRIMARY KEY (fingerprint_sha256, hall)
          );
          INSERT OR IGNORE INTO content_fingerprints (fingerprint_sha256, hall, first_seen_at)
            SELECT fingerprint_sha256, hall, first_seen_at FROM content_fingerprints_legacy;
          DROP TABLE content_fingerprints_legacy;
        `);
      });
    }
  }

  private loadOrCreateKeyPepper(): string {
    const row = this.db.get<{ meta_value: string }>(
      "SELECT meta_value FROM runtime_meta WHERE meta_key = 'actor_pepper';",
    );
    if (row?.meta_value) {
      return row.meta_value;
    }
    const generated = crypto.randomBytes(32).toString("hex");
    this.db.run(
      "INSERT OR IGNORE INTO runtime_meta (meta_key, meta_value) VALUES ('actor_pepper', ?);",
      generated,
    );
    const saved = this.db.get<{ meta_value: string }>(
      "SELECT meta_value FROM runtime_meta WHERE meta_key = 'actor_pepper';",
    );
    return saved?.meta_value ?? generated;
  }

  private rotateEphemeralPepperIfNeeded(nowMs: number): void {
    if (nowMs - this.ephemeralPepperRotatedAtMs >= EPHEMERAL_PEPPER_ROTATE_MS) {
      this.ephemeralPrevPepper = this.ephemeralCurrentPepper;
      this.ephemeralCurrentPepper = crypto.randomBytes(32).toString("hex");
      this.ephemeralPepperRotatedAtMs = nowMs;
    }
  }

  /**
   * Computes transient, non-reversible in-memory HMAC digests for rate-limiting visitors.
   * Returns current digest plus previous rotation digest (if any) so rolling rate windows
   * stay seamless across rotation boundaries without storing any IP pepper on disk.
   */
  public hashTransientActorWindow(rawIdentifier: string, now: Date = new Date()): {
    current: string;
    allInWindow: readonly string[];
  } {
    this.rotateEphemeralPepperIfNeeded(now.getTime());
    const current = crypto
      .createHmac("sha256", this.ephemeralCurrentPepper)
      .update(`visitor:${rawIdentifier}`)
      .digest("hex");
    if (this.ephemeralPrevPepper) {
      const prev = crypto
        .createHmac("sha256", this.ephemeralPrevPepper)
        .update(`visitor:${rawIdentifier}`)
        .digest("hex");
      return { current, allInWindow: [current, prev] };
    }
    return { current, allInWindow: [current] };
  }

  public hashTransientActor(rawIdentifier: string, _utcDateDay?: string): string {
    return this.hashTransientActorWindow(rawIdentifier).current;
  }

  public hashKeyActor(keyId: string): string {
    return crypto.createHmac("sha256", this.keyActorPepper).update(`key:${keyId}`).digest("hex");
  }

  public issueKey(
    role: AccessKeyRole,
    label: string,
    options: { rateWindowHours?: number; rateMaxSubmissions?: number; now?: Date } = {},
  ): IssuedKey {
    if (role !== "agent" && role !== "steward") {
      throw new Error(`Invalid key role: ${String(role)}`);
    }
    if (typeof label !== "string") {
      throw new Error("Key label must be a string.");
    }
    const cleanLabel = label.trim().slice(0, 80) || "unnamed";
    const rateWindowHours = validateOptionalRateBound(
      options.rateWindowHours,
      1,
      8760,
      "rate_window_hours",
    );
    const rateMaxSubmissions = validateOptionalRateBound(
      options.rateMaxSubmissions,
      1,
      1000,
      "rate_max_submissions",
    );

    const keyId = crypto.randomBytes(6).toString("hex");
    const secret = crypto.randomBytes(24).toString("hex");
    const { saltHex, hashHex } = hashSecretScrypt(secret);
    const createdAt = utcNowIso(options.now);
    const prefix = role === "steward" ? "stw" : "agt";

    this.db.run(
      `INSERT INTO access_keys (
        key_id, role, label, salt_hex, hash_hex, created_at, revoked_at, rate_window_hours, rate_max_submissions
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?);`,
      keyId,
      role,
      cleanLabel,
      saltHex,
      hashHex,
      createdAt,
      rateWindowHours,
      rateMaxSubmissions,
    );

    return {
      key_id: keyId,
      role,
      label: cleanLabel,
      token: `sl_${prefix}_${keyId}.${secret}`,
      created_at: createdAt,
    };
  }

  public revokeKey(keyId: string, now: Date = new Date()): boolean {
    if (!/^[a-f0-9]{12}$/.test(keyId)) {
      return false;
    }
    const result = this.db.run(
      "UPDATE access_keys SET revoked_at = ? WHERE key_id = ? AND revoked_at IS NULL;",
      utcNowIso(now),
      keyId,
    );
    return result.changes > 0;
  }

  public checkAuthThrottle(bucketKey: string, nowMs: number = Date.now()): boolean {
    const entry = this.authFailureBuckets.get(bucketKey);
    if (!entry) return true;
    if (nowMs >= entry.resetAtMs) {
      this.authFailureBuckets.delete(bucketKey);
      return true;
    }
    return entry.count < 10;
  }

  public recordAuthFailure(bucketKey: string, nowMs: number = Date.now()): void {
    if (this.authFailureBuckets.size >= MAX_INMEMORY_BUCKETS) {
      const firstKey = this.authFailureBuckets.keys().next().value;
      if (firstKey !== undefined) this.authFailureBuckets.delete(firstKey);
    }
    const existing = this.authFailureBuckets.get(bucketKey);
    if (!existing || nowMs >= existing.resetAtMs) {
      this.authFailureBuckets.set(bucketKey, { count: 1, resetAtMs: nowMs + 60_000 });
    } else {
      existing.count += 1;
    }
  }

  public shouldLogGatekeeperRejection(
    actorHash: string,
    reasonCode: string,
    now: Date = new Date(),
  ): boolean {
    const cooldownMs =
      reasonCode === "REJECTED_RATE_OR_DUPLICATE" ? 30 * 60_000 : 10 * 60_000;
    const key = `${actorHash}:${reasonCode}`;
    const nowMs = now.getTime();
    const lastMs = this.rejectionLogBuckets.get(key);
    if (lastMs !== undefined && nowMs - lastMs < cooldownMs) {
      return false;
    }
    if (this.rejectionLogBuckets.size >= MAX_INMEMORY_BUCKETS) {
      const firstKey = this.rejectionLogBuckets.keys().next().value;
      if (firstKey !== undefined) this.rejectionLogBuckets.delete(firstKey);
    }
    this.rejectionLogBuckets.set(key, nowMs);
    return true;
  }

  public async verifyKeyAsync(
    rawToken: string,
    expectedRole: AccessKeyRole,
  ): Promise<VerifiedAccessKey | null> {
    if (!rawToken || typeof rawToken !== "string") {
      return null;
    }
    const trimmed = rawToken.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TOKEN_LENGTH) {
      return null;
    }

    const parsed = parseToken(trimmed);
    if (parsed) {
      const roleFromPrefix: AccessKeyRole = parsed.prefix === "stw" ? "steward" : "agent";
      if (roleFromPrefix !== expectedRole) {
        return null;
      }

      const row = this.db.get<{
        key_id: string;
        role: AccessKeyRole;
        label: string;
        salt_hex: string;
        hash_hex: string;
        revoked_at: string | null;
        rate_window_hours: number | null;
        rate_max_submissions: number | null;
      }>("SELECT * FROM access_keys WHERE key_id = ?;", parsed.keyId);

      if (row && row.revoked_at === null && row.role === expectedRole) {
        const ok = await verifySecretScryptAsync(parsed.secret, row.salt_hex, row.hash_hex);
        if (ok) {
          return {
            key_id: row.key_id,
            role: row.role,
            label: row.label,
            rate_window_hours: row.rate_window_hours,
            rate_max_submissions: row.rate_max_submissions,
          };
        }
        return null;
      }
      if (row) {
        return null;
      }
    }

    if (expectedRole === "steward" && this.envStewardHash && trimmed.length >= 16) {
      const ok = await verifySecretScryptAsync(
        trimmed,
        this.envStewardHash.saltHex,
        this.envStewardHash.hashHex,
      );
      if (ok) {
        return {
          key_id: "env_steward",
          role: "steward",
          label: "env-configured steward",
          rate_window_hours: null,
          rate_max_submissions: null,
        };
      }
    }

    return null;
  }

  public verifyKey(rawToken: string, expectedRole: AccessKeyRole): VerifiedAccessKey | null {
    if (!rawToken || typeof rawToken !== "string") {
      return null;
    }
    const trimmed = rawToken.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TOKEN_LENGTH) {
      return null;
    }

    const parsed = parseToken(trimmed);
    if (parsed) {
      const roleFromPrefix: AccessKeyRole = parsed.prefix === "stw" ? "steward" : "agent";
      if (roleFromPrefix !== expectedRole) {
        return null;
      }

      const row = this.db.get<{
        key_id: string;
        role: AccessKeyRole;
        label: string;
        salt_hex: string;
        hash_hex: string;
        revoked_at: string | null;
        rate_window_hours: number | null;
        rate_max_submissions: number | null;
      }>("SELECT * FROM access_keys WHERE key_id = ?;", parsed.keyId);

      if (row && row.revoked_at === null && row.role === expectedRole) {
        if (verifySecretScrypt(parsed.secret, row.salt_hex, row.hash_hex)) {
          return {
            key_id: row.key_id,
            role: row.role,
            label: row.label,
            rate_window_hours: row.rate_window_hours,
            rate_max_submissions: row.rate_max_submissions,
          };
        }
        return null;
      }
      if (row) {
        return null;
      }
    }

    if (expectedRole === "steward" && this.envStewardHash && trimmed.length >= 16) {
      if (verifySecretScrypt(trimmed, this.envStewardHash.saltHex, this.envStewardHash.hashHex)) {
        return {
          key_id: "env_steward",
          role: "steward",
          label: "env-configured steward",
          rate_window_hours: null,
          rate_max_submissions: null,
        };
      }
    }

    return null;
  }

  public listKeyMetadata(): Array<{
    key_id: string;
    role: AccessKeyRole;
    label: string;
    created_at: string;
    revoked_at: string | null;
    rate_window_hours: number | null;
    rate_max_submissions: number | null;
  }> {
    return this.db.all(
      `SELECT key_id, role, label, created_at, revoked_at, rate_window_hours, rate_max_submissions
       FROM access_keys ORDER BY created_at DESC;`,
    );
  }

  public checkRateLimit(
    actorHashes: string | readonly string[],
    hall: GatekeeperHall,
    windowHours: number,
    maxSubmissions: number,
    now: Date = new Date(),
  ): RateLimitResult {
    const safeWindow = Number.isFinite(windowHours) && windowHours >= 1 ? windowHours : 24;
    const safeLimit = Number.isFinite(maxSubmissions) && maxSubmissions >= 1 ? maxSubmissions : 1;
    const cutoffMs = now.getTime() - safeWindow * 3600 * 1000;
    const cutoffIso = utcNowIso(new Date(cutoffMs));

    const hashes = typeof actorHashes === "string" ? [actorHashes] : [...actorHashes];
    if (hashes.length === 0) {
      return { allowed: true, countInWindow: 0, limit: safeLimit, windowHours: safeWindow };
    }
    const placeholders = hashes.map(() => "?").join(", ");
    const row = this.db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM submission_events
       WHERE actor_hash IN (${placeholders}) AND hall = ? AND created_at >= ?;`,
      ...hashes,
      hall,
      cutoffIso,
    );
    const countInWindow = Number(row?.cnt ?? 0);
    return {
      allowed: countInWindow < safeLimit,
      countInWindow,
      limit: safeLimit,
      windowHours: safeWindow,
    };
  }

  public recordSubmissionEvent(
    actorHash: string,
    hall: GatekeeperHall,
    now: Date = new Date(),
  ): void {
    this.db.run(
      "INSERT INTO submission_events (actor_hash, hall, created_at) VALUES (?, ?, ?);",
      actorHash,
      hall,
      utcNowIso(now),
    );
    // Prune stale submission events older than 30 days to uphold Zero-PII & bounded storage.
    const pruneCutoff = utcNowIso(new Date(now.getTime() - 30 * 24 * 3600 * 1000));
    this.db.run("DELETE FROM submission_events WHERE created_at < ?;", pruneCutoff);
  }

  public hasFingerprint(fingerprintSha256: string, hall: GatekeeperHall): boolean {
    const row = this.db.get<{ fingerprint_sha256: string }>(
      "SELECT fingerprint_sha256 FROM content_fingerprints WHERE fingerprint_sha256 = ? AND hall = ?;",
      fingerprintSha256,
      hall,
    );
    return row !== undefined;
  }

  public recordFingerprint(
    fingerprintSha256: string,
    hall: GatekeeperHall,
    now: Date = new Date(),
  ): void {
    this.db.run(
      "INSERT OR IGNORE INTO content_fingerprints (fingerprint_sha256, hall, first_seen_at) VALUES (?, ?, ?);",
      fingerprintSha256,
      hall,
      utcNowIso(now),
    );
  }

  public releaseFingerprint(fingerprintSha256: string, hall: GatekeeperHall): void {
    this.db.run(
      "DELETE FROM content_fingerprints WHERE fingerprint_sha256 = ? AND hall = ?;",
      fingerprintSha256,
      hall,
    );
  }

  public getHeartbeat(): HeartbeatStatus {
    const row = this.db.get<{ last_inspection_at: string | null; note: string | null }>(
      "SELECT last_inspection_at, note FROM heartbeat WHERE id = 1;",
    );
    return {
      last_inspection_at: row?.last_inspection_at ?? null,
      note: row?.note ?? null,
    };
  }

  public updateHeartbeat(note: string | null = null, now: Date = new Date()): HeartbeatStatus {
    const ts = utcNowIso(now);
    const trimmed = note ? note.trim().slice(0, 200) : "Cleanroom inspection completed.";
    this.db.run(
      "UPDATE heartbeat SET last_inspection_at = ?, note = ? WHERE id = 1;",
      ts,
      trimmed,
    );
    return {
      last_inspection_at: ts,
      note: trimmed,
    };
  }

  public close(): void {
    this.db.close();
  }
}
