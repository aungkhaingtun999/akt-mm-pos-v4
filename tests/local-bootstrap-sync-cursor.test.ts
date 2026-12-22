import assert from 'node:assert/strict';
import test from 'node:test';
import type { TenantDatabaseIdentity } from '../src/lib/tenant-device-identity.ts';
import type { OpfsSqliteWorkerClient } from '../src/lib/opfs-sqlite-worker-client.ts';
import { saveLocalBootstrapSnapshotWithSyncCursor } from '../src/lib/local-bootstrap-snapshot.ts';

const identity: TenantDatabaseIdentity = {
  tenantId: 'tenant-a', deviceId: 'device-a', actorId: 'cashier-a',
} as TenantDatabaseIdentity;

const snapshot = {
  tenantId: 'tenant-a',
  actorId: 'cashier-a',
  role: 'cashier' as const,
  fetchedAt: '2026-12-22T08:00:00.000Z',
  payload: {
    currentUser: { id: 'cashier-a', tenantId: 'tenant-a', role: 'cashier' },
    tenants: [{ id: 'tenant-a' }],
    products: [],
    orders: [],
    tables: [],
    shifts: [],
    staff: [],
    customers: [],
    creditTransactions: [],
    itemLedger: [],
    inventoryApprovalRequests: [],
    expenses: [],
    heldTickets: [],
    adminAuditLogs: [],
  },
};

function fakeClient(failOnCursor = false) {
  const statements: string[] = [];
  const client = {
    async exec(sql: string) {
      statements.push(sql.trim());
      if (failOnCursor && sql.includes('INSERT INTO local_sync_actor_state')) {
        throw new Error('cursor write failed');
      }
      return undefined;
    },
    async select() { return []; },
  } as unknown as OpfsSqliteWorkerClient;
  return { client, statements };
}

test('stores the authenticated bootstrap and its cursor in one SQLite transaction', async () => {
  const { client, statements } = fakeClient();
  await saveLocalBootstrapSnapshotWithSyncCursor(client, identity, snapshot, 7);
  assert.equal(statements[0], 'BEGIN IMMEDIATE');
  assert.ok(statements.some((sql) => sql.includes('INSERT INTO local_bootstrap_snapshots')));
  assert.ok(statements.some((sql) => sql.includes('INSERT INTO local_sync_actor_state')));
  assert.equal(statements.at(-1), 'COMMIT');
});

test('rolls back snapshot persistence if the matching cursor cannot be stored', async () => {
  const { client, statements } = fakeClient(true);
  await assert.rejects(
    saveLocalBootstrapSnapshotWithSyncCursor(client, identity, snapshot, 7),
    /cursor write failed/u,
  );
  assert.equal(statements[0], 'BEGIN IMMEDIATE');
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.ok(!statements.includes('COMMIT'));
});
