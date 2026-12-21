import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const schema = readFileSync(new URL('./fixtures/pos-domain-schema-v1.sql', import.meta.url), 'utf8');

function database(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  return db;
}

function seedTenantAndStaff(db: DatabaseSync, tenantId = 'tenant-a', staffId = 'stf-original'): void {
  db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').run(tenantId, 'Tenant A', '2026-12-19T00:00:00.000Z');
  db.prepare(`
    INSERT INTO staff_members
      (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
    VALUES (?, ?, 'Cashier A', 'cashier@example.invalid', 'hash-byte-for-byte', 'cashier', 1, '{"requestCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
  `).run(staffId, tenantId);
}

function seedCustomer(db: DatabaseSync, tenantId = 'tenant-a', customerId = 'customer-a'): void {
  db.prepare(`
    INSERT INTO customers (id, tenant_id, name, phone, loyalty_points, total_spent_minor,
      visit_count, credit_balance_minor, created_at)
    VALUES (?, ?, 'Customer A', '09123456789', 0, 0, 0, 0, '2026-12-19T00:00:00.000Z')
  `).run(customerId, tenantId);
}

function seedCatalog(db: DatabaseSync, tenantId = 'tenant-a'): void {
  db.prepare('INSERT INTO products (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)').run('product-a', tenantId, 'Tea', '2026-12-19T00:00:00.000Z');
  db.prepare('INSERT INTO product_variants (id, tenant_id, product_id, name) VALUES (?, ?, ?, ?)').run('variant-a', tenantId, 'product-a', 'Large');
}

function seedOrder(db: DatabaseSync, tenantId = 'tenant-a', orderId = 'order-a'): void {
  db.prepare(`
    INSERT INTO orders
      (id, tenant_id, order_number, status, cashier_staff_id, subtotal_minor, total_minor, created_at)
    VALUES (?, ?, ?, 'paid', 'stf-original', 2500, 2500, '2026-12-19T00:00:00.000Z')
  `).run(orderId, tenantId, orderId);
}

test('test-only normalized schema creates tenant-safe core domain tables', () => {
  const db = database();
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>;
    for (const expected of [
      'tenants', 'staff_members', 'staff_signin_identities', 'customers', 'credit_transactions', 'products',
      'product_variants', 'orders', 'order_lines', 'inventory_batches',
      'inventory_batch_allocations', 'item_ledger_entries',
    ]) assert.ok(tables.some((row) => row.name === expected), `missing table: ${expected}`);
    assert.equal((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
  } finally {
    db.close();
  }
});

test('composite tenant foreign keys reject cross-tenant staff and order references', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').run('tenant-b', 'Tenant B', '2026-12-19T00:00:00.000Z');
    assert.throws(() => db.prepare(`
      INSERT INTO orders
        (id, tenant_id, order_number, status, cashier_staff_id, subtotal_minor, total_minor, created_at)
      VALUES ('bad-order', 'tenant-b', 'B-1', 'paid', 'stf-original', 100, 100, '2026-12-19T00:00:00.000Z')
    `).run(), /FOREIGN KEY constraint failed/);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM orders').get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});

test('Sign-In ID mapping and revocation preserve internal Staff ID, password hash and order history', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedOrder(db);
    db.prepare(`
      INSERT INTO staff_signin_identities
        (identity_id, sign_in_id, tenant_id, staff_id, format_version, assigned_at)
      VALUES ('identity-1', 'ABCX000011', 'tenant-a', 'stf-original', 1, '2026-12-19T00:00:00.000Z')
    `).run();

    const before = db.prepare('SELECT id, password_hash FROM staff_members WHERE id = ?').get('stf-original') as { id: string; password_hash: string };
    db.prepare("UPDATE staff_signin_identities SET status = 'revoked', revoked_at = ? WHERE identity_id = ?")
      .run('2026-12-19T01:00:00.000Z', 'identity-1');

    const after = db.prepare('SELECT id, password_hash FROM staff_members WHERE id = ?').get('stf-original') as { id: string; password_hash: string };
    const order = db.prepare('SELECT cashier_staff_id FROM orders WHERE id = ?').get('order-a') as { cashier_staff_id: string };
    assert.deepEqual(after, before);
    assert.equal(after.id, 'stf-original');
    assert.equal(after.password_hash, 'hash-byte-for-byte');
    assert.equal(order.cashier_staff_id, 'stf-original');
    assert.throws(() => db.prepare("UPDATE staff_members SET id = 'new-id' WHERE id = 'stf-original'").run(), /immutable/);
    assert.throws(() => db.prepare("DELETE FROM staff_members WHERE id = 'stf-original'").run(), /deactivate/);
  } finally {
    db.close();
  }
});

