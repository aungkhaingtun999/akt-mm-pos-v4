import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  applySqliteStockBatch,
  type SqliteStockBatchInput,
} from '../server/sqlite-stock-batch.ts';
import { initializeSqliteStockSchema } from '../server/sqlite-stock-store.ts';

function createDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  initializeSqliteStockSchema(db);
  return db;
}

function batch(overrides: Partial<SqliteStockBatchInput> = {}): SqliteStockBatchInput {
  return {
    tenantId: 'tenant-a',
    batchRequestId: 'batch-opening-001',
    movementType: 'opening_stock',
    lines: [
      { locationId: 'main', productId: 'product-a', variantId: 'variant-a', delta: 10 },
      { locationId: 'main', productId: 'product-b', variantId: 'variant-b', delta: 5 },
    ],
    referenceId: 'test',
    actorId: 'owner-a',
    createdAt: '2026-12-15T10:00:00.000Z',
    ...overrides,
  };
}

test('batch applies multiple balances and immutable movements atomically', () => {
  const db = createDb();
  try {
    const result = applySqliteStockBatch(db, batch());
    assert.equal(result.replayed, false);
    assert.equal(result.lines.length, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_batch_idempotency').get()?.count, 1);
  } finally { db.close(); }
});

test('duplicate batch lines aggregate by tenant/location/product/variant before applying', () => {
  const db = createDb();
  try {
    const result = applySqliteStockBatch(db, batch({
      lines: [
        { locationId: 'main', productId: 'product-a', variantId: 'variant-a', delta: 4 },
        { locationId: 'main', productId: 'product-a', variantId: 'variant-a', delta: 6 },
      ],
    }));
    assert.equal(result.lines.length, 1);
    assert.equal(result.lines[0].delta, 10);
    assert.equal(result.lines[0].quantityAfter, 10);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 1);
  } finally { db.close(); }
});

test('one insufficient line rolls back every balance, movement, and receipt', () => {
  const db = createDb();
  try {
    applySqliteStockBatch(db, batch());
    assert.throws(() => applySqliteStockBatch(db, batch({
      batchRequestId: 'batch-failed',
      movementType: 'sale',
      lines: [
        { locationId: 'main', productId: 'product-a', variantId: 'variant-a', delta: -2 },
        { locationId: 'main', productId: 'product-b', variantId: 'variant-b', delta: -99 },
      ],
    })), /Insufficient branch stock/);
    assert.equal(db.prepare("SELECT quantity FROM branch_stock_balances WHERE product_id = 'product-a'").get()?.quantity, 10);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_batch_idempotency').get()?.count, 1);
  } finally { db.close(); }
});

test('same batch request replays when equivalent lines arrive in a different order', () => {
  const db = createDb();
  try {
    const input = batch();
    const first = applySqliteStockBatch(db, input);
    const replay = applySqliteStockBatch(db, {
      ...input,
      lines: [...input.lines].reverse(),
    });
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.lines.map((line) => line.movementId), first.lines.map((line) => line.movementId));
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 2);
  } finally { db.close(); }
});

test('same batch request key with a different payload is rejected', () => {
  const db = createDb();
  try {
    applySqliteStockBatch(db, batch());
    assert.throws(() => applySqliteStockBatch(db, batch({
      lines: [{ locationId: 'main', productId: 'product-a', variantId: 'variant-a', delta: 11 }],
    })), /different stock batch/);
    assert.equal(db.prepare("SELECT quantity FROM branch_stock_balances WHERE product_id = 'product-a'").get()?.quantity, 10);
  } finally { db.close(); }
});

test('batch balances remain isolated across tenants and branches', () => {
  const db = createDb();
  try {
    applySqliteStockBatch(db, batch());
    applySqliteStockBatch(db, batch({
      tenantId: 'tenant-b',
      batchRequestId: 'tenant-b-batch',
      lines: [{ locationId: 'main', productId: 'product-a', variantId: 'variant-a', delta: 3 }],
    }));
    applySqliteStockBatch(db, batch({
      batchRequestId: 'branch-batch',
      lines: [{ locationId: 'branch-2', productId: 'product-a', variantId: 'variant-a', delta: 7 }],
    }));
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 4);
  } finally { db.close(); }
});

test('empty batches, invalid deltas, invalid timestamps, and aggregate overflow are rejected', () => {
  const db = createDb();
  try {
    assert.throws(() => applySqliteStockBatch(db, batch({ lines: [] })), /At least one/);
    assert.throws(() => applySqliteStockBatch(db, batch({ lines: [{ locationId: 'main', productId: 'p', variantId: 'v', delta: 0 }] })), /non-zero safe integer/);
    assert.throws(() => applySqliteStockBatch(db, batch({ createdAt: 'invalid' })), /valid stock movement timestamp/);
    assert.throws(() => applySqliteStockBatch(db, batch({ lines: [
      { locationId: 'main', productId: 'p', variantId: 'v', delta: Number.MAX_SAFE_INTEGER },
      { locationId: 'main', productId: 'p', variantId: 'v', delta: 1 },
    ] })), /safe integer range/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 0);
  } finally { db.close(); }
});
