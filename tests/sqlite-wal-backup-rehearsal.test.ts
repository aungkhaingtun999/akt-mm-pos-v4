import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

function withDirectory(run: (directory: string) => void): void {
  const directory = mkdtempSync(path.join(tmpdir(), 'akt-mm-wal-backup-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

function openSource(databasePath: string): DatabaseSync {
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS business_rows (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      value TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS outbox_operations (
      operation_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      device_id TEXT NOT NULL,
      local_sequence INTEGER NOT NULL CHECK (local_sequence >= 1),
      status TEXT NOT NULL CHECK (status IN ('pending', 'in_flight', 'acknowledged', 'conflict')),
      payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
      UNIQUE (tenant_id, device_id, local_sequence)
    ) STRICT;
  `);
  return db;
}

function createSnapshot(sourcePath: string, destinationPath: string): void {
  const reader = new DatabaseSync(sourcePath, { readOnly: true, timeout: 5000 });
  try {
    const escaped = destinationPath.replace(/'/gu, "''");
    reader.exec(`VACUUM INTO '${escaped}'`);
  } finally { reader.close(); }
}

function assertDatabaseHealthy(databasePath: string): void {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    assert.equal(integrity.integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally { db.close(); }
}

test('WAL snapshot includes committed rows and excludes an active uncommitted transaction', () => {
  withDirectory((directory) => {
    const sourcePath = path.join(directory, 'source.sqlite');
    const backupPath = path.join(directory, 'snapshot.sqlite');
    const source = openSource(sourcePath);
    let writer: DatabaseSync | undefined;
    try {
      source.prepare('INSERT INTO tenants (id) VALUES (?)').run('tenant-A');
      source.prepare('INSERT INTO business_rows (id, tenant_id, value) VALUES (?, ?, ?)')
        .run('committed-row', 'tenant-A', 'committed');
      const insertOutbox = source.prepare("INSERT INTO outbox_operations (operation_id, tenant_id, device_id, local_sequence, status, payload_sha256) VALUES (?, ?, ?, ?, ?, ?)");
      insertOutbox.run('op-pending', 'tenant-A', 'device-A', 1, 'pending', 'a'.repeat(64));
      insertOutbox.run('op-flight', 'tenant-A', 'device-A', 2, 'in_flight', 'b'.repeat(64));
      insertOutbox.run('op-acked', 'tenant-A', 'device-A', 3, 'acknowledged', 'c'.repeat(64));
      insertOutbox.run('op-conflict', 'tenant-A', 'device-A', 4, 'conflict', 'd'.repeat(64));

      writer = new DatabaseSync(sourcePath);
      writer.exec('PRAGMA journal_mode = WAL; BEGIN IMMEDIATE;');
      writer.prepare('INSERT INTO business_rows (id, tenant_id, value) VALUES (?, ?, ?)')
        .run('uncommitted-row', 'tenant-A', 'must-not-appear');

      createSnapshot(sourcePath, backupPath);
      assertDatabaseHealthy(backupPath);
      const snapshot = new DatabaseSync(backupPath, { readOnly: true });
      try {
        const rows = snapshot.prepare('SELECT id, value FROM business_rows ORDER BY id').all()
          .map((row) => ({ ...(row as Record<string, unknown>) }));
        assert.deepEqual(rows, [{ id: 'committed-row', value: 'committed' }]);
        const statuses = snapshot.prepare('SELECT status, local_sequence FROM outbox_operations ORDER BY local_sequence').all()
          .map((row) => ({ ...(row as Record<string, unknown>) }));
        assert.deepEqual(statuses, [
          { status: 'pending', local_sequence: 1 },
          { status: 'in_flight', local_sequence: 2 },
          { status: 'acknowledged', local_sequence: 3 },
          { status: 'conflict', local_sequence: 4 },
        ]);
      } finally { snapshot.close(); }
    } finally {
      try { writer?.exec('ROLLBACK'); } catch { /* transaction may already be closed */ }
      writer?.close();
      source.close();
    }

    assertDatabaseHealthy(sourcePath);
    assertDatabaseHealthy(backupPath);
    const backupBytes = readFileSync(backupPath);
    assert.ok(backupBytes.length > 0);
    assert.equal(createHash('sha256').update(backupBytes).digest('hex').length, 64);
  });
});

test('truncated WAL snapshot is rejected by integrity verification without touching source', () => {
  withDirectory((directory) => {
    const sourcePath = path.join(directory, 'source.sqlite');
    const backupPath = path.join(directory, 'snapshot.sqlite');
    const corruptPath = path.join(directory, 'truncated.sqlite');
    const source = openSource(sourcePath);
    try {
      source.prepare('INSERT INTO tenants (id) VALUES (?)').run('tenant-A');
      source.prepare('INSERT INTO business_rows (id, tenant_id, value) VALUES (?, ?, ?)')
        .run('row-A', 'tenant-A', 'preserve');
      createSnapshot(sourcePath, backupPath);
      const sourceCount = (source.prepare('SELECT count(*) AS n FROM business_rows').get() as { n: number }).n;
      const bytes = readFileSync(backupPath);
      writeFileSync(corruptPath, bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2))));
      let rejected = false;
      try { assertDatabaseHealthy(corruptPath); } catch { rejected = true; }
      assert.equal(rejected, true, 'truncated backup must fail integrity verification');
      assert.equal((source.prepare('SELECT count(*) AS n FROM business_rows').get() as { n: number }).n, sourceCount);
    } finally { source.close(); }
    assertDatabaseHealthy(sourcePath);
  });
});

test('WAL backup is a standalone database and can be copied to a restore target', () => {
  withDirectory((directory) => {
    const sourcePath = path.join(directory, 'source.sqlite');
    const backupPath = path.join(directory, 'snapshot.sqlite');
    const restoredPath = path.join(directory, 'restored.sqlite');
    const source = openSource(sourcePath);
    try {
      source.prepare('INSERT INTO tenants (id) VALUES (?)').run('tenant-A');
      source.prepare('INSERT INTO business_rows (id, tenant_id, value) VALUES (?, ?, ?)')
        .run('row-A', 'tenant-A', 'restorable');
      createSnapshot(sourcePath, backupPath);
    } finally { source.close(); }

    copyFileSync(backupPath, restoredPath);
    assertDatabaseHealthy(restoredPath);
    const restored = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      assert.equal(
        (restored.prepare('SELECT value FROM business_rows WHERE id = ?').get('row-A') as { value: string }).value,
        'restorable',
      );
    } finally { restored.close(); }
  });
});