test('Sign-In ID mappings are unique, immutable and permanently retained after revocation', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-second', 'tenant-a', 'Cashier B', 'cashier-b@example.invalid',
              'second-hash', 'cashier', 1, '{}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO staff_signin_identities
        (identity_id, sign_in_id, tenant_id, staff_id, format_version, assigned_at)
      VALUES ('identity-original', 'ABCX000011', 'tenant-a', 'stf-original', 1,
              '2026-12-19T00:00:00.000Z')
    `).run();

    assert.throws(() => db.prepare(`
      INSERT INTO staff_signin_identities
        (identity_id, sign_in_id, tenant_id, staff_id, format_version, assigned_at)
      VALUES ('identity-duplicate-code', 'ABCX000011', 'tenant-a', 'stf-second', 1,
              '2026-12-19T00:01:00.000Z')
    `).run(), /UNIQUE constraint failed/);

    assert.throws(() => db.prepare(`
      INSERT INTO staff_signin_identities
        (identity_id, sign_in_id, tenant_id, staff_id, format_version, assigned_at)
      VALUES ('identity-duplicate-staff', 'ABCX000012', 'tenant-a', 'stf-original', 1,
              '2026-12-19T00:02:00.000Z')
    `).run(), /UNIQUE constraint failed/);

    assert.throws(() => db.prepare(`
      UPDATE staff_signin_identities SET sign_in_id = 'ABCX000099'
      WHERE identity_id = 'identity-original'
    `).run(), /Sign-In identity keys are immutable/);

    assert.throws(() => db.prepare(`
      DELETE FROM staff_signin_identities WHERE identity_id = 'identity-original'
    `).run(), /Sign-In identity mappings are permanent/);

    db.prepare(`
      UPDATE staff_signin_identities SET status = 'revoked', revoked_at = ?
      WHERE identity_id = 'identity-original'
    `).run('2026-12-19T01:00:00.000Z');

    assert.throws(() => db.prepare(`
      INSERT INTO staff_signin_identities
        (identity_id, sign_in_id, tenant_id, staff_id, format_version, assigned_at)
      VALUES ('identity-reuse-code', 'ABCX000011', 'tenant-a', 'stf-second', 1,
              '2026-12-19T01:01:00.000Z')
    `).run(), /UNIQUE constraint failed/);

    const retained = db.prepare(`
      SELECT sign_in_id, staff_id, status, revoked_at
      FROM staff_signin_identities WHERE identity_id = 'identity-original'
    `).get() as { sign_in_id: string; staff_id: string; status: string; revoked_at: string };
    assert.deepEqual({ ...retained }, {
      sign_in_id: 'ABCX000011',
      staff_id: 'stf-original',
      status: 'revoked',
      revoked_at: '2026-12-19T01:00:00.000Z',
    });
  } finally {
    db.close();
  }
});

test('product variants, orders, batches and allocations cannot cross tenant boundaries', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    seedOrder(db);
    db.prepare(`
      INSERT INTO order_lines
        (id, tenant_id, order_id, product_id, variant_id, product_name_snapshot,
         variant_name_snapshot, quantity_milli, unit_price_minor, unit_cost_minor, line_total_minor)
      VALUES ('line-a', 'tenant-a', 'order-a', 'product-a', 'variant-a', 'Tea',
              'Large', 1000, 2500, 1000, 2500)
    `).run();
    db.prepare(`
      INSERT INTO inventory_batches
        (id, tenant_id, product_id, variant_id, received_quantity_milli,
         remaining_quantity_milli, unit_cost_minor, received_at)
      VALUES ('batch-a', 'tenant-a', 'product-a', 'variant-a', 5000, 4000, 1000, '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_batch_allocations
        (id, tenant_id, order_line_id, product_id, batch_id, quantity_milli, unit_cost_minor, extended_cost_minor, created_at)
      VALUES ('allocation-a', 'tenant-a', 'line-a', 'product-a', 'batch-a', 1000, 1000, 1000, '2026-12-19T00:00:00.000Z')
    `).run();

    db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').run('tenant-b', 'Tenant B', '2026-12-19T00:00:00.000Z');
    assert.throws(() => db.prepare(`
      INSERT INTO inventory_batch_allocations
        (id, tenant_id, order_line_id, product_id, batch_id, quantity_milli, unit_cost_minor, extended_cost_minor, created_at)
      VALUES ('bad-allocation', 'tenant-b', 'line-a', 'product-a', 'batch-a', 1000, 1000, 1000, '2026-12-19T00:00:00.000Z')
    `).run(), /FOREIGN KEY constraint failed/);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM inventory_batch_allocations').get() as { count: number }).count, 1);
  } finally {
    db.close();
  }
});

test('customer credit history is tenant-scoped, integer-valued and immutable', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCustomer(db);
    db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').run('tenant-b', 'Tenant B', '2026-12-19T00:00:00.000Z');
    seedOrder(db);
    db.prepare(`
      INSERT INTO credit_transactions
        (id, tenant_id, customer_id, customer_name_snapshot, transaction_type,
         amount_minor, balance_after_minor, order_id, order_display_id, note,
         recorded_by_snapshot, created_at)
      VALUES ('credit-a', 'tenant-a', 'customer-a', 'Customer A', 'credit_sale',
              2500, 2500, 'order-a', 'ORD-001', 'Sale on credit', 'Cashier A',
              '2026-12-19T00:00:00.000Z')
    `).run();

    assert.throws(() => db.prepare(`
      INSERT INTO credit_transactions
        (id, tenant_id, customer_id, customer_name_snapshot, transaction_type,
         amount_minor, balance_after_minor, note, recorded_by_snapshot, created_at)
      VALUES ('cross-tenant-credit', 'tenant-b', 'customer-a', 'Customer A', 'repayment',
              500, 2000, 'wrong tenant', 'Cashier A', '2026-12-19T01:00:00.000Z')
    `).run(), /FOREIGN KEY constraint failed/);

    assert.throws(() => db.prepare(`
      INSERT INTO credit_transactions
        (id, tenant_id, customer_id, customer_name_snapshot, transaction_type,
         amount_minor, balance_after_minor, note, recorded_by_snapshot, created_at)
      VALUES ('fractional-credit', 'tenant-a', 'customer-a', 'Customer A', 'repayment',
              12.5, 2487, 'fractional', 'Cashier A', '2026-12-19T01:00:00.000Z')
    `).run(), /cannot store REAL value in INTEGER column|cannot store REAL/);

    assert.throws(() => db.prepare(`
      UPDATE credit_transactions SET balance_after_minor = 0 WHERE id = 'credit-a'
    `).run(), /credit transaction history is immutable/);
    assert.throws(() => db.prepare(`
      DELETE FROM credit_transactions WHERE id = 'credit-a'
    `).run(), /credit transaction history is retained/);

    const retained = db.prepare(`
      SELECT customer_id, amount_minor, balance_after_minor, order_id
      FROM credit_transactions WHERE id = 'credit-a'
    `).get() as { customer_id: string; amount_minor: number; balance_after_minor: number; order_id: string };
    assert.deepEqual({ ...retained }, {
      customer_id: 'customer-a', amount_minor: 2500, balance_after_minor: 2500, order_id: 'order-a',
    });
  } finally {
    db.close();
  }
});

test('money and quantity columns reject floating point values', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    seedOrder(db);
    assert.throws(() => db.prepare(`
      INSERT INTO order_lines
        (id, tenant_id, order_id, product_id, product_name_snapshot, quantity_milli,
         unit_price_minor, unit_cost_minor, line_total_minor)
      VALUES ('fractional-line', 'tenant-a', 'order-a', 'product-a', 'Tea', 1000, 12.5, 10, 12)
    `).run(), /cannot store REAL value in INTEGER column|cannot store REAL/);
    assert.throws(() => db.prepare(`
      INSERT INTO order_lines
        (id, tenant_id, order_id, product_id, product_name_snapshot, quantity_milli,
         unit_price_minor, unit_cost_minor, line_total_minor)
      VALUES ('fractional-qty', 'tenant-a', 'order-a', 'product-a', 'Tea', 1.5, 12, 10, 12)
    `).run(), /cannot store REAL value in INTEGER column|cannot store REAL/);
  } finally {
    db.close();
  }
});

test('checkout domain rows roll back atomically when the ledger write fails', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    db.exec(`
      CREATE TRIGGER reject_test_ledger_insert
      BEFORE INSERT ON item_ledger_entries
      BEGIN
        SELECT RAISE(ABORT, 'injected ledger failure');
      END;
    `);

    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        seedOrder(db);
        db.prepare(`
          INSERT INTO order_lines
            (id, tenant_id, order_id, product_id, product_name_snapshot, quantity_milli,
             unit_price_minor, unit_cost_minor, line_total_minor)
          VALUES ('line-rollback', 'tenant-a', 'order-a', 'product-a', 'Tea', 1000, 2500, 1000, 2500)
        `).run();
        db.prepare(`
          INSERT INTO inventory_batches
            (id, tenant_id, product_id, received_quantity_milli, remaining_quantity_milli, unit_cost_minor, received_at)
          VALUES ('batch-rollback', 'tenant-a', 'product-a', 5000, 4000, 1000, '2026-12-19T00:00:00.000Z')
        `).run();        db.prepare(`
          INSERT INTO inventory_batch_allocations
            (id, tenant_id, order_line_id, product_id, batch_id, quantity_milli, unit_cost_minor, extended_cost_minor, created_at)
          VALUES ('allocation-rollback', 'tenant-a', 'line-rollback', 'product-a', 'batch-rollback', 1000, 1000, 1000, '2026-12-19T00:00:00.000Z')
        `).run();
        db.prepare(`
          INSERT INTO item_ledger_entries
            (id, tenant_id, product_id, batch_id, order_id, order_line_id, movement_type,
             quantity_delta_milli, unit_cost_minor, actor_staff_id, actor_name_snapshot, created_at)
          VALUES ('ledger-rollback', 'tenant-a', 'product-a', 'batch-rollback', 'order-a',
                  'line-rollback', 'sale', -1000, 1000, 'stf-original', 'Cashier A', '2026-12-19T00:00:00.000Z')
        `).run();
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    }, /injected ledger failure/);

    for (const table of ['orders', 'order_lines', 'inventory_batches', 'inventory_batch_allocations', 'item_ledger_entries']) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count, 0, table);
    }
  } finally {
    db.close();
  }
});

test('allocation rejects a batch belonging to a different product in the same tenant', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    seedOrder(db);
    db.prepare(`
      INSERT INTO order_lines
        (id, tenant_id, order_id, product_id, product_name_snapshot, quantity_milli,
         unit_price_minor, unit_cost_minor, line_total_minor)
      VALUES ('line-a', 'tenant-a', 'order-a', 'product-a', 'Tea', 1000, 2500, 1000, 2500)
    `).run();
    db.prepare('INSERT INTO products (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)').run(
      'product-b', 'tenant-a', 'Coffee', '2026-12-19T00:00:00.000Z',
    );
    db.prepare(`
      INSERT INTO inventory_batches
        (id, tenant_id, product_id, received_quantity_milli, remaining_quantity_milli, unit_cost_minor, received_at)
      VALUES ('batch-b', 'tenant-a', 'product-b', 5000, 5000, 800, '2026-12-19T00:00:00.000Z')
    `).run();

    assert.throws(() => db.prepare(`
      INSERT INTO inventory_batch_allocations
        (id, tenant_id, order_line_id, product_id, batch_id, quantity_milli,
         unit_cost_minor, extended_cost_minor, created_at)
      VALUES ('wrong-product-allocation', 'tenant-a', 'line-a', 'product-a', 'batch-b',
              1000, 800, 800, '2026-12-19T00:00:00.000Z')
    `).run(), /FOREIGN KEY constraint failed/);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM inventory_batch_allocations').get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});

test('staff ID assignment and Sign-In ID revocation preserve shifts, maker-checker, audit and session subjects', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-checker', 'tenant-a', 'Manager B', 'manager@example.invalid', 'checker-hash',
              'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO shift_sessions
        (id, tenant_id, cashier_staff_id, status, opened_at, opening_cash_minor)
      VALUES ('shift-1', 'tenant-a', 'stf-original', 'open', '2026-12-19T01:00:00.000Z', 10000)
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-1', 'tenant-a', 'stf-original', 'pending', '{"reason":"stock correction"}',
              '2026-12-19T01:10:00.000Z')
    `).run();
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE inventory_approval_requests
        SET checker_staff_id = 'stf-checker', status = 'approved',
            decided_at = '2026-12-19T01:15:00.000Z', decision_audit_id = 'audit-approval-1'
        WHERE id = 'approval-1'
      `).run();
      db.prepare(`
        INSERT INTO admin_audit_logs
          (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
           action, entity_type, entity_id, details_json, created_at)
        VALUES ('audit-approval-1', 'tenant-a', 'stf-checker', 'Manager B', 'manager',
                'inventory.approval.approve', 'inventory_approval_request', 'approval-1', '{}',
                '2026-12-19T01:15:00.000Z')
      `).run();
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
    db.prepare(`
      INSERT INTO admin_audit_logs
        (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
         action, entity_type, entity_id, details_json, created_at)
      VALUES ('audit-1', 'tenant-a', 'stf-original', 'Cashier A', 'cashier',
              'inventory.adjust', 'product', 'product-a', '{"source":"test"}',
              '2026-12-19T01:20:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO staff_auth_sessions
        (id, tenant_id, subject_staff_id, token_hash, created_at, expires_at)
      VALUES ('session-1', 'tenant-a', 'stf-original', 'sha256-test-token-hash',
              '2026-12-19T01:00:00.000Z', '2026-12-20T01:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO staff_signin_identities
        (identity_id, sign_in_id, tenant_id, staff_id, format_version, assigned_at)
      VALUES ('identity-1', 'ABCX000011', 'tenant-a', 'stf-original', 1, '2026-12-19T01:30:00.000Z')
    `).run();

    const before = {
      staff: db.prepare('SELECT id, tenant_id, password_hash FROM staff_members WHERE id = ?').get('stf-original'),
      shift: db.prepare('SELECT cashier_staff_id FROM shift_sessions WHERE id = ?').get('shift-1'),
      approval: db.prepare('SELECT maker_staff_id, checker_staff_id FROM inventory_approval_requests WHERE id = ?').get('approval-1'),
      audit: db.prepare('SELECT actor_staff_id, actor_name_snapshot FROM admin_audit_logs WHERE id = ?').get('audit-1'),
      session: db.prepare('SELECT subject_staff_id FROM staff_auth_sessions WHERE id = ?').get('session-1'),
    };

    db.prepare("UPDATE staff_signin_identities SET status = 'revoked', revoked_at = ? WHERE identity_id = ?")
      .run('2026-12-19T02:00:00.000Z', 'identity-1');

    const after = {
      staff: db.prepare('SELECT id, tenant_id, password_hash FROM staff_members WHERE id = ?').get('stf-original'),
      shift: db.prepare('SELECT cashier_staff_id FROM shift_sessions WHERE id = ?').get('shift-1'),
      approval: db.prepare('SELECT maker_staff_id, checker_staff_id FROM inventory_approval_requests WHERE id = ?').get('approval-1'),
      audit: db.prepare('SELECT actor_staff_id, actor_name_snapshot FROM admin_audit_logs WHERE id = ?').get('audit-1'),
      session: db.prepare('SELECT subject_staff_id FROM staff_auth_sessions WHERE id = ?').get('session-1'),
    };
    assert.deepEqual(after, before);
    assert.equal(after.staff?.id, 'stf-original');
    assert.equal(after.staff?.tenant_id, 'tenant-a');
    assert.equal(after.staff?.password_hash, 'hash-byte-for-byte');
    assert.equal(after.shift?.cashier_staff_id, 'stf-original');
    assert.equal(after.approval?.maker_staff_id, 'stf-original');
    assert.equal(after.approval?.checker_staff_id, 'stf-checker');
    assert.equal(after.audit?.actor_staff_id, 'stf-original');
    assert.equal(after.audit?.actor_name_snapshot, 'Cashier A');
    assert.equal(after.session?.subject_staff_id, 'stf-original');
  } finally {
    db.close();
  }
});


test('maker-checker cannot approve own request', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    assert.throws(() => db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, checker_staff_id, status, request_payload_json, created_at, decided_at)
      VALUES ('self-approval', 'tenant-a', 'stf-original', 'stf-original', 'approved',
              '{}', '2026-12-19T00:00:00.000Z', '2026-12-19T00:01:00.000Z')
    `).run(), /CHECK constraint failed/);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM inventory_approval_requests').get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});

test('approval requests allow one pending decision and reject terminal-state rewrites', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-checker', 'tenant-a', 'Manager B', 'manager@example.invalid', 'checker-hash',
              'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-terminal', 'tenant-a', 'stf-original', 'pending',
              '{"sku":"SKU-1"}', '2026-12-19T01:00:00.000Z')
    `).run();

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE inventory_approval_requests
        SET checker_staff_id = 'stf-checker', status = 'approved',
            decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-approval-terminal'
        WHERE id = 'approval-terminal' AND tenant_id = 'tenant-a' AND status = 'pending'
      `).run();
      db.prepare(`
        INSERT INTO admin_audit_logs
          (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
           action, entity_type, entity_id, details_json, created_at)
        VALUES ('audit-approval-terminal', 'tenant-a', 'stf-checker', 'Manager B', 'manager',
                'inventory.approval.approve', 'inventory_approval_request',
                'approval-terminal', '{}', '2026-12-19T01:10:00.000Z')
      `).run();
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }

    assert.throws(() => db.prepare(`
      UPDATE inventory_approval_requests
      SET status = 'rejected'
      WHERE id = 'approval-terminal' AND tenant_id = 'tenant-a'
    `).run(), /approval requests are immutable after decision/);
    assert.throws(() => db.prepare(`
      UPDATE inventory_approval_requests
      SET maker_staff_id = 'stf-checker'
      WHERE id = 'approval-terminal' AND tenant_id = 'tenant-a'
    `).run(), /approval requests are immutable after decision/);
    assert.throws(() => db.prepare(`
      UPDATE inventory_approval_requests
      SET request_payload_json = '{"sku":"TAMPERED"}'
      WHERE id = 'approval-terminal' AND tenant_id = 'tenant-a'
    `).run(), /approval requests are immutable after decision/);

    const saved = db.prepare(`
      SELECT maker_staff_id, checker_staff_id, status, request_payload_json, decided_at
      FROM inventory_approval_requests WHERE id = 'approval-terminal'
    `).get() as { maker_staff_id: string; checker_staff_id: string | null; status: string; request_payload_json: string; decided_at: string | null };
    assert.equal(saved.maker_staff_id, 'stf-original');
    assert.equal(saved.checker_staff_id, 'stf-checker');
    assert.equal(saved.status, 'approved');
    assert.equal(saved.request_payload_json, '{"sku":"SKU-1"}');
    assert.equal(saved.decided_at, '2026-12-19T01:10:00.000Z');
  } finally {
    db.close();
  }
});

