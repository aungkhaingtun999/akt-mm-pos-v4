import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { auditLegacyStockFile } from '../tools/audit-legacy-stock.ts';
import { buildLegacyStockPreflightReport } from '../server/legacy-stock-preflight.ts';
import type { PosDatabase } from '../src/types/pos';

function fixture(): PosDatabase {
  return {
    tenants: [
      { id: 'tenant-a', name: 'A', city: '', ownerName: '', ownerEmail: '', businessMode: 'retail', planTier: 'starter', status: 'active', expiresAt: '', monthlyFeeMmk: 0, taxRatePercent: 0, receiptFooter: '', salesChannelId: 'channel-a', stockLocationId: 'loc-a', staffCount: 0, createdAt: '' },
      { id: 'tenant-b', name: 'B', city: '', ownerName: '', ownerEmail: '', businessMode: 'retail', planTier: 'starter', status: 'active', expiresAt: '', monthlyFeeMmk: 0, taxRatePercent: 0, receiptFooter: '', salesChannelId: 'channel-b', stockLocationId: 'loc-b', staffCount: 0, createdAt: '' },
    ],
    locations: [
      { id: 'loc-a', tenantId: 'tenant-a', name: 'Main', code: 'MAIN', isActive: true, createdAt: '' },
      { id: 'loc-b', tenantId: 'tenant-b', name: 'Main', code: 'MAIN', isActive: true, createdAt: '' },
    ],
    products: [
      { id: 'prod-a', tenantId: 'tenant-a', title: 'A', handle: 'a', category: '', variants: [{ id: 'var-a', title: '', sku: '', barcode: '', priceMmk: 0, costMmk: 0, inventoryQty: 4, lowStockThreshold: 0, options: {} }], createdAt: '' },
      { id: 'prod-b', tenantId: 'tenant-b', title: 'B', handle: 'b', category: '', variants: [{ id: 'var-b', title: '', sku: '', barcode: '', priceMmk: 0, costMmk: 0, inventoryQty: 7, lowStockThreshold: 0, options: {} }], createdAt: '' },
    ],
    orders: [], tables: [], shifts: [], staff: [], customers: [], creditTransactions: [],
    itemLedger: [], inventoryApprovalRequests: [], expenses: [], heldTickets: [],
    adminAuditLogs: [], rentalInvoices: [], platformConfig: { defaultTrialDays: 0, enforcePlanLimits: true, maintenanceReadOnly: false },
  };
}

test('reports tenant-scoped totals using only each tenant explicit active stock location', () => {
  const report = buildLegacyStockPreflightReport(fixture());
  assert.equal(report.status, 'READY_FOR_REVIEW');
  assert.equal(report.sourceVariantCount, 2);
  assert.equal(report.validatedVariantCount, 2);
  assert.equal(report.totalQuantity, 11);
  assert.deepEqual(report.groups.map((g) => [g.tenantId, g.locationId, g.totalQuantity]), [
    ['tenant-a', 'loc-a', 4],
    ['tenant-b', 'loc-b', 7],
  ]);
  assert.equal(report.safety.databaseWrites, false);
});

test('blocks a missing or cross-tenant stock location instead of guessing a branch', () => {
  const db = fixture();
  db.tenants[0].stockLocationId = 'loc-b';
  const report = buildLegacyStockPreflightReport(db);
  assert.equal(report.status, 'BLOCKED');
  assert.ok(report.issues.some((issue) => issue.code === 'LOCATION_TENANT_MISMATCH'));
  assert.equal(report.validatedVariantCount, 1);
});

test('blocks missing tenant and invalid legacy quantity', () => {
  const db = fixture();
  db.products[0].tenantId = 'missing-tenant';
  db.products[1].variants[0].inventoryQty = -1;
  const report = buildLegacyStockPreflightReport(db);
  assert.equal(report.status, 'BLOCKED');
  assert.ok(report.issues.some((issue) => issue.code === 'MISSING_TENANT'));
  assert.ok(report.issues.some((issue) => issue.code === 'INVALID_INVENTORY_QUANTITY'));
});

