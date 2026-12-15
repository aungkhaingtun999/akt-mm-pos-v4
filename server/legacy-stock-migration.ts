import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PosDatabase } from '../src/types/pos';
import { buildLegacyStockPreflightReport } from './legacy-stock-preflight.ts';

export const LEGACY_STOCK_MIGRATION_VERSION = 'legacy-stock-opening-v1';

export interface LegacyStockMigrationInput {
  sqlite: DatabaseSync;
  sourceJsonBytes: Uint8Array;
  backupSha256: string;
  completedAt: string;
}

export interface LegacyStockMigrationResult {
  migrationVersion: string;
  sourceFileSha256: string;
  logicalFingerprintSha256: string;
  tenantCount: number;
  locationCount: number;
  variantCount: number;
  movementCount: number;
  totalQuantity: number;
  completedAt: string;
  replayed: boolean;
}

interface ReceiptRow {
  migration_version: string;
  source_file_sha256: string;
  logical_fingerprint_sha256: string;
  tenant_count: number;
  location_count: number;
  variant_count: number;
  movement_count: number;
  total_quantity: number;
  result_json: string;
}

interface MigrationRow {
  tenantId: string;
  locationId: string;
  productId: string;
  variantId: string;
  quantity: number;
}

function requiredText(value: string, label: string, maxLength = 160): void {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`${label} is required and must be at most ${maxLength} characters.`);
  }
}

/**
 * Performs the one-time legacy ProductVariant.inventoryQty opening migration.
 *
 * The caller must independently create and verify a byte-for-byte source backup
 * and pass the exact source-file bytes plus the verified backup SHA-256. This
 * function hashes and parses those bytes itself, so preflight and migration use
 * the same immutable source snapshot. The caller remains responsible for proving
 * that the supplied backup digest came from an independently verified backup.
 *
 * All destination writes and the singleton migration receipt commit atomically.
 * This protects one local SQLite database only; it is not a multi-device lock.
 */
