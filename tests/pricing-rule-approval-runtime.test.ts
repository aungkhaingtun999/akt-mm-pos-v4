import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

// The child server and this test process must sign/verify the same isolated test sessions.
const sessionSecret = 'pricing-rule-runtime-test-secret-2026-12-15';
process.env.SESSION_SECRET = sessionSecret;
const [{ createInitialDatabase }, { signSessionToken, hashPassword }] = await Promise.all([
  import('../server/seed.ts'),
  import('../server/auth.ts'),
]);

const tenantId = 'ten_mingalar_mart';
const productId = 'prod_ret_1';
const variantId = 'var_ret_1a';
const makerId = 'stf_mm_mgr';
const checkerId = 'stf_mm_owner';
let dataDir = '';
let port = 0;
let server: ChildProcess | undefined;
let makerToken = '';
let checkerToken = '';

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
  const db = createInitialDatabase() as any;
  db.pricingRules ??= [];
  await writeDb(db);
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

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'akt-mm-pricing-approval-'));
  port = await unusedPort();
  const db = createInitialDatabase();
  const maker = db.staff.find((member) => member.id === makerId)!;
  const checker = db.staff.find((member) => member.id === checkerId)!;
  maker.passwordHash = hashPassword('Maker-Test-Password-2026!');
  checker.passwordHash = hashPassword('Checker-Test-Password-2026!');
  await writeDb(db);

  makerToken = signSessionToken({ id: maker.id, role: maker.role, tenantId, name: maker.name, email: maker.email });
  checkerToken = signSessionToken({ id: checker.id, role: checker.role, tenantId, name: checker.name, email: checker.email });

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

function rulePayload(ruleId: string, version = 1, unitPriceMmk = 2500) {
  return {
    ruleId, version, kind: 'promotion', productId, variantId, unitPriceMmk,
    effectiveFrom: '2026-12-15T00:00:00.000Z',
  };
}

async function submitRule(ruleId: string, version = 1, unitPriceMmk = 2500) {
  return api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'pricing_rule_upsert', tenantId, productId, summary: `Promotion ${ruleId}`,
    payload: rulePayload(ruleId, version, unitPriceMmk),
  });
}

test('Maker submission remains pending and does not activate a pricing rule', async () => {
  const submitted = await submitRule('runtime-pending');
  assert.equal(submitted.status, 201);
  assert.equal(submitted.body.request.status, 'pending');
  const db = await readDb();
  assert.equal((db.pricingRules || []).some((rule: any) => rule.id === 'runtime-pending'), false);
});

test('Maker cannot approve their own pricing-rule request', async () => {
  const submitted = await submitRule('runtime-self-approval');
  const result = await api(`/api/inventory-approvals/${submitted.body.request.id}/review`, makerToken, 'POST', { decision: 'approve' });
  assert.equal(result.status, 403);
  assert.match(result.body.error, /Checker permission required/);
  assert.equal((await readDb()).pricingRules.some((rule: any) => rule.id === 'runtime-self-approval'), false);
});

test('Checker approval activates the rule and records the Checker', async () => {
  const submitted = await submitRule('runtime-approved', 1, 2400);
  const result = await api(`/api/inventory-approvals/${submitted.body.request.id}/review`, checkerToken, 'POST', { decision: 'approve', note: 'Runtime test approval' });
  assert.equal(result.status, 200);
  assert.equal(result.body.request.status, 'approved');
  assert.equal(result.body.request.checkerId, checkerId);
  const active = (await readDb()).pricingRules.find((rule: any) => rule.id === 'runtime-approved');
  assert.equal(active.version, 1);
  assert.equal(active.unitPriceMmk, 2400);
  assert.equal(active.status, 'approved');
});

test('duplicate pending submission for the same pricing rule is rejected with 409', async () => {
  const ruleId = 'runtime-duplicate-pending';
  const first = await submitRule(ruleId, 1, 2450);
  assert.equal(first.status, 201);
  assert.equal(first.body.request.status, 'pending');

  const duplicate = await submitRule(ruleId, 1, 2450);
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.body.error, /already pending Checker review/);

  const db = await readDb();
  const matchingRequests = db.inventoryApprovalRequests.filter((item: any) =>
    item.tenantId === tenantId && item.action === 'pricing_rule_upsert' &&
    String(item.payload?.ruleId || '') === ruleId && item.status === 'pending'
  );
  assert.equal(matchingRequests.length, 1);
  assert.equal(db.pricingRules.some((rule: any) => rule.id === ruleId), false);
});