test('blocks inactive and missing locations', () => {
  const inactive = fixture();
  inactive.locations![0].isActive = false;
  assert.ok(buildLegacyStockPreflightReport(inactive).issues.some((i) => i.code === 'LOCATION_INACTIVE'));

  const missing = fixture();
  missing.locations = [];
  assert.ok(buildLegacyStockPreflightReport(missing).issues.some((i) => i.code === 'LOCATION_NOT_FOUND'));
});

test('blocks duplicate tenant, location, product and variant identities', () => {
  const db = fixture();
  db.tenants.push({ ...db.tenants[0] });
  db.locations!.push({ ...db.locations![0] });
  db.products.push({ ...db.products[0] });
  const report = buildLegacyStockPreflightReport(db);
  assert.ok(report.issues.some((i) => i.code === 'DUPLICATE_TENANT_ID'));
  assert.ok(report.issues.some((i) => i.code === 'DUPLICATE_LOCATION_ID'));
  assert.ok(report.issues.some((i) => i.code === 'DUPLICATE_PRODUCT_ID'));
  assert.ok(report.issues.some((i) => i.code === 'DUPLICATE_VARIANT_ID'));
});

test('fingerprint is deterministic regardless of source array ordering', () => {
  const first = fixture();
  const second = fixture();
  second.tenants.reverse();
  second.locations!.reverse();
  second.products.reverse();
  assert.equal(
    buildLegacyStockPreflightReport(first).logicalFingerprintSha256,
    buildLegacyStockPreflightReport(second).logicalFingerprintSha256,
  );
});

test('does not mutate the supplied database object', () => {
  const db = fixture();
  const before = JSON.stringify(db);
  buildLegacyStockPreflightReport(db);
  assert.equal(JSON.stringify(db), before);
});

test('marks missing locations array as blocked rather than creating locations', () => {
  const db = fixture();
  delete db.locations;
  const report = buildLegacyStockPreflightReport(db);
  assert.equal(report.status, 'BLOCKED');
  assert.ok(report.issues.some((i) => i.code === 'LOCATION_NOT_FOUND'));
});

test('blocks absent required source collections', () => {
  const malformed = { ...fixture(), tenants: undefined as never };
  const report = buildLegacyStockPreflightReport(malformed);
  assert.equal(report.status, 'BLOCKED');
  assert.ok(report.issues.some((issue) => issue.code === 'SOURCE_COLLECTION_INVALID'));
});


test('file audit reports byte hash and leaves the selected JSON unchanged', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'legacy-stock-audit-'));
  const filePath = path.join(directory, 'legacy.json');
  const source = JSON.stringify(fixture());
  try {
    await writeFile(filePath, source, 'utf8');
    const before = await readFile(filePath);
    const result = await auditLegacyStockFile(filePath);
    const after = await readFile(filePath);
    assert.equal(result.sourceFileSha256, createHash('sha256').update(before).digest('hex'));
    assert.equal(result.sourceFileBytes, before.byteLength);
    assert.deepEqual(after, before);
    assert.equal(result.report.status, 'READY_FOR_REVIEW');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('file audit rejects malformed JSON without modifying the source', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'legacy-stock-audit-'));
  const filePath = path.join(directory, 'broken.json');
  const source = '{not-json';
  try {
    await writeFile(filePath, source, 'utf8');
    await assert.rejects(() => auditLegacyStockFile(filePath), SyntaxError);
    assert.equal(await readFile(filePath, 'utf8'), source);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test('blocks malformed product variants instead of silently omitting stock rows', () => {
  const db = fixture();
  (db.products[0] as { variants?: unknown }).variants = null;
  const report = buildLegacyStockPreflightReport(db);
  assert.equal(report.status, 'BLOCKED');
  assert.ok(report.issues.some((issue) => issue.code === 'INVALID_VARIANTS_COLLECTION'));
});
