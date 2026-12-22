import assert from 'node:assert/strict';
import test from 'node:test';
import { validateLocalBootstrapSnapshot, type LocalBootstrapSnapshot } from '../src/lib/local-bootstrap-snapshot.ts';

function snapshot(overrides: Partial<LocalBootstrapSnapshot> = {}): LocalBootstrapSnapshot {
  return {
    tenantId: 'tenant-a',
    actorId: 'staff-a',
    role: 'store_owner',
    fetchedAt: '2026-12-22T01:00:00.000Z',
    payload: {
      currentUser: { id: 'staff-a', tenantId: 'tenant-a', role: 'store_owner' },
      tenants: [{ id: 'tenant-a' }],
      products: [{ id: 'product-a', tenantId: 'tenant-a' }],
      orders: [{ id: 'order-a', tenantId: 'tenant-a', cashierId: 'staff-b' }],
      shifts: [{ id: 'shift-a', tenantId: 'tenant-a', cashierId: 'staff-b' }],
      inventoryBatches: [{ id: 'batch-a', tenantId: 'tenant-a' }],
    },
    ...overrides,
  };
}

test('accepts a tenant-scoped owner bootstrap snapshot', () => {
  assert.doesNotThrow(() => validateLocalBootstrapSnapshot(snapshot()));
});

test('rejects a bootstrap whose current user or tenant differs from the snapshot key', () => {
  assert.throws(() => validateLocalBootstrapSnapshot(snapshot({
    payload: { ...snapshot().payload, currentUser: { id: 'staff-b', tenantId: 'tenant-a', role: 'store_owner' } },
  })), /current user/u);
  assert.throws(() => validateLocalBootstrapSnapshot(snapshot({
    payload: { ...snapshot().payload, tenants: [{ id: 'tenant-b' }] },
  })), /exactly the authenticated tenant/u);
  assert.throws(() => validateLocalBootstrapSnapshot(snapshot({ tenantId: 'tenant-b' })), /current user/u);
});

test('rejects cross-tenant records in every tenant-scoped collection', () => {
  for (const collection of [
    'locations', 'products', 'orders', 'tables', 'shifts', 'staff',
    'staffSignInIdentities', 'customers', 'creditTransactions', 'itemLedger',
    'inventoryBatches', 'inventoryBatchAllocations', 'inventoryApprovalRequests',
    'pricingRules', 'expenses', 'heldTickets', 'adminAuditLogs',
  ]) {
    const payload = { ...snapshot().payload, [collection]: [{ id: 'foreign', tenantId: 'tenant-b' }] };
    assert.throws(() => validateLocalBootstrapSnapshot(snapshot({ payload })), /outside the authenticated tenant/u, collection);
  }
});

test('enforces cashier-specific order, shift and inventory visibility', () => {
  const base = snapshot();
  const cashierPayload = {
    ...base.payload,
    currentUser: { id: 'cashier-a', tenantId: 'tenant-a', role: 'cashier' },
    orders: [{ id: 'order-a', tenantId: 'tenant-a', cashierId: 'cashier-b' }],
    shifts: [{ id: 'shift-a', tenantId: 'tenant-a', cashierId: 'cashier-a' }],
    inventoryBatches: [],
    inventoryBatchAllocations: [],
  };
  assert.throws(() => validateLocalBootstrapSnapshot(snapshot({
    actorId: 'cashier-a', role: 'cashier', payload: cashierPayload,
  })), /another cashier\u2019s order/u);

  assert.throws(() => validateLocalBootstrapSnapshot(snapshot({
    actorId: 'cashier-a',
    role: 'cashier',
    payload: {
      ...cashierPayload,
      orders: [{ id: 'order-a', tenantId: 'tenant-a', cashierId: 'cashier-a' }],
      inventoryBatches: [{ id: 'batch-a', tenantId: 'tenant-a' }],
    },
  })), /cannot cache inventoryBatches/u);
});

test('rejects platform Super Admin snapshots and malformed timestamps', () => {
  assert.throws(() => validateLocalBootstrapSnapshot(snapshot({ role: 'super_admin' as never })), /Super Admin/u);
  assert.throws(() => validateLocalBootstrapSnapshot(snapshot({ fetchedAt: 'not-a-date' })), /timestamp/u);
});