test('approval decision cannot commit without its linked audit event', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-audit-checker', 'tenant-a', 'Manager', 'audit-manager@example.invalid',              'hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-missing-audit', 'tenant-a', 'stf-original', 'pending', '{}',
              '2026-12-19T01:00:00.000Z')
    `).run();

    db.exec('BEGIN IMMEDIATE;');
    db.prepare(`
      UPDATE inventory_approval_requests
      SET checker_staff_id = 'stf-audit-checker', status = 'approved',
          decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-not-written'
      WHERE id = 'approval-missing-audit' AND status = 'pending'
    `).run();
    assert.throws(() => db.exec('COMMIT;'), /FOREIGN KEY constraint failed/);
    db.exec('ROLLBACK;');

    const saved = db.prepare(`
      SELECT status, checker_staff_id, decided_at, decision_audit_id
      FROM inventory_approval_requests WHERE id = 'approval-missing-audit'
    `).get() as { status: string; checker_staff_id: string | null; decided_at: string | null; decision_audit_id: string | null };
    assert.equal(saved.status, 'pending');
    assert.equal(saved.checker_staff_id, null);
    assert.equal(saved.decided_at, null);
    assert.equal(saved.decision_audit_id, null);
  } finally {
    db.close();
  }
});

test('approval audit event must match tenant, decision, checker and decision timestamp', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-audit-checker', 'tenant-a', 'Manager', 'audit-manager@example.invalid',
              'hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-wrong-audit', 'tenant-a', 'stf-original', 'pending', '{}',
              '2026-12-19T01:00:00.000Z')
    `).run();

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE inventory_approval_requests
        SET checker_staff_id = 'stf-audit-checker', status = 'approved',
            decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-wrong-link'
        WHERE id = 'approval-wrong-audit' AND status = 'pending'
      `).run();
      assert.throws(() => db.prepare(`
        INSERT INTO admin_audit_logs
          (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
           action, entity_type, entity_id, details_json, created_at)
        VALUES ('audit-wrong-link', 'tenant-a', 'stf-original', 'Cashier A', 'cashier',
                'inventory.approval.approve', 'inventory_approval_request',
                'approval-wrong-audit', '{}', '2026-12-19T01:10:00.000Z')
      `).run(), /approval audit event does not match the terminal decision/);
    } finally {
      db.exec('ROLLBACK;');
    }

    const saved = db.prepare(`
      SELECT status, checker_staff_id, decision_audit_id
      FROM inventory_approval_requests WHERE id = 'approval-wrong-audit'
    `).get() as { status: string; checker_staff_id: string | null; decision_audit_id: string | null };
    assert.equal(saved.status, 'pending');
    assert.equal(saved.checker_staff_id, null);
    assert.equal(saved.decision_audit_id, null);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM admin_audit_logs WHERE id = 'audit-wrong-link'").get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});

test('approval audit rejects wrong tenant, action, entity and decision timestamp', () => {
  const scenarios = [
    {
      name: 'wrong tenant',
      auditTenant: 'tenant-b',
      auditActor: 'stf-checker-b',
      action: 'inventory.approval.approve',
      entityType: 'inventory_approval_request',
      entityId: 'approval-audit-mismatch',
      createdAt: '2026-12-19T01:10:00.000Z',
      expected: /FOREIGN KEY constraint failed/,
    },
    {
      name: 'wrong action',
      auditTenant: 'tenant-a',
      auditActor: 'stf-audit-checker',
      action: 'inventory.approval.reject',
      entityType: 'inventory_approval_request',
      entityId: 'approval-audit-mismatch',
      createdAt: '2026-12-19T01:10:00.000Z',
      expected: /approval audit event does not match the terminal decision/,
    },
    {
      name: 'wrong entity type',
      auditTenant: 'tenant-a',
      auditActor: 'stf-audit-checker',
      action: 'inventory.approval.approve',
      entityType: 'product',
      entityId: 'approval-audit-mismatch',
      createdAt: '2026-12-19T01:10:00.000Z',
      expected: /approval audit event does not match the terminal decision/,
    },
    {
      name: 'wrong entity ID',
      auditTenant: 'tenant-a',
      auditActor: 'stf-audit-checker',
      action: 'inventory.approval.approve',
      entityType: 'inventory_approval_request',
      entityId: 'some-other-approval',
      createdAt: '2026-12-19T01:10:00.000Z',
      expected: /approval audit event does not match the terminal decision/,
    },
    {
      name: 'wrong decision timestamp',
      auditTenant: 'tenant-a',
      auditActor: 'stf-audit-checker',
      action: 'inventory.approval.approve',
      entityType: 'inventory_approval_request',
      entityId: 'approval-audit-mismatch',
      createdAt: '2026-12-19T01:11:00.000Z',
      expected: /approval audit event does not match the terminal decision/,
    },
  ];

  for (const scenario of scenarios) {
    const db = database();
    try {
      seedTenantAndStaff(db);
      db.prepare(`
        INSERT INTO staff_members
          (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
        VALUES ('stf-audit-checker', 'tenant-a', 'Manager', 'audit-manager@example.invalid',
                'hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
      `).run();
      if (scenario.auditTenant === 'tenant-b') {
        db.prepare("INSERT INTO tenants (id, name, created_at) VALUES ('tenant-b', 'Tenant B', '2026-12-19T00:00:00.000Z')").run();
        db.prepare(`
          INSERT INTO staff_members
            (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
          VALUES ('stf-checker-b', 'tenant-b', 'Manager B', 'manager-b@example.invalid',
                  'hash-b', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
        `).run();
      }
      db.prepare(`
        INSERT INTO inventory_approval_requests
          (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
        VALUES ('approval-audit-mismatch', 'tenant-a', 'stf-original', 'pending', '{}',
                '2026-12-19T01:00:00.000Z')
      `).run();

      assert.throws(() => {
        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare(`
            UPDATE inventory_approval_requests
            SET checker_staff_id = 'stf-audit-checker', status = 'approved',
                decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-mismatch'
            WHERE id = 'approval-audit-mismatch' AND status = 'pending'
          `).run();
          db.prepare(`
            INSERT INTO admin_audit_logs
              (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
               action, entity_type, entity_id, details_json, created_at)
            VALUES ('audit-mismatch', ?, ?, 'Manager', 'manager', ?, ?, ?, '{}', ?)
          `).run(
            scenario.auditTenant,
            scenario.auditActor,
            scenario.action,
            scenario.entityType,
            scenario.entityId,
            scenario.createdAt,
          );
          db.exec('COMMIT;');
        } catch (error) {
          db.exec('ROLLBACK;');
          throw error;
        }
      }, scenario.expected, scenario.name);

      assert.equal(
        (db.prepare("SELECT status FROM inventory_approval_requests WHERE id = 'approval-audit-mismatch'").get() as { status: string }).status,
        'pending',
        scenario.name,
      );
      assert.equal((db.prepare("SELECT COUNT(*) AS count FROM admin_audit_logs WHERE id = 'audit-mismatch'").get() as { count: number }).count, 0, scenario.name);
    } finally {
      db.close();
    }
  }
});

test('rejected approval requires its matching rejection audit event', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-reject-checker', 'tenant-a', 'Manager', 'reject-manager@example.invalid',
              'hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-rejected-audit', 'tenant-a', 'stf-original', 'pending', '{}',
              '2026-12-19T01:00:00.000Z')
    `).run();

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE inventory_approval_requests
        SET checker_staff_id = 'stf-reject-checker', status = 'rejected',
            decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-rejected'
        WHERE id = 'approval-rejected-audit' AND status = 'pending'
      `).run();
      db.prepare(`
        INSERT INTO admin_audit_logs
          (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
           action, entity_type, entity_id, details_json, created_at)
        VALUES ('audit-rejected', 'tenant-a', 'stf-reject-checker', 'Manager', 'manager',
                'inventory.approval.reject', 'inventory_approval_request',
                'approval-rejected-audit', '{}', '2026-12-19T01:10:00.000Z')
      `).run();
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }

    assert.equal((db.prepare("SELECT status FROM inventory_approval_requests WHERE id = 'approval-rejected-audit'").get() as { status: string }).status, 'rejected');
    assert.equal((db.prepare("SELECT action FROM admin_audit_logs WHERE id = 'audit-rejected'").get() as { action: string }).action, 'inventory.approval.reject');
  } finally {
    db.close();
  }
});

test('an unrelated pre-existing audit event cannot be reused for an approval decision', () => {  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-reuse-checker', 'tenant-a', 'Manager', 'reuse-manager@example.invalid',
              'hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO admin_audit_logs
        (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
         action, entity_type, entity_id, details_json, created_at)
      VALUES ('audit-unrelated', 'tenant-a', 'stf-original', 'Cashier A', 'cashier',
              'inventory.adjust', 'product', 'product-a', '{}', '2026-12-19T01:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-audit-reuse', 'tenant-a', 'stf-original', 'pending', '{}',
              '2026-12-19T01:05:00.000Z')
    `).run();

    assert.throws(() => db.prepare(`
      UPDATE inventory_approval_requests
      SET checker_staff_id = 'stf-reuse-checker', status = 'approved',
          decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-unrelated'
      WHERE id = 'approval-audit-reuse' AND status = 'pending'
    `).run(), /approval audit event must be newly inserted for this decision/);

    assert.equal((db.prepare("SELECT status FROM inventory_approval_requests WHERE id = 'approval-audit-reuse'").get() as { status: string }).status, 'pending');
  } finally {
    db.close();
  }
});

