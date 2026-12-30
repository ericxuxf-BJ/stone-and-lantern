import crypto from "node:crypto";
import { SqliteDb } from "./sqlite-adapter.js";
import { utcDateStamp, utcNowIso } from "./hash-chain.js";
import type {
  CarvingDraft,
  GatekeeperHall,
  LanternDraft,
  StagingItem,
  StagingStatus,
} from "./types.js";

export interface EnqueueStagingInput {
  readonly hall: GatekeeperHall;
  readonly payloadSha256: string;
  readonly actorHash: string;
  readonly draft: CarvingDraft | LanternDraft;
  readonly inspectionText: string;
  readonly sanitizationNotes: readonly string[];
  readonly now?: Date;
}

interface StagingRow extends Record<string, unknown> {
  id: string;
  hall: GatekeeperHall;
  status: StagingStatus;
  submitted_at: string;
  payload_sha256: string;
  actor_hash: string;
  sanitized_json: string;
  inspection_text: string;
  sanitization_notes: string;
  reviewed_at: string | null;
  decision_reason: string | null;
  published_id: string | null;
}

function hydrateRow(row: StagingRow): StagingItem {
  return {
    id: row.id,
    hall: row.hall,
    status: row.status,
    submitted_at: row.submitted_at,
    payload_sha256: row.payload_sha256,
    actor_hash: row.actor_hash,
    draft: JSON.parse(row.sanitized_json) as CarvingDraft | LanternDraft,
    inspection_text: row.inspection_text,
    sanitization_notes: JSON.parse(row.sanitization_notes) as string[],
    reviewed_at: row.reviewed_at,
    decision_reason: row.decision_reason,
    published_id: row.published_id,
  };
}

/**
 * Mandatory Pre-Carving Staging Bench (`private-runtime/staging.sqlite3`).
 * No submission may ever publish to public-strata or private-corridor without passing here first.
 */
export class StagingStore {
  private readonly db: SqliteDb;

  constructor(dbPath: string) {
    this.db = new SqliteDb(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS staging_queue (
        id TEXT PRIMARY KEY,
        hall TEXT NOT NULL CHECK(hall IN ('inner_cave', 'outer_corridor')),
        status TEXT NOT NULL CHECK(status IN ('pending', 'approving', 'approved', 'rejected')),
        submitted_at TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        actor_hash TEXT NOT NULL,
        sanitized_json TEXT NOT NULL,
        inspection_text TEXT NOT NULL,
        sanitization_notes TEXT NOT NULL,
        reviewed_at TEXT,
        decision_reason TEXT,
        published_id TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_staging_status_time
        ON staging_queue (status, submitted_at ASC);
    `);
  }

  public enqueue(input: EnqueueStagingInput): StagingItem {
    const submittedAt = utcNowIso(input.now);
    const id = `stg_${utcDateStamp(submittedAt)}_${crypto.randomBytes(6).toString("hex")}`;
    const sanitizedJson = JSON.stringify(input.draft);
    const notesJson = JSON.stringify(input.sanitizationNotes);

    this.db.run(
      `INSERT INTO staging_queue (
        id, hall, status, submitted_at, payload_sha256, actor_hash,
        sanitized_json, inspection_text, sanitization_notes,
        reviewed_at, decision_reason, published_id
      ) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, NULL, NULL, NULL);`,
      id,
      input.hall,
      submittedAt,
      input.payloadSha256,
      input.actorHash,
      sanitizedJson,
      input.inspectionText,
      notesJson,
    );

    return {
      id,
      hall: input.hall,
      status: "pending",
      submitted_at: submittedAt,
      payload_sha256: input.payloadSha256,
      actor_hash: input.actorHash,
      draft: input.draft,
      inspection_text: input.inspectionText,
      sanitization_notes: [...input.sanitizationNotes],
      reviewed_at: null,
      decision_reason: null,
      published_id: null,
    };
  }

  public getById(id: string): StagingItem | null {
    const row = this.db.get<StagingRow>("SELECT * FROM staging_queue WHERE id = ?;", id);
    return row ? hydrateRow(row) : null;
  }

  public list(options: { status?: StagingStatus; hall?: GatekeeperHall; limit?: number; offset?: number } = {}): StagingItem[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    if (options.hall) {
      clauses.push("hall = ?");
      params.push(options.hall);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
    const offset = Math.max(0, options.offset ?? 0);
    params.push(limit, offset);

    const rows = this.db.all<StagingRow>(
      `SELECT * FROM staging_queue ${where} ORDER BY submitted_at ASC LIMIT ? OFFSET ?;`,
      ...params,
    );
    return rows.map(hydrateRow);
  }

  public countPending(hall?: GatekeeperHall): number {
    if (hall) {
      const row = this.db.get<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM staging_queue WHERE hall = ? AND status IN ('pending', 'approving');",
        hall,
      );
      return Number(row?.cnt ?? 0);
    }
    const row = this.db.get<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM staging_queue WHERE status IN ('pending', 'approving');",
    );
    return Number(row?.cnt ?? 0);
  }

  public listStuckApproving(): StagingItem[] {
    const rows = this.db.all<StagingRow>(
      "SELECT * FROM staging_queue WHERE status = 'approving' ORDER BY submitted_at ASC;",
    );
    return rows.map(hydrateRow);
  }

  /**
   * Scrubs sensitive draft plaintext from `staging.sqlite3` after a rare Charter
   * post-carving removal so accidental secrets do not linger in private backups.
   */
  public redactPublishedItem(publishedId: string): number {
    const res = this.db.run(
      `UPDATE staging_queue
       SET sanitized_json = '{"redacted":true}',
           inspection_text = '[redacted post-carving]',
           sanitization_notes = '[]'
       WHERE published_id = ?;`,
      publishedId,
    );
    return res.changes;
  }

  public claimForApproval(id: string): boolean {
    const res = this.db.run(
      `UPDATE staging_queue
       SET status = 'approving'
       WHERE id = ? AND status = 'pending';`,
      id,
    );
    return res.changes === 1;
  }

  public releaseApprovalClaim(id: string): boolean {
    const res = this.db.run(
      `UPDATE staging_queue
       SET status = 'pending'
       WHERE id = ? AND status = 'approving';`,
      id,
    );
    return res.changes === 1;
  }

  public deletePending(id: string): boolean {
    const res = this.db.run(
      `DELETE FROM staging_queue WHERE id = ? AND status = 'pending';`,
      id,
    );
    return res.changes === 1;
  }

  public markApproved(id: string, publishedId: string, now: Date = new Date()): boolean {
    const res = this.db.run(
      `UPDATE staging_queue
       SET status = 'approved', reviewed_at = ?, published_id = ?, decision_reason = 'APPROVED'
       WHERE id = ? AND status IN ('pending', 'approving');`,
      utcNowIso(now),
      publishedId,
      id,
    );
    return res.changes === 1;
  }

  public markRejected(id: string, reasonCode: string, now: Date = new Date()): boolean {
    const res = this.db.run(
      `UPDATE staging_queue
       SET status = 'rejected', reviewed_at = ?, decision_reason = ?
       WHERE id = ? AND status = 'pending';`,
      utcNowIso(now),
      reasonCode,
      id,
    );
    return res.changes === 1;
  }

  public close(): void {
    this.db.close();
  }
}
