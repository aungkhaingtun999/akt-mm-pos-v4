import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commitLocalMutationWithOutbox,
  migrateTenantDeviceDatabase,
  TENANT_DEVICE_SCHEMA_VERSION,
  type BrowserSqliteConnection,
} from '../src/lib/tenant-device-sqlite-schema.ts';

class FakeDatabase implements BrowserSqliteConnection {
  statements: string[] = [];
  rows: Array<{ version: number }> = [];
  failOn: string | null = null;
  transaction<T>(work: () => T): T {
    const previous = [...this.statements];
    try { return work(); } catch (error) { this.statements = previous; throw error; }
  }
  exec(sql: string): void {
    if (this.failOn && sql.includes(this.failOn)) throw new Error('simulated sqlite failure');
    this.statements.push(sql);
  }
  select<T extends Record<string, unknown>>(): T[] {
    return this.rows as unknown as T[];
  }
}

test('creates tenant/device sync schema in one transaction and records version', () => {
  const db = new FakeDatabase();
  assert.equal(migrateTenantDeviceDatabase(db, () => '2026-12-21T00:00:00.000Z'), TENANT_DEVICE_SCHEMA_VERSION);
  assert.ok(db.statements.some((sql) => sql.includes('local_sync_outbox')));
  assert.ok(db.statements.some((sql) => sql.includes('local_audit_log')));
  assert.ok(db.statements.some((sql) => sql.includes('INSERT INTO local_schema_migrations')));
});

test('does not rerun an already-applied schema migration', () => {
  const db = new FakeDatabase();
  db.rows = [{ version: TENANT_DEVICE_SCHEMA_VERSION }];
  assert.equal(migrateTenantDeviceDatabase(db), TENANT_DEVICE_SCHEMA_VERSION);
  assert.equal(db.statements.length, 1);
});

test('refuses to open a database created by a newer schema version', () => {
  const db = new FakeDatabase();
  db.rows = [{ version: TENANT_DEVICE_SCHEMA_VERSION + 1 }];
  assert.throws(() => migrateTenantDeviceDatabase(db), /newer than this application/u);
});

test('mutation, outbox and audit writes are enclosed in one transaction', () => {
  const db = new FakeDatabase();
  db.failOn = 'INSERT INTO local_sync_outbox';
  assert.throws(() => commitLocalMutationWithOutbox(db, {
    tenantId: 'tenant-a', deviceId: 'device-a', actorId: 'staff-a',
    aggregateType: 'order', aggregateId: 'order-a', body: { total: 10 },
    localRevision: 1, serverRevision: 0, updatedAt: '2026-12-21T00:00:00.000Z',
    event: {
      eventId: '123e4567-e89b-42d3-a456-426614174000', tenantId: 'tenant-a',
      deviceId: 'device-a', actorId: 'staff-a', aggregateType: 'order',
      aggregateId: 'order-a', operation: 'create', baseRevision: 0,
      occurredAt: '2026-12-21T00:00:00.000Z', payload: { total: 10 },
    },
    audit: { auditId: 'audit-a', action: 'order.create', details: {}, occurredAt: '2026-12-21T00:00:00.000Z' },
  }), /simulated sqlite failure/u);
  assert.deepEqual(db.statements, []);
});

test('rejects cross-tenant or cross-actor event attribution before writing', () => {
  const db = new FakeDatabase();
  assert.throws(() => commitLocalMutationWithOutbox(db, {
    tenantId: 'tenant-a', deviceId: 'device-a', actorId: 'staff-a',
    aggregateType: 'order', aggregateId: 'order-a', body: {}, localRevision: 1,
    serverRevision: 0, updatedAt: '2026-12-21T00:00:00.000Z',
    event: {
      eventId: '123e4567-e89b-42d3-a456-426614174000', tenantId: 'tenant-b',
      deviceId: 'device-a', actorId: 'staff-a', aggregateType: 'order',
      aggregateId: 'order-a', operation: 'create', baseRevision: 0,
      occurredAt: '2026-12-21T00:00:00.000Z', payload: {},
    },
    audit: { auditId: 'audit-a', action: 'order.create', details: {}, occurredAt: '2026-12-21T00:00:00.000Z' },
  }), /identity must match/u);
  assert.deepEqual(db.statements, []);
});
