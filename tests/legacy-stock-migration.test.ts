import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { migrateLegacyStockToSqlite } from '../server/legacy-stock-migration.ts';
import { initializeSqliteStockSchema } from '../server/sqlite-stock-store.ts';
import type { PosDatabase } from '../src/types/pos';

const COMPLETED_AT = '2026-12-15T12:00:00.000Z';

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
      { id: 'prod-a', tenantId: 'tenant-a', title: 'A', handle: 'a', category: '', variants: [
        { id: 'var-a', title: '', sku: '', barcode: '', priceMmk: 0, costMmk: 0, inventoryQty: 4, lowStockThreshold: 0, options: {} },
        { id: 'var-zero', title: '', sku: '', barcode: '', priceMmk: 0, costMmk: 0, inventoryQty: 0, lowStockThreshold: 0, options: {} },
      ], createdAt: '' },
      { id: 'prod-b', tenantId: 'tenant-b', title: 'B', handle: 'b', category: '', variants: [
        { id: 'var-b', title: '', sku: '', barcode: '', priceMmk: 0, costMmk: 0, inventoryQty: 7, lowStockThreshold: 0, options: {} },
      ], createdAt: '' },
    ],
    orders: [], tables: [], shifts: [], staff: [], customers: [], creditTransactions: [],
    itemLedger: [], inventoryApprovalRequests: [], expenses: [], heldTickets: [],
    adminAuditLogs: [], rentalInvoices: [],
    platformConfig: { defaultTrialDays: 0, enforcePlanLimits: true, maintenanceReadOnly: false },
  };
}

function createDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  initializeSqliteStockSchema(db);
  return db;
}

function sourceBytes(source: PosDatabase = fixture(), pretty = false): Uint8Array {
  return Buffer.from(JSON.stringify(source, null, pretty ? 2 : undefined), 'utf8');
}

function migrate(db: DatabaseSync, source = fixture(), pretty = false) {
  const bytes = sourceBytes(source, pretty);
  const backupSha256 = createHash('sha256').update(bytes).digest('hex');
  return migrateLegacyStockToSqlite({ sqlite: db, sourceJsonBytes: bytes, backupSha256, completedAt: COMPLETED_AT });
}

test('migrates tenant-scoped opening balances and immutable movements with one receipt', () => {
  const db = createDb();
  try {
    const result = migrate(db);
    assert.equal(result.replayed, false);
    assert.equal(result.tenantCount, 2);
    assert.equal(result.locationCount, 2);
    assert.equal(result.variantCount, 3);
    assert.equal(result.movementCount, 2);
    assert.equal(result.totalQuantity, 11);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM legacy_stock_migration_receipt').get()?.count, 1);
    assert.equal(db.prepare("SELECT quantity FROM branch_stock_balances WHERE variant_id = 'var-zero'").get()?.quantity, 0);
    assert.equal(db.prepare("SELECT quantity_after FROM stock_movements WHERE variant_id = 'var-b'").get()?.quantity_after, 7);
  } finally { db.close(); }
});

test('exact retry returns the original receipt and never duplicates balances or movements', () => {
  const db = createDb();
  try {
    const first = migrate(db);
    const retry = migrate(db);
    assert.equal(retry.replayed, true);
    assert.deepEqual({ ...retry, replayed: false }, first);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 2);
  } finally { db.close(); }
});

test('exact retry fails closed if a committed opening movement is missing', () => {
  const db = createDb();
  try {
    migrate(db);
    db.prepare("DELETE FROM stock_movements WHERE variant_id = 'var-a'").run();
    assert.throws(() => migrate(db), /opening movement is missing or inconsistent/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 3);
  } finally { db.close(); }
});

test('different source file hash or logical source is rejected after a receipt exists', () => {
  const db = createDb();
  try {
    migrate(db);
    assert.throws(() => migrate(db, fixture(), true), /different source/);
    const changed = fixture();
    changed.products[0].variants[0].inventoryQty = 5;
    assert.throws(() => migrate(db, changed), /different source/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 2);
  } finally { db.close(); }
});