test('a new pricing-rule version can be submitted after Checker approval, but activates only after approval', async () => {
  const ruleId = 'runtime-next-version';
  const first = await submitRule(ruleId, 1, 2450);
  assert.equal(first.status, 201);

  const firstApproval = await api(
    `/api/inventory-approvals/${first.body.request.id}/review`,
    checkerToken, 'POST', { decision: 'approve', note: 'Approve version 1' },
  );
  assert.equal(firstApproval.status, 200);
  assert.equal(firstApproval.body.request.status, 'approved');

  const second = await submitRule(ruleId, 2, 2350);
  assert.equal(second.status, 201);
  assert.equal(second.body.request.status, 'pending');
  assert.equal(second.body.request.beforeSnapshot.version, 1);

  let active = (await readDb()).pricingRules.find((rule: any) => rule.id === ruleId);
  assert.equal(active.version, 1);
  assert.equal(active.unitPriceMmk, 2450);

  const secondApproval = await api(
    `/api/inventory-approvals/${second.body.request.id}/review`,
    checkerToken, 'POST', { decision: 'approve', note: 'Approve version 2' },
  );
  assert.equal(secondApproval.status, 200);
  assert.equal(secondApproval.body.request.status, 'approved');
  assert.equal(secondApproval.body.request.checkerId, checkerId);

  active = (await readDb()).pricingRules.find((rule: any) => rule.id === ruleId);
  assert.equal(active.version, 2);
  assert.equal(active.unitPriceMmk, 2350);
  assert.equal(active.status, 'approved');
});

test('rejected pricing-rule request never becomes active', async () => {
  const submitted = await submitRule('runtime-rejected');
  const result = await api(`/api/inventory-approvals/${submitted.body.request.id}/review`, checkerToken, 'POST', { decision: 'reject', note: 'Not authorized by store policy' });
  assert.equal(result.status, 200);
  assert.equal(result.body.request.status, 'rejected');
  assert.equal((await readDb()).pricingRules.some((rule: any) => rule.id === 'runtime-rejected'), false);
});

test('stale pricing-rule snapshot is rejected without activating the submitted version', async () => {
  const db = await readDb();
  db.pricingRules.push({
    id: 'runtime-stale', tenantId, productId, variantId, kind: 'promotion', version: 1,
    unitPriceMmk: 2600, status: 'approved', effectiveFrom: '2026-12-15T00:00:00.000Z',
    createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
  });
  await writeDb(db);
  const submitted = await submitRule('runtime-stale', 2, 2500);
  const changedDb = await readDb();
  const current = changedDb.pricingRules.find((rule: any) => rule.id === 'runtime-stale');
  current.unitPriceMmk = 2550;
  await writeDb(changedDb);
  const result = await api(`/api/inventory-approvals/${submitted.body.request.id}/review`, checkerToken, 'POST', { decision: 'approve' });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /changed after the request was submitted/);
  const unchanged = (await readDb()).pricingRules.find((rule: any) => rule.id === 'runtime-stale');
  assert.equal(unchanged.version, 1);
  assert.equal(unchanged.unitPriceMmk, 2550);
});


test('checkout applies approved promotion and persists the applied rule and cost snapshots; replay is idempotent', async () => {
  const db = await readDb();
  // Isolate this checkout case from promotion rules created by earlier approval tests.
  db.pricingRules = db.pricingRules.filter((rule: any) =>
    !(rule.tenantId === tenantId && rule.productId === productId &&
      rule.variantId === variantId && rule.kind === 'promotion')
  );
  db.pricingRules.push({
    id: 'checkout-promo', tenantId, productId, variantId, kind: 'promotion', version: 3,
    unitPriceMmk: 2900, status: 'approved',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
  });
  await writeDb(db);

  const checkoutRequestId = 'b9d0a9e2-79f2-4f57-ae2c-1d7f4d5c9a11';
  const payload = {
    checkoutRequestId, tenantId, customerName: 'Walk-in Customer',
    paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [] }],
  };
  const first = await api('/api/orders', makerToken, 'POST', payload);
  assert.equal(first.status, 201);
  assert.equal(first.body.order.subtotalMmk, 2900);
  assert.equal(first.body.order.items[0].unitPriceMmk, 2900);
  assert.equal(first.body.order.items[0].appliedPricingRuleId, 'checkout-promo');
  assert.equal(first.body.order.items[0].appliedPricingRuleVersion, 3);
  assert.equal(first.body.order.items[0].pricingSource, 'promotion');
  assert.equal(first.body.order.items[0].unitCostMmk, 2100);

  const afterFirst = await readDb();
  const stockAfterFirst = afterFirst.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const replay = await api('/api/orders', makerToken, 'POST', payload);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotentReplay, true);
  assert.equal(replay.body.order.id, first.body.order.id);
  const afterReplay = await readDb();
  const stockAfterReplay = afterReplay.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  assert.equal(stockAfterReplay, stockAfterFirst);
  assert.equal(afterReplay.orders.filter((order: any) => order.checkoutRequestId === checkoutRequestId).length, 1);
});


