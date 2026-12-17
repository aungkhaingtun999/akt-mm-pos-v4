import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeFifoBatches, getUnexpiredBatchQuantity, receiveInventoryBatch, restoreBatchAllocations } from '../server/inventory-batches.ts';
import type { InventoryBatch } from '../src/types/pos.ts';
import { createInitialDatabase } from '../server/seed.ts';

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


test('fresh seeded database has FIFO opening batches matching every positive stock balance', () => {
  const db = createInitialDatabase();
  assert.ok(Array.isArray(db.inventoryBatches));
  assert.deepEqual(db.inventoryBatchAllocations, []);
  for (const product of db.products) {
    for (const variant of product.variants) {
      const batches: InventoryBatch[] = (db.inventoryBatches || []).filter((batch: InventoryBatch) =>
        batch.tenantId === product.tenantId && batch.productId === product.id && batch.variantId === variant.id
      );
      const batchBalance: number = batches.reduce((total: number, batch: InventoryBatch) => total + batch.remainingQty, 0);
      assert.equal(batchBalance, Math.max(0, variant.inventoryQty),
        `Fresh seed FIFO balance must match stock for ${product.id}/${variant.id}.`);
    }
  }
});

test('refund restore cannot increase a source batch above its received quantity', () => {
  const consumed = consumeFifoBatches(base, {
    tenantId: 't1', productId: 'p1', variantId: 'v1', quantity: 2,
    referenceId: 'POS-OVER-RESTORE', orderLineId: 'line-over-restore',
    asOf: new Date('2026-02-10T00:00:00.000Z'),
  });
  const tamperedBatches = consumed.batches.map((batch) =>
    batch.id === 'b-old' ? { ...batch, remainingQty: batch.receivedQty } : batch
  );
  assert.throws(() => restoreBatchAllocations(tamperedBatches, consumed.allocations, {
    tenantId: 't1', productId: 'p1', variantId: 'v1', orderLineId: 'line-over-restore', quantity: 1,
  }), /exceed the original batch received quantity/u);
});

test('refund restore fails closed when an original source batch is missing', () => {
  const consumed = consumeFifoBatches(base, {
    tenantId: 't1', productId: 'p1', variantId: 'v1', quantity: 7,
    referenceId: 'POS-MISSING', orderLineId: 'line-missing',
    asOf: new Date('2026-02-10T00:00:00.000Z'),
  });
  const missingSourceBatch = consumed.batches.filter((batch) => batch.id !== 'b-old');
  assert.throws(() => restoreBatchAllocations(
    missingSourceBatch,
    consumed.allocations,
    { tenantId: 't1', productId: 'p1', variantId: 'v1', orderLineId: 'line-missing', quantity: 1 },
  ), /source batch is missing/u);
  assert.deepEqual(consumed.allocations.map((item) => item.restoredQty || 0), [0, 0],
    'A failed restore must not mark any allocation as returned.');
});

test('refund restore rejects allocation cost or source identity that differs from the original batch', () => {
  const consumed = consumeFifoBatches(base, {
    tenantId: 't1', productId: 'p1', variantId: 'v1', quantity: 2,
    referenceId: 'POS-TAMPER', orderLineId: 'line-tamper',
    asOf: new Date('2026-02-10T00:00:00.000Z'),
  });
  const wrongCost = consumed.allocations.map((item, index) =>
    index === 0 ? { ...item, unitCostMmk: item.unitCostMmk + 1 } : item
  );
  assert.throws(() => restoreBatchAllocations(consumed.batches, wrongCost, {
    tenantId: 't1', productId: 'p1', variantId: 'v1', orderLineId: 'line-tamper', quantity: 1,
  }), /unit cost is inconsistent/u);

  const wrongSourceBatches = consumed.batches.map((batch) =>
    batch.id === consumed.allocations[0].batchId ? { ...batch, variantId: 'other-variant' } : batch
  );
  assert.throws(() => restoreBatchAllocations(wrongSourceBatches, consumed.allocations, {
    tenantId: 't1', productId: 'p1', variantId: 'v1', orderLineId: 'line-tamper', quantity: 1,
  }), /source batch reference or unit cost is inconsistent/u);
});

test('separate receipts for the same variant create independent batches with their own lot metadata and costs', () => {
  const first = receiveInventoryBatch({
    tenantId: 't1', productId: 'p1', variantId: 'v1',
    batchNo: 'LOT-A', supplier: 'Supplier A', expiryDate: '2027-03-31',
    receivedAt: '2026-12-17T08:00:00.000Z', receivedQty: 10, unitCostMmk: 1250,
    referenceId: 'INV-IN-1', source: 'purchase_in',
  });
  const second = receiveInventoryBatch({
    tenantId: 't1', productId: 'p1', variantId: 'v1',
    batchNo: 'LOT-B', supplier: 'Supplier B', expiryDate: '2027-06-30',
    receivedAt: '2026-12-17T08:01:00.000Z', receivedQty: 6, unitCostMmk: 1400,
    referenceId: 'INV-IN-1', source: 'purchase_in',
  });

  assert.notEqual(first.id, second.id);
  assert.equal(first.remainingQty, 10);
  assert.equal(second.remainingQty, 6);
  assert.equal(first.batchNo, 'LOT-A');
  assert.equal(second.batchNo, 'LOT-B');
  assert.equal(first.supplier, 'Supplier A');
  assert.equal(second.supplier, 'Supplier B');
  assert.equal(first.expiryDate, '2027-03-31');
  assert.equal(second.expiryDate, '2027-06-30');
  assert.equal(first.unitCostMmk, 1250);
  assert.equal(second.unitCostMmk, 1400);
  assert.equal(first.productId, second.productId);
  assert.equal(first.variantId, second.variantId);
  assert.equal(first.remainingQty + second.remainingQty, 16);
});

