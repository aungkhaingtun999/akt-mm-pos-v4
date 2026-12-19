import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const schema = readFileSync(new URL('./fixtures/pos-domain-schema-v1.sql', import.meta.url), 'utf8');

test('revoked Sign-In ID mapping cannot be reactivated, edited, deleted or reused', () => {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(schema);
    db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').run(
      'tenant-a', 'Tenant A', '2026-12-19T00:00:00.000Z',
    );
    db.prepare(`
      INSERT INTO staff_members
        (id, tenant_id, name, email, password_hash, role, active, permissions_json, created_at)
      VALUES ('staff-original', 'tenant-a', 'Cashier', 'cashier@example.invalid',
              'existing-hash', 'cashier', 1, '{}', '2026-12-19T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO staff_signin_identities
        (identity_id, sign_in_id, tenant_id, staff_id, format_version, assigned_at)
      VALUES ('identity-original', 'ABCX000011', 'tenant-a', 'staff-original', 1,
              '2026-12-19T00:00:00.000Z')
    `).run();

    db.prepare(`
      UPDATE staff_signin_identities
      SET status = 'revoked', revoked_at = '2026-12-19T01:00:00.000Z'
      WHERE identity_id = 'identity-original'
    `).run();

    const forbiddenUpdates = [
      "UPDATE staff_signin_identities SET status = 'active', revoked_at = NULL WHERE identity_id = 'identity-original'",
      "UPDATE staff_signin_identities SET revoked_at = '2026-12-19T02:00:00.000Z' WHERE identity_id = 'identity-original'",
      "UPDATE staff_signin_identities SET status = 'revoked' WHERE identity_id = 'identity-original'",
      "UPDATE staff_signin_identities SET sign_in_id = 'ABCX000012' WHERE identity_id = 'identity-original'",
    ];
    for (const sql of forbiddenUpdates) {
      assert.throws(() => db.exec(sql), /Sign-In identity keys are immutable|CHECK constraint failed/);
    }
    assert.throws(() => db.exec(
      "DELETE FROM staff_signin_identities WHERE identity_id = 'identity-original'",
    ), /Sign-In identity mappings are permanent/);
    assert.throws(() => db.prepare(`
      INSERT INTO staff_signin_identities
        (identity_id, sign_in_id, tenant_id, staff_id, format_version, assigned_at)
      VALUES ('identity-reuse', 'ABCX000011', 'tenant-a', 'staff-original', 1,
              '2026-12-19T02:00:00.000Z')
    `).run(), /UNIQUE constraint failed/);

    const retained = db.prepare(`
      SELECT identity_id, sign_in_id, tenant_id, staff_id, status, revoked_at
      FROM staff_signin_identities WHERE identity_id = 'identity-original'
    `).get();
    assert.deepEqual({ ...retained }, {
      identity_id: 'identity-original',
      sign_in_id: 'ABCX000011',
      tenant_id: 'tenant-a',
      staff_id: 'staff-original',
      status: 'revoked',
      revoked_at: '2026-12-19T01:00:00.000Z',
    });
  } finally {
    db.close();
  }
});