test('checkout ignores client-supplied unit prices and uses the persisted variant price', async () => {
  await resetDb();
  const db = await readDb();
  const variant = db.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  const authoritativeRetailPrice = variant.priceMmk;
  await writeDb(db);

  const result = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'e2000000-0000-4000-8000-000000000001',
    tenantId, customerName: 'Forged Client Price Test',
    paymentMethod: 'cash', discountMmk: 0,
    items: [{
      productId, variantId, quantity: 1, modifiers: [],
      unitPriceMmk: 1, priceMmk: 1, totalMmk: 1,
    }],
  });

  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.order.items[0].unitPriceMmk, authoritativeRetailPrice);
  assert.notEqual(result.body.order.items[0].unitPriceMmk, 1);
  assert.equal(result.body.order.subtotalMmk, authoritativeRetailPrice);
});

test('checkout applies a matching customer special before promotion and wholesale', async () => {
  const db = await readDb();
  db.pricingRules = db.pricingRules.filter((rule: any) =>
    !(rule.tenantId === tenantId && rule.productId === productId && rule.variantId === variantId)
  );
  db.pricingRules.push(
    {
      id: 'checkout-special', tenantId, productId, variantId, kind: 'customer_special', version: 1,
      customerId: 'cust_mm_1', unitPriceMmk: 2700, status: 'approved',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    },
    {
      id: 'checkout-wholesale', tenantId, productId, variantId, kind: 'wholesale', version: 1,
      minQuantity: 6, unitPriceMmk: 2800, status: 'approved',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    },
  );
  await writeDb(db);

  const special = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'c1c5f5f4-891d-48cc-9e15-6a1c03d1a901',
    tenantId, customerId: 'cust_mm_1', customerName: 'Daw Khin Mar Yee',
    paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 6, modifiers: [] }],
  });
  assert.equal(special.status, 201);
  assert.equal(special.body.order.items[0].unitPriceMmk, 2700);
  assert.equal(special.body.order.items[0].appliedPricingRuleId, 'checkout-special');
  assert.equal(special.body.order.items[0].pricingSource, 'customer_special');
});

test('checkout keeps selected customer identity when phone matches another customer', async () => {
  await resetDb();
  const db = await readDb();
  const selected = db.customers.find((customer: any) => customer.id === 'cust_mm_1');
  assert.ok(selected);
  const duplicatePhoneCustomer = {
    id: 'cust_duplicate_phone_pricing_test',
    tenantId,
    name: 'Different Customer With Same Phone',
    phone: selected.phone,
    loyaltyPoints: 0,
    totalSpentMmk: 0,
    visitCount: 0,
    creditBalanceMmk: 0,
    createdAt: '2026-12-15T00:00:00.000Z',
  };
  db.customers.unshift(duplicatePhoneCustomer);
  db.pricingRules.push({
    id: 'selected-customer-special-identity',
    tenantId,
    productId,
    variantId,
    kind: 'customer_special',
    customerId: selected.id,
    version: 1,
    unitPriceMmk: 2700,
    status: 'approved',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  });
  await writeDb(db);

  const result = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'd6000000-0000-4000-8000-000000000001',
    tenantId,
    customerId: selected.id,
    customerName: selected.name,
    customerPhone: selected.phone,
    paymentMethod: 'cash',
    discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [] }],
  });

  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.order.customerId, selected.id);
  assert.equal(result.body.order.items[0].unitPriceMmk, 2700);
  assert.equal(result.body.order.items[0].appliedPricingRuleId, 'selected-customer-special-identity');

  const after = await readDb();
  assert.equal(after.customers.find((customer: any) => customer.id === selected.id).visitCount, selected.visitCount + 1);
  assert.equal(after.customers.find((customer: any) => customer.id === duplicatePhoneCustomer.id).visitCount, 0);
});

