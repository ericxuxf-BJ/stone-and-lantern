import crypto from "node:crypto";
import type { CarvingRecord } from "./types.js";

export const GENESIS_PREV_HASH = "0".repeat(64);

/**
 * Deterministic canonical JSON serialization per SCHEMA.md Section 2.3:
 * - Lexicographically sorted object keys at every nesting level
 * - Compact separators ("," and ":") with zero extraneous whitespace
 * - UTF-8 encoding preserved directly
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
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

export interface IntegrityCheckResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export function verifyCarvingRecordIntegrity(
  record: CarvingRecord,
  payloadBytes: Uint8Array | null,
  expectedPrevHash: string,
  allowRedactedPayload = false,
): IntegrityCheckResult {
  const errors: string[] = [];

  if (record.prev_record_sha256 !== expectedPrevHash) {
    errors.push(
      `prev_record_sha256 mismatch for ${record.id}: expected ${expectedPrevHash}, got ${record.prev_record_sha256}`,
    );
  }

  const { record_sha256: recordedHash, ...withoutHash } = record;
  const computedRecordHash = computeRecordSha256(withoutHash);
  if (recordedHash !== computedRecordHash) {
    errors.push(
      `record_sha256 mismatch for ${record.id}: expected ${computedRecordHash}, got ${recordedHash}`,
    );
  }

  if (payloadBytes === null) {
    if (!allowRedactedPayload) {
      errors.push(`Missing payload file for active carving ${record.id}`);
    }
  } else {
    if (payloadBytes.byteLength !== record.payload_bytes) {
      errors.push(
        `payload_bytes mismatch for ${record.id}: expected ${record.payload_bytes}, got ${payloadBytes.byteLength}`,
      );
    }
    const computedPayloadHash = sha256Hex(payloadBytes);
    if (computedPayloadHash !== record.payload_sha256) {
      errors.push(
        `payload_sha256 mismatch for ${record.id}: expected ${record.payload_sha256}, got ${computedPayloadHash}`,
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
