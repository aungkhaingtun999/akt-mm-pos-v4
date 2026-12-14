import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface SqliteStockDelta {
  tenantId: string;
  locationId: string;
  productId: string;
  variantId: string;
  delta: number;
  requestId: string;
  movementType: string;
  referenceId?: string;
  note?: string;
  actorId?: string;
  createdAt: string;
}

export interface SqliteStockResult {
  movementId: string;
  quantityAfter: number;
  replayed: boolean;
}

interface QuantityRow { quantity: number }
interface IdempotencyRow {
  request_hash: string;
  movement_id: string;
  quantity_after: number;
}

function required(value: string, label: string, maxLength = 160): void {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`${label} is required and must be at most ${maxLength} characters.`);
  }
}

function requestHash(input: SqliteStockDelta): string {
  return JSON.stringify({
    tenantId: input.tenantId,
    locationId: input.locationId,
    productId: input.productId,
    variantId: input.variantId,
    delta: input.delta,
    movementType: input.movementType,
    referenceId: input.referenceId ?? null,
    note: input.note ?? null,
    actorId: input.actorId ?? null,
  });
}

/**
 * Creates the local transactional stock tables. This is an additive schema
 * foundation only; it does not import legacy JSON balances or switch app routes.
 */
export function initializeSqliteStockSchema(db: DatabaseSync): void {
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS branch_stock_balances (
      tenant_id TEXT NOT NULL,
      location_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      variant_id TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity >= 0),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, location_id, product_id, variant_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS stock_movements (
      movement_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      location_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      variant_id TEXT NOT NULL,
      movement_type TEXT NOT NULL,
      quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
      quantity_after INTEGER NOT NULL CHECK (quantity_after >= 0),
      request_id TEXT NOT NULL,
      reference_id TEXT,
      note TEXT,
      actor_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (tenant_id, request_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS stock_idempotency (
      tenant_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      movement_id TEXT NOT NULL,
      quantity_after INTEGER NOT NULL CHECK (quantity_after >= 0),
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, request_id),
      FOREIGN KEY (movement_id) REFERENCES stock_movements(movement_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS stock_batch_idempotency (
      tenant_id TEXT NOT NULL,
      batch_request_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, batch_request_id)
    ) STRICT;
  `);
}

/**
 * Applies one branch stock movement atomically:
 * balance update + immutable movement + idempotency receipt commit together.
 * Caller must validate authenticated tenant/location/product ownership before
 * calling. All calls must use the same SQLite database file for local ordering.
 */
export function applySqliteStockDelta(
  db: DatabaseSync,
  input: SqliteStockDelta,
): SqliteStockResult {
  required(input.tenantId, 'Tenant ID');
  required(input.locationId, 'Location ID');
  required(input.productId, 'Product ID');
  required(input.variantId, 'Variant ID');
  required(input.requestId, 'Request ID', 128);
  required(input.movementType, 'Movement type', 64);
  if (!Number.isSafeInteger(input.delta) || input.delta === 0) {
    throw new Error('Stock delta must be a non-zero safe integer.');
  }
  if (!input.createdAt || Number.isNaN(Date.parse(input.createdAt))) {
    throw new Error('A valid stock movement timestamp is required.');
  }

  const hash = requestHash(input);
  db.exec('BEGIN IMMEDIATE;');
  try {
    const prior = db.prepare(`
      SELECT request_hash, movement_id, quantity_after
      FROM stock_idempotency
      WHERE tenant_id = ? AND request_id = ?
    `).get(input.tenantId, input.requestId) as IdempotencyRow | undefined;

    if (prior) {
      if (prior.request_hash !== hash) {
        throw new Error('Idempotency key was already used for a different stock request.');
      }
      db.exec('COMMIT;');
      return {
        movementId: prior.movement_id,
        quantityAfter: prior.quantity_after,
        replayed: true,
      };
    }

    const existing = db.prepare(`
      SELECT quantity FROM branch_stock_balances
      WHERE tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?
    `).get(input.tenantId, input.locationId, input.productId, input.variantId) as QuantityRow | undefined;
    const expectedQuantity = (existing?.quantity ?? 0) + input.delta;
    if (!Number.isSafeInteger(expectedQuantity) || expectedQuantity < 0) {
      throw new Error('Insufficient branch stock or invalid resulting balance.');
    }

    if (existing) {
      db.prepare(`
        UPDATE branch_stock_balances
        SET quantity = ?, updated_at = ?
        WHERE tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?
      `).run(
        expectedQuantity,
        input.createdAt,
        input.tenantId,
        input.locationId,
        input.productId,
        input.variantId,
      );
    } else {
      db.prepare(`
        INSERT INTO branch_stock_balances
          (tenant_id, location_id, product_id, variant_id, quantity, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        input.tenantId,
        input.locationId,
        input.productId,
        input.variantId,
        expectedQuantity,
        input.createdAt,
      );
    }
    const balance: QuantityRow = { quantity: expectedQuantity };

    const movementId = randomUUID();
    db.prepare(`
      INSERT INTO stock_movements (
        movement_id, tenant_id, location_id, product_id, variant_id,
        movement_type, quantity_delta, quantity_after, request_id,
        reference_id, note, actor_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      movementId,
      input.tenantId,
      input.locationId,
      input.productId,
      input.variantId,
      input.movementType,
      input.delta,
      balance.quantity,
      input.requestId,
      input.referenceId ?? null,
      input.note ?? null,
      input.actorId ?? null,
      input.createdAt,
    );

    db.prepare(`
      INSERT INTO stock_idempotency (
        tenant_id, request_id, request_hash, movement_id, quantity_after, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(input.tenantId, input.requestId, hash, movementId, balance.quantity, input.createdAt);

    db.exec('COMMIT;');
    return { movementId, quantityAfter: balance.quantity, replayed: false };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* preserve the original failure */ }
    throw error;
  }
}