test('checkout rejects stale or cross-tenant customer IDs before pricing or stock mutation', async () => {
  await resetDb();
  const db = await readDb();
  db.customers.push({
    id: 'cust_foreign_pricing_test',
    tenantId: 'ten_shwe_bistro',
    name: 'Foreign Tenant Customer',
    phone: '09999999999',
    loyaltyPoints: 0,
    totalSpentMmk: 0,
    visitCount: 0,
    creditBalanceMmk: 0,
    createdAt: '2026-12-15T00:00:00.000Z',
  });
  await writeDb(db);

  for (const [label, customerId] of [
    ['cross-tenant', 'cust_foreign_pricing_test'],
    ['stale', 'cust_missing_pricing_test'],
  ] as const) {
    const before = await readDb();
    const orderCount = before.orders.length;
    const stockBefore = before.products.find((item: any) => item.id === productId).variants
      .find((item: any) => item.id === variantId).inventoryQty;

    const result = await api('/api/orders', makerToken, 'POST', {
      checkoutRequestId: label === 'cross-tenant'
        ? 'd5000000-0000-4000-8000-000000000001'
        : 'd5000000-0000-4000-8000-000000000002',
      tenantId,
      customerId,
      customerName: 'Customer Selector Validation',
      paymentMethod: 'cash',
      discountMmk: 0,
      items: [{ productId, variantId, quantity: 1, modifiers: [] }],
    });

    assert.equal(result.status, 400, JSON.stringify(result.body));
    assert.match(result.body.error, /Selected customer is no longer available in this store/);
    const after = await readDb();
    assert.equal(after.orders.length, orderCount);
    const stockAfter = after.products.find((item: any) => item.id === productId).variants
      .find((item: any) => item.id === variantId).inventoryQty;
    assert.equal(stockAfter, stockBefore);
  }
});

test('checkout applies the highest eligible wholesale tier for a walk-in customer', async () => {
  const db = await readDb();
  db.pricingRules = db.pricingRules.filter((rule: any) =>
    !(rule.tenantId === tenantId && rule.productId === productId && rule.variantId === variantId)
  );
  db.pricingRules.push(
    {
      id: 'checkout-wholesale-6', tenantId, productId, variantId, kind: 'wholesale', version: 1,
      minQuantity: 6, unitPriceMmk: 3000, status: 'approved',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    },
    {
      id: 'checkout-wholesale-12', tenantId, productId, variantId, kind: 'wholesale', version: 1,
      minQuantity: 12, unitPriceMmk: 2800, status: 'approved',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    },
  );
  await writeDb(db);

  const result = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'b7a0e7a1-3ec1-42f2-a10b-5a8c25b5a901',
    tenantId, customerName: 'Walk-in Customer', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 12, modifiers: [] }],
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.order.items[0].unitPriceMmk, 2800);
  assert.equal(result.body.order.items[0].appliedPricingRuleId, 'checkout-wholesale-12');
  assert.equal(result.body.order.items[0].pricingSource, 'wholesale');
});

test('checkout ignores pricing rules belonging to another tenant', async () => {
  await resetDb();
  const db = await readDb();
  const variant = db.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId);
  const retailPrice = variant.priceMmk;
  db.pricingRules.push({
    id: 'foreign-tenant-checkout-promo',
    tenantId: 'ten_shwe_bistro',
    productId,
    variantId,
    kind: 'promotion',
    version: 1,
    unitPriceMmk: 1,
    status: 'approved',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  });
  await writeDb(db);

  const result = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'f4000000-0000-4000-8000-000000000001',
    tenantId,
    customerName: 'Cross Tenant Pricing Guard',
    paymentMethod: 'cash',
    discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [] }],
  });

  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.order.items[0].unitPriceMmk, retailPrice);
  assert.equal(result.body.order.items[0].pricingSource, 'retail');
  assert.equal(result.body.order.items[0].appliedPricingRuleId, undefined);
});

