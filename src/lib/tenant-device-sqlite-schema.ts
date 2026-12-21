export interface SqliteStatementResult {
  changes: number;
}

export interface BrowserSqliteConnection {
  exec(sql: string, bind?: readonly (string | number | null)[]): void;
  select<T extends Record<string, unknown>>(
    sql: string,
    bind?: readonly (string | number | null)[],
  ): T[];
  transaction<T>(work: () => T): T;
}

export const TENANT_DEVICE_SCHEMA_VERSION = 1;

const SCHEMA_V1 = [
  `CREATE TABLE IF NOT EXISTS local_schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS local_aggregate_records (
    tenant_id TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    body_json TEXT NOT NULL CHECK (json_valid(body_json)),
    local_revision INTEGER NOT NULL DEFAULT 0 CHECK (local_revision >= 0),
    server_revision INTEGER NOT NULL DEFAULT 0 CHECK (server_revision >= 0),
    deleted_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, aggregate_type, aggregate_id)
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS local_sync_outbox (
    event_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'delete')),
    base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
    occurred_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_flight', 'acknowledged')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_attempt_at TEXT,
    acknowledged_revision INTEGER,
    created_at TEXT NOT NULL,
    CHECK (
      (status = 'acknowledged' AND acknowledged_revision IS NOT NULL)
      OR (status <> 'acknowledged' AND acknowledged_revision IS NULL)
    )
  ) STRICT`,
  `CREATE INDEX IF NOT EXISTS idx_local_sync_outbox_pending
    ON local_sync_outbox (tenant_id, status, occurred_at, event_id)`,
  `CREATE TABLE IF NOT EXISTS local_sync_cursors (
    tenant_id TEXT PRIMARY KEY,
    server_revision INTEGER NOT NULL DEFAULT 0 CHECK (server_revision >= 0),
    updated_at TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS local_audit_log (
    audit_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    details_json TEXT NOT NULL CHECK (json_valid(details_json)),
    occurred_at TEXT NOT NULL
  ) STRICT`,
  `CREATE INDEX IF NOT EXISTS idx_local_audit_tenant_time
    ON local_audit_log (tenant_id, occurred_at, audit_id)`,
] as const;

/**
 * Apply local schema upgrades inside one SQLite transaction.
 * This deliberately creates only sync foundation tables; it does not claim
 * that the full POS domain has been migrated from the server state model.
 */
export function migrateTenantDeviceDatabase(
  database: BrowserSqliteConnection,
  now: () => string = () => new Date().toISOString(),
): number {
  return database.transaction(() => {
    database.exec(`CREATE TABLE IF NOT EXISTS local_schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    ) STRICT`);

    const rows = database.select<{ version: number }>(
      'SELECT version FROM local_schema_migrations ORDER BY version DESC LIMIT 1',
    );
    const currentVersion = rows[0]?.version ?? 0;
    if (!Number.isSafeInteger(currentVersion) || currentVersion < 0) {
      throw new Error('Local database schema version is invalid.');
    }
    if (currentVersion > TENANT_DEVICE_SCHEMA_VERSION) {
      throw new Error('Local database schema is newer than this application; refusing downgrade.');
    }
    if (currentVersion === TENANT_DEVICE_SCHEMA_VERSION) return currentVersion;

    for (const statement of SCHEMA_V1.slice(1)) database.exec(statement);
    database.exec(
      'INSERT INTO local_schema_migrations (version, applied_at) VALUES (?, ?)',
      [TENANT_DEVICE_SCHEMA_VERSION, now()],
    );
    return TENANT_DEVICE_SCHEMA_VERSION;
  });
}

/**
 * Persist a domain mutation and its outbox event in the same SQLite transaction.
 * A caller must supply a tenant-scoped aggregate key and a previously validated event.
 */
export function commitLocalMutationWithOutbox(
  database: BrowserSqliteConnection,
  input: {
    tenantId: string;
    deviceId: string;
    actorId: string;
    aggregateType: string;
    aggregateId: string;
    body: unknown;
    localRevision: number;
    serverRevision: number;
    deletedAt?: string | null;
    updatedAt: string;
    event: {
      eventId: string;
      tenantId: string;
      deviceId: string;
      actorId: string;
      aggregateType: string;
      aggregateId: string;
      operation: 'create' | 'update' | 'delete';
      baseRevision: number;
      occurredAt: string;
      payload: unknown;
    };
    audit: {
      auditId: string;
      action: string;
      details: unknown;
      occurredAt: string;
    };
  },
): void {
  if (
    input.event.tenantId !== input.tenantId ||
    input.event.deviceId !== input.deviceId ||
    input.event.actorId !== input.actorId ||
    input.event.aggregateType !== input.aggregateType ||
    input.event.aggregateId !== input.aggregateId
  ) {
    throw new Error('Mutation, actor, device and outbox event identity must match.');
  }
  if (!Number.isSafeInteger(input.localRevision) || input.localRevision < 0 ||
      !Number.isSafeInteger(input.serverRevision) || input.serverRevision < 0) {
    throw new Error('Local and server revisions must be non-negative safe integers.');
  }

  const bodyJson = JSON.stringify(input.body);
  const payloadJson = JSON.stringify(input.event.payload);
  const detailsJson = JSON.stringify(input.audit.details);
  if (bodyJson === undefined || payloadJson === undefined || detailsJson === undefined) {
    throw new Error('Local mutation, event and audit details must be JSON serializable.');
  }

  database.transaction(() => {
    database.exec(
      `INSERT INTO local_aggregate_records
        (tenant_id, aggregate_type, aggregate_id, body_json, local_revision, server_revision, deleted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, aggregate_type, aggregate_id) DO UPDATE SET
         body_json = excluded.body_json,
         local_revision = excluded.local_revision,
         server_revision = excluded.server_revision,
         deleted_at = excluded.deleted_at,
         updated_at = excluded.updated_at`,
      [input.tenantId, input.aggregateType, input.aggregateId, bodyJson,
        input.localRevision, input.serverRevision, input.deletedAt ?? null, input.updatedAt],
    );
    database.exec(
      `INSERT INTO local_sync_outbox
        (event_id, tenant_id, device_id, actor_id, aggregate_type, aggregate_id, operation,
         base_revision, occurred_at, payload_json, status, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`,
      [input.event.eventId, input.tenantId, input.deviceId, input.actorId,
        input.aggregateType, input.aggregateId, input.event.operation,
        input.event.baseRevision, input.event.occurredAt, payloadJson, input.updatedAt],
    );
    database.exec(
      `INSERT INTO local_audit_log
        (audit_id, tenant_id, device_id, actor_id, action, aggregate_type, aggregate_id, details_json, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.audit.auditId, input.tenantId, input.deviceId, input.actorId,
        input.audit.action, input.aggregateType, input.aggregateId, detailsJson, input.audit.occurredAt],
    );
  });
}
