import assert from 'node:assert/strict';
import test from 'node:test';
import { mapCsvToProductRows } from '../src/lib/csvProducts.ts';

test('CSV parser preserves fractional quantities for restock-mode rejection', () => {
  const [row] = mapCsvToProductRows('title,priceMmk,inventoryQty\nGreen Tea,2500,1.5');
  assert.equal(row.inventoryQty, 1.5);
});

test('CSV parser preserves negative quantities instead of silently clamping them', () => {
  const [row] = mapCsvToProductRows('title,priceMmk,inventoryQty\nGreen Tea,2500,-2');
  assert.equal(row.inventoryQty, -2);
});

test('CSV parser preserves valid whole-number quantities', () => {
  const [row] = mapCsvToProductRows('title,priceMmk,inventoryQty\nGreen Tea,2500,12');
  assert.equal(row.inventoryQty, 12);
});