test('only one checker can win a pending approval decision and write its audit event', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    for (const [id, name, email] of [
      ['stf-checker-a', 'Manager A', 'manager-a@example.invalid'],
      ['stf-checker-b', 'Manager B', 'manager-b@example.invalid'],
    ]) {
      db.prepare(`
        INSERT INTO staff_members
          (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
        VALUES (?, 'tenant-a', ?, ?, 'checker-hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
      `).run(id, name, email);
    }
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-single-winner', 'tenant-a', 'stf-original', 'pending',
              '{"reason":"stock correction"}', '2026-12-19T01:00:00.000Z')
    `).run();

    db.exec('BEGIN IMMEDIATE;');
    try {
      const decide = db.prepare(`
        UPDATE inventory_approval_requests
        SET checker_staff_id = ?, status = 'approved', decided_at = ?, decision_audit_id = ?
        WHERE id = 'approval-single-winner' AND tenant_id = 'tenant-a'
          AND status = 'pending' AND maker_staff_id <> ?
      `);
      const first = decide.run('stf-checker-a', '2026-12-19T01:10:00.000Z', 'audit-single-winner', 'stf-checker-a');
      const second = decide.run('stf-checker-b', '2026-12-19T01:11:00.000Z', 'audit-single-winner-b', 'stf-checker-b');
      assert.equal(Number(first.changes), 1);
      assert.equal(Number(second.changes), 0);

      db.prepare(`
      INSERT INTO admin_audit_logs
        (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
         action, entity_type, entity_id, details_json, created_at)
      VALUES ('audit-single-winner', 'tenant-a', 'stf-checker-a', 'Manager A', 'manager',
              'inventory.approval.approve', 'inventory_approval_request',
              'approval-single-winner', '{}', '2026-12-19T01:10:00.000Z')
      `).run();
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }

    const saved = db.prepare(`
      SELECT checker_staff_id, status, decided_at
      FROM inventory_approval_requests WHERE id = 'approval-single-winner'
    `).get() as { checker_staff_id: string | null; status: string; decided_at: string | null };
    assert.equal(saved.checker_staff_id, 'stf-checker-a');
    assert.equal(saved.status, 'approved');
    assert.equal(saved.decided_at, '2026-12-19T01:10:00.000Z');
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM admin_audit_logs WHERE entity_id = 'approval-single-winner'").get() as { count: number }).count, 1);
  } finally {
    db.close();
  }
});

test('active staff without Checker permission cannot decide an approval request', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare("INSERT INTO staff_members (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at) VALUES ('active-no-checker', 'tenant-a', 'Cashier B', 'cashier-b@example.invalid', 'hash', 'cashier', 1, '{}', '2026-12-19T00:00:00.000Z')").run();
    db.prepare("INSERT INTO inventory_approval_requests (id, tenant_id, maker_staff_id, status, request_payload_json, created_at) VALUES ('approval-no-checker-permission', 'tenant-a', 'stf-original', 'pending', '{}', '2026-12-19T01:00:00.000Z')").run();

    assert.throws(() => db.prepare("UPDATE inventory_approval_requests SET checker_staff_id = 'active-no-checker', status = 'approved', decided_at = '2026-12-19T02:00:00.000Z', decision_audit_id = 'audit-no-checker' WHERE id = 'approval-no-checker-permission' AND status = 'pending'").run(), /approveCatalogChanges permission/);
    const approval = db.prepare("SELECT status, checker_staff_id, decided_at FROM inventory_approval_requests WHERE id = 'approval-no-checker-permission'").get() as { status: string; checker_staff_id: string | null; decided_at: string | null };
    assert.equal(approval.status, 'pending');
    assert.equal(approval.checker_staff_id, null);
    assert.equal(approval.decided_at, null);
  } finally {
    db.close();
  }
});

test('active staff without Maker permission cannot create an approval request', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('active-no-maker', 'tenant-a', 'Cashier B', 'cashier-b@example.invalid',
              'hash', 'cashier', 1, '{}', '2026-12-19T00:00:00.000Z')
    `).run();

    assert.throws(() => db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-no-maker-permission', 'tenant-a', 'active-no-maker', 'pending',
              '{}', '2026-12-19T01:00:00.000Z')
    `).run(), /requestCatalogChanges permission/);

    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM inventory_approval_requests WHERE id = 'approval-no-maker-permission'").get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});

test('inactive maker or checker cannot create or decide an approval request', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-inactive-checker', 'tenant-a', 'Inactive Manager', 'inactive@example.invalid',
              'inactive-hash', 'manager', 0, '{}', '2026-12-19T00:00:00.000Z')
    `).run();

    assert.throws(() => db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-inactive-maker', 'tenant-a', 'stf-inactive-checker', 'pending',
              '{}', '2026-12-19T01:00:00.000Z')
    `).run(), /approval maker must be active and hold requestCatalogChanges permission in the same tenant/);

    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-inactive-checker', 'tenant-a', 'stf-original', 'pending',
              '{}', '2026-12-19T01:00:00.000Z')
    `).run();

    assert.throws(() => db.prepare(`
      UPDATE inventory_approval_requests
      SET checker_staff_id = 'stf-inactive-checker', status = 'approved',
          decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-inactive-checker'
      WHERE id = 'approval-inactive-checker' AND tenant_id = 'tenant-a' AND status = 'pending'
    `).run(), /approval checker must be active and hold approveCatalogChanges permission in the same tenant/);

    const saved = db.prepare(`
      SELECT status, checker_staff_id, decided_at
      FROM inventory_approval_requests WHERE id = 'approval-inactive-checker'
    `).get() as { status: string; checker_staff_id: string | null; decided_at: string | null };
    assert.equal(saved.status, 'pending');
    assert.equal(saved.checker_staff_id, null);
    assert.equal(saved.decided_at, null);
  } finally {
    db.close();
  }
});

