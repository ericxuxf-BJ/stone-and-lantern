import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export interface RunResult {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

export interface SqliteConnectionOptions {
  readonly readonly?: boolean;
  readonly walMode?: boolean;
}

function normalizeRow<T extends Record<string, unknown>>(row: unknown): T {
  if (row === null || row === undefined || typeof row !== "object") {
    return row as T;
  }
  return { ...(row as Record<string, unknown>) } as T;
}

/**
 * Thin isolation layer over Node 22 native `node:sqlite` (`DatabaseSync`).
 * Keeps SQLite access zero-native-compile, WAL-enabled, and easily swappable.
 */
export class SqliteDb {
  private readonly db: DatabaseSync;
  private closed = false;
  private txDepth = 0;

  public readonly filePath: string;

  constructor(filePath: string, options: SqliteConnectionOptions = {}) {
    this.filePath = filePath;
    const isMemory = filePath === ":memory:";

    if (!isMemory && !options.readonly) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }

    this.db = new DatabaseSync(filePath, {
      readOnly: options.readonly ?? false,
    });

    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");

    if (!isMemory && !options.readonly && (options.walMode ?? true)) {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
    }
  }

  public exec(sql: string): void {
    this.ensureOpen();
    this.db.exec(sql);
  }

  public run(sql: string, ...params: SQLInputValue[]): RunResult {
    this.ensureOpen();
    const stmt = this.db.prepare(sql);
    const result = stmt.run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }

  public get<T extends Record<string, unknown>>(
    sql: string,
    ...params: SQLInputValue[]
  ): T | undefined {
    this.ensureOpen();
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...params);
    if (row === undefined) {
      return undefined;
    }
    return normalizeRow<T>(row);
  }

  public all<T extends Record<string, unknown>>(
    sql: string,
    ...params: SQLInputValue[]
  ): T[] {
    this.ensureOpen();
    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...params);
    return rows.map((row) => normalizeRow<T>(row));
  }

  public transaction<T>(fn: () => T): T {
    this.ensureOpen();
    if (this.txDepth === 0) {
      this.db.exec("BEGIN IMMEDIATE;");
      this.txDepth = 1;
      try {
        const result = fn();
        this.db.exec("COMMIT;");
        return result;
      } catch (err) {
        try {
          this.db.exec("ROLLBACK;");
        } catch {
          // Ignore rollback failure when transaction is already aborted.
        }
        throw err;
      } finally {
        this.txDepth = 0;
      }
    }

    const spName = `sp_${this.txDepth}`;
    this.txDepth += 1;
    this.db.exec(`SAVEPOINT ${spName};`);
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${spName};`);
      return result;
    } catch (err) {
      try {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${spName};`);
        this.db.exec(`RELEASE SAVEPOINT ${spName};`);
      } catch {
        // Ignore savepoint rollback failure.
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  public close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new Error(`SQLite database already closed: ${this.filePath}`);
    }
  }
}
