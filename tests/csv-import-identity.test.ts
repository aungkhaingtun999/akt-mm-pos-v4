import assert from 'node:assert/strict';
import test from 'node:test';
import type { Product } from '../src/types/pos.ts';
import { parsePositiveWholeRestockQuantity, resolveExistingCsvVariant } from '../server/csv-import-identity.ts';

const products: Product[] = [{
  id: 'p1', tenantId: 't1', title: 'Green Tea', handle: 'green-tea', category: 'Drinks', unit: 'bottle',
  variants: [{
    id: 'v1', title: '500ml', sku: 'GT-500', barcode: '0088512345',
    priceMmk: 2500, costMmk: 1500, inventoryQty: 10, lowStockThreshold: 3, options: {},
  }],
  createdAt: '2026-01-01T00:00:00.000Z',
}];

const matchingRow = {
  title: 'Green Tea', category: 'Drinks', variantTitle: '500ml', unit: 'bottle',
  sku: 'gt-500', barcode: '0088512345',
};

test('matches an existing variant by SKU and barcode without changing its identity', () => {
  const result = resolveExistingCsvVariant(products, 't1', matchingRow);
  assert.equal(result.error, null);
  assert.equal(result.match?.product.id, 'p1');
  assert.equal(result.match?.variant.id, 'v1');
});

test('matches an existing variant by barcode when SKU is omitted', () => {
  const result = resolveExistingCsvVariant(products, 't1', { ...matchingRow, sku: '' });
  assert.equal(result.error, null);
  assert.equal(result.match?.variant.id, 'v1');
});

test('matches an existing variant by SKU when barcode is omitted', () => {
  const result = resolveExistingCsvVariant(products, 't1', { ...matchingRow, barcode: '' });
  assert.equal(result.error, null);
  assert.equal(result.match?.variant.id, 'v1');
});

test('does not match identifiers from another tenant', () => {
  const result = resolveExistingCsvVariant(products, 't2', matchingRow);
  assert.equal(result.match, null);
  assert.equal(result.error, null);
});

test('rejects SKU and barcode that point to different existing variants', () => {
  const other: Product = {
    ...products[0], id: 'p2', title: 'Black Tea', handle: 'black-tea',
    variants: [{ ...products[0].variants[0], id: 'v2', title: '500ml', sku: 'BT-500', barcode: '009999' }],
  };
  const result = resolveExistingCsvVariant([...products, other], 't1', { ...matchingRow, barcode: '009999' });
  assert.match(result.error || '', /belong to different/);
  assert.equal(result.match, null);
});

test('rejects a matching identity when catalog descriptive fields disagree', () => {
  const result = resolveExistingCsvVariant(products, 't1', { ...matchingRow, title: 'Different product' });
  assert.match(result.error || '', /details differ/);
  assert.equal(result.match, null);
});


test('normalizes whitespace inside SKU and barcode identities', () => {
  const result = resolveExistingCsvVariant(products, 't1', {
    ...matchingRow,
    sku: ' GT - 500 ',
    barcode: '00 885 12345',
  });
  assert.equal(result.error, null);
  assert.equal(result.match?.variant.id, 'v1');
});

test('does not collapse leading zeroes in barcodes', () => {
  const result = resolveExistingCsvVariant(products, 't1', { ...matchingRow, barcode: '88512345' });
  assert.equal(result.match, null);
  assert.match(result.error || '', /Barcode does not match/u);
});

test('accepts only positive safe whole-number restock quantities', () => {
  assert.equal(parsePositiveWholeRestockQuantity('12'), 12);
  assert.equal(parsePositiveWholeRestockQuantity(1), 1);
  assert.equal(parsePositiveWholeRestockQuantity('1.5'), null);
  assert.equal(parsePositiveWholeRestockQuantity('0'), null);
  assert.equal(parsePositiveWholeRestockQuantity('-2'), null);
  assert.equal(parsePositiveWholeRestockQuantity('9007199254740992'), null);
  assert.equal(parsePositiveWholeRestockQuantity('not-a-number'), null);
});
