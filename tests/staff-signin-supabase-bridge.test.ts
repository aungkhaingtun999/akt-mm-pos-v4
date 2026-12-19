import assert from 'node:assert/strict';
import test from 'node:test';

import { isPosDatabaseState } from '../server/supabase-store.ts';
import { resolveStaffLoginCandidates } from '../server/staff-signin-identity-resolver.ts';

function state(overrides: Record<string, unknown> = {}) {
  return {
    tenants: [], products: [], orders: [], tables: [], shifts: [], staff: [],
    customers: [], creditTransactions: [], itemLedger: [],
    inventoryApprovalRequests: [], expenses: [], heldTickets: [],
    adminAuditLogs: [], rentalInvoices: [], platformConfig: {},
    ...overrides,
  };
}

test('legacy Supabase snapshots without Sign-In ID mappings remain readable', () => {
  assert.equal(isPosDatabaseState(state()), true);
});

test('Supabase snapshots accept valid additive Sign-In ID mappings', () => {
  const mapping = {
    signInId: 'AKTA000014',
    tenantId: 'tenant-a',
    staffId: 'stf_original_001',
    status: 'active',
    formatVersion: 1,
    assignedAt: '2026-12-19T00:00:00.000Z',
  };
  const staff = [{ id: 'stf_original_001', tenantId: 'tenant-a' }];
  assert.equal(isPosDatabaseState(state({ staff, staffSignInIdentities: [mapping] })), true);
  assert.equal(isPosDatabaseState(state({ staff, staffSignInIdentities: [{ ...mapping, signInId: 'AKTA000017' }] })), false);
});

test('Supabase snapshots fail closed for malformed Sign-In ID mapping collections', () => {
  assert.equal(isPosDatabaseState(state({ staffSignInIdentities: {} })), false);
  assert.equal(isPosDatabaseState(state({ staffSignInIdentities: [{ signInId: 'bad' }] })), false);
  const staff = [{ id: 'stf_original_001', tenantId: 'tenant-a' }];
  const mapping = {
    signInId: 'AKTA000014', tenantId: 'tenant-a', staffId: 'stf_original_001',
    status: 'active', formatVersion: 1, assignedAt: '2026-12-19T00:00:00.000Z',
  };
  assert.equal(isPosDatabaseState(state({ staff, staffSignInIdentities: [mapping, mapping] })), false);
  assert.equal(isPosDatabaseState(state({ staff, staffSignInIdentities: [mapping, { ...mapping, signInId: 'AKTB000013' }] })), false);
  assert.equal(isPosDatabaseState(state({ staff: [], staffSignInIdentities: [mapping] })), false);
  assert.equal(isPosDatabaseState(state({ staff: undefined, staffSignInIdentities: [mapping] })), false);
  assert.equal(isPosDatabaseState(state({ staff, staffSignInIdentities: [{ ...mapping, status: 'revoked' }] })), false);
  assert.equal(isPosDatabaseState(state({ staff, staffSignInIdentities: [{ ...mapping, status: 'revoked', revokedAt: '2026-12-19T01:00:00.000Z' }] })), true);
});

test('cloud Sign-In ID resolution preserves original staff id and rejects revoked or cross-tenant mappings', () => {
  const staff = [{
    id: 'stf_original_001',
    tenantId: 'tenant-a',
    name: 'Existing Cashier',
    email: 'cashier@example.test',
    role: 'cashier',
    passwordHash: 'existing-hash',
    active: true,
    permissions: {
      viewCostPrice: false, applyDiscount: false, processRefund: false,
      manageCatalog: false, closeShift: false, editSettings: false,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
  }];
  const active = [{
    signInId: 'AKTA000014', tenantId: 'tenant-a',
    staffId: 'stf_original_001', status: 'active' as const,
  }];
  const resolved = resolveStaffLoginCandidates({
    staff, mappings: active, identifier: 'akta000014', tenantId: 'tenant-a',
  });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].id, 'stf_original_001');
  assert.equal(resolved[0].passwordHash, 'existing-hash');

  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings: [{ ...active[0], status: 'revoked' }],
    identifier: 'AKTA000014', tenantId: 'tenant-a',
  }), []);
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings: active, identifier: 'AKTA000014', tenantId: 'tenant-b',
  }), []);
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings: active, identifier: 'AKTA000017X', tenantId: 'tenant-a',
  }), []);
});
