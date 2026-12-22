import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const sessionSecret = 'pricing-refund-runtime-test-secret-2026-12-15';
process.env.SESSION_SECRET = sessionSecret;
const [{ createInitialDatabase }, { signSessionToken, hashPassword }] = await Promise.all([
  import('../server/seed.ts'),
  import('../server/auth.ts'),
]);

const tenantId = 'ten_mingalar_mart';
const productId = 'prod_ret_1';
const variantId = 'var_ret_1a';
const makerId = 'stf_mm_mgr';
const ownerId = 'stf_mm_owner';
let dataDir = '';
let port = 0;
let server: ChildProcess | undefined;
let makerToken = '';
let ownerToken = '';
let saleRequestSequence = 0;

async function unusedPort(): Promise<number> {
  const listener = net.createServer();
  await new Promise<void>((resolve, reject) => listener.listen(0, '127.0.0.1', resolve).once('error', reject));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate test port.');
  const selected = address.port;
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return selected;
}

async function dbFile(): Promise<string> {
  return path.join(dataDir, 'kala-pos-db.json');
}

async function readDb(): Promise<any> {
  return JSON.parse(await readFile(await dbFile(), 'utf8'));
}

async function writeDb(db: any): Promise<void> {
  await writeFile(await dbFile(), JSON.stringify(db, null, 2), 'utf8');
}

async function resetDb(): Promise<void> {
  await writeDb(createInitialDatabase());
}

async function api(route: string, token: string, method = 'GET', body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() as any };
}

