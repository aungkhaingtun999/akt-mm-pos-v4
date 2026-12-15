import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migrations = [
  '0001_core_foundation.sql',
  '0002_staff_shifts_approvals_pricing.sql',
  '0003_finance_audit_and_platform.sql',
  '0004_locations_and_plan_catalog.sql',
  '0005_json_migration_compatibility.sql',
].map((name) => readFileSync(new URL(`../server/sqlite/migrations/${name}`, import.meta.url), 'utf8'));

function createDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const sql of migrations) db.exec(sql);
  db.prepare(`
    INSERT INTO tenants (
      id, name, business_mode, plan_tier, status, expires_at,
      sales_channel_id, stock_location_id, created_at
    ) VALUES ('tenant-A', 'Tenant A', 'retail', 'starter', 'active',
              '2027-12-31T00:00:00.000Z', 'channel-A', 'location-A',
              '2026-12-15T00:00:00.000Z')
  `).run();
  db.prepare(`
    INSERT INTO orders (
      id, tenant_id, display_id, sales_channel_id, customer_name,
      business_mode, status, payment_method, subtotal_minor, total_minor, created_at
    ) VALUES ('order-A', 'tenant-A', 'ORD-A', 'channel-A', 'Walk-in',
              'retail', 'partial_refund', 'cash', 10000, 8000,
              '2026-12-15T00:00:00.000Z')
  `).run();
  return db;
}

test('tenant custom limits and feature flags are preserved as durable migration fields', () => {
  const db = createDatabase();
  try {
    db.prepare(`
      UPDATE tenants
      SET custom_max_products = 125, custom_max_staff = 7,
          feature_flags_json = '{"retailMode":true,"restaurantMode":false,"fashionMode":false,"receiptPrinting":true,"staffRbac":true}'
      WHERE id = 'tenant-A'
    `).run();
    const row = db.prepare(`
      SELECT custom_max_products, custom_max_staff, feature_flags_json
      FROM tenants WHERE id = 'tenant-A'
    `).get() as { custom_max_products: number; custom_max_staff: number; feature_flags_json: string };
    assert.equal(row.custom_max_products, 125);
    assert.equal(row.custom_max_staff, 7);
    assert.deepEqual(JSON.parse(row.feature_flags_json), {
      retailMode: true, restaurantMode: false, fashionMode: false,
      receiptPrinting: true, staffRbac: true,
    });
    assert.throws(() => {
      db.prepare("UPDATE tenants SET feature_flags_json = '[true]' WHERE id = 'tenant-A'").run();
    }, /CHECK constraint failed/u);
    assert.throws(() => {
      db.prepare("UPDATE tenants SET custom_max_staff = -1 WHERE id = 'tenant-A'").run();
    }, /CHECK constraint failed/u);
  } finally {
    db.close();
  }
});

test('order refunded-item snapshots survive without flattening historical item identity', () => {
  const db = createDatabase();
  try {
    const refundedItems = [
      { productId: 'p-1', variantId: 'v-1', title: 'Tea', variantTitle: 'Bottle', quantity: 1, amountMmk: 3200, restocked: true },
      { productId: 'p-2', variantId: 'v-2', title: 'Snack', variantTitle: 'Tin', quantity: 0.5, amountMmk: 2750, restocked: false },
    ];
    db.prepare("UPDATE orders SET refunded_items_json = ? WHERE id = 'order-A'")
      .run(JSON.stringify(refundedItems));
    const row = db.prepare("SELECT refunded_items_json FROM orders WHERE id = 'order-A'")
      .get() as { refunded_items_json: string };
    assert.deepEqual(JSON.parse(row.refunded_items_json), refundedItems);
    assert.throws(() => {
      db.prepare("UPDATE orders SET refunded_items_json = '{bad json}' WHERE id = 'order-A'").run();
    }, /CHECK constraint failed/u);
    assert.throws(() => {
      db.prepare("UPDATE orders SET refunded_items_json = '{}' WHERE id = 'order-A'").run();
    }, /CHECK constraint failed/u);
  } finally {
    db.close();
  }
});

test('legacy order rows receive an empty refunded-item array by default', () => {
  const db = createDatabase();
  try {
    const row = db.prepare("SELECT refunded_items_json FROM orders WHERE id = 'order-A'")
      .get() as { refunded_items_json: string };
    assert.deepEqual(JSON.parse(row.refunded_items_json), []);
  } finally {
    db.close();
  }
});