test('approved stock adjustment commits its stock, approval, ledger and audit rows', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    db.prepare(`INSERT INTO staff_members (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at) VALUES ('checker-ok', 'tenant-a', 'Manager', 'manager-ok@example.invalid', 'hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')`).run();
    db.prepare("INSERT INTO inventory_batches (id, tenant_id, product_id, received_quantity_milli, remaining_quantity_milli, unit_cost_minor, received_at) VALUES ('batch-ok', 'tenant-a', 'product-a', 5000, 3000, 1000, '2026-12-19T00:00:00.000Z')").run();
    db.prepare("INSERT INTO inventory_approval_requests (id, tenant_id, maker_staff_id, status, request_payload_json, created_at) VALUES ('approval-ok', 'tenant-a', 'stf-original', 'pending', '{}', '2026-12-19T01:00:00.000Z')").run();

    db.exec('BEGIN IMMEDIATE;');
    try {
      const stock = db.prepare("UPDATE inventory_batches SET remaining_quantity_milli = remaining_quantity_milli + 1000 WHERE id = 'batch-ok' AND tenant_id = 'tenant-a' AND remaining_quantity_milli + 1000 <= received_quantity_milli").run();
      assert.equal(Number(stock.changes), 1);
      const decision = db.prepare("UPDATE inventory_approval_requests SET checker_staff_id = 'checker-ok', status = 'approved', decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-ok' WHERE id = 'approval-ok' AND tenant_id = 'tenant-a' AND status = 'pending' AND maker_staff_id <> 'checker-ok'").run();
      assert.equal(Number(decision.changes), 1);
      db.prepare("INSERT INTO item_ledger_entries (id, tenant_id, product_id, batch_id, movement_type, quantity_delta_milli, unit_cost_minor, actor_staff_id, actor_name_snapshot, created_at) VALUES ('ledger-ok', 'tenant-a', 'product-a', 'batch-ok', 'adjustment', 1000, 1000, 'checker-ok', 'Manager', '2026-12-19T01:10:00.000Z')").run();
      db.prepare("INSERT INTO admin_audit_logs (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot, action, entity_type, entity_id, details_json, created_at) VALUES ('audit-ok', 'tenant-a', 'checker-ok', 'Manager', 'manager', 'inventory.approval.approve', 'inventory_approval_request', 'approval-ok', '{}', '2026-12-19T01:10:00.000Z')").run();
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }

    assert.equal((db.prepare("SELECT remaining_quantity_milli FROM inventory_batches WHERE id = 'batch-ok'").get() as { remaining_quantity_milli: number }).remaining_quantity_milli, 4000);
    assert.equal((db.prepare("SELECT status FROM inventory_approval_requests WHERE id = 'approval-ok'").get() as { status: string }).status, 'approved');
    assert.equal((db.prepare("SELECT actor_staff_id FROM item_ledger_entries WHERE id = 'ledger-ok'").get() as { actor_staff_id: string }).actor_staff_id, 'checker-ok');
    assert.equal((db.prepare("SELECT actor_staff_id FROM admin_audit_logs WHERE id = 'audit-ok'").get() as { actor_staff_id: string }).actor_staff_id, 'checker-ok');
  } finally {
    db.close();
  }
});

