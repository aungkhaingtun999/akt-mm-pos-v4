import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthUser, InventoryApprovalRequest } from '../src/types/pos.ts';
import {
  applyApprovedStockDelta,
  canReviewInventoryApproval,
  canSubmitInventoryApproval,
  getDirectCatalogMutationBlock,
  getInventoryApprovalReviewError,
  hasApprovalSnapshotConflict,
} from '../server/inventory-approval-guard.ts';

const maker: AuthUser = { id: 'maker-1', role: 'manager', name: 'Maker', tenantId: 'tenant-1', permissions: { viewCostPrice: false, applyDiscount: false, processRefund: false, manageCatalog: false, requestCatalogChanges: true, approveCatalogChanges: false, closeShift: false, editSettings: false } };
const checker: AuthUser = { id: 'checker-1', role: 'store_owner', name: 'Checker', tenantId: 'tenant-1', permissions: { viewCostPrice: false, applyDiscount: false, processRefund: false, manageCatalog: false, requestCatalogChanges: false, approveCatalogChanges: true, closeShift: false, editSettings: false } };
const pending = { makerId: 'maker-1', status: 'pending' } as Pick<InventoryApprovalRequest, 'makerId' | 'status'>;

test('Maker and Checker permissions are independently enforced', () => {
  assert.equal(canSubmitInventoryApproval(maker), true);
  assert.equal(canReviewInventoryApproval(maker), false);
  assert.equal(canSubmitInventoryApproval(checker), false);
  assert.equal(canReviewInventoryApproval(checker), true);
});

test('rejects self-approval', () => {
  assert.match(getInventoryApprovalReviewError(pending, 'maker-1') || '', /Self-approval/);
});

test('rejects duplicate review of an already decided request', () => {
  assert.match(getInventoryApprovalReviewError({ makerId: 'maker-1', status: 'approved' }, 'checker-1') || '', /already approved/);
});

test('allows a different Checker to review a pending request', () => {
  assert.equal(getInventoryApprovalReviewError(pending, 'checker-1'), null);
});

test('stock delta applies to current balance, preserving intervening POS movements', () => {
  assert.equal(applyApprovedStockDelta(12, 5), 17);
  assert.equal(applyApprovedStockDelta(12, -3), 9);
});

test('rejects a stock delta that would create negative stock', () => {
  assert.throws(() => applyApprovedStockDelta(2, -3), /below zero/);
});

test('detects stale product snapshots before applying an edit/delete', () => {
  assert.equal(hasApprovalSnapshotConflict({ id: 'p1', title: 'A' }, { id: 'p1', title: 'A' }), false);
  assert.equal(hasApprovalSnapshotConflict({ id: 'p1', title: 'A', qty: 4 }, { id: 'p1', title: 'A', qty: 5 }), true);
});


test('direct catalog and inventory mutations return an approval-required response', () => {
  for (const action of [
    'Product creation',
    'Bulk catalog import',
    'Product and pricing update',
    'Product deletion',
    'Manual stock adjustment',
    'Manual inventory ledger entry',
  ]) {
    const response = getDirectCatalogMutationBlock(action);
    assert.equal(response.code, 'APPROVAL_REQUIRED');
    assert.equal(response.requestEndpoint, '/api/inventory-approvals');
    assert.match(response.error, /Direct catalog and inventory mutations are disabled/);
    assert.match(response.error, new RegExp(action));
  }
});

test('cashier without explicit permissions cannot submit or review approvals', () => {
  const cashier: AuthUser = {
    id: 'cashier-1', role: 'cashier', name: 'Cashier', tenantId: 'tenant-1',
    permissions: {
      viewCostPrice: false, applyDiscount: false, processRefund: false,
      manageCatalog: false, requestCatalogChanges: false, approveCatalogChanges: false,
      closeShift: true, editSettings: false,
    },
  };
  assert.equal(canSubmitInventoryApproval(cashier), false);
  assert.equal(canReviewInventoryApproval(cashier), false);
});

test('Super Admin approval capabilities are an explicit platform-role bypass', () => {
  const admin: AuthUser = {
    id: 'platform-admin', role: 'super_admin', name: 'Platform Admin',
    permissions: {
      viewCostPrice: false, applyDiscount: false, processRefund: false,
      manageCatalog: false, requestCatalogChanges: false, approveCatalogChanges: false,
      closeShift: false, editSettings: false,
    },
  };
  assert.equal(canSubmitInventoryApproval(admin), true);
  assert.equal(canReviewInventoryApproval(admin), true);
});
