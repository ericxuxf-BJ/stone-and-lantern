import crypto from "node:crypto";
import net from "node:net";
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

export type AutoGateLogDecision = "log" | "emit_summary" | "suppress";

export class AuthOverloadError extends Error {
  constructor(message = "Authentication verification capacity temporarily saturated.") {
    super(message);
    this.name = "AuthOverloadError";
  }
}

const SCRYPT_KEYLEN = 32;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;
const MAX_TOKEN_LENGTH = 128;
const MAX_INMEMORY_BUCKETS = 2048;
const EPHEMERAL_PEPPER_ROTATE_MS = 24 * 3600 * 1000;
const MAX_CONCURRENT_SCRYPT = 4;
const MAX_SCRYPT_QUEUE = 16;
const POSITIVE_AUTH_CACHE_TTL_MS = 30_000;
const MAX_POSITIVE_AUTH_CACHE = 128;
const OUTER_CORRIDOR_HOURLY_AUTO_LOG_CAP = 20;
const INNER_CAVE_HOURLY_AUTO_LOG_CAP = 30;

/**
 * Normalizes a raw client IP / origin identifier before transient HMAC hashing:
 * - IPv4 -> canonical `/32`
 * - IPv4-mapped IPv6 (`::ffff:a.b.c.d` or `::ffff:xxxx:xxxx`) -> canonical IPv4 `/32`
 * - Native IPv6 -> canonical zero-padded `/64` prefix (prevents `/128` rotation bypasses)
 * - Non-IP test/loopback sentinels pass through safely without crashing.
 */
export function normalizeClientOriginForRateLimit(rawIdentifier: string): string {
  let candidate = rawIdentifier.trim();
  if (!candidate) return "unknown-visitor";
  if (candidate.startsWith("[") && candidate.endsWith("]")) {
    candidate = candidate.slice(1, -1).trim();
  }
  const zoneIdx = candidate.indexOf("%");
  if (zoneIdx !== -1) {
    candidate = candidate.slice(0, zoneIdx).trim();
  }

  const ipVer = net.isIP(candidate);
  if (ipVer === 4) {
    return candidate;
  }
  if (ipVer !== 6) {
    return candidate || "unknown-visitor";
  }

  const groups = parseIpv6ToGroups(candidate);
  if (!groups) {
    return candidate.toLowerCase();
  }

  // Collapse IPv4-mapped IPv6 (::ffff:0:0/96) to canonical IPv4 /32
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const g6 = groups[6]!;
    const g7 = groups[7]!;
    return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
  }

  const prefix = groups
    .slice(0, 4)
    .map((g) => g.toString(16).padStart(4, "0"))
    .join(":");
  return `${prefix}::/64`;
}

function parseIpv6ToGroups(raw: string): number[] | null {
  const lower = raw.toLowerCase();
  let working = lower;

  // Handle dotted-quad IPv4 tail (e.g. ::ffff:192.0.2.1)
  const lastColon = working.lastIndexOf(":");
  let trailingIpv4Groups: [number, number] | null = null;
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const v4Part = working.slice(lastColon + 1);
    if (net.isIP(v4Part) !== 4) return null;
    const octets = v4Part.split(".").map((o) => Number.parseInt(o, 10));
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return null;
    }
    trailingIpv4Groups = [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
    working = working.slice(0, lastColon);
    if (working.endsWith(":")) {
      // Preserve `::` when input was `::192.0.2.1`
      working = `${working}:`;
    }
  }

  const halves = working.split("::");
  if (halves.length > 2) return null;

  const parseSide = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const nums: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      nums.push(Number.parseInt(tok, 16));
    }
    return nums;
  };

  const left = parseSide(halves[0]!);
  const right = halves.length === 2 ? parseSide(halves[1]!) : [];
  if (!left || !right) return null;

  const tailCount = trailingIpv4Groups ? 2 : 0;
  const totalFixed = left.length + right.length + tailCount;
  if (halves.length === 1) {
    if (totalFixed !== 8) return null;
    return trailingIpv4Groups ? [...left, ...trailingIpv4Groups] : left;
  }

  const missing = 8 - totalFixed;
  if (missing < 0) return null;
  const zeros = Array.from({ length: missing }, () => 0);
  return trailingIpv4Groups
    ? [...left, ...zeros, ...right, ...trailingIpv4Groups]
    : [...left, ...zeros, ...right];
}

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

