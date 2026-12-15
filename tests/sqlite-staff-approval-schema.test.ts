import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration1 = readFileSync(new URL('../server/sqlite/migrations/0001_core_foundation.sql', import.meta.url), 'utf8');
const migration2 = readFileSync(new URL('../server/sqlite/migrations/0002_staff_shifts_approvals_pricing.sql', import.meta.url), 'utf8');

function createDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(migration1);
  db.exec(migration2);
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

function seedStaff(db: DatabaseSync, tenantId: string, id: string, role: 'store_owner' | 'manager' | 'cashier'): void {
  db.prepare(`
    INSERT INTO staff_members (id, tenant_id, name, email, role, active, created_at)
    VALUES (?, ?, ?, ?, ?, 1, '2026-12-15T00:00:00.000Z')
  `).run(id, tenantId, id, id + '@example.test', role);
  db.prepare(`
    INSERT INTO staff_permissions (
      tenant_id, staff_id, request_catalog_changes, approve_catalog_changes
    ) VALUES (?, ?, ?, ?)
  `).run(tenantId, id, role === 'manager' ? 1 : 0, role === 'store_owner' ? 1 : 0);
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

function insertApproval(db: DatabaseSync, args: {
  id: string; tenantId: string; makerId: string; subjectKey: string;
}): void {
  db.prepare(`
    INSERT INTO inventory_approval_requests (
      id, tenant_id, action, status, maker_id, maker_name, maker_role,
      summary, subject_key, payload_json, created_at
    ) VALUES (?, ?, 'stock_adjustment', 'pending', ?, ?, 'manager',
              'Adjust stock', ?, '{"delta":2}', '2026-12-15T00:00:00.000Z')
  `).run(args.id, args.tenantId, args.makerId, args.makerId, args.subjectKey);
}

test('staff, permissions and local-only credential records enforce tenant ownership', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedTenant(db, 'tenant-B');
    seedStaff(db, 'tenant-A', 'maker-A', 'manager');
    db.prepare(`
      INSERT INTO staff_local_credentials (tenant_id, staff_id, password_hash, has_password, updated_at)
      VALUES ('tenant-A', 'maker-A', 'local-hash', 1, '2026-12-15T00:00:00.000Z')
    `).run();
    assert.throws(() => {
      db.prepare(`
        INSERT INTO staff_permissions (tenant_id, staff_id)
        VALUES ('tenant-B', 'maker-A')
      `).run();
    }, /FOREIGN KEY constraint failed/u);
    assert.equal((db.prepare('SELECT password_hash FROM staff_local_credentials WHERE staff_id = ?').get('maker-A') as { password_hash: string }).password_hash, 'local-hash');
  } finally {
    db.close();
  }
});

test('shift sessions enforce one open shift per cashier and consistent close fields', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedStaff(db, 'tenant-A', 'cashier-A', 'cashier');
    const insert = db.prepare(`
      INSERT INTO shift_sessions (id, tenant_id, cashier_id, cashier_name, status, opened_at)
      VALUES (?, 'tenant-A', 'cashier-A', 'Cashier A', 'open', '2026-12-15T00:00:00.000Z')
    `);
    insert.run('shift-A');
    assert.throws(() => insert.run('shift-B'), /UNIQUE constraint failed/u);
    assert.throws(() => {
      db.prepare(`
        INSERT INTO shift_sessions (id, tenant_id, cashier_id, cashier_name, status, opened_at, closed_at)
        VALUES ('shift-invalid', 'tenant-A', 'cashier-A', 'Cashier A', 'open',
                '2026-12-15T00:00:00.000Z', '2026-12-15T01:00:00.000Z')
      `).run();
    }, /CHECK constraint failed/u);
    db.prepare("UPDATE shift_sessions SET status = 'closed', closed_at = '2026-12-15T01:00:00.000Z' WHERE id = 'shift-A'").run();
    insert.run('shift-B');
  } finally {
    db.close();
  }
});

