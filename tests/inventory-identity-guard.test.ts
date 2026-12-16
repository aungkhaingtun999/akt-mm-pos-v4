import assert from 'node:assert/strict';
import test from 'node:test';
import type { Product } from '../src/types/pos.ts';
import {
  normalizeBarcodeIdentity,
  normalizeSkuIdentity,
  validateVariantIdentityUniqueness,
} from '../server/inventory-identity-guard.ts';

const products: Product[] = [
  {
    id: 'product-1', tenantId: 'tenant-1', title: 'Midori Tea', handle: 'midori-tea',
    category: 'Beverages', unit: 'bottle', variants: [
      { id: 'variant-1', title: '473ml', sku: 'MM-TEA-473', barcode: '8851001', priceMmk: 3000, costMmk: 1800, inventoryQty: 10, lowStockThreshold: 2, options: {} },
    ], createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'product-other-tenant', tenantId: 'tenant-2', title: 'Other Store Tea', handle: 'other-store-tea',
    category: 'Beverages', unit: 'bottle', variants: [
      { id: 'variant-other', title: '473ml', sku: 'MM-TEA-473', barcode: '8851001', priceMmk: 3000, costMmk: 1800, inventoryQty: 10, lowStockThreshold: 2, options: {} },
    ], createdAt: '2026-01-01T00:00:00.000Z',
  },
];

test('normalizes SKU case and surrounding/internal whitespace', () => {
  assert.equal(normalizeSkuIdentity(' mm-tea-473 '), 'MM-TEA-473');
  assert.equal(normalizeSkuIdentity('MM- TEA-473'), 'MM-TEA-473');
});

test('normalizes barcode whitespace while preserving leading zeroes and punctuation', () => {
  assert.equal(normalizeBarcodeIdentity('  0088 51001  '), '008851001');
  assert.equal(normalizeBarcodeIdentity('01-ABC-02'), '01-ABC-02');
});

test('rejects duplicate SKU even when barcode differs', () => {
  assert.match(
    validateVariantIdentityUniqueness(products, 'tenant-1', [{ sku: ' mm-tea-473 ', barcode: '8851999' }]) || '',
    /Duplicate SKU/,
  );
});

test('rejects duplicate barcode even when SKU differs', () => {
  assert.match(
    validateVariantIdentityUniqueness(products, 'tenant-1', [{ sku: 'MM-TEA-NEW', barcode: '8851001' }]) || '',
    /Duplicate barcode/,
  );
});

test('allows the same product title and category when both identifiers are unique', () => {
  assert.equal(
    validateVariantIdentityUniqueness(products, 'tenant-1', [{ sku: 'MM-TEA-6PK', barcode: '8851002' }]),
    null,
  );
});

test('uniqueness is tenant-scoped and does not block another tenant using the same identifiers', () => {
  assert.equal(
    validateVariantIdentityUniqueness(products, 'tenant-2', [{ sku: 'MM-TEA-6PK', barcode: '8851002' }]),
    null,
  );
});

test('rejects duplicate identities inside one import or variant batch', () => {
  assert.match(
    validateVariantIdentityUniqueness(products, 'tenant-1', [
      { sku: 'NEW-SKU', barcode: 'NEW-BARCODE' },
      { sku: ' new-sku ', barcode: 'OTHER-BARCODE' },
    ]) || '',
    /Duplicate SKU/,
  );
  assert.match(
    validateVariantIdentityUniqueness(products, 'tenant-1', [
      { sku: 'NEW-SKU-1', barcode: 'NEW-BARCODE' },
      { sku: 'NEW-SKU-2', barcode: ' NEW-BARCODE ' },
    ]) || '',
    /Duplicate barcode/,
  );
});

test('allows editing a product while checking its proposed variants against each other and other products', () => {
  assert.equal(
    validateVariantIdentityUniqueness(products, 'tenant-1', [
      { sku: 'MM-TEA-473', barcode: '8851001' },
      { sku: 'MM-TEA-6PK', barcode: '8851002' },
    ], 'product-1'),
    null,
  );
  assert.match(
    validateVariantIdentityUniqueness(products, 'tenant-1', [
      { sku: 'MM-TEA-473', barcode: '8851001' },
      { sku: 'MM-TEA-6PK', barcode: '8851002' },
    ]) || '',
    /Duplicate SKU/,
  );
});

test('empty optional identifiers are ignored instead of treated as duplicates', () => {
  assert.equal(
    validateVariantIdentityUniqueness(products, 'tenant-1', [{ sku: '', barcode: '' }, { sku: ' ', barcode: '  ' }]),
    null,
  );
});
