import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const POS_SQLITE_SCHEMA_VERSION = 1;

const MIGRATION_SQL = `
  CREATE TABLE app_metadata (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    application_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    state_revision INTEGER NOT NULL DEFAULT 0 CHECK (state_revision >= 0),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE pos_state (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    payload_version INTEGER NOT NULL,
    payload_json TEXT,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE operational_outbox (
    outbox_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0)
  ) STRICT;

  CREATE INDEX operational_outbox_pending_idx
    ON operational_outbox (created_at, outbox_id)
    WHERE delivered_at IS NULL;
`;

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function isWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

/**
 * Refuses the production data directory, the configured live data directory,
 * legacy JSON database filenames, symlinked directories and existing files.
 * The destination parent must already exist; this function never creates it.
 */
export function assertSafeFreshSqliteDestination(destinationPath: string): string {
  if (typeof destinationPath !== 'string' || !destinationPath.trim() || !path.isAbsolute(destinationPath)) {
    throw new TypeError('A non-empty absolute SQLite destination path is required.');
  }

  const resolved = path.resolve(destinationPath);
  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
    throw new Error('SQLite destination directory must already exist.');
  }

  const realParent = fs.realpathSync(parent);
  const canonicalPath = path.join(realParent, path.basename(resolved));
  const productionDataDir = path.resolve(process.cwd(), '.data');
  const configuredDataDir = process.env.AKT_MM_POS_DATA_DIR?.trim()
    ? path.resolve(process.env.AKT_MM_POS_DATA_DIR.trim())
    : null;

  if (isWithin(productionDataDir, canonicalPath)
    || (configuredDataDir && isWithin(configuredDataDir, canonicalPath))) {
    throw new Error('Refusing to create a SQLite database inside a configured application data directory.');
  }
  if (path.basename(canonicalPath).toLowerCase() === 'kala-pos-db.json') {
    throw new Error('Refusing a legacy JSON database filename.');
  }
  if (!/\.(sqlite|sqlite3|db)$/iu.test(canonicalPath)) {
    throw new Error('SQLite destination must use a .sqlite, .sqlite3, or .db extension.');
  }
  if (fs.existsSync(canonicalPath)) {
    throw new Error('SQLite destination already exists; refusing to overwrite it.');
  }
  return canonicalPath;
}

/**
 * Creates a brand-new, empty POS SQLite foundation. This is intentionally
 * unconnected to server.ts and never imports legacy JSON or cloud snapshots.
 * The caller owns the returned DatabaseSync connection and must close it.
 */
export function createFreshPosSqliteDatabase(destinationPath: string): DatabaseSync {
  const safePath = assertSafeFreshSqliteDestination(destinationPath);
  let fileDescriptor: number | undefined;
  let db: DatabaseSync | undefined;
  let ownsDestinationFile = false;

  try {
    // Exclusive file creation prevents accidental overwrite and narrows races.
    // Cleanup is permitted only after this process successfully creates the file.
    fileDescriptor = fs.openSync(safePath, 'wx', 0o600);
    ownsDestinationFile = true;
    fs.closeSync(fileDescriptor);
    fileDescriptor = undefined;

    db = new DatabaseSync(safePath, { enableForeignKeyConstraints: true });
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA busy_timeout = 5000;');

    const foreignKeys = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    const journalMode = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    const synchronous = db.prepare('PRAGMA synchronous').get() as { synchronous: number };
    const busyTimeout = db.prepare('PRAGMA busy_timeout').get() as { timeout: number };

    if (foreignKeys.foreign_keys !== 1 || journalMode.journal_mode.toLowerCase() !== 'wal'
      || synchronous.synchronous !== 2 || busyTimeout.timeout !== 5000) {
      throw new Error('SQLite durability or connection safety settings could not be verified.');
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          migration_name TEXT NOT NULL,
          checksum_sha256 TEXT NOT NULL,
          applied_at TEXT NOT NULL
        ) STRICT;
      `);
      db.exec(MIGRATION_SQL);
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO schema_migrations (version, migration_name, checksum_sha256, applied_at)
        VALUES (?, ?, ?, ?)
      `).run(POS_SQLITE_SCHEMA_VERSION, 'fresh-pos-foundation-v1', sha256(MIGRATION_SQL), now);
      db.prepare(`
        INSERT INTO app_metadata (singleton_id, application_id, schema_version, state_revision, created_at)
        VALUES (1, 'akt-mm-pos', ?, 0, ?)
      `).run(POS_SQLITE_SCHEMA_VERSION, now);
      db.prepare(`
        INSERT INTO pos_state (singleton_id, payload_version, payload_json, updated_at)
        VALUES (1, 1, NULL, ?)
      `).run(now);
      db.exec('COMMIT;');
    } catch (error) {
      try { db.exec('ROLLBACK;'); } catch { /* retain original error */ }
      throw error;
    }

    return db;
  } catch (error) {
    try { db?.close(); } catch { /* best-effort cleanup */ }
    if (fileDescriptor !== undefined) {
      try { fs.closeSync(fileDescriptor); } catch { /* best-effort cleanup */ }
    }
    if (ownsDestinationFile) {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.rmSync(safePath + suffix, { force: true }); } catch { /* best-effort cleanup */ }
      }
    }
    throw error;
  }
}

export interface PosSqliteHealth {
  applicationId: string;
  schemaVersion: number;
  stateRevision: number;
  journalMode: string;
  foreignKeysEnabled: boolean;
  pendingOutboxCount: number;
}

/** Performs read-only checks against an already-open POS SQLite connection. */
export function inspectPosSqliteDatabase(db: DatabaseSync): PosSqliteHealth {
  const metadata = db.prepare(`
    SELECT application_id, schema_version, state_revision
    FROM app_metadata WHERE singleton_id = 1
  `).get() as { application_id: string; schema_version: number; state_revision: number } | undefined;
  if (!metadata) throw new Error('POS SQLite metadata row is missing.');

  if (metadata.application_id !== 'akt-mm-pos' || metadata.schema_version !== POS_SQLITE_SCHEMA_VERSION) {
    throw new Error('POS SQLite application identity or schema version mismatch.');
  }

  const migration = db.prepare(`
    SELECT migration_name, checksum_sha256 FROM schema_migrations WHERE version = ?
  `).get(POS_SQLITE_SCHEMA_VERSION) as { migration_name: string; checksum_sha256: string } | undefined;
  if (!migration || migration.migration_name !== 'fresh-pos-foundation-v1'
    || migration.checksum_sha256 !== sha256(MIGRATION_SQL)) {
    throw new Error('POS SQLite schema migration checksum mismatch.');
  }

  const journal = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
  const foreignKeys = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
  if (foreignKeys.foreign_keys !== 1) {
    throw new Error('POS SQLite foreign key enforcement is disabled.');
  }

  const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string } | undefined;
  if (!integrity || integrity.integrity_check !== 'ok') {
    throw new Error('POS SQLite integrity check failed.');
  }
  const foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all();
  if (foreignKeyViolations.length > 0) {
    throw new Error('POS SQLite foreign key check failed.');
  }

  const outbox = db.prepare(`
    SELECT COUNT(*) AS count FROM operational_outbox WHERE delivered_at IS NULL
  `).get() as { count: number };

  return {
    applicationId: metadata.application_id,
    schemaVersion: metadata.schema_version,
    stateRevision: metadata.state_revision,
    journalMode: journal.journal_mode,
    foreignKeysEnabled: true,
    pendingOutboxCount: outbox.count,
  };
}
