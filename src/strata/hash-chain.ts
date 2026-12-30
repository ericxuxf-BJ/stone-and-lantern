import crypto from "node:crypto";
import {
  isTombstoneRecord,
  type CarvingManifestRecord,
  type CarvingRecord,
  type CarvingTombstoneRecord,
} from "./types.js";

export const GENESIS_PREV_HASH = "0".repeat(64);
const HEX64_LOWER_REGEX = /^[a-f0-9]{64}$/;
const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export const TOMBSTONE_ALLOWED_KEYS = new Set<string>([
  "schema",
  "id",
  "epoch",
  "carved_at",
  "medium",
  "payload_file",
  "prev_record_sha256",
  "record_sha256",
  "redacted",
]);

/**
 * Deterministic canonical JSON serialization per SCHEMA.md Section 2.3 (RFC 8785 / ECMA-262):
 * - Lexicographically sorted object keys at every nesting level (UTF-16 code unit order)
 * - Compact separators ("," and ":") with zero extraneous whitespace
 * - UTF-8 encoding preserved directly (no ASCII-only \uXXXX escaping for non-control chars)
 * - Rejects non-finite numbers and ill-formed UTF-16 lone surrogates in both keys and values
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    if (!value.isWellFormed()) {
      throw new Error("Cannot canonically serialize ill-formed UTF-16 lone surrogate string.");
    }
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot canonically serialize non-finite number: ${value}`);
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const key of keys) {
      if (!key.isWellFormed()) {
        throw new Error("Cannot canonically serialize ill-formed UTF-16 object key.");
      }
      const val = record[key];
      if (val === undefined) {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${canonicalJsonStringify(val)}`);
    }
    return `{${entries.join(",")}}`;
  }
  throw new Error(`Unsupported value type in canonical JSON: ${typeof value}`);
}

export function sha256Hex(input: string | Uint8Array): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export type CarvingRecordWithoutHash = Omit<CarvingRecord, "record_sha256">;

export function computeRecordSha256(recordWithoutHash: CarvingRecordWithoutHash): string {
  const canonical = canonicalJsonStringify(recordWithoutHash);
  return sha256Hex(Buffer.from(canonical, "utf8"));
}

export function buildTombstoneEnvelope(record: CarvingManifestRecord): CarvingTombstoneRecord {
  return {
    schema: "cave.carving.v1",
    id: record.id,
    epoch: record.epoch,
    carved_at: record.carved_at,
    medium: record.medium,
    payload_file: record.payload_file,
    prev_record_sha256: record.prev_record_sha256,
    record_sha256: record.record_sha256,
    redacted: true,
  };
}

export interface IntegrityCheckResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export function verifyCarvingRecordIntegrity(
  record: CarvingManifestRecord,
  payloadBytes: Uint8Array | null,
  expectedPrevHash: string,
  expectRedacted = false,
): IntegrityCheckResult {
  const errors: string[] = [];

  if (record.prev_record_sha256 !== expectedPrevHash) {
    errors.push(
      `prev_record_sha256 mismatch for ${record.id}: expected ${expectedPrevHash}, got ${record.prev_record_sha256}`,
    );
  }

  if (expectRedacted) {
    if (!isTombstoneRecord(record)) {
      errors.push(
        `Redacted carving ${record.id} is missing SCHEMA 1.1.0 redacted:true tombstone envelope`,
      );
    } else {
      const keys = Object.keys(record);
      for (const k of keys) {
        if (!TOMBSTONE_ALLOWED_KEYS.has(k)) {
          errors.push(`Disallowed residual key "${k}" in redacted tombstone for ${record.id}`);
        }
      }
      if (keys.length !== TOMBSTONE_ALLOWED_KEYS.size) {
        errors.push(`Incomplete tombstone envelope keys for ${record.id}`);
      }
      if (!HEX64_LOWER_REGEX.test(record.record_sha256)) {
        errors.push(`Invalid tombstone record_sha256 format for ${record.id}`);
      }
      if (!ISO_UTC_REGEX.test(record.carved_at)) {
        errors.push(`Invalid tombstone carved_at format for ${record.id}`);
      }
    }
    if (payloadBytes !== null) {
      errors.push(`Redacted carving ${record.id} still has raw payload bytes`);
    }
    return { ok: errors.length === 0, errors };
  }

  if ("redacted" in record) {
    errors.push(
      `Active carving ${record.id} carries unexpected "redacted" field without Gatekeeper Log tombstone`,
    );
    return { ok: false, errors };
  }

  const active = record as CarvingRecord;
  const { record_sha256: recordedHash, ...withoutHash } = active;
  const computedRecordHash = computeRecordSha256(withoutHash);
  if (recordedHash !== computedRecordHash) {
    errors.push(
      `record_sha256 mismatch for ${active.id}: expected ${computedRecordHash}, got ${recordedHash}`,
    );
  }

  if (payloadBytes === null) {
    errors.push(`Missing payload file for active carving ${active.id}`);
  } else {
    if (payloadBytes.byteLength !== active.payload_bytes) {
      errors.push(
        `payload_bytes mismatch for ${active.id}: expected ${active.payload_bytes}, got ${payloadBytes.byteLength}`,
      );
    }
    const computedPayloadHash = sha256Hex(payloadBytes);
    if (computedPayloadHash !== active.payload_sha256) {
      errors.push(
        `payload_sha256 mismatch for ${active.id}: expected ${active.payload_sha256}, got ${computedPayloadHash}`,
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

export function utcNowIso(now: Date = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function utcYearMonth(isoUtc: string): string {
  return isoUtc.slice(0, 7);
}

export function utcDateStamp(isoUtc: string): string {
  return isoUtc.slice(0, 10).replace(/-/g, "");
}
