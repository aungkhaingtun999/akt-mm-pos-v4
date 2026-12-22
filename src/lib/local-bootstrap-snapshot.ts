import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';
import type { OpfsSqliteWorkerClient } from './opfs-sqlite-worker-client.ts';

export type TenantStaffRole = 'store_owner' | 'manager' | 'cashier';

export interface LocalBootstrapSnapshot {
  tenantId: string;
  actorId: string;
  role: TenantStaffRole;
  fetchedAt: string;
  payload: Record<string, unknown>;
}

type SqlRow = Record<string, unknown>;

const SNAPSHOT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS local_bootstrap_snapshots (
    tenant_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('store_owner', 'manager', 'cashier')),
    schema_version INTEGER NOT NULL CHECK (schema_version = 1),
    fetched_at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (tenant_id, actor_id)
  );
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requiredText(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 160) {
    throw new Error(`${label} is missing or invalid.`);
  }
}

/**
 * Validate the already server-sanitized bootstrap before it becomes an offline
 * cache. This is a guard against cross-tenant/actor contamination, not a
 * replacement for server authorization.
 */
export function validateLocalBootstrapSnapshot(snapshot: LocalBootstrapSnapshot): void {
  if (!isRecord(snapshot)) throw new Error('Bootstrap snapshot must be an object.');
  requiredText(snapshot.tenantId, 'Snapshot tenant ID');
  requiredText(snapshot.actorId, 'Snapshot actor ID');
  if (!['store_owner', 'manager', 'cashier'].includes(snapshot.role)) {
    throw new Error('Platform Super Admin or unknown roles cannot store tenant POS snapshots.');
  }
  if (typeof snapshot.fetchedAt !== 'string' || Number.isNaN(Date.parse(snapshot.fetchedAt))) {
    throw new Error('Snapshot timestamp is invalid.');
  }
  if (!isRecord(snapshot.payload)) throw new Error('Bootstrap payload must be an object.');

  const currentUser = snapshot.payload.currentUser;
  if (!isRecord(currentUser) ||
      currentUser.id !== snapshot.actorId ||
      currentUser.tenantId !== snapshot.tenantId ||
      currentUser.role !== snapshot.role) {
    throw new Error('Bootstrap current user does not match the snapshot tenant/actor/role.');
  }

  const tenants = snapshot.payload.tenants;
  if (!Array.isArray(tenants) || tenants.length !== 1 ||
      !isRecord(tenants[0]) || tenants[0].id !== snapshot.tenantId) {
    throw new Error('Bootstrap must contain exactly the authenticated tenant.');
  }

  const tenantScopedCollections = [
    'locations', 'products', 'orders', 'tables', 'shifts', 'staff',
    'staffSignInIdentities', 'customers', 'creditTransactions', 'itemLedger',
    'inventoryBatches', 'inventoryBatchAllocations', 'inventoryApprovalRequests',
    'pricingRules', 'expenses', 'heldTickets', 'adminAuditLogs',
  ] as const;

  for (const collectionName of tenantScopedCollections) {
    const collection = snapshot.payload[collectionName];
    if (collection === undefined) continue;
    if (!Array.isArray(collection)) {
      throw new Error(`Bootstrap ${collectionName} must be an array.`);
    }
    for (const item of collection) {
      if (!isRecord(item) || item.tenantId !== snapshot.tenantId) {
        throw new Error(`Bootstrap ${collectionName} contains a record outside the authenticated tenant.`);
      }
      if (snapshot.role === 'cashier' &&
          collectionName === 'orders' && item.cashierId !== snapshot.actorId) {
        throw new Error('Cashier bootstrap contains another cashier\u2019s order.');
      }
      if (snapshot.role === 'cashier' &&
          collectionName === 'shifts' && item.cashierId !== snapshot.actorId) {
        throw new Error('Cashier bootstrap contains another cashier\u2019s shift.');
      }
    }
  }

  if (snapshot.role === 'cashier') {
    for (const restricted of ['inventoryBatches', 'inventoryBatchAllocations'] as const) {
      const values = snapshot.payload[restricted];
      if (Array.isArray(values) && values.length > 0) {
        throw new Error(`Cashier bootstrap cannot cache ${restricted}.`);
      }
    }
  }
}

