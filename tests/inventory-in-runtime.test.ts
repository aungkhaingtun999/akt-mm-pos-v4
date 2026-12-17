import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const sessionSecret = 'inventory-in-runtime-test-secret-2026-12-17';
process.env.SESSION_SECRET = sessionSecret;

const [{ createInitialDatabase }, { signSessionToken }] = await Promise.all([
  import('../server/seed.ts'),
  import('../server/auth.ts'),
]);

const tenantId = 'ten_mingalar_mart';
const makerId = 'stf_mm_mgr';
const checkerId = 'stf_mm_owner';

async function unusedPort(): Promise<number> {
  const listener = net.createServer();
  await new Promise<void>((resolve, reject) => listener.listen(0, '127.0.0.1', resolve).once('error', reject));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate isolated test port.');
  const port = address.port;
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

test('Inventory In Maker-to-Checker HTTP flow creates separate lots and adds stock only after approval', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'akt-mm-inventory-in-runtime-'));
  const port = await unusedPort();
  let server: ChildProcess | undefined;

  try {
    const db = createInitialDatabase() as any;
    const maker = db.staff.find((member: any) => member.id === makerId);
    const checker = db.staff.find((member: any) => member.id === checkerId);
    const product = db.products.find((item: any) => item.tenantId === tenantId && item.variants?.length);
    assert.ok(maker && checker && product, 'seeded tenant, Maker, Checker and catalog product must exist');
    const variant = product.variants[0];
    assert.ok(variant, 'selected catalog product must have a variant');

    // Create a duplicate SKU on another existing catalog variant. The selected
    // Product ID + Variant ID must still identify the intended receiving target.
    const otherVariant = db.products
      .filter((item: any) => item.tenantId === tenantId)
      .flatMap((item: any) => item.variants)
      .find((item: any) => item.id !== variant.id);
    if (otherVariant) {
      const duplicateSku = variant.sku || 'DUPLICATE-INVENTORY-SKU';
      variant.sku = duplicateSku;
      otherVariant.sku = duplicateSku;
    }

    db.inventoryBatches ??= [];
    db.inventoryBatchAllocations ??= [];
    db.platformConfig.superAdminTotpEnabled = true;
    const originalQty = variant.inventoryQty;
    const originalBatchCount = db.inventoryBatches.filter((batch: any) =>
      batch.tenantId === tenantId && batch.productId === product.id && batch.variantId === variant.id
    ).length;
    await writeFile(path.join(dataDir, 'kala-pos-db.json'), JSON.stringify(db, null, 2), 'utf8');

    const makerToken = signSessionToken({
      id: maker.id, role: maker.role, tenantId, name: maker.name, email: maker.email,
    });
    const checkerToken = signSessionToken({
      id: checker.id, role: checker.role, tenantId, name: checker.name, email: checker.email,
    });

    server = spawn(process.execPath, ['--experimental-strip-types', path.resolve('server.ts')], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        AKT_MM_POS_TEST_MODE: '1',
        AKT_MM_POS_DATA_DIR: dataDir,
        AKT_MM_POS_PORT: String(port),
        SESSION_SECRET: sessionSecret,
        SUPABASE_URL: '',
        SUPABASE_SECRET_KEY: '',
        SUPABASE_SERVICE_ROLE_KEY: '',
      },
      stdio: 'ignore',
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    const waitUntilReady = async () => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (server?.exitCode !== null && server?.exitCode !== undefined) {
          throw new Error(`Isolated Inventory In server exited with code ${server.exitCode}.`);
        }
        try {
          const response = await fetch(`${baseUrl}/api/auth/status`);
          if (response.ok) return;
        } catch { /* server is still starting */ }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('Isolated Inventory In server did not become ready.');
    };
    await waitUntilReady();

    const dbPath = path.join(dataDir, 'kala-pos-db.json');
    const readDb = async () => JSON.parse(await readFile(dbPath, 'utf8'));
    const request = async (route: string, token: string, method: string, body?: unknown) => {
      const response = await fetch(`${baseUrl}${route}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() as any };
    };

    const makeRow = (batchNo: string, quantity: number, unitCostMmk: number, supplier: string, expiryDate: string) => ({
      title: product.title,
      category: product.category,
      variantTitle: variant.title,
      productId: product.id,
      variantId: variant.id,
      sku: variant.sku || undefined,
      barcode: variant.barcode || undefined,
      unit: product.unit,
      priceMmk: variant.priceMmk,
      costMmk: unitCostMmk,
      inventoryQty: quantity,
      supplier,
      batchNo,
      expiryDate,
      lowStockThreshold: variant.lowStockThreshold || 0,
    });

    const rows = [
      makeRow('RUNTIME-LOT-A', 10, 1250, 'Runtime Supplier A', '2027-03-31'),
      makeRow('RUNTIME-LOT-B', 6, 1400, 'Runtime Supplier B', '2027-06-30'),
    ];
    const submitted = await request('/api/inventory-approvals', makerToken, 'POST', {
      action: 'bulk_import',
      tenantId,
      summary: 'Runtime Inventory In: two separate lots for one existing variant',
      payload: {
        tenantId,
        upsertBySku: false,
        importMode: 'restock_existing',
        importReference: 'RUNTIME-INVENTORY-IN-LOT-TEST',
        rows,
      },
    });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.request.status, 'pending');

    let currentDb = await readDb();
    let currentProduct = currentDb.products.find((item: any) => item.id === product.id);
    let currentVariant = currentProduct.variants.find((item: any) => item.id === variant.id);
    assert.equal(currentVariant.inventoryQty, originalQty, 'Maker submission must not change stock');
    assert.equal(currentDb.inventoryBatches.filter((batch: any) =>
      batch.tenantId === tenantId && batch.productId === product.id && batch.variantId === variant.id
    ).length, originalBatchCount, 'Maker submission must not create batches');

    const selfApproval = await request(
      `/api/inventory-approvals/${submitted.body.request.id}/review`,
      makerToken,
      'POST',
      { decision: 'approve', note: 'Self-approval must be blocked.' },
    );
    assert.equal(selfApproval.status, 403, 'Maker cannot approve their own Inventory In request');

    const approved = await request(
      `/api/inventory-approvals/${submitted.body.request.id}/review`,
      checkerToken,
      'POST',
      { decision: 'approve', note: 'Approve the two independent receiving lots.' },
    );
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.request.status, 'approved');
    assert.equal(approved.body.request.checkerId, checkerId);

    currentDb = await readDb();
    currentProduct = currentDb.products.find((item: any) => item.id === product.id);
    currentVariant = currentProduct.variants.find((item: any) => item.id === variant.id);
    assert.equal(currentVariant.inventoryQty, originalQty + 16, 'approved quantities must add to current stock');

    const createdBatches = currentDb.inventoryBatches.filter((batch: any) =>
      batch.tenantId === tenantId &&
      batch.productId === product.id &&
      batch.variantId === variant.id &&
      batch.referenceId === 'RUNTIME-INVENTORY-IN-LOT-TEST'
    );
    assert.equal(createdBatches.length, 2, 'Checker approval must create one batch per intake row');
    assert.deepEqual(
      createdBatches.map((batch: any) => [batch.batchNo, batch.receivedQty, batch.remainingQty, batch.unitCostMmk, batch.supplier, batch.expiryDate]),
      [
        ['RUNTIME-LOT-A', 10, 10, 1250, 'Runtime Supplier A', '2027-03-31'],
        ['RUNTIME-LOT-B', 6, 6, 1400, 'Runtime Supplier B', '2027-06-30'],
      ],
    );
    assert.notEqual(createdBatches[0].id, createdBatches[1].id, 'each lot must have a unique batch ID');

    // A calendar-invalid date must fail at Checker approval without changing
    // stock or creating a partial batch.
    const invalidDateRow = makeRow('RUNTIME-LOT-INVALID-DATE', 4, 1500, 'Runtime Supplier Invalid', '2027-02-30');
    const invalidSubmitted = await request('/api/inventory-approvals', makerToken, 'POST', {
      action: 'bulk_import',
      tenantId,
      summary: 'Runtime Inventory In: invalid expiry date must not mutate stock',
      payload: {
        tenantId,
        upsertBySku: false,
        importMode: 'restock_existing',
        importReference: 'RUNTIME-INVENTORY-IN-INVALID-EXPIRY',
        rows: [invalidDateRow],
      },
    });
    assert.equal(invalidSubmitted.status, 201, JSON.stringify(invalidSubmitted.body));
    const invalidApproved = await request(
      `/api/inventory-approvals/${invalidSubmitted.body.request.id}/review`,
      checkerToken,
      'POST',
      { decision: 'approve', note: 'Reject invalid calendar date.' },
    );
    assert.equal(invalidApproved.status, 409, 'Checker approval must fail closed when an impossible calendar date cannot be applied');
    assert.match(String(invalidApproved.body.error || ''), /valid YYYY-MM-DD date/i);
    currentDb = await readDb();
    currentProduct = currentDb.products.find((item: any) => item.id === product.id);
    currentVariant = currentProduct.variants.find((item: any) => item.id === variant.id);
    assert.equal(currentVariant.inventoryQty, originalQty + 16, 'invalid expiry approval must not change stock');
    assert.equal(currentDb.inventoryBatches.filter((batch: any) =>
      batch.tenantId === tenantId && batch.productId === product.id && batch.variantId === variant.id
    ).length, originalBatchCount + 2, 'invalid expiry approval must not create a partial batch');

    // Approved CSV SKU upserts set an absolute stock balance. Their delta must
    // also be reflected in the FIFO batch ledger rather than silently diverging.
    const csvTargetQty = originalQty + 20;
    const csvSubmitted = await request('/api/inventory-approvals', makerToken, 'POST', {
      action: 'bulk_import',
      tenantId,
      summary: 'Runtime CSV SKU upsert must preserve FIFO batch balance',
      payload: {
        tenantId,
        upsertBySku: true,
        importMode: 'create_new',
        rows: [{
          title: product.title,
          category: product.category,
          variantTitle: variant.title,
          sku: variant.sku,
          barcode: variant.barcode,
          priceMmk: variant.priceMmk,
          costMmk: 1600,
          inventoryQty: csvTargetQty,
          supplier: 'Runtime CSV Upsert Supplier',
          batchNo: 'RUNTIME-CSV-UPSERT-LOT',
          expiryDate: '2027-09-30',
        }],
      },
    });
    assert.equal(csvSubmitted.status, 201, JSON.stringify(csvSubmitted.body));
    const csvApproved = await request(
      `/api/inventory-approvals/${csvSubmitted.body.request.id}/review`,
      checkerToken,
      'POST',
      { decision: 'approve', note: 'Verify CSV SKU upsert updates FIFO balances.' },
    );
    assert.equal(csvApproved.status, 200, JSON.stringify(csvApproved.body));

    const afterCsvUpsert = await readDb();
    const csvVariant = afterCsvUpsert.products.find((item: any) => item.id === product.id)
      .variants.find((item: any) => item.id === variant.id);
    assert.equal(csvVariant.inventoryQty, csvTargetQty);
    const csvBatch = afterCsvUpsert.inventoryBatches.find((batch: any) =>
      batch.tenantId === tenantId && batch.productId === product.id &&
      batch.variantId === variant.id && batch.batchNo === 'RUNTIME-CSV-UPSERT-LOT'
    );
    assert.ok(csvBatch, 'positive CSV upsert delta must create a new FIFO batch');
    assert.equal(csvBatch.receivedQty, 4);
    assert.equal(csvBatch.remainingQty, 4);
    assert.equal(csvBatch.unitCostMmk, 1600);
    assert.equal(csvBatch.supplier, 'Runtime CSV Upsert Supplier');
    assert.equal(csvBatch.expiryDate, '2027-09-30');
    const csvBatchBalance = afterCsvUpsert.inventoryBatches
      .filter((batch: any) => batch.tenantId === tenantId && batch.productId === product.id && batch.variantId === variant.id)
      .reduce((sum: number, batch: any) => sum + batch.remainingQty, 0);
    assert.equal(csvBatchBalance, csvTargetQty, 'FIFO batch balance must equal the approved product stock balance');

    // Product Master edits must also keep aggregate stock and FIFO layers aligned.
    const productBeforeEdit = afterCsvUpsert.products.find((item: any) => item.id === product.id);
    const editedVariants = productBeforeEdit.variants.map((item: any) => ({
      ...item,
      ...(otherVariant && item.id === otherVariant.id ? { sku: `RUNTIME-RESTORED-${otherVariant.id}` } : {}),
      inventoryQty: item.id === variant.id ? csvTargetQty - 2 : item.inventoryQty,
    }));
    editedVariants.push({
      id: 'runtime-product-edit-new-variant',
      title: 'Runtime Added Variant',
      sku: 'RUNTIME-PRODUCT-EDIT-NEW-SKU',
      barcode: 'RUNTIME-PRODUCT-EDIT-NEW-BARCODE',
      priceMmk: 2500,
      costMmk: 1700,
      inventoryQty: 3,
      lowStockThreshold: 2,
      options: { Variant: 'Runtime Added Variant' },
    });
    const editSubmitted = await request('/api/inventory-approvals', makerToken, 'POST', {
      action: 'product_update',
      tenantId,
      productId: product.id,
      payload: {
        productId: product.id,
        changes: { variants: editedVariants },
      },
    });
    assert.equal(editSubmitted.status, 201, JSON.stringify(editSubmitted.body));
    const editApproved = await request(
      `/api/inventory-approvals/${editSubmitted.body.request.id}/review`,
      checkerToken,
      'POST',
      { decision: 'approve', note: 'Verify product edit stock remains represented by FIFO batches.' },
    );
    assert.equal(editApproved.status, 200, JSON.stringify(editApproved.body));

    const afterProductEdit = await readDb();
    const editedProduct = afterProductEdit.products.find((item: any) => item.id === product.id);
    const editedOriginalVariant = editedProduct.variants.find((item: any) => item.id === variant.id);
    assert.equal(editedOriginalVariant.inventoryQty, csvTargetQty - 2);
    const editedOriginalBatchBalance = afterProductEdit.inventoryBatches
      .filter((batch: any) => batch.tenantId === tenantId && batch.productId === product.id && batch.variantId === variant.id)
      .reduce((sum: number, batch: any) => sum + batch.remainingQty, 0);
    assert.equal(editedOriginalBatchBalance, csvTargetQty - 2,
      'Negative product edit stock delta must consume FIFO layers.');
    const addedVariant = editedProduct.variants.find((item: any) => item.id === 'runtime-product-edit-new-variant');
    assert.ok(addedVariant, 'Approved product edit must retain the newly added variant.');
    const addedVariantBatches = afterProductEdit.inventoryBatches.filter((batch: any) =>
      batch.tenantId === tenantId && batch.productId === product.id && batch.variantId === addedVariant.id
    );
    assert.equal(addedVariantBatches.reduce((sum: number, batch: any) => sum + batch.remainingQty, 0), 3,
      'New variant opening stock must create a matching FIFO batch.');

    // Tenant-scoped backups must carry lot balances and sale allocation provenance.
    const backupDb = await readDb();
    const backupBatch = backupDb.inventoryBatches.find((batch: any) =>
      batch.tenantId === tenantId && batch.productId === product.id && batch.variantId === variant.id && batch.remainingQty > 0
    );
    assert.ok(backupBatch, 'fixture must contain a live FIFO batch for tenant backup coverage');
    // Simulate one unit sold from this batch and keep the aggregate catalog balance aligned.
    backupBatch.remainingQty -= 1;
    const backupProduct = backupDb.products.find((item: any) => item.id === product.id);
    const backupVariant = backupProduct.variants.find((item: any) => item.id === variant.id);
    backupVariant.inventoryQty -= 1;
    // Keep the synthetic sale allocation linked to a real order line so the
    // tenant-backup restore validator can verify its provenance and snapshot.
    backupDb.orders.unshift({
      id: 'runtime-backup-order',
      displayId: 'RUNTIME-BACKUP-SALE',
      tenantId,
      items: [{
        id: 'runtime-backup-line',
        productId: product.id,
        variantId: variant.id,
        quantity: 1,
        batchAllocations: [{
          batchId: backupBatch.id,
          quantity: 1,
          unitCostMmk: backupBatch.unitCostMmk,
        }],
      }],
    });
    backupDb.inventoryBatchAllocations = [{
      id: 'runtime-tenant-backup-allocation',
      batchId: backupBatch.id,
      tenantId,
      productId: product.id,
      variantId: variant.id,
      referenceId: 'RUNTIME-BACKUP-SALE',
      orderLineId: 'runtime-backup-line',
      quantity: 1,
      unitCostMmk: backupBatch.unitCostMmk,
      createdAt: new Date().toISOString(),
    }];
    await writeFile(dbPath, JSON.stringify(backupDb, null, 2), 'utf8');

    const tenantBackupResponse = await request('/api/tenant-backup', checkerToken, 'GET');
    assert.equal(tenantBackupResponse.status, 200, JSON.stringify(tenantBackupResponse.body));
    const tenantBackup = tenantBackupResponse.body;
    assert.ok(Array.isArray(tenantBackup.tenantData.inventoryBatches));
    assert.ok(Array.isArray(tenantBackup.tenantData.inventoryBatchAllocations));
    assert.ok(tenantBackup.tenantData.inventoryBatches.some((batch: any) => batch.id === backupBatch.id));
    assert.ok(tenantBackup.tenantData.inventoryBatchAllocations.some((allocation: any) =>
      allocation.id === 'runtime-tenant-backup-allocation'
    ));

    // Simulate missing local FIFO state, then prove tenant restore recovers it exactly.
    const damagedDb = await readDb();
    damagedDb.inventoryBatches = damagedDb.inventoryBatches.filter((batch: any) => batch.tenantId !== tenantId);
    damagedDb.inventoryBatchAllocations = damagedDb.inventoryBatchAllocations.filter((allocation: any) => allocation.tenantId !== tenantId);
    await writeFile(dbPath, JSON.stringify(damagedDb, null, 2), 'utf8');
    const tenantRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', tenantBackup);
    assert.equal(tenantRestore.status, 200, JSON.stringify(tenantRestore.body));
    const restoredTenantDb = await readDb();
    assert.ok(restoredTenantDb.inventoryBatches.some((batch: any) => batch.id === backupBatch.id));
    assert.ok(restoredTenantDb.inventoryBatchAllocations.some((allocation: any) =>
      allocation.id === 'runtime-tenant-backup-allocation'
    ));

    // A valid checksum does not make malformed or cross-variant FIFO references restorable.
    const invalidBatchBackup = structuredClone(tenantBackup);
    invalidBatchBackup.tenantData.inventoryBatches[0].productId = 'cross-tenant-or-missing-product';
    invalidBatchBackup.sha256 = createHash('sha256')
      .update(JSON.stringify(invalidBatchBackup.tenantData, null, 2), 'utf-8')
      .digest('hex');
    const invalidBatchRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', invalidBatchBackup);
    assert.equal(invalidBatchRestore.status, 400);

    const invalidAllocationBackup = structuredClone(tenantBackup);
    invalidAllocationBackup.tenantData.inventoryBatchAllocations[0].batchId = 'missing-source-batch';
    invalidAllocationBackup.sha256 = createHash('sha256')
      .update(JSON.stringify(invalidAllocationBackup.tenantData, null, 2), 'utf-8')
      .digest('hex');
    const invalidAllocationRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', invalidAllocationBackup);
    assert.equal(invalidAllocationRestore.status, 400);

    const invalidStockBalanceBackup = structuredClone(tenantBackup);
    const stockBalanceProduct = invalidStockBalanceBackup.tenantData.products.find((item: any) => item.id === product.id);
    const stockBalanceVariant = stockBalanceProduct.variants.find((item: any) => item.id === variant.id);
    stockBalanceVariant.inventoryQty += 1;
    invalidStockBalanceBackup.sha256 = createHash('sha256')
      .update(JSON.stringify(invalidStockBalanceBackup.tenantData, null, 2), 'utf-8')
      .digest('hex');
    const invalidStockBalanceRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', invalidStockBalanceBackup);
    assert.equal(invalidStockBalanceRestore.status, 400,
      'Tenant restore must reject aggregate product stock that differs from remaining FIFO batch quantities');

    const overdrawnAllocationBackup = structuredClone(tenantBackup);
    overdrawnAllocationBackup.tenantData.inventoryBatchAllocations[0].quantity =
      overdrawnAllocationBackup.tenantData.inventoryBatches.find((batch: any) =>
        batch.id === overdrawnAllocationBackup.tenantData.inventoryBatchAllocations[0].batchId
      ).receivedQty + 1;
    overdrawnAllocationBackup.sha256 = createHash('sha256')
      .update(JSON.stringify(overdrawnAllocationBackup.tenantData, null, 2), 'utf-8')
      .digest('hex');
    const overdrawnAllocationRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', overdrawnAllocationBackup);
    assert.equal(overdrawnAllocationRestore.status, 400,
      'Tenant restore must reject allocation quantities exceeding the source batch depletion even with a recomputed checksum');

    const invalidAllocationCostBackup = structuredClone(tenantBackup);
    invalidAllocationCostBackup.tenantData.inventoryBatchAllocations[0].unitCostMmk += 1;
    invalidAllocationCostBackup.sha256 = createHash('sha256')
      .update(JSON.stringify(invalidAllocationCostBackup.tenantData, null, 2), 'utf-8')
      .digest('hex');
    const invalidAllocationCostRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', invalidAllocationCostBackup);
    assert.equal(invalidAllocationCostRestore.status, 400,
      'Tenant restore must reject allocation costs that differ from their source batch even with a recomputed checksum');

    // A partial FIFO snapshot is not a valid legacy backup: it would lose either
    // batch quantities or the source allocation provenance needed for returns.
    const missingAllocationsBackup = structuredClone(tenantBackup);
    delete missingAllocationsBackup.tenantData.inventoryBatchAllocations;
    missingAllocationsBackup.sha256 = createHash('sha256')
      .update(JSON.stringify(missingAllocationsBackup.tenantData, null, 2), 'utf-8')
      .digest('hex');
    const missingAllocationsRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', missingAllocationsBackup);
    assert.equal(missingAllocationsRestore.status, 400,
      'Tenant restore must reject a FIFO backup that omits allocation provenance');

    const missingBatchesBackup = structuredClone(tenantBackup);
    delete missingBatchesBackup.tenantData.inventoryBatches;
    missingBatchesBackup.sha256 = createHash('sha256')
      .update(JSON.stringify(missingBatchesBackup.tenantData, null, 2), 'utf-8')
      .digest('hex');
    const missingBatchesRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', missingBatchesBackup);
    assert.equal(missingBatchesRestore.status, 400,
      'Tenant restore must reject allocations without their source batch collection');

    // Backward compatibility: a pre-FIFO version-1 tenant backup has no batch collections.
    // Restore must reconstruct a clearly marked aggregate opening lot, not silently lose stock.
    const legacyTenantBackup = structuredClone(tenantBackup);
    delete legacyTenantBackup.tenantData.inventoryBatches;
    delete legacyTenantBackup.tenantData.inventoryBatchAllocations;
    // A genuine pre-FIFO backup also has no per-line batch snapshots.
    for (const order of legacyTenantBackup.tenantData.orders ?? []) {
      for (const line of order.items ?? []) {
        delete line.batchAllocations;
      }
    }
    legacyTenantBackup.sha256 = createHash('sha256')
      .update(JSON.stringify(legacyTenantBackup.tenantData, null, 2), 'utf-8')
      .digest('hex');
    const legacyRestore = await request('/api/tenant-backup/restore', checkerToken, 'POST', legacyTenantBackup);
    assert.equal(legacyRestore.status, 200, JSON.stringify(legacyRestore.body));
    const legacyRestoredDb = await readDb();
    const legacyRestoredBatches = legacyRestoredDb.inventoryBatches.filter((batch: any) =>
      batch.tenantId === tenantId && batch.productId === product.id && batch.variantId === variant.id
    );
    assert.equal(legacyRestoredBatches.reduce((sum: number, batch: any) => sum + batch.remainingQty, 0),
      legacyRestoredDb.products.find((item: any) => item.id === product.id).variants.find((item: any) => item.id === variant.id).inventoryQty);
    assert.ok(legacyRestoredBatches.every((batch: any) => batch.source === 'legacy_opening'));
    assert.equal(legacyRestoredDb.inventoryBatchAllocations.filter((allocation: any) => allocation.tenantId === tenantId).length, 0);

    // Product deletion must not orphan historical FIFO batch references, even
    // when the remaining quantity is zero or the batch is a legacy opening layer.
    const deleteWithBatchHistory = await request('/api/inventory-approvals', makerToken, 'POST', {
      action: 'product_delete',
      tenantId,
      productId: product.id,
      payload: { productId: product.id },
      summary: 'Attempt to delete a product with retained FIFO history',
    });
    assert.equal(deleteWithBatchHistory.status, 201, JSON.stringify(deleteWithBatchHistory.body));
    const blockedDelete = await request(
      `/api/inventory-approvals/${deleteWithBatchHistory.body.request.id}/review`,
      checkerToken,
      'POST',
      { decision: 'approve', note: 'Historical FIFO references must remain restorable.' },
    );
    assert.equal(blockedDelete.status, 409);
    assert.match(String(blockedDelete.body.error), /inventory batch or sale allocation history exists/i);
    const afterBlockedDelete = await readDb();
    assert.ok(afterBlockedDelete.products.some((item: any) => item.id === product.id),
      'Checker approval must retain the product while FIFO history references it');
  } finally {
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => { server?.kill('SIGKILL'); resolve(); }, 3000);
        server?.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});
