import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Product } from '../src/types/pos.ts';
import { resolveExistingInventoryTarget } from '../server/csv-import-identity.ts';

const modal = readFileSync(new URL('../src/components/InventoryInModal.tsx', import.meta.url), 'utf8');
const catalog = readFileSync(new URL('../src/components/CatalogInventoryView.tsx', import.meta.url), 'utf8');
const queue = readFileSync(new URL('../src/components/InventoryApprovalQueue.tsx', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/types/pos.ts', import.meta.url), 'utf8');

test('Inventory In lists all existing tenant variants, including rows with duplicate or blank identifiers', () => {
  assert.match(modal, /products\.filter\(\(product\) => product\.tenantId === tenant\.id\)/u);
  assert.match(modal, /product\.variants\.map\(\(variant\) => \(\{ product, variant \}\)\)/u);
  assert.doesNotMatch(modal, /variant\.sku\.trim\(\) \|\| variant\.barcode\.trim\(\)/u);
  assert.doesNotMatch(modal, /resolveExistingCsvVariant/u);
  assert.match(modal, /importMode: 'restock_existing'/u);
});

test('Inventory In supports one or many distinct variants in one Maker request', () => {
  assert.match(modal, /rowId: crypto\.randomUUID\(\)/u);
  assert.doesNotMatch(modal, /This variant is already in the intake list/u);
  assert.match(modal, /key=\{row\.rowId\}/u);
  assert.match(modal, /Submit \$\{rows\.length \|\| ''\} item\(s\) for approval/u);
  assert.match(catalog, /<InventoryInModal/u);
  assert.match(catalog, /onSubmit=\{onBulkImportProducts\}/u);
});

test('Inventory In quantity and unit cost are validated without rounding', () => {
  assert.match(modal, /Number\.isSafeInteger\(quantity\) \|\| quantity <= 0/u);
  assert.match(modal, /Number\.isSafeInteger\(unitCost\) \|\| unitCost < 0/u);
});

test('supplier, lot and expiry metadata are captured per intake row', () => {
  for (const field of ['supplier', 'batchNo', 'expiryDate']) {
    assert.ok(modal.includes(field), `UI is missing ${field}`);
    assert.ok(server.includes(field), `Server is missing ${field}`);
    assert.ok(types.includes(field), `Ledger type is missing ${field}`);
    assert.ok(queue.includes(field), `Checker review is missing ${field}`);
  }
  assert.match(server, /Expiry date must be a valid YYYY-MM-DD date/u);
  assert.match(server, /Supplier must be 120 characters or fewer/u);
  assert.match(server, /Batch \/ lot number must be 100 characters or fewer/u);
  assert.match(server, /Number\.isSafeInteger\(unitCostMmk\) \|\| unitCostMmk < 0/u);
  assert.match(server, /ledger\([\s\S]*?unitCostMmk,/u);
});

test('approved restock stores intake metadata in item ledger, not product master', () => {
  assert.match(server, /intakeMetadata\?\.supplier/u);
  assert.match(server, /intakeMetadata\?\.batchNo/u);
  assert.match(server, /intakeMetadata\?\.expiryDate/u);
  assert.match(server, /'purchase_in', qtyToAdd/u);
  assert.match(modal, /product master identity and selling price are not overwritten/u);
});

test('Checker approval re-resolves selected existing product identity before stock is applied', () => {
  const start = server.indexOf("case 'bulk_import':");
  const end = server.indexOf("default:\n      throw new Error('Unsupported inventory approval action.')", start);
  const restock = server.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(restock, /resolveExistingInventoryTarget\(db\.products, tenant\.id, row\)/u);
  assert.match(restock, /resolveExistingCsvVariant\(db\.products, tenant\.id, row\)/u);
  assert.match(restock, /parsePositiveWholeRestockQuantity\(row\.inventoryQty\)/u);
  assert.match(restock, /applyApprovedStockDelta\(currentQty, qtyToAdd\)/u);
  assert.match(restock, /importMode === 'restock_existing'/u);
});

test('Inventory In reports pending Checker approval and does not claim stock already changed', () => {
  assert.match(modal, /Stock has not changed yet/u);
  assert.match(modal, /The Checker must approve the request/u);
});


test('Inventory In resolves selected catalog IDs even when SKU and barcode are duplicated', () => {
  const products = [
    { id: 'p-1', tenantId: 'tenant-1', title: 'Tea', category: 'Drinks', unit: 'pcs', variants: [{ id: 'v-1', title: 'Small', sku: 'DUP', barcode: 'DUP-CODE' }] },
    { id: 'p-2', tenantId: 'tenant-1', title: 'Coffee', category: 'Drinks', unit: 'pcs', variants: [{ id: 'v-2', title: 'Small', sku: 'DUP', barcode: 'DUP-CODE' }] },
  ] as unknown as Product[];
  const resolved = resolveExistingInventoryTarget(products, 'tenant-1', { productId: 'p-2', variantId: 'v-2', title: 'Coffee', category: 'Drinks', variantTitle: 'Small', unit: 'pcs', sku: 'DUP', barcode: 'DUP-CODE' });
  assert.equal(resolved.error, null);
  assert.equal(resolved.match?.product.id, 'p-2');
  assert.equal(resolved.match?.variant.id, 'v-2');
});

test('Inventory In accepts variants without SKU/barcode and rejects stale or cross-tenant IDs', () => {
  const products = [{ id: 'p-1', tenantId: 'tenant-1', title: 'Water', category: 'Drinks', unit: 'pcs', variants: [{ id: 'v-1', title: 'Bottle', sku: '', barcode: '' }] }] as unknown as Product[];
  const row = { productId: 'p-1', variantId: 'v-1', title: 'Water', category: 'Drinks', variantTitle: 'Bottle', unit: 'pcs', sku: '', barcode: '' };
  assert.equal(resolveExistingInventoryTarget(products, 'tenant-1', row).match?.variant.id, 'v-1');
  assert.match(resolveExistingInventoryTarget(products, 'tenant-2', row).error || '', /no longer exists/u);
  assert.match(resolveExistingInventoryTarget(products, 'tenant-1', { ...row, title: 'Changed' }).error || '', /identity changed/u);
});

test('Inventory In permits separate intake rows for the same variant and creates an individual batch per row', () => {
  assert.match(modal, /rowId: crypto\.randomUUID\(\)/u);
  assert.match(modal, /productId: product\.id/u);
  assert.match(modal, /variantId: variant\.id/u);
  assert.match(modal, /batchNo: row\.batchNo\.trim\(\) \|\| undefined/u);
  assert.match(modal, /expiryDate: row\.expiryDate \|\| undefined/u);
  assert.match(server, /if \(!hasSelectedCatalogIds\) \{/u);
  assert.match(server, /db\.inventoryBatches\.push\(receiveInventoryBatch\([\s\S]*?receivedQty: qtyToAdd, unitCostMmk/u);
});

test('explicit Inventory In selections are excluded from legacy SKU-only beforeBySku snapshots', () => {
  const start = server.indexOf("const beforeBySku: Record<string, ProductVariant> = {};");
  const end = server.indexOf("request.payload = { ...request.payload, beforeBySku };", start);
  const snapshotBlock = server.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(snapshotBlock, /if \(row\.productId \|\| row\.variantId\) continue;/u);
  assert.match(snapshotBlock, /revalidated against their selected catalog snapshot at approval/u);
});

