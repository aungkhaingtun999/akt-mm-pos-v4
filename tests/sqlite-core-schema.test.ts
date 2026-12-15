import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migrationFiles = [
  '0001_core_foundation.sql',
  '0002_staff_shifts_approvals_pricing.sql',
  '0003_finance_audit_and_platform.sql',
  '0004_locations_and_plan_catalog.sql',
  '0005_json_migration_compatibility.sql',
];

function createDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const name of migrationFiles) {
    db.exec(readFileSync(new URL(`../server/sqlite/migrations/${name}`, import.meta.url), 'utf8'));
  }
  return db;
}

function seedTenant(db: DatabaseSync, id: string): void {
  db.prepare(`
    INSERT INTO tenants (
      id, name, business_mode, plan_tier, status, expires_at,
      sales_channel_id, stock_location_id, created_at
    ) VALUES (?, ?, 'retail', 'starter', 'active', '2027-12-31T00:00:00.000Z',
              'channel-1', 'location-1', '2026-12-15T00:00:00.000Z')
  `).run(id, id);
}

function seedProduct(db: DatabaseSync, tenantId: string, productId: string, variantId: string): void {
  db.prepare(`
    INSERT INTO products (id, tenant_id, title, handle, category, created_at)
    VALUES (?, ?, 'Test Product', 'test-product', 'General', '2026-12-15T00:00:00.000Z')
  `).run(productId, tenantId);
  db.prepare(`
    INSERT INTO product_variants (
      id, tenant_id, product_id, title, sku, price_minor, cost_minor, inventory_qty
    ) VALUES (?, ?, ?, 'Default', 'SKU-1', 10000, 5000, '10')
  `).run(variantId, tenantId, productId);
}

function seedCustomer(db: DatabaseSync, tenantId: string, customerId: string): void {
  db.prepare(`
    INSERT INTO customers (id, tenant_id, name, phone, created_at)
    VALUES (?, ?, 'Test Customer', '0912345678', '2026-12-15T00:00:00.000Z')
  `).run(customerId, tenantId);
}

function seedOrder(db: DatabaseSync, tenantId: string, orderId: string, customerId: string): void {
  db.prepare(`
    INSERT INTO orders (
      id, tenant_id, display_id, sales_channel_id, customer_id, customer_name,
      business_mode, status, payment_method, subtotal_minor, total_minor, created_at
    ) VALUES (?, ?, 'ORD-001', 'channel-1', ?, 'Test Customer',
              'retail', 'completed', 'cash', 10000, 10000, '2026-12-15T00:00:00.000Z')
  `).run(orderId, tenantId, customerId);
}

