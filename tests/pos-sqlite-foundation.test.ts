import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  assertSafeFreshSqliteDestination,
  createFreshPosSqliteDatabase,
  inspectPosSqliteDatabase,
} from '../server/pos-sqlite-foundation.ts';

function temporaryDirectory(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'akt-mm-pos-sqlite-'));
}

test('creates a fresh empty SQLite foundation with verified durability settings', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'fresh-pos.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  try {
    const health = inspectPosSqliteDatabase(db);
    assert.equal(health.applicationId, 'akt-mm-pos');
    assert.equal(health.schemaVersion, 1);
    assert.equal(health.stateRevision, 0);
    assert.equal(health.journalMode.toLowerCase(), 'wal');
    assert.equal(health.foreignKeysEnabled, true);
    assert.equal(health.pendingOutboxCount, 0);
    assert.equal(db.prepare('SELECT payload_json FROM pos_state WHERE singleton_id = 1').get()?.payload_json, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operational_outbox').get()?.count, 0);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses to overwrite an existing SQLite file', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'existing.sqlite');
  fs.writeFileSync(file, 'keep-this-file');
  try {
    assert.throws(() => createFreshPosSqliteDatabase(file), /already exists/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'keep-this-file');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('does not remove a destination file created by another process during the exclusive-create race', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'raced.sqlite');
  const externalContent = 'created-by-another-process';
  const originalOpenSync = fs.openSync;

  try {
    fs.openSync = ((filePath: fs.PathLike, flags: string | number, mode?: fs.Mode) => {
      if (filePath === file && flags === 'wx') {
        fs.writeFileSync(file, externalContent);
      }
      return originalOpenSync(filePath, flags, mode);
    }) as typeof fs.openSync;

    assert.throws(() => createFreshPosSqliteDatabase(file), /EEXIST/);
    assert.equal(fs.readFileSync(file, 'utf8'), externalContent);
  } finally {
    fs.openSync = originalOpenSync;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('requires an absolute path and an existing parent directory', () => {
  assert.throws(() => assertSafeFreshSqliteDestination('relative.sqlite'), /absolute/);
  const directory = temporaryDirectory();
  try {
    assert.throws(
      () => assertSafeFreshSqliteDestination(path.join(directory, 'missing', 'fresh.sqlite')),
      /must already exist/,
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses the configured application data directory', () => {
  const directory = temporaryDirectory();
  const previous = process.env.AKT_MM_POS_DATA_DIR;
  process.env.AKT_MM_POS_DATA_DIR = directory;
  try {
    assert.throws(
      () => assertSafeFreshSqliteDestination(path.join(directory, 'fresh.sqlite')),
      /configured application data directory/,
    );
  } finally {
    if (previous === undefined) delete process.env.AKT_MM_POS_DATA_DIR;
    else process.env.AKT_MM_POS_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses legacy JSON filenames and non-SQLite extensions', () => {
  const directory = temporaryDirectory();
  try {
    assert.throws(
      () => assertSafeFreshSqliteDestination(path.join(directory, 'kala-pos-db.json')),
      /legacy JSON/,
    );
    assert.throws(
      () => assertSafeFreshSqliteDestination(path.join(directory, 'fresh.json')),
      /extension/,
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects schema metadata tampering during health inspection', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'tamper.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  try {
    db.prepare('UPDATE schema_migrations SET checksum_sha256 = ? WHERE version = 1').run('0'.repeat(64));
    assert.throws(() => inspectPosSqliteDatabase(db), /checksum mismatch/);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('committed outbox data survives reopen, rolled-back data does not, and integrity check passes', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'transaction-durability.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  const insert = db.prepare(`
    INSERT INTO operational_outbox (
      outbox_id, event_type, aggregate_type, aggregate_id,
      request_id, payload_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const now = new Date().toISOString();

  try {
    db.exec('BEGIN IMMEDIATE;');
    insert.run('outbox-committed', 'sale.created', 'sale', 'sale-001',
      'request-committed', JSON.stringify({ saleId: 'sale-001' }), now);
    db.exec('COMMIT;');

    db.exec('BEGIN IMMEDIATE;');
    insert.run('outbox-rolled-back', 'sale.created', 'sale', 'sale-002',
      'request-rolled-back', JSON.stringify({ saleId: 'sale-002' }), now);
    db.exec('ROLLBACK;');
  } finally {
    db.close();
  }

  const reopened = new DatabaseSync(file, { enableForeignKeyConstraints: true });
  try {
    const rows = reopened.prepare(
      'SELECT outbox_id FROM operational_outbox ORDER BY outbox_id'
    ).all() as Array<{ outbox_id: string }>;
    assert.deepEqual(rows.map((row) => row.outbox_id), ['outbox-committed']);

    const integrity = reopened.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    assert.equal(integrity.integrity_check, 'ok');
  } finally {
    reopened.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('fresh database can be closed and reopened without losing schema or metadata', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'restart.sqlite');
  const first = createFreshPosSqliteDatabase(file);
  first.close();
  const reopened = new DatabaseSync(file, { enableForeignKeyConstraints: true });
  try {
    reopened.exec('PRAGMA foreign_keys = ON;');
    assert.equal(inspectPosSqliteDatabase(reopened).schemaVersion, 1);
  } finally {
    reopened.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