function pruneExpiredBuckets(map: Map<string, { count: number; resetAtMs: number }>, nowMs: number): void {
  for (const [k, v] of map.entries()) {
    if (nowMs >= v.resetAtMs) {
      map.delete(k);
    }
  }
}

/**
 * Operational store (`private-runtime/ops.sqlite3`).
 * Strictly Zero-PII:
 * - Steward/agent keys are stored solely as salted scrypt hashes.
 * - Transient visitor IP hashing uses an ephemeral IN-MEMORY rotating pepper (never persisted
 *   on disk), normalized to IPv4 `/32` or IPv6 `/64`.
 * - Expired submission_events are pruned automatically.
 */
export class OpsStore {
  private readonly db: SqliteDb;
  private readonly envStewardHash: { saltHex: string; hashHex: string } | null;
  private readonly keyActorPepper: string;
  private readonly cacheKeySecret: string;
  private ephemeralCurrentPepper: string;
  private ephemeralPrevPepper: string | null = null;
  private ephemeralPepperRotatedAtMs: number;
  private readonly authFailureBuckets = new Map<string, { count: number; resetAtMs: number }>();
  private readonly originAuthFailureBuckets = new Map<string, { count: number; resetAtMs: number }>();
  private readonly rejectionLogBuckets = new Map<string, number>();
  private readonly actorFailureBudgets = new Map<string, { count: number; resetAtMs: number }>();
  private readonly hourlyAutoLogState = new Map<
    GatekeeperHall,
    { hourKey: string; count: number; summaryEmitted: boolean }
  >();
  private readonly positiveAuthCache = new Map<string, { key: VerifiedAccessKey; expiresAtMs: number }>();
  private activeScryptCount = 0;
  private readonly scryptWaiters: Array<() => void> = [];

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
    this.cacheKeySecret = crypto.randomBytes(32).toString("hex");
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
   * Automatically normalizes IPv4 to `/32` and IPv6 to `/64` before hashing.
   */
  public hashTransientActorWindow(rawIdentifier: string, now: Date = new Date()): {
    current: string;
    allInWindow: readonly string[];
  } {
    this.rotateEphemeralPepperIfNeeded(now.getTime());
    const normalized = normalizeClientOriginForRateLimit(rawIdentifier);
    const current = crypto
      .createHmac("sha256", this.ephemeralCurrentPepper)
      .update(`visitor:${normalized}`)
      .digest("hex");
    if (this.ephemeralPrevPepper) {
      const prev = crypto
        .createHmac("sha256", this.ephemeralPrevPepper)
        .update(`visitor:${normalized}`)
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
    if (typeof label !== "string" || !label.isWellFormed()) {
      throw new Error("Key label must be a well-formed string.");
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
    if (result.changes > 0) {
      for (const [cacheKey, entry] of this.positiveAuthCache.entries()) {
        if (entry.key.key_id === keyId) {
          this.positiveAuthCache.delete(cacheKey);
        }
      }
      return true;
    }
    return false;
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
      pruneExpiredBuckets(this.authFailureBuckets, nowMs);
      if (this.authFailureBuckets.size >= MAX_INMEMORY_BUCKETS) {
        const firstKey = this.authFailureBuckets.keys().next().value;
        if (firstKey !== undefined) this.authFailureBuckets.delete(firstKey);
      }
    }
    const existing = this.authFailureBuckets.get(bucketKey);
    if (!existing || nowMs >= existing.resetAtMs) {
      this.authFailureBuckets.set(bucketKey, { count: 1, resetAtMs: nowMs + 60_000 });
    } else {
      existing.count += 1;
    }
  }

  public checkOriginAuthThrottle(role: AccessKeyRole, rawOrigin: string, nowMs: number = Date.now()): boolean {
    const key = `origin-${role}:${normalizeClientOriginForRateLimit(rawOrigin)}`;
    const entry = this.originAuthFailureBuckets.get(key);
    if (!entry) return true;
    if (nowMs >= entry.resetAtMs) {
      this.originAuthFailureBuckets.delete(key);
      return true;
    }
    return entry.count < 20;
  }

  public recordOriginAuthFailure(role: AccessKeyRole, rawOrigin: string, nowMs: number = Date.now()): void {
    const key = `origin-${role}:${normalizeClientOriginForRateLimit(rawOrigin)}`;
    if (this.originAuthFailureBuckets.size >= MAX_INMEMORY_BUCKETS) {
      pruneExpiredBuckets(this.originAuthFailureBuckets, nowMs);
      if (this.originAuthFailureBuckets.size >= MAX_INMEMORY_BUCKETS) {
        const firstKey = this.originAuthFailureBuckets.keys().next().value;
        if (firstKey !== undefined) this.originAuthFailureBuckets.delete(firstKey);
      }
    }
    const existing = this.originAuthFailureBuckets.get(key);
    if (!existing || nowMs >= existing.resetAtMs) {
      this.originAuthFailureBuckets.set(key, { count: 1, resetAtMs: nowMs + 60_000 });
    } else {
      existing.count += 1;
    }
  }

  /**
   * Per-actor hourly failure budget for anonymous Outer Corridor submissions.
   * Prevents an IPv6 `/64` or single client from triggering unlimited validation errors.
   */
  public checkActorFailureBudget(
    actorHash: string,
    hall: GatekeeperHall,
    maxFailuresPerHour = 10,
    now: Date = new Date(),
  ): boolean {
    const key = `${hall}:${actorHash}`;
    const nowMs = now.getTime();
    const entry = this.actorFailureBudgets.get(key);
    if (!entry) return true;
    if (nowMs >= entry.resetAtMs) {
      this.actorFailureBudgets.delete(key);
      return true;
    }
    return entry.count < maxFailuresPerHour;
  }

  public recordActorFailure(actorHash: string, hall: GatekeeperHall, now: Date = new Date()): void {
    const key = `${hall}:${actorHash}`;
    const nowMs = now.getTime();
    if (this.actorFailureBudgets.size >= MAX_INMEMORY_BUCKETS) {
      pruneExpiredBuckets(this.actorFailureBudgets, nowMs);
      if (this.actorFailureBudgets.size >= MAX_INMEMORY_BUCKETS) {
        const firstKey = this.actorFailureBudgets.keys().next().value;
        if (firstKey !== undefined) this.actorFailureBudgets.delete(firstKey);
      }
    }
    const existing = this.actorFailureBudgets.get(key);
    if (!existing || nowMs >= existing.resetAtMs) {
      this.actorFailureBudgets.set(key, { count: 1, resetAtMs: nowMs + 3600_000 });
    } else {
      existing.count += 1;
    }
  }

  /**
   * Per-hall automatic Gatekeeper Log write gate combining per-actor cooldown
   * AND a per-hall hourly cap so anonymous Outer Corridor floods can never flood disk
   * or blind authenticated Inner Cave logs.
   */
  public consumeAutoGateLogSlot(
    hall: GatekeeperHall,
    actorHash: string,
    reasonCode: string,
    now: Date = new Date(),
  ): AutoGateLogDecision {
    const cooldownMs =
      reasonCode === "REJECTED_RATE_OR_DUPLICATE" ? 30 * 60_000 : 10 * 60_000;
    const key = `${hall}:${actorHash}:${reasonCode}`;
    const nowMs = now.getTime();
    const lastMs = this.rejectionLogBuckets.get(key);
    if (lastMs !== undefined && nowMs - lastMs < cooldownMs) {
      return "suppress";
    }
    if (this.rejectionLogBuckets.size >= MAX_INMEMORY_BUCKETS) {
      const firstKey = this.rejectionLogBuckets.keys().next().value;
      if (firstKey !== undefined) this.rejectionLogBuckets.delete(firstKey);
    }
    this.rejectionLogBuckets.set(key, nowMs);

    const hourKey = utcNowIso(now).slice(0, 13); // YYYY-MM-DDTHH
    const cap = hall === "outer_corridor" ? OUTER_CORRIDOR_HOURLY_AUTO_LOG_CAP : INNER_CAVE_HOURLY_AUTO_LOG_CAP;
    let state = this.hourlyAutoLogState.get(hall);
    if (!state || state.hourKey !== hourKey) {
      state = { hourKey, count: 0, summaryEmitted: false };
      this.hourlyAutoLogState.set(hall, state);
    }
    if (state.count < cap) {
      state.count += 1;
      return "log";
    }
    if (!state.summaryEmitted) {
      state.summaryEmitted = true;
      return "emit_summary";
    }
    return "suppress";
  }

  public shouldLogGatekeeperRejection(
    actorHash: string,
    reasonCode: string,
    now: Date = new Date(),
    hall: GatekeeperHall = "inner_cave",
  ): boolean {
    return this.consumeAutoGateLogSlot(hall, actorHash, reasonCode, now) === "log";
  }

  private async runWithScryptLimit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeScryptCount >= MAX_CONCURRENT_SCRYPT) {
      if (this.scryptWaiters.length >= MAX_SCRYPT_QUEUE) {
        throw new AuthOverloadError();
      }
      await new Promise<void>((resolve) => {
        this.scryptWaiters.push(resolve);
      });
    }
    this.activeScryptCount += 1;
    try {
      return await fn();
    } finally {
      this.activeScryptCount -= 1;
      const next = this.scryptWaiters.shift();
      if (next) next();
    }
  }

  private computePositiveCacheKey(expectedRole: AccessKeyRole, trimmedToken: string): string {
    return crypto
      .createHmac("sha256", this.cacheKeySecret)
      .update(`${expectedRole}:${trimmedToken}`)
      .digest("hex");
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

    const nowMs = Date.now();
    const cacheKey = this.computePositiveCacheKey(expectedRole, trimmed);
    const cached = this.positiveAuthCache.get(cacheKey);
    if (cached) {
      if (nowMs < cached.expiresAtMs) {
        return cached.key;
      }
      this.positiveAuthCache.delete(cacheKey);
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
        const ok = await this.runWithScryptLimit(() =>
          verifySecretScryptAsync(parsed.secret, row.salt_hex, row.hash_hex),
        );
        if (ok) {
          const verified: VerifiedAccessKey = {
            key_id: row.key_id,
            role: row.role,
            label: row.label,
            rate_window_hours: row.rate_window_hours,
            rate_max_submissions: row.rate_max_submissions,
          };
          this.storePositiveCache(cacheKey, verified, nowMs);
          return verified;
        }
        return null;
      }
      if (row) {
        return null;
      }
    }

    if (expectedRole === "steward" && this.envStewardHash && trimmed.length >= 16) {
      const ok = await this.runWithScryptLimit(() =>
        verifySecretScryptAsync(trimmed, this.envStewardHash!.saltHex, this.envStewardHash!.hashHex),
      );
      if (ok) {
        const verified: VerifiedAccessKey = {
          key_id: "env_steward",
          role: "steward",
          label: "env-configured steward",
          rate_window_hours: null,
          rate_max_submissions: null,
        };
        this.storePositiveCache(cacheKey, verified, nowMs);
        return verified;
      }
    }

    return null;
  }

  private storePositiveCache(cacheKey: string, key: VerifiedAccessKey, nowMs: number): void {
    if (this.positiveAuthCache.size >= MAX_POSITIVE_AUTH_CACHE) {
      for (const [k, v] of this.positiveAuthCache.entries()) {
        if (nowMs >= v.expiresAtMs) this.positiveAuthCache.delete(k);
      }
      if (this.positiveAuthCache.size >= MAX_POSITIVE_AUTH_CACHE) {
        const firstKey = this.positiveAuthCache.keys().next().value;
        if (firstKey !== undefined) this.positiveAuthCache.delete(firstKey);
      }
    }
    this.positiveAuthCache.set(cacheKey, {
      key,
      expiresAtMs: nowMs + POSITIVE_AUTH_CACHE_TTL_MS,
    });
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
