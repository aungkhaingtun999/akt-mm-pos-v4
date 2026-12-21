import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const baseSchema = readFileSync(new URL('./fixtures/pos-domain-schema-v1.sql', import.meta.url), 'utf8');
const extensionSchema = readFileSync(new URL('./fixtures/pos-domain-schema-v2-extension.sql', import.meta.url), 'utf8');
const now = '2026-12-21T00:00:00.000Z';

function database(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(baseSchema);
  db.exec(extensionSchema);
  return db;
}

function seedCore(db: DatabaseSync): void {
  db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').run('tenant-a', 'Tenant A', now);
  db.prepare(`
    INSERT INTO staff_members
      (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
    VALUES ('staff-a', 'tenant-a', 'Cashier A', 'a@example.invalid', 'hash-a', 'cashier', 1, '{}', ?)
  `).run(now);
  db.prepare(`
    INSERT INTO customers (id, tenant_id, name, phone, created_at)
    VALUES ('customer-a', 'tenant-a', 'Customer A', '09123456789', ?)
  `).run(now);
  db.prepare(`
    INSERT INTO products (id, tenant_id, name, created_at)
    VALUES ('product-a', 'tenant-a', 'Product A', ?)
  `).run(now);
  db.prepare(`
    INSERT INTO product_variants (id, tenant_id, product_id, name)
    VALUES ('variant-a', 'tenant-a', 'product-a', 'Variant A')
  `).run();
  db.prepare(`
    INSERT INTO orders
      (id, tenant_id, order_number, status, cashier_staff_id, customer_id, subtotal_minor, total_minor, created_at)
    VALUES ('order-a', 'tenant-a', 'A-001', 'paid', 'staff-a', 'customer-a', 5000, 5000, ?)
  `).run(now);
  db.prepare(`
    INSERT INTO order_lines
      (id, tenant_id, order_id, product_id, variant_id, product_name_snapshot,
       variant_name_snapshot, quantity_milli, unit_price_minor, unit_cost_minor, line_total_minor)
    VALUES ('line-a', 'tenant-a', 'order-a', 'product-a', 'variant-a',
       'Product A', 'Variant A', 2000, 2500, 1000, 5000)
  `).run();
}