test('approved stock adjustment, ledger and audit roll back together on ledger failure', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-stock-checker', 'tenant-a', 'Stock Manager', 'stock-manager@example.invalid',
              'checker-hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_batches
        (id, tenant_id, product_id, received_quantity_milli, remaining_quantity_milli,
         unit_cost_minor, received_at)
      VALUES ('batch-approved-adjustment', 'tenant-a', 'product-a', 5000, 3000, 1000,
              '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-stock-adjustment', 'tenant-a', 'stf-original', 'pending',
              '{"batchId":"batch-approved-adjustment","deltaMilli":1000}',
              '2026-12-19T01:00:00.000Z')
    `).run();
    db.exec(`
      CREATE TRIGGER reject_stock_adjustment_ledger
      BEFORE INSERT ON item_ledger_entries
      WHEN NEW.movement_type = 'adjustment'
      BEGIN
        SELECT RAISE(ABORT, 'injected stock adjustment ledger failure');
      END;
    `);

    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE;');      try {
        const stock = db.prepare(`
          UPDATE inventory_batches
          SET remaining_quantity_milli = remaining_quantity_milli + 1000
          WHERE id = 'batch-approved-adjustment' AND tenant_id = 'tenant-a'
            AND remaining_quantity_milli + 1000 <= received_quantity_milli
        `).run();
        assert.equal(Number(stock.changes), 1);
        const decision = db.prepare(`
          UPDATE inventory_approval_requests
          SET checker_staff_id = 'stf-stock-checker', status = 'approved',
              decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-stock-adjustment'
          WHERE id = 'approval-stock-adjustment' AND tenant_id = 'tenant-a'
            AND status = 'pending' AND maker_staff_id <> 'stf-stock-checker'
        `).run();
        assert.equal(Number(decision.changes), 1);
        db.prepare(`
          INSERT INTO item_ledger_entries
            (id, tenant_id, product_id, batch_id, movement_type, quantity_delta_milli,
             unit_cost_minor, actor_staff_id, actor_name_snapshot, created_at)
          VALUES ('ledger-stock-adjustment', 'tenant-a', 'product-a',
                  'batch-approved-adjustment', 'adjustment', 1000, 1000,
                  'stf-stock-checker', 'Stock Manager', '2026-12-19T01:10:00.000Z')
        `).run();
        db.prepare(`
          INSERT INTO admin_audit_logs
            (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
             action, entity_type, entity_id, details_json, created_at)
          VALUES ('audit-stock-adjustment', 'tenant-a', 'stf-stock-checker',
                  'Stock Manager', 'manager', 'inventory.approval.approve',
                  'inventory_approval_request', 'approval-stock-adjustment', '{}',
                  '2026-12-19T01:10:00.000Z')
        `).run();
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    }, /injected stock adjustment ledger failure/);

    assert.equal((db.prepare("SELECT remaining_quantity_milli FROM inventory_batches WHERE id = 'batch-approved-adjustment'").get() as { remaining_quantity_milli: number }).remaining_quantity_milli, 3000);
    const approval = db.prepare(`
      SELECT status, checker_staff_id, decided_at
      FROM inventory_approval_requests WHERE id = 'approval-stock-adjustment'
    `).get() as { status: string; checker_staff_id: string | null; decided_at: string | null };
    assert.equal(approval.status, 'pending');
    assert.equal(approval.checker_staff_id, null);
    assert.equal(approval.decided_at, null);
    for (const table of ['item_ledger_entries', 'admin_audit_logs']) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count, 0, table);
    }
  } finally {
    db.close();
  }
});

test('maker-checker approval and audit event roll back together when audit write fails', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-checker', 'tenant-a', 'Manager B', 'manager@example.invalid', 'checker-hash',
              'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-audit-rollback', 'tenant-a', 'stf-original', 'pending',
              '{"reason":"stock correction"}', '2026-12-19T01:00:00.000Z')
    `).run();
    db.exec(`
      CREATE TRIGGER reject_approval_audit
      BEFORE INSERT ON admin_audit_logs
      WHEN NEW.action = 'inventory.approval.approve'
      BEGIN
        SELECT RAISE(ABORT, 'injected approval audit failure');
      END;
    `);

    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const decision = db.prepare(`
          UPDATE inventory_approval_requests
          SET checker_staff_id = 'stf-checker', status = 'approved',
              decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-approval-rollback'
          WHERE id = 'approval-audit-rollback' AND tenant_id = 'tenant-a'
            AND status = 'pending' AND maker_staff_id <> 'stf-checker'
        `).run();
        assert.equal(Number(decision.changes), 1);
        db.prepare(`
          INSERT INTO admin_audit_logs
            (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
             action, entity_type, entity_id, details_json, created_at)
          VALUES ('audit-approval-rollback', 'tenant-a', 'stf-checker', 'Manager B', 'manager',
                  'inventory.approval.approve', 'inventory_approval_request',
                  'approval-audit-rollback', '{}', '2026-12-19T01:10:00.000Z')
        `).run();
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    }, /injected approval audit failure/);

    const request = db.prepare(`
      SELECT maker_staff_id, checker_staff_id, status, decided_at
      FROM inventory_approval_requests WHERE id = 'approval-audit-rollback'
    `).get() as { maker_staff_id: string; checker_staff_id: string | null; status: string; decided_at: string | null };
    assert.equal(request.maker_staff_id, 'stf-original');
    assert.equal(request.checker_staff_id, null);
    assert.equal(request.status, 'pending');
    assert.equal(request.decided_at, null);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM admin_audit_logs WHERE id = 'audit-approval-rollback'").get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});

