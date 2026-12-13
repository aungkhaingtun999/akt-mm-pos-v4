import type { AuthUser, InventoryApprovalRequest } from '../src/types/pos.ts';

export function canSubmitInventoryApproval(auth: AuthUser): boolean {
  return auth.role === 'super_admin' || Boolean(auth.permissions.requestCatalogChanges);
}

export function canReviewInventoryApproval(auth: AuthUser): boolean {
  return auth.role === 'super_admin' || Boolean(auth.permissions.approveCatalogChanges);
}

export function getInventoryApprovalReviewError(
  request: Pick<InventoryApprovalRequest, 'makerId' | 'status'>,
  checkerId: string,
): string | null {
  if (request.makerId === checkerId) return 'Self-approval is forbidden.';
  if (request.status !== 'pending') return `Request is already ${request.status}.`;
  return null;
}

export function applyApprovedStockDelta(currentQty: number, delta: number): number {
  if (!Number.isSafeInteger(currentQty) || currentQty < 0) throw new Error('Current stock balance is invalid.');
  if (!Number.isSafeInteger(delta) || delta === 0) throw new Error('A valid non-zero stock delta is required.');
  const next = currentQty + delta;
  if (!Number.isSafeInteger(next) || next < 0) throw new Error('Approved adjustment would reduce stock below zero.');
  return next;
}

export function hasApprovalSnapshotConflict(current: unknown, before: unknown): boolean {
  return JSON.stringify(current) !== JSON.stringify(before);
}

export const INVENTORY_APPROVAL_ENDPOINT = '/api/inventory-approvals';

export function getDirectCatalogMutationBlock(action: string) {
  return {
    code: 'APPROVAL_REQUIRED' as const,
    error: `${action} must be submitted as a Maker–Checker approval request. Direct catalog and inventory mutations are disabled.`,
    requestEndpoint: INVENTORY_APPROVAL_ENDPOINT,
  };
}
