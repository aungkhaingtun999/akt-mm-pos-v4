import assert from 'node:assert/strict';
import test from 'node:test';
import type { PosDatabase } from '../src/types/pos.ts';
import { appendTenantSyncChange, readTenantSyncChanges } from '../server/tenant-sync.ts';

function database(): PosDatabase {
  return {
    tenants: [], products: [], orders: [], tables: [], shifts: [], staff: [],
    customers: [], creditTransactions: [], itemLedger: [], inventoryApprovalRequests: [],
    expenses: [], heldTickets: [], adminAuditLogs: [], rentalInvoices: [],
    platformConfig: {} as PosDatabase['platformConfig'],
    tenantSyncRevisions: {}, tenantSyncChanges: [],
  };
}

const input = (eventId: string, tenantId = 'tenant-a') => ({
  tenantId, eventId, aggregateType: 'order' as const, aggregateId: `order-${eventId}`,
  operation: 'create' as const, actorId: 'staff-a', actorRole: 'cashier' as const,
  occurredAt: '2026-12-22T08:00:00.000Z', payload: { totalMmk: 1000 },
});

test('allocates monotonically increasing revisions independently per tenant', () => {
  const db = database();
  assert.equal(appendTenantSyncChange(db, input('event-1')).revision, 1);
  assert.equal(appendTenantSyncChange(db, input('event-2')).revision, 2);
  assert.equal(appendTenantSyncChange(db, input('event-3', 'tenant-b')).revision, 1);
  assert.deepEqual(db.tenantSyncRevisions, { 'tenant-a': 2, 'tenant-b': 1 });
});

test('deduplicates an accepted event ID without advancing the tenant revision', () => {
  const db = database();
  const first = appendTenantSyncChange(db, input('event-1'));
  const retry = appendTenantSyncChange(db, input('event-1'));
  assert.deepEqual(retry, first);
  assert.equal(db.tenantSyncRevisions?.['tenant-a'], 1);
  assert.equal(db.tenantSyncChanges?.length, 1);
});

test('reads only one tenant feed in ordered cursor pages', () => {
  const db = database();
  appendTenantSyncChange(db, input('a1', 'tenant-a'));
  appendTenantSyncChange(db, input('b1', 'tenant-b'));
  appendTenantSyncChange(db, input('a2', 'tenant-a'));
  const first = readTenantSyncChanges(db, 'tenant-a', 0, 1);
  assert.deepEqual(first.changes.map((change) => change.eventId), ['a1']);
  assert.equal(first.nextCursor, 1);
  assert.equal(first.latestRevision, 2);
  assert.equal(first.hasMore, true);
  const second = readTenantSyncChanges(db, 'tenant-a', first.nextCursor, 1);
  assert.deepEqual(second.changes.map((change) => change.eventId), ['a2']);
  assert.equal(second.hasMore, false);
});

test('rejects invalid cursors and page sizes', () => {
  const db = database();
  assert.throws(() => readTenantSyncChanges(db, 'tenant-a', -1), /cursor/u);
  assert.throws(() => readTenantSyncChanges(db, 'tenant-a', 0, 201), /page size/u);
});

test('rejects reuse of a tenant event ID with changed payload or actor', () => {
  const db = database();
  appendTenantSyncChange(db, input('event-1'));
  assert.throws(() => appendTenantSyncChange(db, {
    ...input('event-1'), payload: { totalMmk: 2000 },
  }), /reused with different/u);
  assert.throws(() => appendTenantSyncChange(db, {
    ...input('event-1'), actorId: 'staff-b',
  }), /reused with different/u);
  assert.equal(db.tenantSyncRevisions?.['tenant-a'], 1);
});

test('advances an empty page cursor to the latest retained tenant revision', () => {
  const db = database();
  db.tenantSyncRevisions = { 'tenant-a': 4 };
  const page = readTenantSyncChanges(db, 'tenant-a', 1);
  assert.equal(page.nextCursor, 4);
  assert.equal(page.latestRevision, 4);
});