test('audit records cannot be edited or deleted', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO admin_audit_logs
        (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
         action, entity_type, details_json, created_at)
      VALUES ('audit-immutable', 'tenant-a', 'stf-original', 'Cashier A', 'cashier',
              'login', 'session', '{}', '2026-12-19T00:00:00.000Z')
    `).run();
    assert.throws(() => db.prepare("UPDATE admin_audit_logs SET action = 'tampered' WHERE id = 'audit-immutable'").run(), /audit log entries are immutable/);
    assert.throws(() => db.prepare("DELETE FROM admin_audit_logs WHERE id = 'audit-immutable'").run(), /audit log entries are retained/);
  } finally {
    db.close();
  }
});


test('checkout stock decrement, order, allocation and ledger roll back as one transaction', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    db.prepare(`
      INSERT INTO inventory_batches
        (id, tenant_id, product_id, received_quantity_milli, remaining_quantity_milli, unit_cost_minor, received_at)
      VALUES ('batch-atomic', 'tenant-a', 'product-a', 5000, 5000, 1000, '2026-12-19T00:00:00.000Z')
    `).run();
    db.exec(`
      CREATE TRIGGER reject_atomic_checkout_ledger
      BEFORE INSERT ON item_ledger_entries
      BEGIN
        SELECT RAISE(ABORT, 'injected checkout ledger failure');
      END;
    `);

    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const stock = db.prepare(`
          UPDATE inventory_batches
          SET remaining_quantity_milli = remaining_quantity_milli - 1000
          WHERE id = 'batch-atomic' AND tenant_id = 'tenant-a'
            AND remaining_quantity_milli >= 1000
        `).run();
        assert.equal(Number(stock.changes), 1);
        seedOrder(db);
        db.prepare(`
          INSERT INTO order_lines
            (id, tenant_id, order_id, product_id, product_name_snapshot, quantity_milli,
             unit_price_minor, unit_cost_minor, line_total_minor)
          VALUES ('line-atomic', 'tenant-a', 'order-a', 'product-a', 'Tea', 1000, 2500, 1000, 2500)
        `).run();
        db.prepare(`
          INSERT INTO inventory_batch_allocations
            (id, tenant_id, order_line_id, product_id, batch_id, quantity_milli,
             unit_cost_minor, extended_cost_minor, created_at)
          VALUES ('allocation-atomic', 'tenant-a', 'line-atomic', 'product-a', 'batch-atomic',
                  1000, 1000, 1000, '2026-12-19T00:00:00.000Z')
        `).run();
        db.prepare(`
          INSERT INTO item_ledger_entries
            (id, tenant_id, product_id, batch_id, order_id, order_line_id, movement_type,
             quantity_delta_milli, unit_cost_minor, actor_staff_id, actor_name_snapshot, created_at)
          VALUES ('ledger-atomic', 'tenant-a', 'product-a', 'batch-atomic', 'order-a',
                  'line-atomic', 'sale', -1000, 1000, 'stf-original', 'Cashier A',
                  '2026-12-19T00:00:00.000Z')
        `).run();
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    }, /injected checkout ledger failure/);

    assert.equal((db.prepare("SELECT remaining_quantity_milli FROM inventory_batches WHERE id = 'batch-atomic'").get() as { remaining_quantity_milli: number }).remaining_quantity_milli, 5000);
    for (const table of ['orders', 'order_lines', 'inventory_batch_allocations', 'item_ledger_entries']) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count, 0, table);
    }
  } finally {
    db.close();
  }
});


test('refund stock restoration, refund rows and ledger roll back atomically on ledger failure', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    seedOrder(db);
    db.prepare(`
      INSERT INTO order_lines
        (id, tenant_id, order_id, product_id, product_name_snapshot, quantity_milli,
         unit_price_minor, unit_cost_minor, line_total_minor)
      VALUES ('line-refund', 'tenant-a', 'order-a', 'product-a', 'Tea', 1000, 2500, 1000, 2500)
    `).run();
    db.prepare(`
      INSERT INTO inventory_batches
        (id, tenant_id, product_id, received_quantity_milli, remaining_quantity_milli, unit_cost_minor, received_at)
      VALUES ('batch-refund', 'tenant-a', 'product-a', 5000, 4000, 1000, '2026-12-19T00:00:00.000Z')
    `).run();
    db.exec(`
      CREATE TABLE refunds (
        id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        total_minor INTEGER NOT NULL CHECK (total_minor >= 0),
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id),
        UNIQUE (id),
        UNIQUE (tenant_id, idempotency_key),
        FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
      ) STRICT;
      CREATE TABLE refund_items (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        refund_id TEXT NOT NULL,
        order_line_id TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
        amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
        FOREIGN KEY (tenant_id, refund_id) REFERENCES refunds (tenant_id, id),
        FOREIGN KEY (tenant_id, order_line_id) REFERENCES order_lines (tenant_id, id)
      ) STRICT;
      CREATE TRIGGER reject_refund_ledger
      BEFORE INSERT ON item_ledger_entries
      WHEN NEW.movement_type = 'refund'      BEGIN
        SELECT RAISE(ABORT, 'injected refund ledger failure');
      END;
    `);

    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          INSERT INTO refunds (id, tenant_id, order_id, idempotency_key, total_minor, created_at)
          VALUES ('refund-1', 'tenant-a', 'order-a', 'refund-request-1', 2500, '2026-12-19T02:00:00.000Z')
        `).run();
        db.prepare(`
          INSERT INTO refund_items (id, tenant_id, refund_id, order_line_id, quantity_milli, amount_minor)
          VALUES ('refund-item-1', 'tenant-a', 'refund-1', 'line-refund', 1000, 2500)
        `).run();
        const stock = db.prepare(`
          UPDATE inventory_batches SET remaining_quantity_milli = remaining_quantity_milli + 1000
          WHERE id = 'batch-refund' AND tenant_id = 'tenant-a'
            AND remaining_quantity_milli + 1000 <= received_quantity_milli
        `).run();
        assert.equal(Number(stock.changes), 1);
        db.prepare(`
          INSERT INTO item_ledger_entries
            (id, tenant_id, product_id, batch_id, order_id, order_line_id, movement_type,
             quantity_delta_milli, unit_cost_minor, actor_staff_id, actor_name_snapshot, created_at)
          VALUES ('refund-ledger-1', 'tenant-a', 'product-a', 'batch-refund', 'order-a',
                  'line-refund', 'refund', 1000, 1000, 'stf-original', 'Cashier A',
                  '2026-12-19T02:00:00.000Z')
        `).run();
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    }, /injected refund ledger failure/);

    assert.equal((db.prepare("SELECT remaining_quantity_milli FROM inventory_batches WHERE id = 'batch-refund'").get() as { remaining_quantity_milli: number }).remaining_quantity_milli, 4000);
    for (const table of ['refunds', 'refund_items', 'item_ledger_entries']) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count, 0, table);
    }
  } finally {
    db.close();
  }
});