test('checkout rejects a price below the approved minimum selling price without creating an order', async () => {
  const db = await readDb();
  db.pricingRules = db.pricingRules.filter((rule: any) =>
    !(rule.tenantId === tenantId && rule.productId === productId && rule.variantId === variantId)
  );
  db.pricingRules.push(
    {
      id: 'checkout-low-promo', tenantId, productId, variantId, kind: 'promotion', version: 1,
      unitPriceMmk: 2500, status: 'approved',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    },
    {
      id: 'checkout-minimum', tenantId, productId, variantId, kind: 'minimum', version: 1,
      minimumSellingPriceMmk: 2600, status: 'approved',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    },
  );
  await writeDb(db);
  const before = await readDb();
  const orderCount = before.orders.length;
  const stock = before.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;

  const result = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'fd8cfe5a-5ac1-4f76-85a0-0c6a0db4a901',
    tenantId, customerName: 'Walk-in Customer', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [] }],
  });
  assert.equal(result.status, 400);
  assert.match(result.body.error, /below the minimum selling price/);
  const after = await readDb();
  assert.equal(after.orders.length, orderCount);
  assert.equal(after.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty, stock);
});


test('checkout enforces the minimum price floor after order-level discounts', async () => {
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  product.modifiers = [{
    id: 'mod_test',
    name: 'Test',
    required: false,
    options: [{ id: 'negative_adjustment', label: 'Negative adjustment', extraMmk: -301 }],
  }];
  db.pricingRules = db.pricingRules.filter((rule: any) =>
    !(rule.tenantId === tenantId && rule.productId === productId && rule.variantId === variantId)
  );
  db.pricingRules.push(
    {
      id: 'checkout-discount-promo', tenantId, productId, variantId, kind: 'promotion', version: 1,
      unitPriceMmk: 2900, status: 'approved',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    },
    {
      id: 'checkout-discount-minimum', tenantId, productId, variantId, kind: 'minimum', version: 1,
      minimumSellingPriceMmk: 2600, status: 'approved',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    },
  );
  await writeDb(db);
  const before = await readDb();
  const orderCount = before.orders.length;
  const stock = before.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;

  const rejected = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'a0a9e7c2-3b4d-4e2b-9c1f-000000000001',
    tenantId, customerName: 'Walk-in Customer', paymentMethod: 'cash', discountMmk: 301,
    items: [{ productId, variantId, quantity: 1, modifiers: [] }],
  });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /combined minimum selling price floors/);
  const afterRejected = await readDb();
  assert.equal(afterRejected.orders.length, orderCount);
  assert.equal(afterRejected.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty, stock);

  const negativeModifier = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'a0a9e7c2-3b4d-4e2b-9c1f-000000000003',
    tenantId, customerName: 'Walk-in Customer', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [{ groupName: 'Test', optionLabel: 'Negative adjustment', extraMmk: -301 }] }],
  });
  assert.equal(negativeModifier.status, 400);
  assert.match(negativeModifier.body.error, /including modifiers.*minimum selling price/);
  const afterNegativeModifier = await readDb();
  assert.equal(afterNegativeModifier.orders.length, orderCount);
  assert.equal(afterNegativeModifier.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty, stock);

  const accepted = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'a0a9e7c2-3b4d-4e2b-9c1f-000000000002',
    tenantId, customerName: 'Walk-in Customer', paymentMethod: 'cash', discountMmk: 300,
    items: [{ productId, variantId, quantity: 1, modifiers: [] }],
  });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.order.subtotalMmk, 2900);
  assert.equal(accepted.body.order.discountMmk, 300);
  assert.equal(accepted.body.order.totalMmk, 2730); // 2,600 MMK net + 5% tenant tax
});


