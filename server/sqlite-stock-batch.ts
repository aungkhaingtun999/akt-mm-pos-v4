import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface SqliteStockBatchLine {
  locationId: string;
  productId: string;
  variantId: string;
  delta: number;
}

export interface SqliteStockBatchInput {
  tenantId: string;
  batchRequestId: string;
  movementType: string;
  lines: readonly SqliteStockBatchLine[];
  referenceId?: string;
  note?: string;
  actorId?: string;
  createdAt: string;
}

export interface SqliteStockBatchLineResult extends SqliteStockBatchLine {
  movementId: string;
  quantityAfter: number;
}

export interface SqliteStockBatchResult {
  batchRequestId: string;
  lines: SqliteStockBatchLineResult[];
  replayed: boolean;
}

interface BatchReceiptRow { payload_hash: string; result_json: string }
interface BalanceRow { quantity: number }

function required(value: string, label: string, maxLength = 160): void {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`${label} is required and must be at most ${maxLength} characters.`);
  }
}

/**
 * Applies a complete stock batch in one local SQLite write transaction.
 * Duplicate stock keys are aggregated before validation. A failed line rolls
 * back every balance, movement, and batch receipt. This is local-database
 * atomicity only; it does not coordinate multiple devices or cloud databases.
 */
export function applySqliteStockBatch(
  db: DatabaseSync,
  input: SqliteStockBatchInput,
): SqliteStockBatchResult {
  required(input.tenantId, 'Tenant ID');
  required(input.batchRequestId, 'Batch request ID', 120);
  required(input.movementType, 'Movement type', 64);
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new Error('At least one stock batch line is required.');
  }
  if (!input.createdAt || Number.isNaN(Date.parse(input.createdAt))) {
    throw new Error('A valid stock movement timestamp is required.');
  }

  const totals = new Map<string, SqliteStockBatchLine>();
  for (const line of input.lines) {
    required(line?.locationId, 'Location ID');
    required(line?.productId, 'Product ID');
    required(line?.variantId, 'Variant ID');
    if (!Number.isSafeInteger(line.delta) || line.delta === 0) {
      throw new Error('Each stock batch delta must be a non-zero safe integer.');
    }
    const key = JSON.stringify([line.locationId, line.productId, line.variantId]);
    const prior = totals.get(key);
    const delta = (prior?.delta ?? 0) + line.delta;
    if (!Number.isSafeInteger(delta)) {
      throw new Error('Aggregated stock batch delta exceeds the safe integer range.');
    }
    totals.set(key, {
      locationId: line.locationId,
      productId: line.productId,
      variantId: line.variantId,
      delta,
    });
  }

  const normalized = [...totals.values()]
    .filter((line) => line.delta !== 0)
    .sort((a, b) => {
      const keyA = JSON.stringify([a.locationId, a.productId, a.variantId]);
      const keyB = JSON.stringify([b.locationId, b.productId, b.variantId]);
      // Use code-point ordering so the idempotency fingerprint is independent
      // of machine locale and Intl collation settings.
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    });
  if (normalized.length === 0) {
    throw new Error('Stock batch has no non-zero aggregated movements.');
  }

  const payloadHash = createHash('sha256').update(JSON.stringify({
    tenantId: input.tenantId,
    movementType: input.movementType,
    lines: normalized,
    createdAt: input.createdAt,
    referenceId: input.referenceId ?? null,
    note: input.note ?? null,
    actorId: input.actorId ?? null,
  })).digest('hex');

  db.exec('BEGIN IMMEDIATE;');
  try {
    const prior = db.prepare(`
      SELECT payload_hash, result_json
      FROM stock_batch_idempotency
      WHERE tenant_id = ? AND batch_request_id = ?
    `).get(input.tenantId, input.batchRequestId) as BatchReceiptRow | undefined;

    if (prior) {
      if (prior.payload_hash !== payloadHash) {
        throw new Error('Batch idempotency key was already used for a different stock batch.');
      }
      const result = JSON.parse(prior.result_json) as SqliteStockBatchResult;
      db.exec('COMMIT;');
      return { ...result, replayed: true };
    }

    const results: SqliteStockBatchLineResult[] = [];
    for (const line of normalized) {
      const existing = db.prepare(`
        SELECT quantity FROM branch_stock_balances
        WHERE tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?
      `).get(input.tenantId, line.locationId, line.productId, line.variantId) as BalanceRow | undefined;
      const quantityAfter = (existing?.quantity ?? 0) + line.delta;
      if (!Number.isSafeInteger(quantityAfter) || quantityAfter < 0) {
        throw new Error(
          `Insufficient branch stock or invalid resulting balance for product ${line.productId}, variant ${line.variantId}.`,
        );
      }

      if (existing) {
        db.prepare(`
          UPDATE branch_stock_balances SET quantity = ?, updated_at = ?
          WHERE tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?
        `).run(quantityAfter, input.createdAt, input.tenantId, line.locationId, line.productId, line.variantId);
      } else {
        db.prepare(`
          INSERT INTO branch_stock_balances
            (tenant_id, location_id, product_id, variant_id, quantity, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(input.tenantId, line.locationId, line.productId, line.variantId, quantityAfter, input.createdAt);
      }

      const movementId = randomUUID();
      db.prepare(`
        INSERT INTO stock_movements (
          movement_id, tenant_id, location_id, product_id, variant_id,
          movement_type, quantity_delta, quantity_after, request_id,
          reference_id, note, actor_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        movementId, input.tenantId, line.locationId, line.productId, line.variantId,
        input.movementType, line.delta, quantityAfter, `batch:${randomUUID()}`,
        input.referenceId ?? null, input.note ?? null, input.actorId ?? null, input.createdAt,
      );
      results.push({ ...line, movementId, quantityAfter });
    }

    const committedResult: SqliteStockBatchResult = {
      batchRequestId: input.batchRequestId,
      lines: results,
      replayed: false,
    };
    db.prepare(`
      INSERT INTO stock_batch_idempotency
        (tenant_id, batch_request_id, payload_hash, result_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(input.tenantId, input.batchRequestId, payloadHash, JSON.stringify(committedResult), input.createdAt);

    db.exec('COMMIT;');
    return committedResult;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* preserve original error */ }
    throw error;
  }
}