test('SQLite migrations apply and enable foreign keys', () => {
  const db = createDatabase();
  try {
    const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    const tables = db.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
    `).all() as Array<{ name: string }>;
    assert.equal(fk.foreign_keys, 1);
    assert.ok(tables.some((row) => row.name === 'outbox_operations'));
    assert.ok(tables.some((row) => row.name === 'refund_idempotency_receipts'));
    assert.ok(tables.some((row) => row.name === 'item_ledger'));
  } finally {
    db.close();
  }
});

test('tenant composite foreign keys reject cross-tenant order and variant links', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedTenant(db, 'tenant-B');
    seedProduct(db, 'tenant-A', 'product-A', 'variant-A');
    seedCustomer(db, 'tenant-B', 'customer-B');

    assert.throws(() => seedOrder(db, 'tenant-A', 'order-invalid', 'customer-B'), /FOREIGN KEY constraint failed/u);

    seedCustomer(db, 'tenant-A', 'customer-A');
    seedOrder(db, 'tenant-A', 'order-A', 'customer-A');
    assert.throws(() => {
      db.prepare(`
        INSERT INTO order_items (
          id, tenant_id, order_id, product_id, variant_id,
          title_snapshot, variant_title_snapshot, quantity,
          unit_price_minor, total_minor
        ) VALUES ('item-invalid', 'tenant-B', 'order-A', 'product-A', 'variant-A',
                  'Product', 'Variant', '1', 10000, 10000)
      `).run();
    }, /FOREIGN KEY constraint failed/u);
  } finally {
    db.close();
  }
});

test('order items retain sale-time price and cost snapshots', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedProduct(db, 'tenant-A', 'product-A', 'variant-A');
    seedCustomer(db, 'tenant-A', 'customer-A');
    seedOrder(db, 'tenant-A', 'order-A', 'customer-A');

    db.prepare(`
      INSERT INTO order_items (
        id, tenant_id, order_id, product_id, variant_id,
        title_snapshot, variant_title_snapshot, quantity,
        unit_price_minor, unit_cost_minor, total_minor
      ) VALUES ('item-A', 'tenant-A', 'order-A', 'product-A', 'variant-A',
                'Sale-time Product', 'Sale-time Variant', '2', 12500, 7000, 25000)
    `).run();

    const row = db.prepare('SELECT unit_price_minor, unit_cost_minor, total_minor FROM order_items WHERE id = ?')
      .get('item-A') as { unit_price_minor: number; unit_cost_minor: number; total_minor: number };
    assert.deepEqual({ ...row }, { unit_price_minor: 12500, unit_cost_minor: 7000, total_minor: 25000 });
  } finally {
    db.close();
  }
});

test('stock and credit ledgers are append-only', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedProduct(db, 'tenant-A', 'product-A', 'variant-A');
    seedCustomer(db, 'tenant-A', 'customer-A');
    seedOrder(db, 'tenant-A', 'order-A', 'customer-A');

    db.prepare(`
      INSERT INTO item_ledger (
        id, tenant_id, product_id, product_title_snapshot, variant_id,
        variant_title_snapshot, entry_type, quantity_delta, balance_after,
        actor_name, created_at
      ) VALUES ('ledger-A', 'tenant-A', 'product-A', 'Product', 'variant-A',
                'Variant', 'sale', '-1', '9', 'Cashier', '2026-12-15T00:00:00.000Z')
    `).run();

    db.prepare(`
      INSERT INTO credit_transactions (
        id, tenant_id, customer_id, customer_name_snapshot, transaction_type,
        amount_minor, balance_after_minor, note, recorded_by, created_at
      ) VALUES ('credit-A', 'tenant-A', 'customer-A', 'Customer', 'credit_sale',
                5000, 5000, 'Test credit', 'Cashier', '2026-12-15T00:00:00.000Z')
    `).run();

    assert.throws(() => db.prepare("UPDATE item_ledger SET note = 'changed' WHERE id = 'ledger-A'").run(), /append-only/u);
    assert.throws(() => db.prepare("DELETE FROM credit_transactions WHERE id = 'credit-A'").run(), /append-only/u);
  } finally {
    db.close();
  }
});

test('outbox operation IDs and device sequence are unique and terminal states cannot reopen', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    db.prepare("INSERT INTO device_sequences (tenant_id, device_id, next_sequence) VALUES ('tenant-A', 'device-A', 2)").run();

    const insert = db.prepare(`
      INSERT INTO outbox_operations (
        operation_id, tenant_id, device_id, local_sequence, operation_type,
        schema_version, payload_json, payload_sha256, status, occurred_at,
        created_at, updated_at
      ) VALUES (?, 'tenant-A', 'device-A', ?, 'sale.create', 1, '{}',
                'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                ?, '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z',
                '2026-12-15T00:00:00.000Z')
    `);

    insert.run('op-A', 1, 'pending');
    assert.throws(() => insert.run('op-B', 1, 'pending'), /UNIQUE constraint failed/u);
    db.prepare("UPDATE outbox_operations SET status = 'acknowledged' WHERE operation_id = 'op-A'").run();
    assert.throws(() => db.prepare("UPDATE outbox_operations SET status = 'pending' WHERE operation_id = 'op-A'").run(), /terminal outbox operation/u);
  } finally {
    db.close();
  }
});

test('money columns reject floating-point values', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    assert.throws(() => {
      db.prepare(`
        INSERT INTO customers (id, tenant_id, name, total_spent_minor, created_at)
        VALUES ('customer-float', 'tenant-A', 'Float', 12.34, '2026-12-15T00:00:00.000Z')
      `).run();
    }, /cannot store REAL value in INTEGER column|cannot store REAL in INTEGER/u);
  } finally {
    db.close();
  }
});


test('refund receipts are tenant-linked, unique and immutable', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedTenant(db, 'tenant-B');
    seedProduct(db, 'tenant-A', 'product-A', 'variant-A');
    seedCustomer(db, 'tenant-A', 'customer-A');
    seedOrder(db, 'tenant-A', 'order-A', 'customer-A');

    const insert = db.prepare(`
      INSERT INTO refund_idempotency_receipts (
        tenant_id, request_id, order_id, request_fingerprint,
        response_json, refund_amount_minor, created_at
      ) VALUES (?, ?, ?, ?, '{}', 5000, '2026-12-15T00:00:00.000Z')
    `);
    insert.run('tenant-A', 'request-A', 'order-A', 'fingerprint-A');
    assert.throws(
      () => insert.run('tenant-A', 'request-A', 'order-A', 'different-fingerprint'),
      /UNIQUE constraint failed/u,
    );
    assert.throws(
      () => insert.run('tenant-B', 'request-B', 'order-A', 'fingerprint-B'),
      /FOREIGN KEY constraint failed/u,
    );
    assert.throws(
      () => db.prepare("UPDATE refund_idempotency_receipts SET request_fingerprint = 'changed' WHERE request_id = 'request-A'").run(),
      /immutable/u,
    );
  } finally {
    db.close();
  }
});
