import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SqlitePosDomainRepository, type SqliteCheckoutInput } from '../server/sqlite-pos-domain-repository.ts';

const baseSchema = readFileSync(new URL('./fixtures/pos-domain-schema-v1.sql', import.meta.url), 'utf8');
const extensionSchema = readFileSync(new URL('./fixtures/pos-domain-schema-v2-extension.sql', import.meta.url), 'utf8');
const now = '2026-12-21T00:00:00.000Z';

function database(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(baseSchema);
  db.exec(extensionSchema);
  db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').run('tenant-a', 'Tenant A', now);
  db.prepare(`
    INSERT INTO staff_members (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
    VALUES ('staff-a', 'tenant-a', 'Cashier A', 'cashier@example.invalid', 'hash-a', 'cashier', 1, '{}', ?)
  `).run(now);
  db.prepare(`
    INSERT INTO products (id, tenant_id, name, created_at) VALUES ('product-a', 'tenant-a', 'Product A', ?)
  `).run(now);
  db.prepare(`
    INSERT INTO product_variants (id, tenant_id, product_id, name)
    VALUES ('variant-a', 'tenant-a', 'product-a', 'Variant A')
  `).run();
  db.prepare(`
    INSERT INTO inventory_batches (id, tenant_id, product_id, variant_id,
      received_quantity_milli, remaining_quantity_milli, unit_cost_minor, received_at)
    VALUES ('batch-a', 'tenant-a', 'product-a', 'variant-a', 5000, 5000, 1000, ?)
  `).run(now);
  return db;
}

function input(overrides: Partial<SqliteCheckoutInput> = {}): SqliteCheckoutInput {
  return {
    tenantId: 'tenant-a',
    orderId: 'order-a',
    orderNumber: 'A-001',
    requestId: 'request-a',
    requestHash: 'hash-request-a',
    cashierStaffId: 'staff-a',
    cashierNameSnapshot: 'Cashier A',
    customerId: null,
    subtotalMinor: 5000,
    discountMinor: 0,
    taxMinor: 0,
    totalMinor: 5000,
    createdAt: now,
    lines: [{
      id: 'line-a',
      productId: 'product-a',
      variantId: 'variant-a',
      productNameSnapshot: 'Product A',
      variantNameSnapshot: 'Variant A',
      quantityMilli: 2000,
      unitPriceMinor: 2500,
      unitCostMinor: 1000,
      lineTotalMinor: 5000,
    }],
    ...overrides,
  };
}

test('atomic SQLite checkout consumes FIFO stock and writes order, ledger, idempotency and outbox together', () => {
  const db = database();
  try {
    const result = new SqlitePosDomainRepository(db).createCheckout(input());
    assert.deepEqual(result, { orderId: 'order-a', replayed: false });
    assert.equal((db.prepare("SELECT remaining_quantity_milli AS n FROM inventory_batches WHERE id='batch-a'").get() as {n:number}).n, 3000);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM order_lines WHERE order_id='order-a'").get() as {n:number}).n, 1);
    assert.equal((db.prepare("SELECT quantity_delta_milli AS n FROM item_ledger_entries WHERE order_id='order-a'").get() as {n:number}).n, -2000);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM checkout_requests WHERE order_id='order-a'").get() as {n:number}).n, 1);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM operational_sync_outbox WHERE aggregate_id='order-a'").get() as {n:number}).n, 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('same checkout request replays without consuming stock or duplicating financial records', () => {
  const db = database();
  try {
    const repository = new SqlitePosDomainRepository(db);
    repository.createCheckout(input());
    const replay = repository.createCheckout(input());
    assert.deepEqual(replay, { orderId: 'order-a', replayed: true });
    assert.equal((db.prepare("SELECT remaining_quantity_milli AS n FROM inventory_batches WHERE id='batch-a'").get() as {n:number}).n, 3000);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM orders").get() as {n:number}).n, 1);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM item_ledger_entries").get() as {n:number}).n, 1);
  } finally { db.close(); }
});

test('idempotency key cannot be reused with a different request fingerprint', () => {
  const db = database();
  try {
    const repository = new SqlitePosDomainRepository(db);
    repository.createCheckout(input());
    assert.throws(() => repository.createCheckout(input({ requestHash: 'different-hash' })), /different request payload/);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM orders").get() as {n:number}).n, 1);
  } finally { db.close(); }
});

test('insufficient inventory rolls back order, allocations, ledger, idempotency and outbox atomically', () => {
  const db = database();
  try {
    const repository = new SqlitePosDomainRepository(db);
    assert.throws(() => repository.createCheckout(input({
      lines: [{ ...input().lines[0], quantityMilli: 6000, lineTotalMinor: 15000 }],
      subtotalMinor: 15000,
      totalMinor: 15000,
    })), /Insufficient stock/);
    for (const table of ['orders', 'order_lines', 'inventory_batch_allocations', 'item_ledger_entries', 'checkout_requests', 'operational_sync_outbox']) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n:number}).n, 0, `${table} should roll back`);
    }
    assert.equal((db.prepare("SELECT remaining_quantity_milli AS n FROM inventory_batches WHERE id='batch-a'").get() as {n:number}).n, 5000);
  } finally { db.close(); }
});

test('checkout rejects inactive or cross-tenant cashier before committing an order', () => {
  const db = database();
  try {
    const repository = new SqlitePosDomainRepository(db);
    assert.throws(() => repository.createCheckout(input({ cashierStaffId: 'not-in-this-tenant' })), /Active cashier/);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM orders').get() as {n:number}).n, 0);
  } finally { db.close(); }
});
