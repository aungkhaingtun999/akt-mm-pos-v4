import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migrations = [
  readFileSync(new URL('../server/sqlite/migrations/0001_core_foundation.sql', import.meta.url), 'utf8'),
  readFileSync(new URL('../server/sqlite/migrations/0002_staff_shifts_approvals_pricing.sql', import.meta.url), 'utf8'),
  readFileSync(new URL('../server/sqlite/migrations/0003_finance_audit_and_platform.sql', import.meta.url), 'utf8'),
];

function createDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const migration of migrations) db.exec(migration);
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

test('expenses are tenant-scoped and monetary amounts require integer minor units', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedTenant(db, 'tenant-B');
    db.prepare(`
      INSERT INTO expenses (
        id, tenant_id, category, title, amount_minor, paid_from_cash_drawer, recorded_by, created_at
      ) VALUES ('expense-A', 'tenant-A', 'utilities', 'Electricity', 125050, 1, 'Owner', '2026-12-15T00:00:00.000Z')
    `).run();
    assert.throws(() => {
      db.prepare(`
        INSERT INTO expenses (
          id, tenant_id, category, title, amount_minor, paid_from_cash_drawer, recorded_by, created_at
        ) VALUES ('expense-bad', 'tenant-A', 'utilities', 'Bad decimal', 12.5, 1, 'Owner', '2026-12-15T00:00:00.000Z')
      `).run();
    }, /cannot store REAL value in INTEGER column/u);
    assert.throws(() => {
      db.prepare(`
        INSERT INTO expenses (
          id, tenant_id, category, title, amount_minor, paid_from_cash_drawer, recorded_by, created_at
        ) VALUES ('expense-cross', 'tenant-C', 'rent', 'Rent', 10000, 0, 'Owner', '2026-12-15T00:00:00.000Z')
      `).run();
    }, /FOREIGN KEY constraint failed/u);
  } finally {
    db.close();
  }
});

test('held tickets validate JSON arrays and prevent cross-tenant table references', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedTenant(db, 'tenant-B');
    db.prepare(`
      INSERT INTO restaurant_tables (id, tenant_id, label, seats, status)
      VALUES ('table-A', 'tenant-A', 'T1', 4, 'available')
    `).run();
    db.prepare(`
      INSERT INTO held_tickets (
        id, tenant_id, label, customer_name, table_id, service_type,
        discount_minor, items_json, created_at
      ) VALUES ('held-A', 'tenant-A', 'Dinner', 'Guest', 'table-A', 'dine_in',
                500, '[{"productId":"p1","quantity":2}]', '2026-12-15T00:00:00.000Z')
    `).run();
    assert.throws(() => {
      db.prepare(`
        INSERT INTO held_tickets (
          id, tenant_id, label, table_id, discount_minor, items_json, created_at
        ) VALUES ('held-cross', 'tenant-B', 'Cross tenant', 'table-A', 0, '[]', '2026-12-15T00:00:00.000Z')
      `).run();
    }, /FOREIGN KEY constraint failed/u);
    assert.throws(() => {
      db.prepare(`
        INSERT INTO held_tickets (
          id, tenant_id, label, discount_minor, items_json, created_at
        ) VALUES ('held-invalid', 'tenant-A', 'Invalid', 0, '{"not":"array"}', '2026-12-15T00:00:00.000Z')
      `).run();
    }, /CHECK constraint failed/u);
  } finally {
    db.close();
  }
});

test('admin audit logs allow platform actors and are append-only', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    db.prepare(`
      INSERT INTO admin_audit_logs (
        id, actor_name, actor_role, tenant_id, tenant_name, action, detail, created_at
      ) VALUES ('audit-A', 'Platform Admin', 'super_admin', NULL, '', 'tenant_suspend',
                'Suspension approved', '2026-12-15T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO admin_audit_logs (
        id, actor_name, actor_role, tenant_id, tenant_name, action, detail, created_at
      ) VALUES ('audit-B', 'Store Owner', 'store_owner', 'tenant-A', 'Tenant A', 'settings_update',
                'Receipt footer changed', '2026-12-15T00:01:00.000Z')
    `).run();
    assert.throws(() => {
      db.prepare("UPDATE admin_audit_logs SET detail = 'rewritten' WHERE id = 'audit-B'").run();
    }, /append-only/u);
    assert.throws(() => {
      db.prepare("DELETE FROM admin_audit_logs WHERE id = 'audit-B'").run();
    }, /append-only/u);
  } finally {
    db.close();
  }
});

test('rental invoices enforce tenant invoice identity and paid timestamp consistency', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    db.prepare(`
      INSERT INTO rental_invoices (
        id, tenant_id, invoice_number, tenant_name_snapshot, plan_tier, billing_cycle,
        amount_minor, payment_channel, reference_no, status, period_label, paid_at, created_at
      ) VALUES ('invoice-A', 'tenant-A', 'INV-001', 'Tenant A', 'pro', 'monthly',
                7500000, 'kbzpay', 'K-001', 'paid', 'Dec 2026',
                '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z')
    `).run();
    assert.throws(() => {
      db.prepare(`
        INSERT INTO rental_invoices (
          id, tenant_id, invoice_number, tenant_name_snapshot, plan_tier, billing_cycle,
          amount_minor, payment_channel, reference_no, status, period_label, created_at
        ) VALUES ('invoice-bad', 'tenant-A', 'INV-002', 'Tenant A', 'pro', 'monthly',
                  7500000, 'cash', '', 'paid', 'Dec 2026', '2026-12-15T00:00:00.000Z')
      `).run();
    }, /CHECK constraint failed/u);
    assert.throws(() => {
      db.prepare(`
        INSERT INTO rental_invoices (
          id, tenant_id, invoice_number, tenant_name_snapshot, plan_tier, billing_cycle,
          amount_minor, payment_channel, reference_no, status, period_label, created_at
        ) VALUES ('invoice-cross', 'tenant-Z', 'INV-001', 'Other', 'pro', 'monthly',
                  7500000, 'cash', '', 'pending', 'Dec 2026', '2026-12-15T00:00:00.000Z')
      `).run();
    }, /FOREIGN KEY constraint failed/u);
  } finally {
    db.close();
  }
});

test('local platform config is a singleton and cannot be deleted', () => {
  const db = createDatabase();
  try {
    db.prepare(`
      INSERT INTO local_platform_config (
        singleton_id, default_trial_days, enforce_plan_limits, maintenance_read_only,
        super_admin_password_hash, super_admin_totp_secret_encrypted,
        super_admin_recovery_code_hashes_json
      ) VALUES (1, 14, 1, 0, 'local-hash', 'encrypted-local-secret', '["hash-1","hash-2"]')
    `).run();
    assert.throws(() => {
      db.prepare(`
        INSERT INTO local_platform_config (singleton_id, default_trial_days, enforce_plan_limits, maintenance_read_only)
        VALUES (2, 14, 1, 0)
      `).run();
    }, /CHECK constraint failed/u);
    assert.throws(() => {
      db.prepare('DELETE FROM local_platform_config WHERE singleton_id = 1').run();
    }, /singleton cannot be deleted/u);
    const row = db.prepare('SELECT super_admin_password_hash, super_admin_totp_secret_encrypted FROM local_platform_config WHERE singleton_id = 1')
      .get() as { super_admin_password_hash: string; super_admin_totp_secret_encrypted: string };
    assert.equal(row.super_admin_password_hash, 'local-hash');
    assert.equal(row.super_admin_totp_secret_encrypted, 'encrypted-local-secret');
  } finally {
    db.close();
  }
});
