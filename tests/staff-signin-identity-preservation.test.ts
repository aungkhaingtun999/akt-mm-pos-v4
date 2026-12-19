import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveStaffLoginCandidates } from '../server/staff-signin-identity-resolver.ts';

test('synthetic Sign-In ID assignment preserves linked business history and session subjects', () => {
  const staff = [{
    id: 'stf_history_anchor_001',
    tenantId: 'tenant-history',
    name: 'Synthetic Cashier',
    email: 'cashier@fixture.invalid',
    role: 'cashier',
    passwordHash: '$argon2id$fixture-hash-must-remain-identical',
    active: true,
    permissions: { processRefund: false, closeShift: true },
    createdAt: '2026-01-01T00:00:00.000Z',
  }];
  const identities = [{
    signInId: 'AKTA000017',
    tenantId: 'tenant-history',
    staffId: 'stf_history_anchor_001',
    status: 'active' as const,
  }];

  // Synthetic references model existing operational history. They are not
  // imported into SQLite or connected to any live database.
  const orders = [{
    id: 'ord_fixture_001',
    tenantId: 'tenant-history',
    cashierId: 'stf_history_anchor_001',
  }];
  const refunds = [{
    id: 'refund_fixture_001',
    tenantId: 'tenant-history',
    refundedBy: 'stf_history_anchor_001',
    orderId: 'ord_fixture_001',
  }];
  const shifts = [{
    id: 'shift_fixture_001',
    tenantId: 'tenant-history',
    cashierId: 'stf_history_anchor_001',
  }];
  const inventoryApprovals = [{
    id: 'approval_fixture_001',
    tenantId: 'tenant-history',
    makerId: 'stf_history_anchor_001',
  }];
  const auditTrail = [{
    id: 'audit_fixture_001',
    tenantId: 'tenant-history',
    actorId: 'stf_history_anchor_001',
  }];
  const sessions = [{
    id: 'session_fixture_001',
    subject: 'stf_history_anchor_001',
  }];

  const before = structuredClone({
    staff, identities, orders, refunds, shifts, inventoryApprovals, auditTrail, sessions,
  });

  const emailResult = resolveStaffLoginCandidates({
    staff,
    mappings: identities,
    identifier: 'cashier@fixture.invalid',
    tenantId: 'tenant-history',
  });
  const signInIdResult = resolveStaffLoginCandidates({
    staff,
    mappings: identities,
    identifier: 'akta000017',
    tenantId: 'tenant-history',
  });

  assert.equal(emailResult.length, 1);
  assert.equal(signInIdResult.length, 1);
  assert.equal(emailResult[0].id, 'stf_history_anchor_001');
  assert.equal(signInIdResult[0].id, 'stf_history_anchor_001');
  assert.equal(emailResult[0].passwordHash, '$argon2id$fixture-hash-must-remain-identical');
  assert.deepEqual({
    staff, identities, orders, refunds, shifts, inventoryApprovals, auditTrail, sessions,
  }, before);

  assert.equal(orders[0].cashierId, 'stf_history_anchor_001');
  assert.equal(refunds[0].refundedBy, 'stf_history_anchor_001');
  assert.equal(shifts[0].cashierId, 'stf_history_anchor_001');
  assert.equal(inventoryApprovals[0].makerId, 'stf_history_anchor_001');
  assert.equal(auditTrail[0].actorId, 'stf_history_anchor_001');
  assert.equal(sessions[0].subject, 'stf_history_anchor_001');
});
