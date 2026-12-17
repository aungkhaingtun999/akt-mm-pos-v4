import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeFifoBatches, getUnexpiredBatchQuantity, receiveInventoryBatch, restoreBatchAllocations } from '../server/inventory-batches.ts';
import type { InventoryBatch } from '../src/types/pos.ts';

const base: InventoryBatch[] = [
  { id: 'b-old', tenantId: 't1', productId: 'p1', variantId: 'v1', batchNo: 'OLD', supplier: 'A', receivedAt: '2026-01-01T00:00:00.000Z', receivedQty: 5, remainingQty: 5, unitCostMmk: 100, referenceId: 'PO-1', source: 'purchase_in' },
  { id: 'b-new', tenantId: 't1', productId: 'p1', variantId: 'v1', batchNo: 'NEW', receivedAt: '2026-02-01T00:00:00.000Z', receivedQty: 8, remainingQty: 8, unitCostMmk: 120, referenceId: 'PO-2', source: 'purchase_in' },
];

test('batch receipt validates quantity, cost and expiry date', () => {
  assert.equal(receiveInventoryBatch({ tenantId:'t1', productId:'p1', variantId:'v1', receivedAt:'2026-01-01T00:00:00.000Z', receivedQty:3, unitCostMmk:0, referenceId:'PO', source:'purchase_in' }).remainingQty, 3);
  assert.throws(() => receiveInventoryBatch({ tenantId:'t1', productId:'p1', variantId:'v1', receivedAt:'2026-01-01T00:00:00.000Z', receivedQty:0, unitCostMmk:100, referenceId:'PO', source:'purchase_in' }));
  assert.throws(() => receiveInventoryBatch({ tenantId:'t1', productId:'p1', variantId:'v1', receivedAt:'2026-01-01T00:00:00.000Z', receivedQty:1, unitCostMmk:-1, referenceId:'PO', source:'purchase_in' }));
  assert.throws(() => receiveInventoryBatch({ tenantId:'t1', productId:'p1', variantId:'v1', receivedAt:'2026-01-01T00:00:00.000Z', receivedQty:1, unitCostMmk:1, referenceId:'PO', source:'purchase_in', expiryDate:'2026-02-30' }));
});

test('FIFO consumes oldest eligible batch first and records exact cost allocations', () => {
  const result = consumeFifoBatches(base, { tenantId:'t1', productId:'p1', variantId:'v1', quantity:7, referenceId:'POS-1', orderLineId:'line-1', asOf:new Date('2026-02-10T00:00:00.000Z') });
  assert.deepEqual(result.allocations.map((item) => [item.batchId,item.quantity,item.unitCostMmk]), [['b-old',5,100],['b-new',2,120]]);
  assert.deepEqual(result.batches.map((item) => item.remainingQty), [0,6]);
});

test('expired stock is excluded from sellable quantity and FIFO allocation', () => {
  const batches = [{ ...base[0], expiryDate:'2026-02-01' }, base[1]];
  assert.equal(getUnexpiredBatchQuantity(batches,'t1','p1','v1',new Date('2026-02-10T00:00:00.000Z')),8);
  assert.throws(() => consumeFifoBatches(batches,{tenantId:'t1',productId:'p1',variantId:'v1',quantity:9,referenceId:'POS-2',orderLineId:'line-2',asOf:new Date('2026-02-10T00:00:00.000Z')}), /Insufficient unexpired batch stock/u);
});

test('tenant and variant boundaries are enforced during FIFO allocation', () => {
  assert.throws(() => consumeFifoBatches(base,{tenantId:'t2',productId:'p1',variantId:'v1',quantity:1,referenceId:'POS',orderLineId:'line'}), /Insufficient unexpired batch stock/u);
});

test('restock returns to the original batch allocation only', () => {
  const consumed = consumeFifoBatches(base,{tenantId:'t1',productId:'p1',variantId:'v1',quantity:7,referenceId:'POS-3',orderLineId:'line-3',asOf:new Date('2026-02-10T00:00:00.000Z')});
  const restored = restoreBatchAllocations(consumed.batches,consumed.allocations,{tenantId:'t1',productId:'p1',variantId:'v1',orderLineId:'line-3',quantity:5});
  assert.deepEqual(restored.batches.map((item) => item.remainingQty),[5,6]);
});

test('partial returns restore the same FIFO allocation at most once', () => {
  const consumed = consumeFifoBatches(base, { tenantId:'t1', productId:'p1', variantId:'v1', quantity:7, referenceId:'POS-4', orderLineId:'line-4', asOf:new Date('2026-02-10T00:00:00.000Z') });
  const first = restoreBatchAllocations(consumed.batches, consumed.allocations, { tenantId:'t1', productId:'p1', variantId:'v1', orderLineId:'line-4', quantity:3 });
  assert.deepEqual(first.batches.map((item) => item.remainingQty), [3,6]);
  const second = restoreBatchAllocations(first.batches, first.allocations, { tenantId:'t1', productId:'p1', variantId:'v1', orderLineId:'line-4', quantity:2 });
  assert.deepEqual(second.batches.map((item) => item.remainingQty), [5,6]);
  assert.throws(() => restoreBatchAllocations(second.batches, second.allocations, { tenantId:'t1', productId:'p1', variantId:'v1', orderLineId:'line-4', quantity:3 }), /already fully restored/u);
});