test('checkout rejects fractional or non-positive quantities before applying wholesale tiers or stock changes', async () => {
  await resetDb();
  const before = await readDb();
  const stockBefore = before.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const ordersBefore = before.orders.length;

  for (const [index, quantity] of [1.5, 0, -2] .entries()) {
    const result = await api('/api/orders', makerToken, 'POST', {
      checkoutRequestId: `d0000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      tenantId, customerName: 'Quantity Guard Test', paymentMethod: 'cash', discountMmk: 0,
      items: [{ productId, variantId, quantity, modifiers: [] }],
    });
    assert.equal(result.status, 400);
    assert.match(result.body.error, /positive whole number/);
  }

  const after = await readDb();
  assert.equal(after.orders.length, ordersBefore);
  assert.equal(after.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty, stockBefore);
});

test('checkout validates modifier selections and prices against the product configuration', async () => {
  await resetDb();
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  product.modifiers = [
    { id: 'mod_size', name: 'Serving', required: true, options: [
      { id: 'serving_regular', label: 'Regular', extraMmk: 0 },
    ] },
    { id: 'mod_addon', name: 'Add-ons', required: false, options: [
      { id: 'addon_oat', label: 'Oat Milk', extraMmk: 1500 },
    ] },
  ];
  await writeDb(db);
  const stockBefore = product.variants.find((item: any) => item.id === variantId).inventoryQty;
  const ordersBefore = db.orders.length;

  const forgedPrice = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'e3000000-0000-4000-8000-000000000001',
    tenantId, customerName: 'Forged Modifier Price', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [
      { groupName: 'Serving', optionLabel: 'Regular', extraMmk: 0 },
      { groupName: 'Add-ons', optionLabel: 'Oat Milk', extraMmk: 1 },
    ] }],
  });
  assert.equal(forgedPrice.status, 400);
  assert.match(forgedPrice.body.error, /modifier selections are invalid|prices have changed/i);

  const unknownOption = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'e3000000-0000-4000-8000-000000000002',
    tenantId, customerName: 'Unknown Modifier Option', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [
      { groupName: 'Serving', optionLabel: 'Regular', extraMmk: 0 },
      { groupName: 'Add-ons', optionLabel: 'Free Premium', extraMmk: 0 },
    ] }],
  });
  assert.equal(unknownOption.status, 400);

  const missingRequired = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'e3000000-0000-4000-8000-000000000003',
    tenantId, customerName: 'Missing Required Modifier', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [
      { groupName: 'Add-ons', optionLabel: 'Oat Milk', extraMmk: 1500 },
    ] }],
  });
  assert.equal(missingRequired.status, 400);
  assert.match(missingRequired.body.error, /required modifier group/i);

  const valid = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'e3000000-0000-4000-8000-000000000004',
    tenantId, customerName: 'Valid Modifier Price', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [
      { groupName: 'Serving', optionLabel: 'Regular', extraMmk: 0 },
      { groupName: 'Add-ons', optionLabel: 'Oat Milk', extraMmk: 1500 },
    ] }],
  });
  assert.equal(valid.status, 201, JSON.stringify(valid.body));
  assert.equal(valid.body.order.items[0].unitPriceMmk, 4700);

  const after = await readDb();
  assert.equal(after.orders.length, ordersBefore + 1);
  assert.equal(after.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty, stockBefore - 1);
});

test('checkout rejects invalid discount and modifier amounts without changing stock or orders', async () => {
  await resetDb();
  const before = await readDb();
  const stockBefore = before.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty;
  const ordersBefore = before.orders.length;

  const badDiscount = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'd1000000-0000-4000-8000-000000000001',
    tenantId, customerName: 'Pricing Input Guard', paymentMethod: 'cash', discountMmk: null,
    items: [{ productId, variantId, quantity: 1, modifiers: [] }],
  });
  assert.equal(badDiscount.status, 400);
  assert.match(badDiscount.body.error, /discount must be a finite non-negative amount/);

  const badModifier = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'd1000000-0000-4000-8000-000000000002',
    tenantId, customerName: 'Pricing Input Guard', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [{ groupName: 'Test', optionLabel: 'Invalid', extraMmk: null }] }],
  });
  assert.equal(badModifier.status, 400);
  assert.match(badModifier.body.error, /Modifier price adjustments must be finite/);

  const nullModifier = await api('/api/orders', makerToken, 'POST', {
    checkoutRequestId: 'd1000000-0000-4000-8000-000000000003',
    tenantId, customerName: 'Pricing Input Guard', paymentMethod: 'cash', discountMmk: 0,
    items: [{ productId, variantId, quantity: 1, modifiers: [null] }],
  });
  assert.equal(nullModifier.status, 400);
  assert.match(nullModifier.body.error, /Modifier price adjustments must be finite/);

  const after = await readDb();
  assert.equal(after.orders.length, ordersBefore);
  assert.equal(after.products.find((item: any) => item.id === productId).variants
    .find((item: any) => item.id === variantId).inventoryQty, stockBefore);
});

test('Checker can approve multiple wholesale tiers and customer-specific prices for one variant', async () => {
  const requests = [
    { ruleId: 'runtime-tier-6', kind: 'wholesale', minQuantity: 6, unitPriceMmk: 3000 },
    { ruleId: 'runtime-tier-12', kind: 'wholesale', minQuantity: 12, unitPriceMmk: 2800 },
    { ruleId: 'runtime-special-customer-1', kind: 'customer_special', customerId: 'cust_mm_1', unitPriceMmk: 2750 },
    { ruleId: 'runtime-special-customer-2', kind: 'customer_special', customerId: 'cust_mm_2', unitPriceMmk: 2700 },
  ];

  for (const item of requests) {
    const submitted = await api('/api/inventory-approvals', makerToken, 'POST', {
      action: 'pricing_rule_upsert', tenantId, productId,
      summary: `Pricing selector test: ${item.ruleId}`,
      payload: {
        ...item, version: 1, productId, variantId,
        effectiveFrom: '2026-12-15T00:00:00.000Z',
      },
    });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.request.status, 'pending');
    const approved = await api(
      `/api/inventory-approvals/${submitted.body.request.id}/review`,
      checkerToken, 'POST', { decision: 'approve', note: 'Approve independent pricing selector' },
    );
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.request.status, 'approved');
  }

  const active = (await readDb()).pricingRules.filter((rule: any) =>
    rule.tenantId === tenantId && rule.productId === productId && rule.variantId === variantId &&
    requests.some((item) => item.ruleId === rule.id)
  );
  assert.equal(active.length, 4);
  assert.equal(active.find((rule: any) => rule.id === 'runtime-tier-6').minQuantity, 6);
  assert.equal(active.find((rule: any) => rule.id === 'runtime-tier-12').minQuantity, 12);
  assert.equal(active.find((rule: any) => rule.id === 'runtime-special-customer-1').customerId, 'cust_mm_1');
  assert.equal(active.find((rule: any) => rule.id === 'runtime-special-customer-2').customerId, 'cust_mm_2');
});

test('new rule IDs cannot duplicate an approved customer special or pending wholesale tier selector', async () => {
  const db = await readDb();
  db.pricingRules.push({
    id: 'runtime-existing-special', tenantId, productId, variantId,
    kind: 'customer_special', customerId: 'cust_mm_1', version: 1,
    unitPriceMmk: 2600, status: 'approved',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
  });
  await writeDb(db);

  const duplicateSpecial = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'pricing_rule_upsert', tenantId, productId,
    summary: 'Duplicate customer special',
    payload: {
      ruleId: 'runtime-duplicate-special-id', version: 1, kind: 'customer_special',
      productId, variantId, customerId: 'cust_mm_1', unitPriceMmk: 2500,
      effectiveFrom: '2026-12-15T00:00:00.000Z',
    },
  });
  assert.equal(duplicateSpecial.status, 409);
  assert.match(duplicateSpecial.body.error, /customer-special rule already exists or is pending/);

  const firstTier = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'pricing_rule_upsert', tenantId, productId,
    summary: 'First wholesale tier request',
    payload: {
      ruleId: 'runtime-pending-tier', version: 1, kind: 'wholesale',
      productId, variantId, minQuantity: 77, unitPriceMmk: 2400,
      effectiveFrom: '2026-12-15T00:00:00.000Z',
    },
  });
  assert.equal(firstTier.status, 201);

  const duplicateTier = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'pricing_rule_upsert', tenantId, productId,
    summary: 'Duplicate wholesale tier request',
    payload: {
      ruleId: 'runtime-duplicate-tier-id', version: 1, kind: 'wholesale',
      productId, variantId, minQuantity: 77, unitPriceMmk: 2300,
      effectiveFrom: '2026-12-15T00:00:00.000Z',
    },
  });
  assert.equal(duplicateTier.status, 409);
  assert.match(duplicateTier.body.error, /wholesale tier already exists or is pending/);
});


test('bulk retail price request remains pending until Checker approves the whole batch', async () => {
  await resetDb();
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  const variant = product.variants.find((item: any) => item.id === variantId);
  const oldPrice = variant.priceMmk;
  const nextPrice = oldPrice + 125.25;
  const submitted = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'bulk_price_update', tenantId,
    summary: 'Bulk retail price update test',
    payload: {
      tenantId, scope: 'all', formula: 'fixed', amount: nextPrice, minimumMarginPct: 0,
      items: [{
        productId, variantId, expectedPriceMmk: oldPrice,
        expectedCostMmk: variant.costMmk, priceMmk: nextPrice,
      }],
    },
  });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
  assert.equal((await readDb()).products.find((item: any) => item.id === productId).variants.find((item: any) => item.id === variantId).priceMmk, oldPrice);

  const approved = await api(
    `/api/inventory-approvals/${submitted.body.request.id}/review`,
    checkerToken, 'POST', { decision: 'approve', note: 'Approve bulk price batch' },
  );
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.request.status, 'approved');
  const after = await readDb();
  assert.equal(after.products.find((item: any) => item.id === productId).variants.find((item: any) => item.id === variantId).priceMmk, nextPrice);
});

test('bulk retail price request rejects a positive amount that rounds to zero MMK', async () => {
  await resetDb();
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  const variant = product.variants.find((item: any) => item.id === variantId);
  if (variant.costMmk !== 0) {
    variant.costMmk = 0;
    await writeDb(db);
  }
  const response = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'bulk_price_update', tenantId,
    payload: {
      minimumMarginPct: 0,
      items: [{
        productId, variantId, expectedPriceMmk: variant.priceMmk,
        expectedCostMmk: 0, priceMmk: 0.001,
      }],
    },
  });
  assert.equal(response.status, 400);
  assert.match(response.body.error, /greater than zero after MMK rounding/);
});

test('bulk retail price request rejects malformed item records', async () => {
  await resetDb();
  const malformed = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'bulk_price_update', tenantId,
    payload: { minimumMarginPct: 0, items: [null] },
  });
  assert.equal(malformed.status, 400);
  assert.match(malformed.body.error, /must be an object/);
});


test('bulk retail price enforces true gross margin rather than markup on cost', async () => {
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  const variant = product.variants.find((item: any) => item.id === variantId);
  const cost = variant.costMmk;
  const grossMarginPct = 20;
  const requiredPrice = Math.round((cost / (1 - grossMarginPct / 100)) * 100 + Number.EPSILON) / 100;
  const belowFloor = Math.max(0.01, requiredPrice - 0.01);

  const rejected = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'bulk_price_update', tenantId, summary: 'Gross margin below-floor test',
    payload: {
      tenantId, minimumMarginPct: grossMarginPct,
      items: [{ productId, variantId, expectedPriceMmk: variant.priceMmk,
        expectedCostMmk: cost, priceMmk: belowFloor }],
    },
  });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /minimum margin/i);

  const submitted = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'bulk_price_update', tenantId, summary: 'Gross margin exact-floor test',
    payload: {
      tenantId, minimumMarginPct: grossMarginPct,
      items: [{ productId, variantId, expectedPriceMmk: variant.priceMmk,
        expectedCostMmk: cost, priceMmk: requiredPrice }],
    },
  });
  assert.equal(submitted.status, 201);
  const approved = await api(
    `/api/inventory-approvals/${submitted.body.request.id}/review`,
    checkerToken, 'POST', { decision: 'approve', note: 'Approve true 20% gross margin floor' },
  );
  assert.equal(approved.status, 200);
  const updated = (await readDb()).products.find((item: any) => item.id === productId)
    .variants.find((item: any) => item.id === variantId);
  assert.equal(updated.priceMmk, requiredPrice);
});

test('bulk retail price request rejects below-cost prices and stale snapshots', async () => {
  await resetDb();
  const db = await readDb();
  const product = db.products.find((item: any) => item.id === productId);
  const variant = product.variants.find((item: any) => item.id === variantId);
  const belowCost = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'bulk_price_update', tenantId,
    payload: {
      tenantId, minimumMarginPct: 0,
      items: [{
        productId, variantId, expectedPriceMmk: variant.priceMmk,
        expectedCostMmk: variant.costMmk, priceMmk: Math.max(0, variant.costMmk - 1),
      }],
    },
  });
  assert.equal(belowCost.status, 400);

  const submitted = await api('/api/inventory-approvals', makerToken, 'POST', {
    action: 'bulk_price_update', tenantId,
    payload: {
      tenantId, minimumMarginPct: 0,
      items: [{
        productId, variantId, expectedPriceMmk: variant.priceMmk,
        expectedCostMmk: variant.costMmk, priceMmk: variant.priceMmk + 500,
      }],
    },
  });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
  const changed = await readDb();
  const changedVariant = changed.products.find((item: any) => item.id === productId).variants.find((item: any) => item.id === variantId);
  changedVariant.priceMmk += 25;
  await writeDb(changed);

  const approval = await api(
    `/api/inventory-approvals/${submitted.body.request.id}/review`,
    checkerToken, 'POST', { decision: 'approve' },
  );
  assert.equal(approval.status, 409);
  assert.match(approval.body.error, /changed after the bulk request was submitted/);
  const unchanged = await readDb();
  assert.equal(unchanged.products.find((item: any) => item.id === productId).variants.find((item: any) => item.id === variantId).priceMmk, changedVariant.priceMmk);
});