test('blocked preflight prevents all SQLite migration writes', () => {
  const db = createDb();
  try {
    const invalid = fixture();
    invalid.tenants[0].stockLocationId = 'missing-location';
    assert.throws(() => migrate(db, invalid), /preflight is blocked/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 0);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'legacy_stock_migration_receipt'").get(), undefined);
  } finally { db.close(); }
});

test('pre-existing destination balance blocks migration without overwriting it', () => {
  const db = createDb();
  try {
    db.prepare(`
      INSERT INTO branch_stock_balances
        (tenant_id, location_id, product_id, variant_id, quantity, updated_at)
      VALUES ('tenant-a', 'loc-a', 'prod-a', 'var-a', 99, ?)
    `).run(COMPLETED_AT);
    assert.throws(() => migrate(db), /already contains a source key/);
    assert.equal(db.prepare("SELECT quantity FROM branch_stock_balances WHERE variant_id = 'var-a'").get()?.quantity, 99);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM legacy_stock_migration_receipt').get()?.count, 0);
  } finally { db.close(); }
});

test('failure partway through the rows rolls back all rows and the receipt', () => {
  const db = createDb();
  try {
    // The first sorted source row can be inserted, but this trigger rejects the
    // next balance. The transaction must roll back the first row as well.
    db.exec(`
      CREATE TRIGGER reject_second_balance
      BEFORE INSERT ON branch_stock_balances
      WHEN NEW.variant_id = 'var-zero'
      BEGIN SELECT RAISE(ABORT, 'forced test failure'); END;
    `);
    assert.throws(() => migrate(db), /forced test failure/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM legacy_stock_migration_receipt').get()?.count, 0);
  } finally { db.close(); }
});

test('invalid source hash and timestamp are rejected before migration', () => {
  const db = createDb();
  try {
    const bytes = sourceBytes();
    assert.throws(() => migrateLegacyStockToSqlite({ sqlite: db, sourceJsonBytes: bytes, backupSha256: 'bad', completedAt: COMPLETED_AT }), /64 hexadecimal/);
    assert.throws(() => migrateLegacyStockToSqlite({ sqlite: db, sourceJsonBytes: bytes, backupSha256: createHash('sha256').update(bytes).digest('hex'), completedAt: 'bad' }), /valid migration completion timestamp/);
    assert.throws(() => migrateLegacyStockToSqlite({ sqlite: db, sourceJsonBytes: bytes, backupSha256: 'b'.repeat(64), completedAt: COMPLETED_AT }), /does not match/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 0);
  } finally { db.close(); }
});

test('migration leaves the source snapshot bytes unchanged', () => {
  const db = createDb();
  const bytes = sourceBytes();
  const before = Buffer.from(bytes);
  try {
    migrateLegacyStockToSqlite({ sqlite: db, sourceJsonBytes: bytes, backupSha256: createHash('sha256').update(bytes).digest('hex'), completedAt: COMPLETED_AT });
    assert.deepEqual(bytes, before);
  } finally { db.close(); }
});


test('malformed or non-object source JSON is rejected before SQLite writes', () => {
  const db = createDb();
  try {
    const malformed = Buffer.from('{not-json', 'utf8');
    const malformedHash = createHash('sha256').update(malformed).digest('hex');
    assert.throws(() => migrateLegacyStockToSqlite({ sqlite: db, sourceJsonBytes: malformed, backupSha256: malformedHash, completedAt: COMPLETED_AT }), /malformed/);
    const array = Buffer.from('[]', 'utf8');
    const arrayHash = createHash('sha256').update(array).digest('hex');
    assert.throws(() => migrateLegacyStockToSqlite({ sqlite: db, sourceJsonBytes: array, backupSha256: arrayHash, completedAt: COMPLETED_AT }), /top-level database object/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM branch_stock_balances').get()?.count, 0);
  } finally { db.close(); }
});
