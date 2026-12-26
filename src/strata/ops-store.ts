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

/**
 * Operational store (`private-runtime/ops.sqlite3`).
 * Strictly Zero-PII: stores only salted cryptographic hashes of keys and transient actor digests.
 * Physically isolated from the Inner Cave read layer and excluded from public Git.
 */
export class OpsStore {
  private readonly db: SqliteDb;
  private readonly envStewardHash: { saltHex: string; hashHex: string } | null;
  private readonly actorPepper: string;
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
    this.actorPepper = this.loadOrCreateActorPepper();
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
        rate_window_hours INTEGER,
        rate_max_submissions INTEGER
      );

      CREATE TABLE IF NOT EXISTS submission_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_hash TEXT NOT NULL,
        hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_submission_events_actor_hall_time
        ON submission_events (actor_hash, hall, created_at);

      CREATE TABLE IF NOT EXISTS content_fingerprints (
        fingerprint_sha256 TEXT PRIMARY KEY,
        hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
        first_seen_at TEXT NOT NULL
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
  }

  private loadOrCreateActorPepper(): string {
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

  public hashTransientActor(rawIdentifier: string, utcDateDay: string): string {
    return crypto
      .createHmac("sha256", this.actorPepper)
      .update(`${utcDateDay}:${rawIdentifier}`)
      .digest("hex");
  }

  public hashKeyActor(keyId: string): string {
    return crypto.createHmac("sha256", this.actorPepper).update(`key:${keyId}`).digest("hex");
  }

  public issueKey(
    role: AccessKeyRole,
    label: string,
    options: { rateWindowHours?: number; rateMaxSubmissions?: number; now?: Date } = {},
  ): IssuedKey {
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
      label.trim().slice(0, 80) || "unnamed",
      saltHex,
      hashHex,
      createdAt,
      options.rateWindowHours ?? null,
      options.rateMaxSubmissions ?? null,
    );

    return {
      key_id: keyId,
      role,
      label: label.trim().slice(0, 80) || "unnamed",
      token: `sl_${prefix}_${keyId}.${secret}`,
      created_at: createdAt,
    };
  }

  public revokeKey(keyId: string, now: Date = new Date()): boolean {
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

  /**
   * Coalesces repeated identical rejections from the same actor so abusive floods or
   * repeated 429 retries cannot bloat `public-strata/gatekeeper-log/` or evict real entries.
   */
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
  }> {
    return this.db.all(
      "SELECT key_id, role, label, created_at, revoked_at FROM access_keys ORDER BY created_at DESC;",
    );
  }

  public checkRateLimit(
    actorHash: string,
    hall: GatekeeperHall,
    windowHours: number,
    maxSubmissions: number,
    now: Date = new Date(),
  ): RateLimitResult {
    const cutoffMs = now.getTime() - windowHours * 3600 * 1000;
    const cutoffIso = utcNowIso(new Date(cutoffMs));
    const row = this.db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM submission_events
       WHERE actor_hash = ? AND hall = ? AND created_at >= ?;`,
      actorHash,
      hall,
      cutoffIso,
    );
    const countInWindow = Number(row?.cnt ?? 0);
    return {
      allowed: countInWindow < maxSubmissions,
      countInWindow,
      limit: maxSubmissions,
      windowHours,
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
