import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { AppError, ValidationError } from '@bibdrop/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SCHEMA_PATH = path.resolve(__dirname, '../../../db/schema.sql');
export const EXPECTED_SCHEMA_VERSION = '1';

export interface DatabasePragmaStatus {
  journalMode: string;
  synchronous: number;
  busyTimeout: number;
  foreignKeys: number;
  tempStore: number;
}

export interface DatabaseHandle {
  readonly db: Database.Database;
  readonly dbPath: string;
  readonly schemaVersion: string;
  close(): void;
  transactionImmediate<T>(fn: () => T): T;
  getPragmas(): DatabasePragmaStatus;
}

function readSimplePragma(db: Database.Database, name: string): unknown {
  return db.pragma(name, { simple: true });
}

/**
 * Opens a SQLite database with BibDrop's mandatory durability/concurrency PRAGMAs
 * and executes `db/schema.sql` idempotently.
 */
export function openDatabase(
  dbPath: string,
  schemaPath: string = DEFAULT_SCHEMA_PATH,
): DatabaseHandle {
  if (typeof dbPath !== 'string' || dbPath.trim().length === 0) {
    throw new ValidationError('dbPath must be a non-empty string');
  }
  const trimmedPath = dbPath.trim();
  const isMemory = trimmedPath === ':memory:';
  const resolvedDbPath = isMemory ? ':memory:' : path.resolve(trimmedPath);

  if (!isMemory) {
    mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
  }

  const resolvedSchemaPath = path.resolve(schemaPath);
  if (!existsSync(resolvedSchemaPath)) {
    throw new AppError(`SQLite schema file not found: ${resolvedSchemaPath}`, 'SCHEMA_NOT_FOUND', 500);
  }

  const schemaSql = readFileSync(resolvedSchemaPath, 'utf8').replace(/^\uFEFF/, '');
  const db = new Database(resolvedDbPath);

  try {
    // Apply required PRAGMAs on every open (outside any transaction).
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');
    db.pragma('temp_store = MEMORY');

    db.exec(schemaSql);

    const versionRow = db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('schema_version') as { value: string } | undefined;

    if (versionRow === undefined || versionRow.value !== EXPECTED_SCHEMA_VERSION) {
      throw new AppError(
        `Unexpected database schema_version: expected ${EXPECTED_SCHEMA_VERSION}, got ${String(versionRow?.value)}`,
        'SCHEMA_VERSION_MISMATCH',
        500,
      );
    }

    const schemaVersion = versionRow.value;

    return {
      db,
      dbPath: resolvedDbPath,
      schemaVersion,
      close(): void {
        if (db.open) {
          db.close();
        }
      },
      transactionImmediate<T>(fn: () => T): T {
        const runner = db.transaction(fn);
        return db.inTransaction ? runner() : runner.immediate();
      },
      getPragmas(): DatabasePragmaStatus {
        return {
          journalMode: String(readSimplePragma(db, 'journal_mode')).toLowerCase(),
          synchronous: Number(readSimplePragma(db, 'synchronous')),
          busyTimeout: Number(readSimplePragma(db, 'busy_timeout')),
          foreignKeys: Number(readSimplePragma(db, 'foreign_keys')),
          tempStore: Number(readSimplePragma(db, 'temp_store')),
        };
      },
    };
  } catch (err) {
    if (db.open) {
      db.close();
    }
    throw err;
  }
}