function parseSnapshot(value: unknown): LocalBootstrapSnapshot {
  if (typeof value !== 'string') throw new Error('Stored bootstrap snapshot is missing.');
  let parsed: unknown;
  try { parsed = JSON.parse(value) as unknown; }
  catch { throw new Error('Stored bootstrap snapshot contains invalid JSON.'); }
  if (!isRecord(parsed)) throw new Error('Stored bootstrap snapshot is invalid.');
  const snapshot = parsed as unknown as LocalBootstrapSnapshot;
  validateLocalBootstrapSnapshot(snapshot);
  return snapshot;
}

export async function initializeLocalBootstrapSnapshotSchema(
  client: OpfsSqliteWorkerClient,
): Promise<void> {
  await client.exec(SNAPSHOT_SCHEMA);
}

export async function saveLocalBootstrapSnapshot(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  snapshot: LocalBootstrapSnapshot,
): Promise<void> {
  if (snapshot.tenantId !== identity.tenantId || snapshot.actorId !== identity.actorId) {
    throw new Error('Bootstrap snapshot does not match the active tenant/device/actor identity.');
  }
  validateLocalBootstrapSnapshot(snapshot);
  const payloadJson = JSON.stringify(snapshot);
  if (!payloadJson) throw new Error('Bootstrap snapshot could not be serialized.');

  await client.exec(
    `INSERT INTO local_bootstrap_snapshots
      (tenant_id, actor_id, role, schema_version, fetched_at, payload_json)
     VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT (tenant_id, actor_id) DO UPDATE SET
       role = excluded.role,
       schema_version = excluded.schema_version,
       fetched_at = excluded.fetched_at,
       payload_json = excluded.payload_json`,
    [snapshot.tenantId, snapshot.actorId, snapshot.role, snapshot.fetchedAt, payloadJson],
  );
}

export async function getLocalBootstrapSnapshot(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
): Promise<LocalBootstrapSnapshot | null> {
  const rows = await client.select<SqlRow>(
    `SELECT payload_json FROM local_bootstrap_snapshots
     WHERE tenant_id = ? AND actor_id = ?`,
    [identity.tenantId, identity.actorId],
  );
  if (!rows[0]) return null;
  const snapshot = parseSnapshot(rows[0].payload_json);
  if (snapshot.tenantId !== identity.tenantId || snapshot.actorId !== identity.actorId) {
    throw new Error('Stored bootstrap snapshot does not match the active tenant/actor identity.');
  }
  return snapshot;
}


/**
 * Atomically stores a permission-filtered server snapshot and the matching
 * tenant/device/actor downsync cursor. A crash cannot advance the cursor
 * without the snapshot being durable.
 */
export async function saveLocalBootstrapSnapshotWithSyncCursor(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  snapshot: LocalBootstrapSnapshot,
  revision: number,
): Promise<void> {
  if (snapshot.tenantId !== identity.tenantId || snapshot.actorId !== identity.actorId) {
    throw new Error('Bootstrap snapshot does not match the active tenant/device/actor identity.');
  }
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('Tenant sync cursor must be a non-negative safe integer.');
  }
  validateLocalBootstrapSnapshot(snapshot);
  const payloadJson = JSON.stringify(snapshot);
  if (!payloadJson) throw new Error('Bootstrap snapshot could not be serialized.');

  await client.exec('BEGIN IMMEDIATE');
  try {
    await client.exec(
      `INSERT INTO local_bootstrap_snapshots
        (tenant_id, actor_id, role, schema_version, fetched_at, payload_json)
       VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT (tenant_id, actor_id) DO UPDATE SET
         role = excluded.role,
         schema_version = excluded.schema_version,
         fetched_at = excluded.fetched_at,
         payload_json = excluded.payload_json`,
      [snapshot.tenantId, snapshot.actorId, snapshot.role, snapshot.fetchedAt, payloadJson],
    );
    await client.exec(
      `INSERT INTO local_sync_actor_state (tenant_id, device_id, actor_id, cloud_revision, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, device_id, actor_id) DO UPDATE SET
         cloud_revision = MAX(local_sync_actor_state.cloud_revision, excluded.cloud_revision),
         updated_at = excluded.updated_at`,
      [identity.tenantId, identity.deviceId, identity.actorId, revision, snapshot.fetchedAt],
    );
    await client.exec('COMMIT');
  } catch (error) {
    try { await client.exec('ROLLBACK'); } catch { /* preserve original failure */ }
    throw error;
  }
}
