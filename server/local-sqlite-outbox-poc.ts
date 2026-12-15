import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type LocalOutboxStatus = 'pending' | 'in_flight' | 'acknowledged' | 'conflict';

export interface LocalOutboxOperationInput {
  operationId: string;
  tenantId: string;
  deviceId: string;
  operationType: string;
  schemaVersion: number;
  payload: unknown;
  occurredAt?: string;
}

export interface LocalOutboxOperation {
  operationId: string;
  tenantId: string;
  deviceId: string;
  operationType: string;
  schemaVersion: number;
  localSequence: number;
  payload: unknown;
  payloadSha256: string;
  status: LocalOutboxStatus;
  attempts: number;
  cloudReceipt: unknown | null;
  createdAt: string;
  updatedAt: string;
}

export interface LocalCommitResult {
  stateRevision: number;
  localSequence: number;
  operationId: string;
  payloadSha256: string;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
}

function canonicalJson(value: unknown): string {
  const serialized = JSON.stringify(canonicalize(value));
  if (typeof serialized !== 'string') throw new Error('Value must be JSON-serializable.');
  return serialized;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Isolated POC only. This module is not wired into the POS request handlers.
 * State and outbox rows are committed in one SQLite transaction.
 */
export class LocalSqliteOutboxPoc {
  private readonly database: DatabaseSync;

  constructor(databasePath: string) {
    this.database = new DatabaseSync(databasePath, { timeout: 5000 });
    this.database.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS local_state (
        id TEXT PRIMARY KEY CHECK (id = 'primary'),
        revision INTEGER NOT NULL CHECK (revision >= 0),
        state_json TEXT NOT NULL,
        state_sha256 TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS device_sequences (
        tenant_id TEXT NOT NULL CHECK (length(tenant_id) > 0),
        device_id TEXT NOT NULL CHECK (length(device_id) > 0),
        next_sequence INTEGER NOT NULL CHECK (next_sequence >= 1),
        PRIMARY KEY (tenant_id, device_id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS outbox_operations (
        operation_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL CHECK (length(tenant_id) > 0),
        device_id TEXT NOT NULL CHECK (length(device_id) > 0),
        operation_type TEXT NOT NULL CHECK (length(operation_type) > 0),
        schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
        local_sequence INTEGER NOT NULL CHECK (local_sequence >= 1),
        payload_json TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'in_flight', 'acknowledged', 'conflict')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        cloud_receipt_json TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, device_id, local_sequence)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS outbox_pending_sequence_idx
        ON outbox_operations (status, tenant_id, device_id, local_sequence);

      PRAGMA user_version = 1;
    `);
  }

  commitMutation(nextState: unknown, operation: LocalOutboxOperationInput): LocalCommitResult {
    if (!operation.operationId?.trim()) throw new Error('operationId is required.');
    if (!operation.tenantId?.trim()) throw new Error('tenantId is required.');
    if (!operation.deviceId?.trim()) throw new Error('deviceId is required.');
    if (!operation.operationType?.trim()) throw new Error('operationType is required.');
    if (!Number.isSafeInteger(operation.schemaVersion) || operation.schemaVersion < 1) {
      throw new Error('schemaVersion must be a positive safe integer.');
    }

    const stateJson = canonicalJson(nextState);
    const stateHash = sha256(stateJson);
    const payloadJson = canonicalJson(operation.payload);
    const payloadHash = sha256(payloadJson);
    const now = operation.occurredAt || new Date().toISOString();

    this.database.exec('BEGIN IMMEDIATE');
    try {
      const currentState = this.database.prepare(
        "SELECT revision FROM local_state WHERE id = 'primary'",
      ).get() as { revision: number } | undefined;
      const stateRevision = (currentState?.revision || 0) + 1;

      this.database.prepare(`
        INSERT INTO local_state (id, revision, state_json, state_sha256, updated_at)
        VALUES ('primary', ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          revision = excluded.revision,
          state_json = excluded.state_json,
          state_sha256 = excluded.state_sha256,
          updated_at = excluded.updated_at
      `).run(stateRevision, stateJson, stateHash, now);

      const currentSequence = this.database.prepare(
        'SELECT next_sequence FROM device_sequences WHERE tenant_id = ? AND device_id = ?',
      ).get(operation.tenantId, operation.deviceId) as { next_sequence: number } | undefined;
      const localSequence = currentSequence?.next_sequence || 1;
      if (currentSequence) {
        this.database.prepare(
          'UPDATE device_sequences SET next_sequence = ? WHERE tenant_id = ? AND device_id = ?',
        ).run(localSequence + 1, operation.tenantId, operation.deviceId);
      } else {
        this.database.prepare(
          'INSERT INTO device_sequences (tenant_id, device_id, next_sequence) VALUES (?, ?, ?)',
        ).run(operation.tenantId, operation.deviceId, localSequence + 1);
      }

      this.database.prepare(`
        INSERT INTO outbox_operations (
          operation_id, tenant_id, device_id, operation_type, schema_version,
          local_sequence, payload_json, payload_sha256, status, attempts,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
      `).run(
        operation.operationId,
        operation.tenantId,
        operation.deviceId,
        operation.operationType,
        operation.schemaVersion,
        localSequence,
        payloadJson,
        payloadHash,
        now,
        now,
      );

      this.database.exec('COMMIT');
      return { stateRevision, localSequence, operationId: operation.operationId, payloadSha256: payloadHash };
    } catch (error) {
      try { this.database.exec('ROLLBACK'); } catch { /* retain original failure */ }
      throw error;
    }
  }

  getState<T = unknown>(): { revision: number; state: T; stateSha256: string } | null {
    const row = this.database.prepare(
      "SELECT revision, state_json, state_sha256 FROM local_state WHERE id = 'primary'",
    ).get() as { revision: number; state_json: string; state_sha256: string } | undefined;
    if (!row) return null;
    if (sha256(row.state_json) !== row.state_sha256) {
      throw new Error('Local SQLite state checksum mismatch.');
    }
    return { revision: row.revision, state: JSON.parse(row.state_json) as T, stateSha256: row.state_sha256 };
  }

  listOutbox(status?: LocalOutboxStatus): LocalOutboxOperation[] {
    const rows = status
      ? this.database.prepare(`
          SELECT * FROM outbox_operations WHERE status = ?
          ORDER BY tenant_id, device_id, local_sequence
        `).all(status)
      : this.database.prepare(`
          SELECT * FROM outbox_operations ORDER BY tenant_id, device_id, local_sequence
        `).all();
    return (rows as Array<Record<string, unknown>>).map((row) => {
      const payloadJson = String(row.payload_json);
      const payloadSha256 = String(row.payload_sha256);
      if (sha256(payloadJson) !== payloadSha256) {
        throw new Error(`Outbox payload checksum mismatch for operation ${String(row.operation_id)}.`);
      }
      return {
        operationId: String(row.operation_id),
        tenantId: String(row.tenant_id),
        deviceId: String(row.device_id),
        operationType: String(row.operation_type),
        schemaVersion: Number(row.schema_version),
        localSequence: Number(row.local_sequence),
        payload: JSON.parse(payloadJson),
        payloadSha256,
        status: String(row.status) as LocalOutboxStatus,
        attempts: Number(row.attempts),
        cloudReceipt: row.cloud_receipt_json ? JSON.parse(String(row.cloud_receipt_json)) : null,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      };
    });
  }

  markInFlight(operationId: string): boolean {
    const result = this.database.prepare(`
      UPDATE outbox_operations
         SET status = 'in_flight',
             attempts = attempts + 1,
             updated_at = ?
       WHERE operation_id = ? AND status IN ('pending', 'in_flight')
    `).run(new Date().toISOString(), operationId);
    return Number(result.changes) === 1;
  }

  acknowledge(operationId: string, cloudReceipt: unknown): boolean {
    const receipt = canonicalJson(cloudReceipt);
    const result = this.database.prepare(`
      UPDATE outbox_operations
         SET status = 'acknowledged',
             cloud_receipt_json = ?,
             updated_at = ?
       WHERE operation_id = ? AND status IN ('pending', 'in_flight')
    `).run(receipt, new Date().toISOString(), operationId);
    return Number(result.changes) === 1;
  }

  markConflict(operationId: string, reason: string): boolean {
    const result = this.database.prepare(`
      UPDATE outbox_operations
         SET status = 'conflict',
             last_error = ?,
             updated_at = ?
       WHERE operation_id = ? AND status IN ('pending', 'in_flight')
    `).run(reason.slice(0, 2000), new Date().toISOString(), operationId);
    return Number(result.changes) === 1;
  }

  diagnostics(): { journalMode: string; synchronous: number; foreignKeys: number; integrity: string; schemaVersion: number } {
    const journal = this.database.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    const synchronous = this.database.prepare('PRAGMA synchronous').get() as { synchronous: number };
    const foreignKeys = this.database.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    const integrity = this.database.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    const version = this.database.prepare('PRAGMA user_version').get() as { user_version: number };
    return {
      journalMode: journal.journal_mode,
      synchronous: synchronous.synchronous,
      foreignKeys: foreignKeys.foreign_keys,
      integrity: integrity.integrity_check,
      schemaVersion: version.user_version,
    };
  }

  close(): void {
    this.database.close();
  }
}