test('v2 extension applies after v1 and creates missing POS operational domains', () => {
  const db = database();
  try {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{name:string}>).map(x => x.name);
    for (const name of [
      'expense_categories', 'expenses', 'refunds', 'refund_lines', 'held_tickets',
      'pricing_rules', 'rental_invoices', 'rental_invoice_lines', 'rental_invoice_payments',
      'checkout_requests', 'operational_sync_outbox',
    ]) assert.ok(names.includes(name), `missing ${name}`);
    assert.equal((db.prepare('PRAGMA foreign_keys').get() as {foreign_keys:number}).foreign_keys, 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('expense, refund and rental records reject cross-tenant actor or customer references', () => {
  const db = database();
  try {
    seedCore(db);
    db.prepare("INSERT INTO tenants (id, name, created_at) VALUES ('tenant-b', 'Tenant B', ?)").run(now);
    assert.throws(() => db.prepare(`
      INSERT INTO expenses (id, tenant_id, amount_minor, description, payment_method,
        recorded_by_staff_id, recorded_by_snapshot, occurred_at, created_at)
      VALUES ('expense-bad', 'tenant-b', 100, 'Wrong tenant', 'cash', 'staff-a', 'Cashier A', ?, ?)
    `).run(now, now), /FOREIGN KEY constraint failed/);
    assert.throws(() => db.prepare(`
      INSERT INTO refunds (id, tenant_id, order_id, refund_number, status, reason,
        subtotal_minor, tax_minor, total_minor, settlement_method, processed_by_staff_id,
        processed_by_snapshot, created_at)
      VALUES ('refund-bad', 'tenant-b', 'order-a', 'B-R1', 'completed', 'return',
        100, 0, 100, 'cash', 'staff-a', 'Cashier A', ?)
    `).run(now), /FOREIGN KEY constraint failed/);
    assert.throws(() => db.prepare(`
      INSERT INTO rental_invoices (id, tenant_id, invoice_number, customer_id, status,
        subtotal_minor, total_minor, created_by_staff_id, created_at)
      VALUES ('rental-bad', 'tenant-b', 'B-INV1', 'customer-a', 'issued', 100, 100, 'staff-a', ?)
    `).run(now), /FOREIGN KEY constraint failed/);
  } finally { db.close(); }
});

test('refund history is append-only and its line must belong to the same tenant order line', () => {
  const db = database();
  try {
    seedCore(db);
    db.prepare(`
      INSERT INTO refunds (id, tenant_id, order_id, refund_number, status, reason,
        subtotal_minor, tax_minor, total_minor, settlement_method, processed_by_staff_id,
        processed_by_snapshot, created_at)
      VALUES ('refund-a', 'tenant-a', 'order-a', 'A-R1', 'completed', 'Customer return',
        2500, 0, 2500, 'cash', 'staff-a', 'Cashier A', ?)
    `).run(now);
    db.prepare(`
      INSERT INTO refund_lines (id, tenant_id, refund_id, order_line_id, product_id,
        quantity_milli, unit_price_minor, refund_amount_minor, created_at)
      VALUES ('refund-line-a', 'tenant-a', 'refund-a', 'line-a', 'product-a', 1000, 2500, 2500, ?)
    `).run(now);
    assert.throws(() => db.prepare("UPDATE refunds SET total_minor=1 WHERE id='refund-a'").run(), /immutable/);
    assert.throws(() => db.prepare("DELETE FROM refund_lines WHERE id='refund-line-a'").run(), /retained/);
  } finally { db.close(); }
});

test('checkout idempotency key is unique per tenant and links to the committed order', () => {
  const db = database();
  try {
    seedCore(db);
    db.prepare(`
      INSERT INTO checkout_requests (id, tenant_id, request_id, request_hash, order_id, cashier_staff_id, created_at)
      VALUES ('checkout-a', 'tenant-a', 'request-1', 'sha256-a', 'order-a', 'staff-a', ?)
    `).run(now);
    assert.throws(() => db.prepare(`
      INSERT INTO checkout_requests (id, tenant_id, request_id, request_hash, order_id, cashier_staff_id, created_at)
      VALUES ('checkout-b', 'tenant-a', 'request-1', 'sha256-b', 'order-a', 'staff-a', ?)
    `).run(now), /UNIQUE constraint failed/);
    assert.equal((db.prepare("SELECT order_id FROM checkout_requests WHERE tenant_id='tenant-a' AND request_id='request-1'").get() as {order_id:string}).order_id, 'order-a');
  } finally { db.close(); }
});

test('held ticket JSON and pricing rule payloads are validated', () => {
  const db = database();
  try {
    seedCore(db);
    assert.throws(() => db.prepare(`
      INSERT INTO held_tickets (id, tenant_id, ticket_number, status, cashier_staff_id,
        cart_snapshot_json, created_at, updated_at)
      VALUES ('held-bad', 'tenant-a', 'H-1', 'held', 'staff-a', 'not-json', ?, ?)
    `).run(now, now), /CHECK constraint failed/);
    db.prepare(`
      INSERT INTO pricing_rules (id, tenant_id, name, rule_type, rule_payload_json,
        created_by_staff_id, created_at)
      VALUES ('price-a', 'tenant-a', 'Happy Hour', 'percentage_discount',
        '{"percent":10}', 'staff-a', ?)
    `).run(now);
  } finally { db.close(); }
});

test('sync outbox retains immutable event payload while allowing delivery bookkeeping', () => {
  const db = database();
  try {
    seedCore(db);
    db.prepare(`
      INSERT INTO operational_sync_outbox (id, tenant_id, event_id, aggregate_type,
        aggregate_id, event_type, payload_json, created_at)
      VALUES ('outbox-a', 'tenant-a', 'event-1', 'order', 'order-a', 'order.created', '{"orderId":"order-a"}', ?)
    `).run(now);
    db.prepare("UPDATE operational_sync_outbox SET attempt_count=attempt_count+1, last_error='network unavailable' WHERE id='outbox-a'").run();
    assert.throws(() => db.prepare("UPDATE operational_sync_outbox SET payload_json='{}' WHERE id='outbox-a'").run(), /immutable/);
    assert.throws(() => db.prepare("DELETE FROM operational_sync_outbox WHERE id='outbox-a'").run(), /retained/);
    const row = db.prepare("SELECT attempt_count, payload_json FROM operational_sync_outbox WHERE id='outbox-a'").get() as {attempt_count:number;payload_json:string};
    assert.equal(row.attempt_count, 1);
    assert.equal(row.payload_json, '{"orderId":"order-a"}');
  } finally { db.close(); }
});