test('Maker-Checker rejects self approval and records a different Checker attribution', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedStaff(db, 'tenant-A', 'maker-A', 'manager');
    seedStaff(db, 'tenant-A', 'checker-A', 'store_owner');
    insertApproval(db, { id: 'approval-A', tenantId: 'tenant-A', makerId: 'maker-A', subjectKey: 'variant-A' });

    assert.throws(() => {
      db.prepare(`
        UPDATE inventory_approval_requests
        SET status = 'approved', checker_id = 'maker-A', checker_name = 'Maker',
            reviewed_at = '2026-12-15T01:00:00.000Z', applied_at = '2026-12-15T01:00:00.000Z'
        WHERE id = 'approval-A'
      `).run();
    }, /CHECK constraint failed/u);

    db.prepare(`
      UPDATE inventory_approval_requests
      SET status = 'approved', checker_id = 'checker-A', checker_name = 'Checker',
          reviewed_at = '2026-12-15T01:00:00.000Z', applied_at = '2026-12-15T01:01:00.000Z'
      WHERE id = 'approval-A'
    `).run();

    const row = db.prepare('SELECT status, maker_id, checker_id, applied_at FROM inventory_approval_requests WHERE id = ?')
      .get('approval-A') as { status: string; maker_id: string; checker_id: string; applied_at: string };
    assert.deepEqual({ ...row }, {
      status: 'approved', maker_id: 'maker-A', checker_id: 'checker-A',
      applied_at: '2026-12-15T01:01:00.000Z',
    });
  } finally {
    db.close();
  }
});

test('pending approval subject is unique per tenant and action, and can be resubmitted after review', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedTenant(db, 'tenant-B');
    seedStaff(db, 'tenant-A', 'maker-A', 'manager');
    seedStaff(db, 'tenant-B', 'maker-B', 'manager');
    seedStaff(db, 'tenant-A', 'checker-A', 'store_owner');
    insertApproval(db, { id: 'approval-A', tenantId: 'tenant-A', makerId: 'maker-A', subjectKey: 'variant-A' });

    assert.throws(() => {
      insertApproval(db, { id: 'approval-A2', tenantId: 'tenant-A', makerId: 'maker-A', subjectKey: 'variant-A' });
    }, /UNIQUE constraint failed/u);

    insertApproval(db, { id: 'approval-B', tenantId: 'tenant-B', makerId: 'maker-B', subjectKey: 'variant-A' });
    db.prepare(`
      UPDATE inventory_approval_requests
      SET status = 'rejected', checker_id = 'checker-A', checker_name = 'Checker',
          reviewed_at = '2026-12-15T01:00:00.000Z', review_note = 'Rejected'
      WHERE id = 'approval-A'
    `).run();
    insertApproval(db, { id: 'approval-A3', tenantId: 'tenant-A', makerId: 'maker-A', subjectKey: 'variant-A' });
  } finally {
    db.close();
  }
});

test('reviewed approval submission fields cannot be rewritten or reopened', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedStaff(db, 'tenant-A', 'maker-A', 'manager');
    seedStaff(db, 'tenant-A', 'checker-A', 'store_owner');
    insertApproval(db, { id: 'approval-A', tenantId: 'tenant-A', makerId: 'maker-A', subjectKey: 'variant-A' });
    db.prepare(`
      UPDATE inventory_approval_requests
      SET status = 'rejected', checker_id = 'checker-A', checker_name = 'Checker',
          reviewed_at = '2026-12-15T01:00:00.000Z'
      WHERE id = 'approval-A'
    `).run();
    assert.throws(() => {
      db.prepare("UPDATE inventory_approval_requests SET payload_json = '{\"delta\":999}' WHERE id = 'approval-A'").run();
    }, /submission is immutable/u);
    assert.throws(() => {
      db.prepare("UPDATE inventory_approval_requests SET status = 'pending' WHERE id = 'approval-A'").run();
    }, /cannot be reopened/u);
  } finally {
    db.close();
  }
});

test('pricing rules are tenant-scoped, versioned, and approved versions immutable', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedTenant(db, 'tenant-B');
    seedProduct(db, 'tenant-A', 'product-A', 'variant-A');
    seedProduct(db, 'tenant-B', 'product-B', 'variant-B');
    db.prepare(`
      INSERT INTO pricing_rules (
        id, tenant_id, product_id, variant_id, kind, version,
        unit_price_minor, status, created_at, updated_at
      ) VALUES ('rule-A', 'tenant-A', 'product-A', 'variant-A', 'promotion', 1,
                9000, 'approved', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z')
    `).run();
    assert.throws(() => {
      db.prepare(`
        INSERT INTO pricing_rules (
          id, tenant_id, product_id, variant_id, kind, version,
          unit_price_minor, status, created_at, updated_at
        ) VALUES ('rule-invalid', 'tenant-B', 'product-A', 'variant-A', 'promotion', 1,
                  9000, 'pending', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z')
      `).run();
    }, /FOREIGN KEY constraint failed/u);
    assert.throws(() => {
      db.prepare("UPDATE pricing_rules SET unit_price_minor = 1 WHERE id = 'rule-A'").run();
    }, /approved pricing rule versions are immutable/u);
  } finally {
    db.close();
  }
});
