import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applySqliteStockDelta } from '../server/sqlite-stock-store.ts';
import { openSqliteStockRuntime } from '../server/sqlite-stock-runtime.ts';

test('SQLite stock runtime creates its dedicated database under the supplied data directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akt-mm-stock-runtime-'));
  const dataDir = path.join(root, 'nested', 'app-data');
  let runtime: ReturnType<typeof openSqliteStockRuntime> | undefined;
  try {
    runtime = openSqliteStockRuntime(dataDir);
    assert.equal(runtime.databasePath, path.join(dataDir, 'stock.sqlite'));
    assert.equal(fs.existsSync(runtime.databasePath), true);
    const tables = runtime.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).all() as Array<{ name: string }>;
    assert.deepEqual(tables.map((row) => row.name), [
      'branch_stock_balances',
      'stock_batch_idempotency',
      'stock_idempotency',
      'stock_movements',
    ]);
  } finally {
    runtime?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('SQLite stock runtime preserves committed stock after close and reopen', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akt-mm-stock-persist-'));
  let first: ReturnType<typeof openSqliteStockRuntime> | undefined;
  let second: ReturnType<typeof openSqliteStockRuntime> | undefined;
  try {
    first = openSqliteStockRuntime(root);
    applySqliteStockDelta(first.db, {
      tenantId: 'tenant-a',
      locationId: 'main',
      productId: 'product-a',
      variantId: 'variant-a',
      delta: 8,
      requestId: 'runtime-opening-001',
      movementType: 'opening_stock',
      createdAt: '2026-12-15T10:00:00.000Z',
    });
    first.close();
    first = undefined;

    second = openSqliteStockRuntime(root);
    const row = second.db.prepare(
      'SELECT quantity FROM branch_stock_balances WHERE tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?',
    ).get('tenant-a', 'main', 'product-a', 'variant-a') as { quantity: number } | undefined;
    assert.equal(row?.quantity, 8);
    assert.equal(second.db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 1);
  } finally {
    first?.close();
    second?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('SQLite stock runtime rejects a blank data directory', () => {
  assert.throws(() => openSqliteStockRuntime('  '), /data directory is required/);
});
