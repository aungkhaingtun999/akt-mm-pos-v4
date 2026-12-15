import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migrations = [
  readFileSync(new URL('../server/sqlite/migrations/0001_core_foundation.sql', import.meta.url), 'utf8'),
  readFileSync(new URL('../server/sqlite/migrations/0002_staff_shifts_approvals_pricing.sql', import.meta.url), 'utf8'),
  readFileSync(new URL('../server/sqlite/migrations/0003_finance_audit_and_platform.sql', import.meta.url), 'utf8'),
  readFileSync(new URL('../server/sqlite/migrations/0004_locations_and_plan_catalog.sql', import.meta.url), 'utf8'),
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

test('branch locations are tenant-scoped and location codes are unique within a tenant', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    seedTenant(db, 'tenant-B');
    const insert = db.prepare(`
      INSERT INTO branch_locations (id, tenant_id, name, code, is_active, created_at)
      VALUES (?, ?, ?, ?, 1, '2026-12-15T00:00:00.000Z')
    `);
    insert.run('loc-A1', 'tenant-A', 'Main', 'MAIN');
    assert.throws(() => insert.run('loc-A2', 'tenant-A', 'Main duplicate', 'MAIN'), /UNIQUE constraint failed/u);
    insert.run('loc-B1', 'tenant-B', 'Main', 'MAIN');
    assert.throws(() => insert.run('loc-cross', 'tenant-C', 'Missing tenant', 'X'), /FOREIGN KEY constraint failed/u);
    assert.equal((db.prepare('SELECT count(*) AS count FROM branch_locations WHERE code = ?').get('MAIN') as { count: number }).count, 2);
  } finally {
    db.close();
  }
});

test('platform plan definitions are global, validated, and independent of tenant assignment', () => {
  const db = createDatabase();
  try {
    seedTenant(db, 'tenant-A');
    db.prepare(`
      INSERT INTO platform_plan_definitions (
        tier, name, target_audience, monthly_fee_minor, max_products,
        max_staff, max_locations, offline_sync, is_active
      ) VALUES ('starter', 'Starter', 'Small shops', 3500000, 50, 2, 1, 0, 1)
    `).run();
    const tenant = db.prepare('SELECT plan_tier FROM tenants WHERE id = ?').get('tenant-A') as { plan_tier: string };
    assert.equal(tenant.plan_tier, 'starter');
    const plan = db.prepare('SELECT monthly_fee_minor, max_products, offline_sync FROM platform_plan_definitions WHERE tier = ?')
      .get('starter') as { monthly_fee_minor: number; max_products: number; offline_sync: number };
    assert.deepEqual({ ...plan }, { monthly_fee_minor: 3500000, max_products: 50, offline_sync: 0 });
    assert.throws(() => {
      db.prepare(`
        INSERT INTO platform_plan_definitions (
          tier, name, target_audience, monthly_fee_minor, max_products,
          max_staff, max_locations, offline_sync
        ) VALUES ('invalid', 'Invalid', 'Test', -1, 1, 1, 1, 0)
      `).run();
    }, /CHECK constraint failed/u);
  } finally {
    db.close();
  }
});
