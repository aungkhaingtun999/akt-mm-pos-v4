import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';
import type { OpfsSqliteWorkerClient } from './opfs-sqlite-worker-client.ts';
import {
  validateSyncEvent,
  type SyncEvent,
  type SyncReceipt,
} from './offline-sync-contract.ts';

type SqlRow = Record<string, unknown>;

export interface LocalPosRecord<TPayload = unknown> {
  tenantId: string;
  aggregateType: SyncEvent['aggregateType'];
  aggregateId: string;
  payload: TPayload;
  localRevision: number;
  deleted: boolean;
  updatedAt: string;
}

const LOCAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS local_pos_records (
    tenant_id TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    local_revision INTEGER NOT NULL CHECK (local_revision > 0),
    is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, aggregate_type, aggregate_id)
  );

  CREATE TABLE IF NOT EXISTS local_pending_records (
    tenant_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    local_revision INTEGER NOT NULL CHECK (local_revision > 0),
    is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, device_id, actor_id, aggregate_type, aggregate_id)
  );

  CREATE INDEX IF NOT EXISTS local_pending_records_actor_idx
    ON local_pending_records (tenant_id, device_id, actor_id, updated_at);

  CREATE TABLE IF NOT EXISTS local_sync_outbox (
    event_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'delete')),
    base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
    occurred_at TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'in_flight', 'acknowledged')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_attempt_at TEXT,
    acknowledged_revision INTEGER
  );

  CREATE INDEX IF NOT EXISTS local_sync_outbox_pending_idx
    ON local_sync_outbox (tenant_id, status, occurred_at, event_id);

  CREATE TABLE IF NOT EXISTS local_sync_state (
    tenant_id TEXT PRIMARY KEY,
    cloud_revision INTEGER NOT NULL DEFAULT 0 CHECK (cloud_revision >= 0),
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS local_sync_actor_state (
    tenant_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    cloud_revision INTEGER NOT NULL DEFAULT 0 CHECK (cloud_revision >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, device_id, actor_id)
  );
`;

function parsePayload(value: unknown): unknown {
  if (typeof value !== 'string') throw new Error('Local POS payload is missing or invalid.');
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error('Local POS payload contains invalid JSON.');
  }
}

/** Create the browser-local operational schema and recover interrupted sends. */
export async function initializeLocalPosSchema(client: OpfsSqliteWorkerClient): Promise<void> {
  await client.exec(LOCAL_SCHEMA);
  const outboxColumns = await client.select<SqlRow>('PRAGMA table_info(local_sync_outbox)');
  if (!outboxColumns.some((column) => column.name === 'schema_version')) {
    await client.exec('ALTER TABLE local_sync_outbox ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1)');
  }
  await client.exec("UPDATE local_sync_outbox SET status = 'pending' WHERE status = 'in_flight'");
  // Migrate unaccepted records out of the shared accepted-data table. This is
  // safe to repeat and preserves each pending row's original actor/device scope.
  await client.exec('BEGIN IMMEDIATE');
  try {
    await client.exec(
      `INSERT INTO local_pending_records
        (tenant_id, device_id, actor_id, aggregate_type, aggregate_id, payload_json,
         local_revision, is_deleted, updated_at)
       SELECT r.tenant_id, o.device_id, o.actor_id, r.aggregate_type, r.aggregate_id,
              r.payload_json, r.local_revision, r.is_deleted, r.updated_at
       FROM local_pos_records r
       JOIN local_sync_outbox o
         ON o.tenant_id = r.tenant_id
        AND o.aggregate_type = r.aggregate_type
        AND o.aggregate_id = r.aggregate_id
       WHERE o.status = 'pending'
         AND o.event_id = (
           SELECT latest.event_id FROM local_sync_outbox latest
           WHERE latest.tenant_id = r.tenant_id
             AND latest.aggregate_type = r.aggregate_type
             AND latest.aggregate_id = r.aggregate_id
             AND latest.status = 'pending'
           ORDER BY latest.occurred_at DESC, latest.event_id DESC
           LIMIT 1
         )
       ON CONFLICT (tenant_id, device_id, actor_id, aggregate_type, aggregate_id)
       DO UPDATE SET payload_json = excluded.payload_json,
                     local_revision = excluded.local_revision,
                     is_deleted = excluded.is_deleted,
                     updated_at = excluded.updated_at`,
    );
    await client.exec(
      `DELETE FROM local_pos_records
       WHERE EXISTS (
         SELECT 1 FROM local_sync_outbox o
         WHERE o.tenant_id = local_pos_records.tenant_id
           AND o.aggregate_type = local_pos_records.aggregate_type
           AND o.aggregate_id = local_pos_records.aggregate_id
           AND o.status = 'pending'
       )`,
    );
    await client.exec('COMMIT');
  } catch (error) {
    try { await client.exec('ROLLBACK'); } catch { /* preserve original failure */ }
    throw error;
  }
}

/**
 * Atomically writes the local aggregate and its sync event.
 * Tenant, device and actor scope must match the authenticated database identity.
 */
async function commitLocalMutationInternal<TPayload>(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  event: SyncEvent<TPayload>,
  allowExactRetry: boolean,
): Promise<void> {
  validateSyncEvent(event);
  if (event.tenantId !== identity.tenantId ||
      event.deviceId !== identity.deviceId ||
      event.actorId !== identity.actorId) {
    throw new Error('Local mutation identity does not match the authenticated tenant/device/actor.');
  }

  const payloadJson = JSON.stringify(event.payload);
  if (payloadJson === undefined) throw new Error('Local POS payload must be JSON serializable.');

  await client.exec('BEGIN IMMEDIATE');
  try {
    if (allowExactRetry) {
      const existingRows = await client.select<SqlRow>(
        `SELECT tenant_id, device_id, actor_id, aggregate_type, aggregate_id,
                operation, base_revision, occurred_at, schema_version, payload_json
         FROM local_sync_outbox WHERE event_id = ?`,
        [event.eventId],
      );
      const existing = existingRows[0];
      if (existing) {
        const exactMatch =
          existing.tenant_id === event.tenantId &&
          existing.device_id === event.deviceId &&
          existing.actor_id === event.actorId &&
          existing.aggregate_type === event.aggregateType &&
          existing.aggregate_id === event.aggregateId &&
          existing.operation === event.operation &&
          Number(existing.base_revision) === event.baseRevision &&
          existing.occurred_at === event.occurredAt &&
          Number(existing.schema_version) === event.schemaVersion &&
          existing.payload_json === payloadJson;
        if (!exactMatch) {
          throw new Error('Conflicting retry: event ID already exists with different payload or identity.');
        }
        await client.exec('COMMIT');
        return;
      }
    }

    await client.exec(
      `INSERT INTO local_pending_records
        (tenant_id, device_id, actor_id, aggregate_type, aggregate_id, payload_json,
         local_revision, is_deleted, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (tenant_id, device_id, actor_id, aggregate_type, aggregate_id) DO UPDATE SET
         payload_json = excluded.payload_json,
         local_revision = local_pending_records.local_revision + 1,
         is_deleted = excluded.is_deleted,
         updated_at = excluded.updated_at`,
      [
        event.tenantId,
        event.deviceId,
        event.actorId,
        event.aggregateType,
        event.aggregateId,
        payloadJson,
        event.operation === 'delete' ? 1 : 0,
        event.occurredAt,
      ],
    );
    await client.exec(
      `INSERT INTO local_sync_outbox
        (event_id, tenant_id, device_id, actor_id, aggregate_type, aggregate_id,
         operation, base_revision, occurred_at, schema_version, payload_json, status, attempts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0)`,
      [
        event.eventId,
        event.tenantId,
        event.deviceId,
        event.actorId,
        event.aggregateType,
        event.aggregateId,
        event.operation,
        event.baseRevision,
        event.occurredAt,
        event.schemaVersion,
        payloadJson,
      ],
    );
    await client.exec('COMMIT');
  } catch (error) {
    try { await client.exec('ROLLBACK'); } catch { /* preserve the original failure */ }
    throw error;
  }
}

/**
 * Atomically writes the local aggregate and its sync event.
 * Duplicate event IDs are rejected; use the idempotent variant only for
 * request retries where exact event equality is required.
 */
export async function commitLocalMutation<TPayload>(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  event: SyncEvent<TPayload>,
): Promise<void> {
  return commitLocalMutationInternal(client, identity, event, false);
}

/**
 * Atomically writes a local aggregate and outbox event, treating an exact
 * duplicate event as a no-op. Any payload or identity difference conflicts.
 */
export async function commitLocalMutationIdempotent<TPayload>(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  event: SyncEvent<TPayload>,
): Promise<void> {
  return commitLocalMutationInternal(client, identity, event, true);
}

export async function getLocalRecord<TPayload = unknown>(
  client: OpfsSqliteWorkerClient,
  tenantId: string,
  aggregateType: SyncEvent['aggregateType'],
  aggregateId: string,
): Promise<LocalPosRecord<TPayload> | null> {
  const rows = await client.select<SqlRow>(
    `SELECT tenant_id, aggregate_type, aggregate_id, payload_json,
            local_revision, is_deleted, updated_at
     FROM local_pos_records
     WHERE tenant_id = ? AND aggregate_type = ? AND aggregate_id = ?`,
    [tenantId, aggregateType, aggregateId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    tenantId: String(row.tenant_id),
    aggregateType: row.aggregate_type as SyncEvent['aggregateType'],
    aggregateId: String(row.aggregate_id),
    payload: parsePayload(row.payload_json) as TPayload,
    localRevision: Number(row.local_revision),
    deleted: Number(row.is_deleted) === 1,
    updatedAt: String(row.updated_at),
  };
}

/** Read a private unaccepted local record only for its authenticated actor/device. */
export async function getLocalPendingRecord<TPayload = unknown>(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  aggregateType: SyncEvent['aggregateType'],
  aggregateId: string,
): Promise<LocalPosRecord<TPayload> | null> {
  const rows = await client.select<SqlRow>(
    `SELECT tenant_id, aggregate_type, aggregate_id, payload_json,
            local_revision, is_deleted, updated_at
     FROM local_pending_records
     WHERE tenant_id = ? AND device_id = ? AND actor_id = ?
       AND aggregate_type = ? AND aggregate_id = ?`,
    [identity.tenantId, identity.deviceId, identity.actorId, aggregateType, aggregateId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    tenantId: String(row.tenant_id),
    aggregateType: row.aggregate_type as SyncEvent['aggregateType'],
    aggregateId: String(row.aggregate_id),
    payload: parsePayload(row.payload_json) as TPayload,
    localRevision: Number(row.local_revision),
    deleted: Number(row.is_deleted) === 1,
    updatedAt: String(row.updated_at),
  };
}

export async function listPendingSyncEvents<TPayload = unknown>(
  client: OpfsSqliteWorkerClient,
  tenantId: string,
  limit = 1000,
): Promise<SyncEvent<TPayload>[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error('Outbox page size must be between 1 and 1000.');
  }
  const rows = await client.select<SqlRow>(
    `SELECT event_id, tenant_id, device_id, actor_id, aggregate_type, aggregate_id,
            operation, base_revision, occurred_at, schema_version, payload_json
     FROM local_sync_outbox
     WHERE tenant_id = ? AND status = 'pending'
     ORDER BY occurred_at, event_id
     LIMIT ?`,
    [tenantId, limit],
  );
  return rows.map((row) => ({
    eventId: String(row.event_id),
    tenantId: String(row.tenant_id),
    deviceId: String(row.device_id),
    actorId: String(row.actor_id),
    aggregateType: row.aggregate_type as SyncEvent['aggregateType'],
    aggregateId: String(row.aggregate_id),
    operation: row.operation as SyncEvent['operation'],
    baseRevision: Number(row.base_revision),
    occurredAt: String(row.occurred_at),
    schemaVersion: Number(row.schema_version),
    payload: parsePayload(row.payload_json) as TPayload,
  }));
}

/**
 * Lists pending events belonging only to the authenticated actor and device.
 * Shared tenant/device databases may contain multiple actors' private outbox rows.
 */
export async function listPendingSyncEventsForIdentity<TPayload = unknown>(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  limit = 1000,
): Promise<SyncEvent<TPayload>[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error('Outbox page size must be between 1 and 1000.');
  }
  const rows = await client.select<SqlRow>(
    `SELECT event_id, tenant_id, device_id, actor_id, aggregate_type, aggregate_id,
            operation, base_revision, occurred_at, schema_version, payload_json
     FROM local_sync_outbox
     WHERE tenant_id = ? AND device_id = ? AND actor_id = ? AND status = 'pending'
     ORDER BY occurred_at, event_id
     LIMIT ?`,
    [identity.tenantId, identity.deviceId, identity.actorId, limit],
  );
  return rows.map((row) => ({
    eventId: String(row.event_id),
    tenantId: String(row.tenant_id),
    deviceId: String(row.device_id),
    actorId: String(row.actor_id),
    aggregateType: row.aggregate_type as SyncEvent['aggregateType'],
    aggregateId: String(row.aggregate_id),
    operation: row.operation as SyncEvent['operation'],
    baseRevision: Number(row.base_revision),
    occurredAt: String(row.occurred_at),
    schemaVersion: Number(row.schema_version),
    payload: parsePayload(row.payload_json) as TPayload,
  }));
}

/**
 * Claims one actor/device page atomically. Other actors' pending rows are never
 * claimed, and an interrupted in-flight claim is recovered at schema startup.
 */
export async function claimPendingSyncEvents<TPayload = unknown>(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  claimedAt = new Date().toISOString(),
  limit = 100,
): Promise<SyncEvent<TPayload>[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error('Outbox page size must be between 1 and 1000.');
  }
  if (Number.isNaN(Date.parse(claimedAt))) throw new Error('Claim timestamp is invalid.');
  await client.exec('BEGIN IMMEDIATE');
  try {
    const rows = await client.select<SqlRow>(
      `SELECT event_id, tenant_id, device_id, actor_id, aggregate_type, aggregate_id,
              operation, base_revision, occurred_at, schema_version, payload_json
       FROM local_sync_outbox
       WHERE tenant_id = ? AND device_id = ? AND actor_id = ? AND status = 'pending'
       ORDER BY occurred_at, event_id
       LIMIT ?`,
      [identity.tenantId, identity.deviceId, identity.actorId, limit],
    );
    for (const row of rows) {
      await client.exec(
        "UPDATE local_sync_outbox SET status = 'in_flight', attempts = attempts + 1, last_attempt_at = ? WHERE event_id = ? AND tenant_id = ? AND device_id = ? AND actor_id = ? AND status = 'pending'",
        [claimedAt, String(row.event_id), identity.tenantId, identity.deviceId, identity.actorId],
      );
    }
    await client.exec('COMMIT');
    return rows.map((row) => ({
      eventId: String(row.event_id),
      tenantId: String(row.tenant_id),
      deviceId: String(row.device_id),
      actorId: String(row.actor_id),
      aggregateType: row.aggregate_type as SyncEvent['aggregateType'],
      aggregateId: String(row.aggregate_id),
      operation: row.operation as SyncEvent['operation'],
      baseRevision: Number(row.base_revision),
      occurredAt: String(row.occurred_at),
      schemaVersion: Number(row.schema_version),
      payload: parsePayload(row.payload_json) as TPayload,
    }));
  } catch (error) {
    try { await client.exec('ROLLBACK'); } catch { /* preserve original error */ }
    throw error;
  }
}

/** Acknowledges only an event owned by this authenticated tenant/device/actor. */
export async function acknowledgeLocalSyncEventForIdentity(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  receipt: SyncReceipt,
  removePrivatePendingRecord = false,
): Promise<void> {
  await client.exec('BEGIN IMMEDIATE');
  try {
    const rows = await client.select<SqlRow>(
      'SELECT tenant_id, device_id, actor_id, base_revision, status, acknowledged_revision FROM local_sync_outbox WHERE event_id = ?',
      [receipt.eventId],
    );
    const row = rows[0];
    if (!row || row.tenant_id !== identity.tenantId || row.device_id !== identity.deviceId ||
        row.actor_id !== identity.actorId || receipt.tenantId !== identity.tenantId) {
      throw new Error('Sync receipt does not match the authenticated actor/device outbox event.');
    }
    if (!Number.isSafeInteger(receipt.acceptedRevision) ||
        receipt.acceptedRevision <= Number(row.base_revision)) {
      throw new Error('Accepted cloud revision must advance beyond the event base revision.');
    }
    if (row.status === 'acknowledged') {
      if (Number(row.acknowledged_revision) !== receipt.acceptedRevision) {
        throw new Error('Conflicting acknowledgement for an already acknowledged event.');
      }
    } else {
      const result = await client.exec(
        "UPDATE local_sync_outbox SET status = 'acknowledged', acknowledged_revision = ? WHERE event_id = ? AND tenant_id = ? AND device_id = ? AND actor_id = ? AND status IN ('pending', 'in_flight')",
        [receipt.acceptedRevision, receipt.eventId, identity.tenantId, identity.deviceId, identity.actorId],
      );
      void result;
    }
    if (removePrivatePendingRecord) {
      await client.exec(
        'DELETE FROM local_pending_records WHERE tenant_id = ? AND device_id = ? AND actor_id = ? AND aggregate_type = ? AND aggregate_id = ?',
        [identity.tenantId, identity.deviceId, identity.actorId, rows[0] ? String((await client.select<SqlRow>(
          'SELECT aggregate_type FROM local_sync_outbox WHERE event_id = ?',
          [receipt.eventId],
        ))[0]?.aggregate_type || '') : '', rows[0] ? String((await client.select<SqlRow>(
          'SELECT aggregate_id FROM local_sync_outbox WHERE event_id = ?',
          [receipt.eventId],
        ))[0]?.aggregate_id || '') : ''],
      );
    }
    await client.exec('COMMIT');
  } catch (error) {
    try { await client.exec('ROLLBACK'); } catch { /* preserve original error */ }
    throw error;
  }
}

/** Mark an event acknowledged only when its receipt matches its tenant and advances revision. */
export async function acknowledgeLocalSyncEvent(
  client: OpfsSqliteWorkerClient,
  receipt: SyncReceipt,
): Promise<void> {
  const rows = await client.select<SqlRow>(
    'SELECT tenant_id, base_revision, status, acknowledged_revision FROM local_sync_outbox WHERE event_id = ?',
    [receipt.eventId],
  );
  const row = rows[0];
  if (!row || row.tenant_id !== receipt.tenantId) {
    throw new Error('Sync receipt does not match a local outbox event and tenant.');
  }
  if (!Number.isSafeInteger(receipt.acceptedRevision) ||
      receipt.acceptedRevision <= Number(row.base_revision)) {
    throw new Error('Accepted cloud revision must advance beyond the event base revision.');
  }
  if (row.status === 'acknowledged') {
    if (Number(row.acknowledged_revision) !== receipt.acceptedRevision) {
      throw new Error('Conflicting acknowledgement for an already acknowledged event.');
    }
    return;
  }
  await client.exec(
    "UPDATE local_sync_outbox SET status = 'acknowledged', acknowledged_revision = ? WHERE event_id = ? AND tenant_id = ?",
    [receipt.acceptedRevision, receipt.eventId, receipt.tenantId],
  );
}


/** Read the downsync cursor for this exact tenant/device/actor permission scope. */
export async function getTenantSyncCursor(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
): Promise<number> {
  const rows = await client.select<SqlRow>(
    'SELECT cloud_revision FROM local_sync_actor_state WHERE tenant_id = ? AND device_id = ? AND actor_id = ?',
    [identity.tenantId, identity.deviceId, identity.actorId],
  );
  return rows[0] ? Number(rows[0].cloud_revision) : 0;
}

/** Advance a downsync cursor monotonically after a successful server snapshot refresh. */
export async function advanceTenantSyncCursor(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  revision: number,
  updatedAt = new Date().toISOString(),
): Promise<void> {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('Tenant sync cursor must be a non-negative safe integer.');
  }
  if (Number.isNaN(Date.parse(updatedAt))) throw new Error('Tenant sync cursor timestamp is invalid.');
  await client.exec(
    `INSERT INTO local_sync_actor_state (tenant_id, device_id, actor_id, cloud_revision, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, device_id, actor_id) DO UPDATE SET
       cloud_revision = MAX(local_sync_actor_state.cloud_revision, excluded.cloud_revision),
       updated_at = excluded.updated_at`,
    [identity.tenantId, identity.deviceId, identity.actorId, revision, updatedAt],
  );
}