export function migrateLegacyStockToSqlite(
  input: LegacyStockMigrationInput,
): LegacyStockMigrationResult {
  requiredText(input.backupSha256, 'Verified backup SHA-256', 64);
  if (!/^[a-f0-9]{64}$/i.test(input.backupSha256)) {
    throw new Error('Verified backup SHA-256 must be exactly 64 hexadecimal characters.');
  }
  if (!(input.sourceJsonBytes instanceof Uint8Array) || input.sourceJsonBytes.byteLength === 0) {
    throw new Error('Exact source JSON bytes are required.');
  }
  const sourceFileSha256 = createHash('sha256').update(input.sourceJsonBytes).digest('hex');
  if (sourceFileSha256 !== input.backupSha256.toLowerCase()) {
    throw new Error('Verified backup SHA-256 does not match the supplied source JSON bytes.');
  }
  let source: unknown;
  try {
    source = JSON.parse(Buffer.from(input.sourceJsonBytes).toString('utf8'));
  } catch {
    throw new Error('Source JSON bytes are malformed; migration was not started.');
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('Source JSON must contain a top-level database object.');
  }
  const sourceDb = source as PosDatabase;
  if (!input.completedAt || Number.isNaN(Date.parse(input.completedAt))) {
    throw new Error('A valid migration completion timestamp is required.');
  }

  const report = buildLegacyStockPreflightReport(sourceDb);
  if (report.status !== 'READY_FOR_REVIEW'
    || report.issues.length !== 0
    || report.validatedVariantCount !== report.sourceVariantCount) {
    throw new Error('Legacy stock preflight is blocked; migration was not started.');
  }

  const tenants = new Map(sourceDb.tenants.map((tenant) => [tenant.id, tenant]));
  const rows: MigrationRow[] = [];
  for (const product of sourceDb.products) {
    const tenant = tenants.get(product.tenantId);
    if (!tenant || !tenant.stockLocationId) {
      throw new Error('Preflight/source tenant mapping changed; migration was not started.');
    }
    for (const variant of product.variants) {
      if (!Number.isSafeInteger(variant.inventoryQty) || variant.inventoryQty < 0) {
        throw new Error('Preflight/source quantity changed; migration was not started.');
      }
      rows.push({
        tenantId: product.tenantId,
        locationId: tenant.stockLocationId,
        productId: product.id,
        variantId: variant.id,
        quantity: variant.inventoryQty,
      });
    }
  }
  rows.sort((a, b) => {
    const left = JSON.stringify([a.tenantId, a.locationId, a.productId, a.variantId]);
    const right = JSON.stringify([b.tenantId, b.locationId, b.productId, b.variantId]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  if (rows.length !== report.validatedVariantCount) {
    throw new Error('Preflight row count does not match migration source; migration was not started.');
  }
  const totalQuantity = rows.reduce((sum, row) => sum + row.quantity, 0);
  if (!Number.isSafeInteger(totalQuantity) || totalQuantity !== report.totalQuantity) {
    throw new Error('Preflight quantity total does not match migration source; migration was not started.');
  }

  const logicalFingerprintSha256 = report.logicalFingerprintSha256;
  const normalizedSourceFileSha256 = sourceFileSha256;
  const tenantCount = new Set(rows.map((row) => row.tenantId)).size;
  const locationCount = new Set(rows.map((row) => JSON.stringify([row.tenantId, row.locationId]))).size;
  const movementCount = rows.filter((row) => row.quantity > 0).length;

  input.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS legacy_stock_migration_receipt (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      migration_version TEXT NOT NULL,
      source_file_sha256 TEXT NOT NULL,
      logical_fingerprint_sha256 TEXT NOT NULL,
      tenant_count INTEGER NOT NULL CHECK (tenant_count >= 0),
      location_count INTEGER NOT NULL CHECK (location_count >= 0),
      variant_count INTEGER NOT NULL CHECK (variant_count >= 0),
      movement_count INTEGER NOT NULL CHECK (movement_count >= 0),
      total_quantity INTEGER NOT NULL CHECK (total_quantity >= 0),
      completed_at TEXT NOT NULL,
      result_json TEXT NOT NULL
    ) STRICT;
  `);

  input.sqlite.exec('BEGIN IMMEDIATE;');
  try {
    const receipt = input.sqlite.prepare(`
      SELECT migration_version, source_file_sha256, logical_fingerprint_sha256,
        tenant_count, location_count, variant_count, movement_count, total_quantity, result_json
      FROM legacy_stock_migration_receipt WHERE singleton_id = 1
    `).get() as ReceiptRow | undefined;

    if (receipt) {
      if (receipt.migration_version !== LEGACY_STOCK_MIGRATION_VERSION
        || receipt.source_file_sha256 !== normalizedSourceFileSha256
        || receipt.logical_fingerprint_sha256 !== logicalFingerprintSha256) {
        throw new Error('A legacy stock migration receipt already exists with a different source; manual reconciliation is required.');
      }
      if (receipt.tenant_count !== tenantCount
        || receipt.location_count !== locationCount
        || receipt.variant_count !== rows.length
        || receipt.movement_count !== movementCount
        || receipt.total_quantity !== totalQuantity) {
        throw new Error('Stored migration receipt totals do not match the verified source; manual reconciliation is required.');
      }
      const verifyBalance = input.sqlite.prepare(`
        SELECT 1 AS found FROM branch_stock_balances
        WHERE tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?
        LIMIT 1
      `);
      const verifyOpeningMovement = input.sqlite.prepare(`
        SELECT 1 AS found FROM stock_movements
        WHERE movement_id = ? AND tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?
          AND movement_type = 'opening_stock' AND quantity_delta = ? AND quantity_after = ?
          AND request_id = ? AND reference_id = ?
        LIMIT 1
      `);
      for (const row of rows) {
        if (!verifyBalance.get(row.tenantId, row.locationId, row.productId, row.variantId)) {
          throw new Error('A migrated stock balance is missing despite an existing receipt; manual reconciliation is required.');
        }
        if (row.quantity > 0) {
          const movementId = createHash('sha256')
            .update(JSON.stringify([row.tenantId, row.locationId, row.productId, row.variantId, logicalFingerprintSha256]))
            .digest('hex');
          const requestId = `legacy-opening-v1:${movementId}`;
          if (!verifyOpeningMovement.get(
            movementId, row.tenantId, row.locationId, row.productId, row.variantId,
            row.quantity, row.quantity, requestId, LEGACY_STOCK_MIGRATION_VERSION,
          )) {
            throw new Error('A migrated opening movement is missing or inconsistent despite an existing receipt; manual reconciliation is required.');
          }
        }
      }
      const prior = JSON.parse(receipt.result_json) as LegacyStockMigrationResult;
      if (prior.migrationVersion !== LEGACY_STOCK_MIGRATION_VERSION
        || prior.sourceFileSha256 !== normalizedSourceFileSha256
        || prior.logicalFingerprintSha256 !== logicalFingerprintSha256
        || prior.variantCount !== rows.length
        || prior.totalQuantity !== totalQuantity) {
        throw new Error('Stored migration receipt payload is inconsistent; manual reconciliation is required.');
      }
      input.sqlite.exec('COMMIT;');
      return { ...prior, replayed: true };
    }

    const existingBalance = input.sqlite.prepare(`
      SELECT 1 AS found FROM branch_stock_balances
      WHERE tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?
      LIMIT 1
    `);
    const existingMovement = input.sqlite.prepare(`
      SELECT 1 AS found FROM stock_movements
      WHERE tenant_id = ? AND location_id = ? AND product_id = ? AND variant_id = ?
      LIMIT 1
    `);
    const insertBalance = input.sqlite.prepare(`
      INSERT INTO branch_stock_balances
        (tenant_id, location_id, product_id, variant_id, quantity, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertMovement = input.sqlite.prepare(`
      INSERT INTO stock_movements (
        movement_id, tenant_id, location_id, product_id, variant_id,
        movement_type, quantity_delta, quantity_after, request_id,
        reference_id, note, actor_id, created_at
      ) VALUES (?, ?, ?, ?, ?, 'opening_stock', ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const row of rows) {
      if (existingBalance.get(row.tenantId, row.locationId, row.productId, row.variantId)
        || existingMovement.get(row.tenantId, row.locationId, row.productId, row.variantId)) {
        throw new Error('Destination stock already contains a source key without a migration receipt; manual reconciliation is required.');
      }
      insertBalance.run(
        row.tenantId, row.locationId, row.productId, row.variantId, row.quantity, input.completedAt,
      );
      if (row.quantity > 0) {
        const movementId = createHash('sha256')
          .update(JSON.stringify([row.tenantId, row.locationId, row.productId, row.variantId, logicalFingerprintSha256]))
          .digest('hex');
        const requestId = `legacy-opening-v1:${movementId}`;
        insertMovement.run(
          movementId, row.tenantId, row.locationId, row.productId, row.variantId,
          row.quantity, row.quantity, requestId,
          LEGACY_STOCK_MIGRATION_VERSION,
          'One-time opening balance migrated from verified legacy JSON source.',
          'system:migration',
          input.completedAt,
        );
      }
    }

    const committed: LegacyStockMigrationResult = {
      migrationVersion: LEGACY_STOCK_MIGRATION_VERSION,
      sourceFileSha256: normalizedSourceFileSha256,
      logicalFingerprintSha256,
      tenantCount,
      locationCount,
      variantCount: rows.length,
      movementCount,
      totalQuantity,
      completedAt: input.completedAt,
      replayed: false,
    };
    input.sqlite.prepare(`
      INSERT INTO legacy_stock_migration_receipt (
        singleton_id, migration_version, source_file_sha256, logical_fingerprint_sha256,
        tenant_count, location_count, variant_count, movement_count, total_quantity,
        completed_at, result_json
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      committed.migrationVersion,
      committed.sourceFileSha256,
      committed.logicalFingerprintSha256,
      committed.tenantCount,
      committed.locationCount,
      committed.variantCount,
      committed.movementCount,
      committed.totalQuantity,
      committed.completedAt,
      JSON.stringify(committed),
    );

    input.sqlite.exec('COMMIT;');
    return committed;
  } catch (error) {
    try { input.sqlite.exec('ROLLBACK;'); } catch { /* preserve original error */ }
    throw error;
  }
}
