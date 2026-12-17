import { randomUUID } from 'node:crypto';
import type { InventoryBatch, InventoryBatchAllocation } from '../src/types/pos.ts';

export function getUnexpiredBatchQuantity(
  batches: InventoryBatch[],
  tenantId: string,
  productId: string,
  variantId: string,
  asOf = new Date(),
): number {
  const today = asOf.toISOString().slice(0, 10);
  return batches
    .filter((batch) => batch.tenantId === tenantId && batch.productId === productId &&
      batch.variantId === variantId && batch.remainingQty > 0 &&
      (!batch.expiryDate || batch.expiryDate >= today))
    .reduce((total, batch) => total + batch.remainingQty, 0);
}

export function receiveInventoryBatch(input: Omit<InventoryBatch, 'id' | 'remainingQty'> & { id?: string }): InventoryBatch {
  if (!Number.isSafeInteger(input.receivedQty) || input.receivedQty <= 0) {
    throw new Error('Received quantity must be a positive whole number.');
  }
  if (!Number.isSafeInteger(input.unitCostMmk) || input.unitCostMmk < 0) {
    throw new Error('Batch unit cost must be a non-negative whole number.');
  }
  if (input.expiryDate && (!/^\d{4}-\d{2}-\d{2}$/.test(input.expiryDate) ||
      Number.isNaN(Date.parse(`${input.expiryDate}T00:00:00Z`)) ||
      new Date(`${input.expiryDate}T00:00:00Z`).toISOString().slice(0, 10) !== input.expiryDate)) {
    throw new Error('Batch expiry date must be a valid YYYY-MM-DD date.');
  }
  return { ...input, id: input.id || `bat_${randomUUID()}`, remainingQty: input.receivedQty };
}

export function consumeFifoBatches(
  batches: InventoryBatch[],
  input: { tenantId: string; productId: string; variantId: string; quantity: number; referenceId: string; orderLineId: string; asOf?: Date; includeExpired?: boolean },
): { batches: InventoryBatch[]; allocations: InventoryBatchAllocation[] } {
  if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) throw new Error('Sale quantity must be a positive whole number.');
  const today = (input.asOf || new Date()).toISOString().slice(0, 10);
  const eligible = batches
    .filter((batch) => batch.tenantId === input.tenantId && batch.productId === input.productId &&
      batch.variantId === input.variantId && batch.remainingQty > 0 &&
      (input.includeExpired || !batch.expiryDate || batch.expiryDate >= today))
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  const available = eligible.reduce((total, batch) => total + batch.remainingQty, 0);
  if (available < input.quantity) {
    throw new Error(`Insufficient unexpired batch stock. Available: ${available}; requested: ${input.quantity}.`);
  }
  let remaining = input.quantity;
  const next = batches.map((batch) => ({ ...batch }));
  const allocations: InventoryBatchAllocation[] = [];
  for (const candidate of eligible) {
    if (remaining === 0) break;
    const batch = next.find((item) => item.id === candidate.id)!;
    const quantity = Math.min(batch.remainingQty, remaining);
    batch.remainingQty -= quantity;
    remaining -= quantity;
    allocations.push({
      id: `bala_${input.referenceId}_${input.orderLineId}_${allocations.length}`,
      batchId: batch.id,
      tenantId: input.tenantId,
      productId: input.productId,
      variantId: input.variantId,
      referenceId: input.referenceId,
      orderLineId: input.orderLineId,
      quantity,
      unitCostMmk: batch.unitCostMmk,
      createdAt: (input.asOf || new Date()).toISOString(),
    });
  }
  return { batches: next, allocations };
}

export function restoreBatchAllocations(
  batches: InventoryBatch[],
  allocations: InventoryBatchAllocation[],
  input: { tenantId: string; productId: string; variantId: string; orderLineId: string; quantity: number },
): { batches: InventoryBatch[]; allocations: InventoryBatchAllocation[] } {
  if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) throw new Error('Restock quantity must be a positive whole number.');
  const matching = allocations.filter((item) => item.tenantId === input.tenantId &&
    item.productId === input.productId && item.variantId === input.variantId &&
    item.orderLineId === input.orderLineId);
  const availableToRestore = matching.reduce((total, item) => total + item.quantity - (item.restoredQty || 0), 0);
  const sourceBatches = new Map(batches.map((batch) => [batch.id, batch]));
  if (matching.some((item) => !sourceBatches.has(item.batchId))) {
    throw new Error('Original source batch is missing; manual inventory reconciliation is required.');
  }
  const invalidSource = matching.some((item) => {
    const batch = sourceBatches.get(item.batchId)!;
    return batch.tenantId !== item.tenantId || batch.productId !== item.productId ||
      batch.variantId !== item.variantId || batch.unitCostMmk !== item.unitCostMmk;
  });
  if (invalidSource) {
    throw new Error('Original source batch reference or unit cost is inconsistent; manual inventory reconciliation is required.');
  }
  if (availableToRestore < input.quantity) throw new Error('Original batch allocation is unavailable or already fully restored; manual review is required.');
  let remaining = input.quantity;
  const nextAllocations = allocations.map((item) => {
    if (remaining === 0 || !matching.some((match) => match.id === item.id)) return item;
    const unreturned = item.quantity - (item.restoredQty || 0);
    const restoreQty = Math.min(unreturned, remaining);
    remaining -= restoreQty;
    return { ...item, restoredQty: (item.restoredQty || 0) + restoreQty };
  });
  const restoredByBatch = new Map<string, number>();
  for (let index = 0; index < allocations.length; index += 1) {
    const before = allocations[index];
    const after = nextAllocations[index];
    const delta = (after.restoredQty || 0) - (before.restoredQty || 0);
    if (delta > 0) restoredByBatch.set(before.batchId, (restoredByBatch.get(before.batchId) || 0) + delta);
  }
  const exceedsReceivedQuantity = batches.some((batch) =>
    batch.remainingQty + (restoredByBatch.get(batch.id) || 0) > batch.receivedQty
  );
  if (exceedsReceivedQuantity) {
    throw new Error('Restock would exceed the original batch received quantity; manual inventory reconciliation is required.');
  }
  const nextBatches = batches.map((batch) => {
    const delta = restoredByBatch.get(batch.id) || 0;
    return delta ? { ...batch, remainingQty: batch.remainingQty + delta } : batch;
  });
  return { batches: nextBatches, allocations: nextAllocations };
}