async function waitForServer(child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Test server exited early with code ${child.exitCode}.`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/auth/status`);
      if (response.ok) return;
    } catch { /* server is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Test server did not become ready.');
}

async function createSale(quantity: number) {
  const response = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: `00000000-0000-4000-8000-${String(++saleRequestSequence).padStart(12, '0')}`,
    tenantId,
    customerName: 'Refund Runtime Test',
    paymentMethod: 'cash',
    discountMmk: 0,
    items: [{ productId, variantId, quantity, modifiers: [] }],
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.order;
}

async function changeCurrentCost(nextCost: number): Promise<void> {
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  const variant = product.variants.find((item: any) => item.id === variantId);
  variant.costMmk = nextCost;
  await writeDb(db);
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'akt-mm-refund-runtime-'));
  port = await unusedPort();
  const db = createInitialDatabase();
  const maker = db.staff.find((member) => member.id === makerId)!;
  const owner = db.staff.find((member) => member.id === ownerId)!;
  maker.passwordHash = hashPassword('Maker-Refund-Test-2026!');
  owner.passwordHash = hashPassword('Owner-Refund-Test-2026!');
  await writeDb(db);

  makerToken = signSessionToken({ id: maker.id, role: maker.role, tenantId, name: maker.name, email: maker.email });
  ownerToken = signSessionToken({ id: owner.id, role: owner.role, tenantId, name: owner.name, email: owner.email });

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
  await waitForServer(server);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => { server?.kill('SIGKILL'); resolve(); }, 3000);
      server?.once('exit', () => { clearTimeout(timeout); resolve(); });
    });
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test('partial and final refund restock preserve sale-time cost after current product cost changes', async () => {
  await resetDb();
  const beforeSale = await readDb();
  const seededVariant = beforeSale.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  const saleTimeCost = seededVariant.costMmk;
  const stockBeforeSale = seededVariant.inventoryQty;

  const order = await createSale(2);
  assert.equal(order.items[0].unitCostMmk, saleTimeCost);
  const afterSale = await readDb();
  const stockAfterSale = afterSale.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  assert.equal(stockAfterSale, stockBeforeSale - 2);

  await changeCurrentCost(saleTimeCost + 7777);

  const firstRefund = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: '10000000-0000-4000-8000-000000000001',
    reason: 'Partial return runtime test',
    settlement: 'cash',
    restockItems: true,
    items: [{ productId, variantId, quantity: 1 }],
  });
  assert.equal(firstRefund.status, 200, JSON.stringify(firstRefund.body));
  assert.equal(firstRefund.body.order.status, 'partial_refund');

  let db = await readDb();
  let variant = db.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  assert.equal(variant.inventoryQty, stockAfterSale + 1);
  let restockEntries = db.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'return_restock'
  );
  assert.equal(restockEntries.length, 1);
  assert.equal(restockEntries[0].unitCostMmk, saleTimeCost);

  const finalRefund = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: '10000000-0000-4000-8000-000000000002',
    reason: 'Final return runtime test',
    settlement: 'cash',
    restockItems: true,
    items: [{ productId, variantId, quantity: 1 }],
  });
  assert.equal(finalRefund.status, 200, JSON.stringify(finalRefund.body));
  assert.equal(finalRefund.body.order.status, 'refunded');

  db = await readDb();
  variant = db.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  assert.equal(variant.inventoryQty, stockBeforeSale);
  restockEntries = db.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'return_restock'
  );
  assert.equal(restockEntries.length, 2);
  assert.ok(restockEntries.every((entry: any) => entry.unitCostMmk === saleTimeCost));
});

test('damaged non-restocked refund ledger preserves sale-time cost after current cost changes', async () => {
  await resetDb();
  const beforeSale = await readDb();
  const seededVariant = beforeSale.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  const saleTimeCost = seededVariant.costMmk;
  const stockBeforeSale = seededVariant.inventoryQty;

  const order = await createSale(1);
  assert.equal(order.items[0].unitCostMmk, saleTimeCost);
  const afterSale = await readDb();
  const stockAfterSale = afterSale.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  assert.equal(stockAfterSale, stockBeforeSale - 1);

  await changeCurrentCost(saleTimeCost + 8888);

  const refund = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: '10000000-0000-4000-8000-000000000003',
    reason: 'Damaged return runtime test',
    settlement: 'cash',
    restockItems: false,
    items: [{ productId, variantId, quantity: 1 }],
  });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));
  assert.equal(refund.body.order.status, 'refunded');

  const db = await readDb();
  const variant = db.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  assert.equal(variant.inventoryQty, stockAfterSale);
  const damageEntries = db.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'damage_out'
  );
  assert.equal(damageEntries.length, 1);
  assert.equal(damageEntries[0].unitCostMmk, saleTimeCost);
});

test('legacy order without a sale-time cost snapshot falls back to current variant cost', async () => {
  await resetDb();
  const order = await createSale(1);
  const currentCost = 9876.5;

  const dbBeforeRefund = await readDb();
  const storedOrder = dbBeforeRefund.orders.find((item: any) => item.id === order.id);
  delete storedOrder.items[0].unitCostMmk;
  const variant = dbBeforeRefund.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  variant.costMmk = currentCost;
  await writeDb(dbBeforeRefund);

  const refund = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: '10000000-0000-4000-8000-000000000004',
    reason: 'Legacy order fallback runtime test',
    settlement: 'cash',
    restockItems: true,
    items: [{ productId, variantId, quantity: 1 }],
  });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));
  assert.equal(refund.body.order.status, 'refunded');

  const dbAfterRefund = await readDb();
  const fallbackEntries = dbAfterRefund.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'return_restock'
  );
  assert.equal(fallbackEntries.length, 1);
  assert.equal(fallbackEntries[0].unitCostMmk, currentCost);
});

test('identical refund retry replays the original result without repeating stock, ledger, or settlement changes', async () => {
  await resetDb();
  const order = await createSale(1);
  const idempotencyKey = '20000000-0000-4000-8000-000000000001';
  const payload = {
    action: 'refund',
    idempotencyKey,
    reason: 'Idempotent retry runtime test',
    settlement: 'cash',
    restockItems: true,
    items: [{ productId, variantId, quantity: 1 }],
  };

  const first = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', payload);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.replayed, false);
  assert.equal(first.body.order.status, 'refunded');

  const dbAfterFirst = await readDb();
  const firstVariant = dbAfterFirst.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  const firstLedgerCount = dbAfterFirst.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'return_restock'
  ).length;
  const firstShiftRefundTotal = dbAfterFirst.shifts.reduce((sum: number, shift: any) => sum + (shift.refundCashMmk || 0), 0);

  const retry = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', payload);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.replayed, true);
  assert.equal(retry.body.refundAmountMmk, first.body.refundAmountMmk);
  assert.deepEqual(retry.body.order, first.body.order);

  const dbAfterRetry = await readDb();
  const retryVariant = dbAfterRetry.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  const retryLedgerCount = dbAfterRetry.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'return_restock'
  ).length;
  const retryShiftRefundTotal = dbAfterRetry.shifts.reduce((sum: number, shift: any) => sum + (shift.refundCashMmk || 0), 0);

  assert.equal(retryVariant.inventoryQty, firstVariant.inventoryQty);
  assert.equal(retryLedgerCount, firstLedgerCount);
  assert.equal(retryShiftRefundTotal, firstShiftRefundTotal);
  assert.equal(dbAfterRetry.refundIdempotencyRecords.filter((receipt: any) =>
    receipt.orderId === order.id && receipt.requestId === idempotencyKey
  ).length, 1);
});

test('reusing a refund idempotency key with a different payload is rejected without mutation', async () => {
  await resetDb();
  const order = await createSale(2);
  const idempotencyKey = '20000000-0000-4000-8000-000000000002';
  const firstPayload = {
    action: 'refund',
    idempotencyKey,
    reason: 'First partial refund',
    settlement: 'cash',
    restockItems: true,
    items: [{ productId, variantId, quantity: 1 }],
  };
  const first = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', firstPayload);
  assert.equal(first.status, 200, JSON.stringify(first.body));

  const beforeConflict = await readDb();
  const stockBeforeConflict = beforeConflict.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const ledgerBeforeConflict = beforeConflict.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'return_restock'
  ).length;

  const conflict = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    ...firstPayload,
    reason: 'Changed payload must not reuse the key',
    items: [{ productId, variantId, quantity: 1 }],
  });
  assert.equal(conflict.status, 409);
  assert.match(conflict.body.error, /already used with a different request/);

  const afterConflict = await readDb();
  const stockAfterConflict = afterConflict.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const ledgerAfterConflict = afterConflict.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'return_restock'
  ).length;
  assert.equal(stockAfterConflict, stockBeforeConflict);
  assert.equal(ledgerAfterConflict, ledgerBeforeConflict);
  assert.equal(afterConflict.orders.find((item: any) => item.id === order.id).refundedItems.length, 1);
});


test('refund selects the exact sale line when one variant was sold with different modifiers and prices', async () => {
  await resetDb();
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  const variant = product.variants.find((item: any) => item.id === variantId);
  const saleTimeCost = variant.costMmk;
  product.modifiers = [
    { id: 'refund_size', name: 'Serving', required: true, options: [
      { id: 'refund_regular', label: 'Regular', extraMmk: 0 },
    ] },
    { id: 'refund_addon', name: 'Add-ons', required: false, options: [
      { id: 'refund_oat', label: 'Oat Milk', extraMmk: 1500 },
    ] },
  ];
  await writeDb(db);

  const sale = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'f5000000-0000-4000-8000-000000000001',
    tenantId,
    customerName: 'Repeated Variant Different Modifiers',
    paymentMethod: 'cash',
    discountMmk: 0,
    items: [
      { productId, variantId, quantity: 1, modifiers: [
        { groupName: 'Serving', optionLabel: 'Regular', extraMmk: 0 },
      ] },
      { productId, variantId, quantity: 1, modifiers: [
        { groupName: 'Serving', optionLabel: 'Regular', extraMmk: 0 },
        { groupName: 'Add-ons', optionLabel: 'Oat Milk', extraMmk: 1500 },
      ] },
    ],
  });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const [baseLine, addonLine] = sale.body.order.items;
  assert.notEqual(baseLine.id, addonLine.id);
  assert.equal(baseLine.unitPriceMmk, 3200);
  assert.equal(addonLine.unitPriceMmk, 4700);

  const firstRefund = await api(`/api/orders/${sale.body.order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'f5000000-0000-4000-8000-000000000002',
    reason: 'Return add-on line only',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: addonLine.id, productId, variantId, quantity: 1 }],
  });
  assert.equal(firstRefund.status, 200, JSON.stringify(firstRefund.body));
  assert.equal(firstRefund.body.refundAmountMmk, 4935);
  assert.equal(firstRefund.body.order.status, 'partial_refund');
  assert.equal(firstRefund.body.order.refundedItems[0].orderLineId, addonLine.id);
  assert.equal(firstRefund.body.order.refundedItems[0].amountMmk, 4700);

  const afterFirst = await readDb();
  const firstLedger = afterFirst.itemLedger.filter((entry: any) =>
    entry.referenceId === sale.body.order.displayId && entry.type === 'return_restock'
  );
  assert.equal(firstLedger.length, 1);
  assert.equal(firstLedger[0].unitCostMmk, saleTimeCost);

  const finalRefund = await api(`/api/orders/${sale.body.order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'f5000000-0000-4000-8000-000000000003',
    reason: 'Return base line',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: baseLine.id, productId, variantId, quantity: 1 }],
  });
  assert.equal(finalRefund.status, 200, JSON.stringify(finalRefund.body));
  assert.equal(finalRefund.body.refundAmountMmk, 3360);
  assert.equal(finalRefund.body.order.status, 'refunded');
  assert.deepEqual(
    finalRefund.body.order.refundedItems.map((item: any) => item.orderLineId).sort(),
    [baseLine.id, addonLine.id].sort(),
  );
});

test('legacy refund request without line identity is rejected when a variant has multiple sale lines', async () => {
  await resetDb();
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  product.modifiers = [
    { id: 'legacy_size', name: 'Serving', required: true, options: [
      { id: 'legacy_regular', label: 'Regular', extraMmk: 0 },
    ] },
    { id: 'legacy_addon', name: 'Add-ons', required: false, options: [
      { id: 'legacy_oat', label: 'Oat Milk', extraMmk: 1500 },
    ] },
  ];
  await writeDb(db);
  const sale = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'f6000000-0000-4000-8000-000000000001',
    tenantId,
    customerName: 'Legacy Ambiguous Refund',
    paymentMethod: 'cash',
    discountMmk: 0,
    items: [
      { productId, variantId, quantity: 1, modifiers: [{ groupName: 'Serving', optionLabel: 'Regular', extraMmk: 0 }] },
      { productId, variantId, quantity: 1, modifiers: [
        { groupName: 'Serving', optionLabel: 'Regular', extraMmk: 0 },
        { groupName: 'Add-ons', optionLabel: 'Oat Milk', extraMmk: 1500 },
      ] },
    ],
  });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const result = await api(`/api/orders/${sale.body.order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'f6000000-0000-4000-8000-000000000002',
    reason: 'Legacy client cannot identify line',
    settlement: 'cash',
    restockItems: true,
    items: [{ productId, variantId, quantity: 1 }],
  });
  assert.equal(result.status, 400);
  assert.match(result.body.error, /exact sale line/);
});


test('refund rejects empty, mismatched, fractional, and excessive sale-line requests without mutation', async () => {
  await resetDb();
  const order = await createSale(2);
  const before = await readDb();
  const stockBefore = before.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const ledgerBefore = before.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && ['return_restock', 'damage_out'].includes(entry.type)
  ).length;

  const base = {
    action: 'refund',
    reason: 'Invalid request safety test',
    settlement: 'cash',
    restockItems: true,
  };
  const empty = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    ...base,
    idempotencyKey: 'f7000000-0000-4000-8000-000000000001',
    items: [],
  });
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /select at least one/i);

  const mismatched = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    ...base,
    idempotencyKey: 'f7000000-0000-4000-8000-000000000002',
    items: [{ orderLineId: 'line-from-another-order', productId, variantId, quantity: 1 }],
  });
  assert.equal(mismatched.status, 400);
  assert.match(mismatched.body.error, /does not belong to this order/i);

  const fractional = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    ...base,
    idempotencyKey: 'f7000000-0000-4000-8000-000000000003',
    items: [{ orderLineId: order.items[0].id, productId, variantId, quantity: 1.5 }],
  });
  assert.equal(fractional.status, 400);
  assert.match(fractional.body.error, /positive whole quantity/i);

  const excessive = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    ...base,
    idempotencyKey: 'f7000000-0000-4000-8000-000000000004',
    items: [{ orderLineId: order.items[0].id, productId, variantId, quantity: 3 }],
  });
  assert.equal(excessive.status, 409);
  assert.match(excessive.body.error, /exceeds the remaining quantity/i);

  const after = await readDb();
  const stockAfter = after.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const ledgerAfter = after.itemLedger.filter((entry: any) =>
    entry.referenceId === order.displayId && ['return_restock', 'damage_out'].includes(entry.type)
  ).length;
  const storedOrder = after.orders.find((item: any) => item.id === order.id);
  assert.equal(stockAfter, stockBefore);
  assert.equal(ledgerAfter, ledgerBefore);
  assert.equal(storedOrder.refundedItems?.length || 0, 0);
  assert.equal(storedOrder.refundedAmountMmk || 0, 0);
});


test('line-identified partial refunds can complete the same sale line without exceeding its quantity', async () => {
  await resetDb();
  const order = await createSale(2);
  const line = order.items[0];
  const first = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'f8000000-0000-4000-8000-000000000001',
    reason: 'First unit return',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: line.id, productId, variantId, quantity: 1 }],
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.order.status, 'partial_refund');
  assert.equal(first.body.order.refundedItems.length, 1);
  assert.equal(first.body.order.refundedItems[0].orderLineId, line.id);

  const second = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'f8000000-0000-4000-8000-000000000002',
    reason: 'Second unit return',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: line.id, productId, variantId, quantity: 1 }],
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.order.status, 'refunded');
  assert.equal(second.body.order.refundedItems.length, 2);
  assert.ok(second.body.order.refundedItems.every((item: any) => item.orderLineId === line.id));

  const beforeExcess = await readDb();
  const stockBeforeExcess = beforeExcess.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const excess = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'f8000000-0000-4000-8000-000000000003',
    reason: 'Must not return a third unit',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: line.id, productId, variantId, quantity: 1 }],
  });
  assert.equal(excess.status, 400);
  const afterExcess = await readDb();
  const stockAfterExcess = afterExcess.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  assert.equal(stockAfterExcess, stockBeforeExcess);
  assert.equal(afterExcess.orders.find((item: any) => item.id === order.id).refundedItems.length, 2);
});


test('FIFO checkout and partial/final refunds preserve exact source batch quantities and costs', async () => {
  await resetDb();
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  const variant = product.variants.find((item: any) => item.id === variantId);
  variant.inventoryQty = 10;
  db.inventoryBatches = (db.inventoryBatches || []).filter((batch: any) =>
    !(batch.tenantId === tenantId && batch.productId === productId && batch.variantId === variantId)
  );
  db.inventoryBatches.push(
    {
      id: 'runtime-fifo-old', tenantId, productId, variantId, batchNo: 'RUNTIME-OLD',
      receivedAt: '2026-01-01T00:00:00.000Z', receivedQty: 4, remainingQty: 4,
      unitCostMmk: 1000, referenceId: 'RUNTIME-PO-OLD', source: 'purchase_in',
    },
    {
      id: 'runtime-fifo-new', tenantId, productId, variantId, batchNo: 'RUNTIME-NEW',
      receivedAt: '2026-02-01T00:00:00.000Z', receivedQty: 6, remainingQty: 6,
      unitCostMmk: 2000, referenceId: 'RUNTIME-PO-NEW', source: 'purchase_in',
    },
  );
  await writeDb(db);

  const order = await createSale(5);
  const line = order.items[0];
  assert.deepEqual(
    line.batchAllocations.map((item: any) => [item.batchId, item.quantity, item.unitCostMmk]),
    [['runtime-fifo-old', 4, 1000], ['runtime-fifo-new', 1, 2000]],
  );
  assert.equal(line.unitCostMmk, 1200);

  let afterSale = await readDb();
  let batches = afterSale.inventoryBatches.filter((batch: any) => batch.productId === productId && batch.variantId === variantId);
  assert.deepEqual(batches.map((batch: any) => [batch.id, batch.remainingQty]), [
    ['runtime-fifo-old', 0], ['runtime-fifo-new', 5],
  ]);
  const saleLedger = afterSale.itemLedger.find((entry: any) =>
    entry.referenceId === order.displayId && entry.type === 'sale' && entry.productId === productId
  );
  assert.equal(saleLedger.unitCostMmk, 1200, 'Sale ledger must use the FIFO-derived weighted line cost.');

  const firstRefund = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'f9000000-0000-4000-8000-000000000001',
    reason: 'FIFO source lot partial return',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: line.id, productId, variantId, quantity: 3 }],
  });
  assert.equal(firstRefund.status, 200, JSON.stringify(firstRefund.body));
  afterSale = await readDb();
  batches = afterSale.inventoryBatches.filter((batch: any) => batch.productId === productId && batch.variantId === variantId);
  assert.deepEqual(batches.map((batch: any) => [batch.id, batch.remainingQty]), [
    ['runtime-fifo-old', 3], ['runtime-fifo-new', 5],
  ]);
  let allocations = afterSale.inventoryBatchAllocations.filter((item: any) => item.orderLineId === line.id);
  assert.deepEqual(allocations.map((item: any) => [item.batchId, item.quantity, item.restoredQty || 0]), [
    ['runtime-fifo-old', 4, 3], ['runtime-fifo-new', 1, 0],
  ]);

  const finalRefund = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'f9000000-0000-4000-8000-000000000002',
    reason: 'FIFO source lot final return',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: line.id, productId, variantId, quantity: 2 }],
  });
  assert.equal(finalRefund.status, 200, JSON.stringify(finalRefund.body));
  assert.equal(finalRefund.body.order.status, 'refunded');
  const finalDb = await readDb();
  batches = finalDb.inventoryBatches.filter((batch: any) => batch.productId === productId && batch.variantId === variantId);
  assert.deepEqual(batches.map((batch: any) => [batch.id, batch.remainingQty]), [
    ['runtime-fifo-old', 4], ['runtime-fifo-new', 6],
  ]);
  allocations = finalDb.inventoryBatchAllocations.filter((item: any) => item.orderLineId === line.id);
  assert.ok(allocations.every((item: any) => item.restoredQty === item.quantity));
});

test('checkout rejects expired-only batch stock without changing orders, stock, or batch balances', async () => {
  await resetDb();
  const db = await readDb();
  const variant = db.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  const expiredQty = variant.inventoryQty;
  assert.ok(expiredQty > 0, 'fixture must start with positive stock');
  db.inventoryBatches = (db.inventoryBatches || []).filter((batch: any) =>
    !(batch.tenantId === tenantId && batch.productId === productId && batch.variantId === variantId)
  );
  db.inventoryBatches.push({
    id: 'runtime-expired-only',
    tenantId,
    productId,
    variantId,
    batchNo: 'EXPIRED-ONLY',
    receivedAt: '2026-01-01T00:00:00.000Z',
    expiryDate: '2000-01-01',
    receivedQty: expiredQty,
    remainingQty: expiredQty,
    unitCostMmk: variant.costMmk,
    referenceId: 'RUNTIME-EXPIRED-PO',
    source: 'purchase_in',
  });
  await writeDb(db);

  const before = await readDb();
  const ordersBefore = before.orders.length;
  const stockBefore = before.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const rejected = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: `e1000000-0000-4000-8000-${String(++saleRequestSequence).padStart(12, '0')}`,
    tenantId,
    customerName: 'Expired Batch Checkout Guard',
    paymentMethod: 'cash',
    discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [] }],
  });
  assert.equal(rejected.status, 400, JSON.stringify(rejected.body));
  assert.match(String(rejected.body.error), /unexpired batch stock/i);

  const after = await readDb();
  const stockAfter = after.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const expiredBatch = after.inventoryBatches.find((batch: any) => batch.id === 'runtime-expired-only');
  assert.equal(after.orders.length, ordersBefore, 'Rejected checkout must not create an order.');
  assert.equal(stockAfter, stockBefore, 'Rejected checkout must not change aggregate stock.');
  assert.equal(expiredBatch.remainingQty, expiredQty, 'Rejected checkout must not consume expired stock.');
});

test('legacy pre-FIFO order refund creates a clearly marked return batch without fabricated source-lot metadata', async () => {
  await resetDb();
  const order = await createSale(1);
  const dbBeforeRefund = await readDb();
  const storedOrder = dbBeforeRefund.orders.find((item: any) => item.id === order.id);
  const line = storedOrder.items[0];
  assert.ok(line.batchAllocations?.length, 'fixture sale must initially have FIFO provenance');

  // Model a genuine pre-FIFO order: no line snapshot and no allocation ledger.
  delete line.batchAllocations;
  dbBeforeRefund.inventoryBatchAllocations = (dbBeforeRefund.inventoryBatchAllocations || [])
    .filter((allocation: any) => allocation.orderLineId !== line.id);
  await writeDb(dbBeforeRefund);

  const refund = await api(`/api/orders/${order.id}/refund`, ownerToken, 'POST', {
    action: 'refund',
    idempotencyKey: 'e2000000-0000-4000-8000-000000000001',
    reason: 'Legacy pre-FIFO return provenance runtime test',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: line.id, productId, variantId, quantity: 1 }],
  });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));
  assert.equal(refund.body.order.status, 'refunded');

  const after = await readDb();
  const returnBatches = after.inventoryBatches.filter((batch: any) =>
    batch.tenantId === tenantId && batch.productId === productId &&
    batch.variantId === variantId && batch.referenceId === order.displayId &&
    batch.source === 'return_restock'
  );
  assert.equal(returnBatches.length, 1);
  assert.equal(returnBatches[0].receivedQty, 1);
  assert.equal(returnBatches[0].remainingQty, 1);
  assert.equal(returnBatches[0].batchNo, `RETURN-${order.displayId}`);
  assert.equal(returnBatches[0].supplier, undefined);
  assert.equal(returnBatches[0].expiryDate, undefined);
  const variant = after.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  assert.equal(variant.inventoryQty, dbBeforeRefund.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty + 1);
});

test('accepted cash refunds publish order and shift changes to tenant downsync exactly once', async () => {
  await resetDb();
  const opened = await api('/api/shifts/open', makerToken, 'POST', {
    tenantId, openingCashMmk: 100000,
  });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const shiftId = opened.body.shift.id as string;

  const order = await createSale(1);
  assert.equal(order.shiftId, shiftId, 'sale must be attributed to the active cashier shift');
  const beforeRefundDb = await readDb();
  const beforeRevision = beforeRefundDb.tenantSyncRevisions?.[tenantId] || 0;
  const idempotencyKey = 'f9000000-0000-4000-8000-000000000099';
  const payload = {
    action: 'refund',
    idempotencyKey,
    reason: 'Downsync refund feed test',
    settlement: 'cash',
    restockItems: true,
    items: [{ productId, variantId, quantity: 1 }],
  };

  const refund = await api(`/api/orders/${order.id}/refund`, makerToken, 'POST', payload);
  assert.equal(refund.status, 200, JSON.stringify(refund.body));
  assert.equal(refund.body.order.status, 'refunded');

  const afterRefundDb = await readDb();
  const refundEventBase = `refund:${order.id}:${idempotencyKey}`;
  const orderChange = afterRefundDb.tenantSyncChanges.find((change: any) =>
    change.tenantId === tenantId && change.eventId === `${refundEventBase}:order`
  );
  const shiftChange = afterRefundDb.tenantSyncChanges.find((change: any) =>
    change.tenantId === tenantId && change.eventId === `${refundEventBase}:shift:${shiftId}`
  );
  assert.equal(orderChange?.aggregateType, 'order');
  assert.equal(orderChange?.operation, 'update');
  assert.equal(orderChange?.payload?.status, 'refunded');
  assert.equal(shiftChange?.aggregateType, 'shift');
  assert.equal(shiftChange?.operation, 'update');
  assert.equal(shiftChange?.payload?.refundCashMmk, order.totalMmk);
  assert.equal(shiftChange?.payload?.expectedCashMmk, 100000);
  assert.ok((afterRefundDb.tenantSyncRevisions?.[tenantId] || 0) >= beforeRevision + 2);

  const revisionAfterFirstRefund = afterRefundDb.tenantSyncRevisions?.[tenantId] || 0;
  const replay = await api(`/api/orders/${order.id}/refund`, makerToken, 'POST', payload);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.replayed, true);
  const afterReplayDb = await readDb();
  assert.equal(afterReplayDb.tenantSyncRevisions?.[tenantId] || 0, revisionAfterFirstRefund,
    'exact refund replay must not append duplicate order or shift changes');
});
