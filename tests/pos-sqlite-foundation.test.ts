import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  PosSqliteRevisionConflictError,
  PosSqliteStateStore,
} from '../server/pos-sqlite-state-store.ts';
import type { PosDatabase } from '../src/types/pos.ts';
import {
  POS_SQLITE_SCHEMA_VERSION,
  assertSafeFreshSqliteDestination,
  createFreshPosSqliteDatabase,
  inspectPosSqliteDatabase,
} from '../server/pos-sqlite-foundation.ts';

function temporaryDirectory(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'akt-mm-pos-sqlite-'));
}

test('does not delete a competing file created between safety check and exclusive open', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'raced-destination.sqlite');
  const originalOpenSync = fs.openSync;
  let competingProcessCreatedFile = false;
  const patchedFs = fs as unknown as {
    openSync: (target: string, flags: string, mode?: number) => number;
  };
  try {
    patchedFs.openSync = (target, flags, mode) => {
      if (!competingProcessCreatedFile && target === file && flags === 'wx') {
        competingProcessCreatedFile = true;
        fs.writeFileSync(file, 'owned-by-competing-process', { encoding: 'utf8', flag: 'wx' });
      }
      return originalOpenSync(target, flags, mode);
    };

    assert.throws(() => createFreshPosSqliteDatabase(file), /EEXIST|already exists/i);
    assert.equal(competingProcessCreatedFile, true);
    assert.equal(fs.readFileSync(file, 'utf8'), 'owned-by-competing-process');
  } finally {
    patchedFs.openSync = originalOpenSync;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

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

test('rejects application identity and schema version drift during health inspection', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'metadata-drift.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  try {
    db.prepare("UPDATE app_metadata SET application_id = 'other-app' WHERE singleton_id = 1").run();
    assert.throws(() => inspectPosSqliteDatabase(db), /application identity or schema version mismatch/);
    db.prepare("UPDATE app_metadata SET application_id = 'akt-mm-pos', schema_version = 99 WHERE singleton_id = 1").run();
    assert.throws(() => inspectPosSqliteDatabase(db), /application identity or schema version mismatch/);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('health inspection fails closed when foreign key enforcement is disabled', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'foreign-keys-disabled.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  try {
    db.exec('PRAGMA foreign_keys = OFF;');
    assert.equal((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 0);
    assert.throws(() => inspectPosSqliteDatabase(db), /foreign key enforcement is disabled/);
  } finally {
    db.close();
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

test('SQLite VACUUM backup can be restored with data, migration checksum and integrity intact', () => {
  const directory = temporaryDirectory();
  const sourceFile = path.join(directory, 'source.sqlite');
  const backupFile = path.join(directory, 'backup.sqlite');
  const restoredFile = path.join(directory, 'restored.sqlite');
  const source = createFreshPosSqliteDatabase(sourceFile);
  const now = new Date().toISOString();

  try {
    source.prepare(`
      INSERT INTO operational_outbox (
        outbox_id, event_type, aggregate_type, aggregate_id,
        request_id, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run('backup-event-1', 'staff.identity.assigned', 'staff', 'staff-stable-1',
      'backup-request-1', JSON.stringify({ staffId: 'staff-stable-1' }), now);

    // VACUUM INTO creates a consistent standalone SQLite backup file.
    source.prepare('VACUUM INTO ?').run(backupFile);
    assert.equal(fs.existsSync(backupFile), true);
  } finally {
    source.close();
  }

  // Simulate restore into a new, empty destination without overwriting source or backup.
  fs.copyFileSync(backupFile, restoredFile);
  const restored = new DatabaseSync(restoredFile, { enableForeignKeyConstraints: true });
  try {
    restored.exec('PRAGMA foreign_keys = ON;');
    const health = inspectPosSqliteDatabase(restored);
    assert.equal(health.applicationId, 'akt-mm-pos');
    assert.equal(health.schemaVersion, POS_SQLITE_SCHEMA_VERSION);
    assert.equal(health.foreignKeysEnabled, true);

    const event = restored.prepare(
      'SELECT outbox_id, aggregate_id, payload_json FROM operational_outbox WHERE outbox_id = ?',
    ).get('backup-event-1') as { outbox_id: string; aggregate_id: string; payload_json: string } | undefined;
    assert.equal(event?.outbox_id, 'backup-event-1');
    assert.equal(event?.aggregate_id, 'staff-stable-1');
    assert.deepEqual(JSON.parse(event?.payload_json ?? '{}'), { staffId: 'staff-stable-1' });

    const integrity = restored.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    assert.equal(integrity.integrity_check, 'ok');
    assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    restored.close();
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


function emptyPosDatabase(): PosDatabase {
  return {
    tenants: [], products: [], orders: [], tables: [], shifts: [], staff: [],
    customers: [], creditTransactions: [], itemLedger: [],
    inventoryApprovalRequests: [], expenses: [], heldTickets: [],
    adminAuditLogs: [], rentalInvoices: [], platformConfig: {
      defaultTrialDays: 0, enforcePlanLimits: false, maintenanceReadOnly: false,
    },
  };
}

test('SQLite state store saves and reloads a versioned PosDatabase snapshot', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'state-store.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  const store = new PosSqliteStateStore(db);
  try {
    assert.equal(store.load(), null);
    const data = emptyPosDatabase();
    data.staff.push({
      id: 'staff-stable-id', tenantId: 'tenant-1', name: 'Test Staff',
      email: 'staff@example.invalid', role: 'cashier', active: true,
      createdAt: '2026-12-19T00:00:00.000Z',
      permissions: {
        viewCostPrice: false, applyDiscount: false, processRefund: false,
        manageCatalog: false, closeShift: false, editSettings: false,
      },
      passwordHash: 'test-hash-preserved',
    });
    assert.equal(store.save(data, 0, '2026-12-19T00:00:00.000Z'), 1);
    const loaded = store.load();
    assert.equal(loaded?.revision, 1);
    assert.equal(loaded?.payloadVersion, 1);
    assert.equal(loaded?.data.staff[0]?.id, 'staff-stable-id');
    assert.equal(loaded?.data.staff[0]?.passwordHash, 'test-hash-preserved');
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SQLite state store rejects stale writers without overwriting the latest snapshot', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'revision-conflict.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  const store = new PosSqliteStateStore(db);
  try {
    const first = emptyPosDatabase();
    first.tenants.push({
      id: 'tenant-current', name: 'Current Tenant',
      createdAt: '2026-12-19T00:00:00.000Z',
    } as PosDatabase['tenants'][number]);
    store.save(first, 0);
    const stale = emptyPosDatabase();
    stale.tenants.push({
      id: 'tenant-stale', name: 'Stale Tenant',
      createdAt: '2026-12-19T00:00:00.000Z',
    } as PosDatabase['tenants'][number]);
    assert.throws(() => store.save(stale, 0), PosSqliteRevisionConflictError);
    assert.equal(store.load()?.data.tenants[0]?.id, 'tenant-current');
    assert.equal(store.load()?.revision, 1);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SQLite state store rejects stale writes from an independent connection', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'multi-connection.sqlite');
  const firstDb = createFreshPosSqliteDatabase(file);
  const secondDb = new DatabaseSync(file, { enableForeignKeyConstraints: true });
  const firstStore = new PosSqliteStateStore(firstDb);
  const secondStore = new PosSqliteStateStore(secondDb);
  try {
    assert.equal(firstStore.load(), null);
    assert.equal(secondStore.load(), null);
    const first = emptyPosDatabase();
    first.tenants.push({
      id: 'tenant-first-writer', name: 'First Writer',
      createdAt: '2026-12-19T00:00:00.000Z',
    } as PosDatabase['tenants'][number]);
    const second = emptyPosDatabase();
    second.tenants.push({
      id: 'tenant-second-writer', name: 'Second Writer',
      createdAt: '2026-12-19T00:00:00.000Z',
    } as PosDatabase['tenants'][number]);

    assert.equal(firstStore.save(first, 0), 1);
    assert.throws(() => secondStore.save(second, 0), PosSqliteRevisionConflictError);
    assert.equal(secondStore.load()?.revision, 1);
    assert.equal(secondStore.load()?.data.tenants[0]?.id, 'tenant-first-writer');
  } finally {
    secondDb.close();
    firstDb.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SQLite state store rolls back payload changes when revision commit fails', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'rollback-state.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  const store = new PosSqliteStateStore(db);
  try {
    db.exec(`
      CREATE TRIGGER reject_state_revision_update
      BEFORE UPDATE OF state_revision ON app_metadata
      BEGIN
        SELECT RAISE(ABORT, 'injected revision failure');
      END;
    `);
    const data = emptyPosDatabase();
    assert.throws(() => store.save(data, 0), /injected revision failure/);
    assert.equal(store.load(), null);
    const revision = db.prepare(
      'SELECT state_revision FROM app_metadata WHERE singleton_id = 1',
    ).get() as { state_revision: number };
    assert.equal(revision.state_revision, 0);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SQLite state store refuses corrupt snapshots and unsupported payload versions', () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, 'invalid-state.sqlite');
  const db = createFreshPosSqliteDatabase(file);
  const store = new PosSqliteStateStore(db);
  try {
    db.prepare('UPDATE pos_state SET payload_json = ? WHERE singleton_id = 1').run('{broken');
    assert.throws(() => store.load(), /JSON is corrupt/);
    db.prepare('UPDATE pos_state SET payload_version = 99, payload_json = ? WHERE singleton_id = 1')
      .run(JSON.stringify(emptyPosDatabase()));
    assert.throws(() => store.load(), /Unsupported POS SQLite payload version/);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
