import type { DatabaseSync } from 'node:sqlite';
import type { PosDatabase } from '../src/types/pos.ts';

export const POS_SQLITE_STATE_PAYLOAD_VERSION = 1;

export interface PosSqliteSnapshot {
  revision: number;
  payloadVersion: number;
  updatedAt: string;
  data: PosDatabase;
}

export class PosSqliteRevisionConflictError extends Error {
  constructor(expected: number, actual: number) {
    super(`POS SQLite revision conflict: expected ${expected}, found ${actual}.`);
    this.name = 'PosSqliteRevisionConflictError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validate the stable top-level PosDatabase contract without mutating or migrating it. */
function assertPosDatabaseSnapshot(value: unknown): asserts value is PosDatabase {
  if (!isRecord(value)) throw new TypeError('POS SQLite snapshot must be an object.');
  const requiredArrays = [
    'tenants', 'products', 'orders', 'tables', 'shifts', 'staff',
    'customers', 'creditTransactions', 'itemLedger',
    'inventoryApprovalRequests', 'expenses', 'heldTickets',
    'adminAuditLogs', 'rentalInvoices',
  ];
  for (const field of requiredArrays) {
    if (!Array.isArray(value[field])) {
      throw new TypeError(`POS SQLite snapshot field "${field}" must be an array.`);
    }
  }
  if (!isRecord(value.platformConfig)) {
    throw new TypeError('POS SQLite snapshot platformConfig must be an object.');
  }
  for (const field of [
    'locations', 'planDefinitions', 'inventoryBatches',
    'inventoryBatchAllocations', 'pricingRules', 'refundIdempotencyRecords',
  ]) {
    if (value[field] !== undefined && !Array.isArray(value[field])) {
      throw new TypeError(`POS SQLite snapshot field "${field}" must be an array when present.`);
    }
  }
}

/**
 * Versioned, whole-state snapshot adapter for the existing PosDatabase shape.
 *
 * This adapter is intentionally not wired into server.ts: it provides an
 * isolated SQLite persistence boundary with optimistic revision checks before
 * the application-wide runtime cutover. The single payload is committed
 * atomically; it is not a claim of normalized relational domain storage.
 */
export class PosSqliteStateStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  load(): PosSqliteSnapshot | null {
    const row = this.db.prepare(`
      SELECT
        m.state_revision AS revision,
        s.payload_version AS payload_version,
        s.payload_json AS payload_json,
        s.updated_at AS updated_at
      FROM app_metadata AS m
      JOIN pos_state AS s ON s.singleton_id = m.singleton_id
      WHERE m.singleton_id = 1
    `).get() as {
      revision: number;
      payload_version: number;
      payload_json: string | null;
      updated_at: string;
    } | undefined;

    if (!row) throw new Error('POS SQLite foundation metadata is missing.');
    if (row.payload_json === null) return null;
    if (row.payload_version !== POS_SQLITE_STATE_PAYLOAD_VERSION) {
      throw new Error(`Unsupported POS SQLite payload version: ${row.payload_version}.`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(row.payload_json);
    } catch {
      throw new Error('POS SQLite snapshot JSON is corrupt.');
    }
    assertPosDatabaseSnapshot(parsed);
    return {
      revision: row.revision,
      payloadVersion: row.payload_version,
      updatedAt: row.updated_at,
      data: parsed,
    };
  }

  /**
   * Atomically replaces the snapshot only when expectedRevision still matches.
   * Returns the committed revision. A stale writer never overwrites newer data.
   */
  save(data: PosDatabase, expectedRevision: number, updatedAt = new Date().toISOString()): number {
    assertPosDatabaseSnapshot(data);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Expected POS SQLite revision must be a non-negative safe integer.');
    }
    if (typeof updatedAt !== 'string' || Number.isNaN(Date.parse(updatedAt))) {
      throw new TypeError('POS SQLite updatedAt must be a valid timestamp.');
    }

    let serialized: string;
    try {
      serialized = JSON.stringify(data);
    } catch {
      throw new TypeError('POS SQLite snapshot could not be serialized.');
    }
    if (typeof serialized !== 'string') {
      throw new TypeError('POS SQLite snapshot could not be serialized.');
    }

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const current = this.db.prepare(
        'SELECT state_revision FROM app_metadata WHERE singleton_id = 1',
      ).get() as { state_revision: number } | undefined;
      if (!current) throw new Error('POS SQLite metadata row is missing.');
      if (current.state_revision !== expectedRevision) {
        throw new PosSqliteRevisionConflictError(expectedRevision, current.state_revision);
      }

      const nextRevision = expectedRevision + 1;
      const updated = this.db.prepare(`
        UPDATE pos_state
        SET payload_version = ?, payload_json = ?, updated_at = ?
        WHERE singleton_id = 1
      `).run(POS_SQLITE_STATE_PAYLOAD_VERSION, serialized, updatedAt);
      if (Number(updated.changes) !== 1) {
        throw new Error('POS SQLite state row is missing; refusing a partial save.');
      }

      const metadata = this.db.prepare(`
        UPDATE app_metadata SET state_revision = ?
        WHERE singleton_id = 1 AND state_revision = ?
      `).run(nextRevision, expectedRevision);
      if (Number(metadata.changes) !== 1) {
        throw new PosSqliteRevisionConflictError(expectedRevision, current.state_revision);
      }
      this.db.exec('COMMIT;');
      return nextRevision;
    } catch (error) {
      try { this.db.exec('ROLLBACK;'); } catch { /* retain original failure */ }
      throw error;
    }
  }
}
