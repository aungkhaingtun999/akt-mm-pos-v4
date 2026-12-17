import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const modal = readFileSync(new URL('../src/components/InventoryInModal.tsx', import.meta.url), 'utf8');
const catalog = readFileSync(new URL('../src/components/CatalogInventoryView.tsx', import.meta.url), 'utf8');
const queue = readFileSync(new URL('../src/components/InventoryApprovalQueue.tsx', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/types/pos.ts', import.meta.url), 'utf8');

test('Inventory In selects existing tenant variants using stable SKU or barcode identity', () => {
  assert.match(modal, /products\.filter\(\(product\) => product\.tenantId === tenant\.id\)/u);
  assert.match(modal, /variant\.sku\.trim\(\) \|\| variant\.barcode\.trim\(\)/u);
  assert.doesNotMatch(modal, /resolveExistingCsvVariant/u);
  assert.match(modal, /importMode: 'restock_existing'/u);
});

test('Inventory In supports one or many distinct variants in one Maker request', () => {
  assert.match(modal, /rows\.some\(\(row\) => row\.productId === selected\.product\.id && row\.variantId === selected\.variant\.id\)/u);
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
  assert.match(restock, /resolveExistingCsvVariant\(db\.products, tenant\.id, row\)/u);
  assert.match(restock, /parsePositiveWholeRestockQuantity\(row\.inventoryQty\)/u);
  assert.match(restock, /applyApprovedStockDelta\(currentQty, qtyToAdd\)/u);
  assert.match(restock, /importMode === 'restock_existing'/u);
});

test('Inventory In reports pending Checker approval and does not claim stock already changed', () => {
  assert.match(modal, /Stock has not changed yet/u);
  assert.match(modal, /The Checker must approve the request/u);
});
