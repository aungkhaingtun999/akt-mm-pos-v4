import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  applySqliteStockDelta,
  initializeSqliteStockSchema,
  type SqliteStockDelta,
} from '../server/sqlite-stock-store.ts';

function createDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  initializeSqliteStockSchema(db);
  return db;
}

function change(overrides: Partial<SqliteStockDelta> = {}): SqliteStockDelta {
  return {
    tenantId: 'tenant-a',
    locationId: 'location-main',
    productId: 'product-a',
    variantId: 'variant-a',
    delta: 10,
    requestId: 'request-opening-001',
    movementType: 'opening_stock',
    referenceId: 'migration-test',
    actorId: 'owner-a',
    createdAt: '2026-12-15T10:00:00.000Z',
    ...overrides,
  };
}

test('SQLite stock movement atomically creates balance, ledger, and idempotency receipt', () => {
  const db = createDb();
  try {
    const result = applySqliteStockDelta(db, change());
    assert.equal(result.quantityAfter, 10);
    assert.equal(result.replayed, false);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_idempotency').get()?.count, 1);
  } finally {
    db.close();
  }
});

test('replaying the same request returns the original result without double deduction', () => {
  const db = createDb();
  try {
    const input = change({ delta: -3, requestId: 'checkout-001', movementType: 'sale' });
    applySqliteStockDelta(db, change());
    const first = applySqliteStockDelta(db, input);
    const replay = applySqliteStockDelta(db, input);
    assert.equal(first.quantityAfter, 7);
    assert.equal(replay.quantityAfter, 7);
    assert.equal(replay.movementId, first.movementId);
    assert.equal(replay.replayed, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 2);
  } finally {
    db.close();
  }
});

test('same idempotency key with a different payload is rejected', () => {
  const db = createDb();
  try {
    applySqliteStockDelta(db, change());
    assert.throws(
      () => applySqliteStockDelta(db, change({ delta: 11 })),
      /different stock request/,
    );
    assert.equal(db.prepare('SELECT quantity FROM branch_stock_balances').get()?.quantity, 10);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 1);
  } finally {
    db.close();
  }
});

test('insufficient stock rolls back balance, movement, and idempotency receipt', () => {
  const db = createDb();
  try {
    applySqliteStockDelta(db, change());
    assert.throws(
      () => applySqliteStockDelta(db, change({ delta: -11, requestId: 'checkout-too-large', movementType: 'sale' })),
      /Insufficient branch stock/,
    );
    assert.equal(db.prepare('SELECT quantity FROM branch_stock_balances').get()?.quantity, 10);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_idempotency').get()?.count, 1);
  } finally {
    db.close();
  }
});

test('balances are isolated by tenant and branch composite key', () => {
  const db = createDb();
  try {
    applySqliteStockDelta(db, change());
    applySqliteStockDelta(db, change({
      tenantId: 'tenant-b',
      locationId: 'location-main',
      productId: 'product-b',
      variantId: 'variant-b',
      requestId: 'tenant-b-opening',
      delta: 4,
    }));
    applySqliteStockDelta(db, change({
      tenantId: 'tenant-a',
      locationId: 'location-second',
      requestId: 'branch-two-opening',
      delta: 6,
    }));
    const rows = db.prepare('SELECT tenant_id, location_id, quantity FROM branch_stock_balances ORDER BY tenant_id, location_id').all() as Array<{tenant_id: string; location_id: string; quantity: number}>;
    assert.deepEqual(rows.map((row) => ({ tenant_id: row.tenant_id, location_id: row.location_id, quantity: row.quantity })), [
      { tenant_id: 'tenant-a', location_id: 'location-main', quantity: 10 },
      { tenant_id: 'tenant-a', location_id: 'location-second', quantity: 6 },
      { tenant_id: 'tenant-b', location_id: 'location-main', quantity: 4 },
    ]);
  } finally {
    db.close();
  }
});

test('invalid stock deltas and timestamps are rejected before mutation', () => {
  const db = createDb();
  try {
    assert.throws(() => applySqliteStockDelta(db, change({ delta: 0 })), /non-zero safe integer/);
    assert.throws(() => applySqliteStockDelta(db, change({ delta: 1.2 })), /non-zero safe integer/);
    assert.throws(() => applySqliteStockDelta(db, change({ createdAt: 'invalid' })), /valid stock movement timestamp/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 0);
  } finally {
    db.close();
  }
});