test('inventory receipt batch and receipt ledger roll back together on ledger failure', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    seedCatalog(db);
    db.exec(`
      CREATE TRIGGER reject_receipt_ledger
      BEFORE INSERT ON item_ledger_entries
      WHEN NEW.movement_type = 'receipt'
      BEGIN
        SELECT RAISE(ABORT, 'injected receipt ledger failure');
      END;
    `);

    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          INSERT INTO inventory_batches
            (id, tenant_id, product_id, received_quantity_milli, remaining_quantity_milli, unit_cost_minor, received_at)
          VALUES ('batch-receipt', 'tenant-a', 'product-a', 3000, 3000, 1200, '2026-12-19T03:00:00.000Z')
        `).run();
        db.prepare(`
          INSERT INTO item_ledger_entries
            (id, tenant_id, product_id, batch_id, movement_type, quantity_delta_milli,
             unit_cost_minor, actor_staff_id, actor_name_snapshot, created_at)
          VALUES ('receipt-ledger', 'tenant-a', 'product-a', 'batch-receipt', 'receipt',
                  3000, 1200, 'stf-original', 'Cashier A', '2026-12-19T03:00:00.000Z')
        `).run();
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    }, /injected receipt ledger failure/);

    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM inventory_batches WHERE id = 'batch-receipt'").get() as { count: number }).count, 0);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM item_ledger_entries WHERE id = 'receipt-ledger'").get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});

test('shift close and audit event roll back together when audit write fails', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO shift_sessions
        (id, tenant_id, cashier_staff_id, status, opened_at, opening_cash_minor)
      VALUES ('shift-close', 'tenant-a', 'stf-original', 'open', '2026-12-19T01:00:00.000Z', 10000)
    `).run();
    db.exec(`
      CREATE TRIGGER reject_shift_close_audit
      BEFORE INSERT ON admin_audit_logs
      WHEN NEW.action = 'shift.close'
      BEGIN
        SELECT RAISE(ABORT, 'injected shift audit failure');
      END;
    `);

    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const update = db.prepare(`
          UPDATE shift_sessions
          SET status = 'closed', closed_at = '2026-12-19T04:00:00.000Z', closing_cash_minor = 12000
          WHERE id = 'shift-close' AND tenant_id = 'tenant-a' AND status = 'open'
        `).run();
        assert.equal(Number(update.changes), 1);
        db.prepare(`
          INSERT INTO admin_audit_logs
            (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
             action, entity_type, entity_id, details_json, created_at)
          VALUES ('shift-close-audit', 'tenant-a', 'stf-original', 'Cashier A', 'cashier',
                  'shift.close', 'shift', 'shift-close', '{}', '2026-12-19T04:00:00.000Z')
        `).run();
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    }, /injected shift audit failure/);

    const shift = db.prepare("SELECT status, closed_at, closing_cash_minor FROM shift_sessions WHERE id = 'shift-close'").get() as {
      status: string; closed_at: string | null; closing_cash_minor: number | null;
    };
    assert.equal(shift.status, 'open');
    assert.equal(shift.closed_at, null);
    assert.equal(shift.closing_cash_minor, null);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM admin_audit_logs WHERE action = 'shift.close'").get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});


test('a byte-for-byte matching pre-existing approval audit cannot be reused', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-reuse-exact-checker', 'tenant-a', 'Manager', 'exact-reuse@example.invalid',
              'hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO admin_audit_logs
        (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
         action, entity_type, entity_id, details_json, created_at)
      VALUES ('audit-exact-reuse', 'tenant-a', 'stf-reuse-exact-checker', 'Manager', 'manager',
              'inventory.approval.approve', 'inventory_approval_request',
              'approval-exact-reuse', '{}', '2026-12-19T01:10:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-exact-reuse', 'tenant-a', 'stf-original', 'pending', '{}',
              '2026-12-19T01:00:00.000Z')
    `).run();

    assert.throws(() => db.prepare(`
      UPDATE inventory_approval_requests
      SET checker_staff_id = 'stf-reuse-exact-checker', status = 'approved',
          decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-exact-reuse'
      WHERE id = 'approval-exact-reuse' AND tenant_id = 'tenant-a' AND status = 'pending'
    `).run(), /must be newly inserted for this decision/);

    assert.equal((db.prepare("SELECT status FROM inventory_approval_requests WHERE id = 'approval-exact-reuse'").get() as { status: string }).status, 'pending');
  } finally {
    db.close();
  }
});

test('a second approval decision audit event for the same request is rejected', () => {
  const db = database();
  try {
    seedTenantAndStaff(db);
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('stf-duplicate-checker', 'tenant-a', 'Manager', 'duplicate@example.invalid',
              'hash', 'manager', 1, '{"approveCatalogChanges":true}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO inventory_approval_requests
        (id, tenant_id, maker_staff_id, status, request_payload_json, created_at)
      VALUES ('approval-duplicate-audit', 'tenant-a', 'stf-original', 'pending', '{}',
              '2026-12-19T01:00:00.000Z')
    `).run();

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE inventory_approval_requests
        SET checker_staff_id = 'stf-duplicate-checker', status = 'approved',
            decided_at = '2026-12-19T01:10:00.000Z', decision_audit_id = 'audit-duplicate-first'
        WHERE id = 'approval-duplicate-audit' AND tenant_id = 'tenant-a' AND status = 'pending'
      `).run();
      db.prepare(`
        INSERT INTO admin_audit_logs
          (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
           action, entity_type, entity_id, details_json, created_at)
        VALUES ('audit-duplicate-first', 'tenant-a', 'stf-duplicate-checker', 'Manager', 'manager',
                'inventory.approval.approve', 'inventory_approval_request',
                'approval-duplicate-audit', '{}', '2026-12-19T01:10:00.000Z')
      `).run();
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }

    assert.throws(() => db.prepare(`
      INSERT INTO admin_audit_logs
        (id, tenant_id, actor_staff_id, actor_name_snapshot, actor_role_snapshot,
         action, entity_type, entity_id, details_json, created_at)
      VALUES ('audit-duplicate-second', 'tenant-a', 'stf-duplicate-checker', 'Manager', 'manager',
              'inventory.approval.approve', 'inventory_approval_request',
              'approval-duplicate-audit', '{}', '2026-12-19T01:10:00.000Z')
    `).run(), /duplicate approval decision audit event/);

    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM admin_audit_logs WHERE entity_type = 'inventory_approval_request' AND entity_id = 'approval-duplicate-audit' AND action IN ('inventory.approval.approve', 'inventory.approval.reject')").get() as { count: number }).count, 1);
  } finally {
    db.close();
  }
});