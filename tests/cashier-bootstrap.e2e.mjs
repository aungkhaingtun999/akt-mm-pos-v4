import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { hashPassword } from '../server/auth.ts';
import { createInitialDatabase } from '../server/seed.ts';
import { createStaffSignInId } from '../server/staff-signin-id.ts';

const port = 3317;
const baseUrl = `http://127.0.0.1:${port}`;
const password = 'Cashier-E2E-2026!';
const email = 'ayechan@mingalarmart.mm';
const cashierId = 'stf_mm_cashier';
const tenantId = 'ten_mingalar_mart';
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'akt-mm-cashier-e2e-'));
const db = createInitialDatabase();
const template = db.orders.find((order) => order.tenantId === tenantId);
assert.ok(template, 'Expected a seeded tenant order for the isolated E2E fixture.');
const now = new Date().toISOString();
const cashier = db.staff.find((member) => member.id === cashierId);
assert.ok(cashier, 'Expected the seeded cashier account.');
cashier.passwordHash = hashPassword(password);
const cashierSignInId = createStaffSignInId('AYE', 'A', 1);
const manager = db.staff.find((member) => member.id === 'stf_mm_mgr');
const owner = db.staff.find((member) => member.id === 'stf_mm_owner');
assert.ok(manager, 'Expected the seeded manager account.');
assert.ok(owner, 'Expected the seeded Store Owner account.');
const managerSignInId = createStaffSignInId('SUH', 'A', 2);
const ownerSignInId = createStaffSignInId('KYA', 'A', 3);
db.staffSignInIdentities = [
  { signInId: cashierSignInId, tenantId: cashier.tenantId, staffId: cashier.id, status: 'active', formatVersion: 1, assignedAt: '2026-12-21T00:00:00.000Z' },
  { signInId: managerSignInId, tenantId: manager.tenantId, staffId: manager.id, status: 'active', formatVersion: 1, assignedAt: '2026-12-21T00:00:00.000Z' },
  { signInId: ownerSignInId, tenantId: owner.tenantId, staffId: owner.id, status: 'active', formatVersion: 1, assignedAt: '2026-12-21T00:00:00.000Z' },
];
manager.passwordHash = hashPassword(password);
owner.passwordHash = hashPassword(password);
// Keep the first-run Super Admin setup screen out of this staff-login-only test.
db.platformConfig.superAdminPasswordHash = hashPassword('Test-Only-SuperAdmin-2026!');

db.orders = [
  { ...template, id: 'e2e-own-order', displayId: 'E2E-OWN-CASHIER', cashierId, cashierName: cashier.name, createdAt: now },
  { ...template, id: 'e2e-other-order', displayId: 'E2E-OTHER-CASHIER', cashierId: 'stf_mm_other_cashier', cashierName: 'Other Cashier', createdAt: now },
  { ...template, id: 'e2e-legacy-order', displayId: 'E2E-LEGACY-UNASSIGNED', cashierId: undefined, cashierName: 'Legacy Cashier', createdAt: now },
];
db.shifts = [
  { id: 'e2e-own-shift', tenantId, cashierId, cashierName: cashier.name, status: 'closed', openedAt: now, closedAt: now, openingCashMmk: 0, cashSalesMmk: 1000, digitalSalesMmk: 0, expectedCashMmk: 1000, actualCashMmk: 1000, orderCount: 1 },
  { id: 'e2e-other-shift', tenantId, cashierId: 'stf_mm_other_cashier', cashierName: 'Other Cashier', status: 'closed', openedAt: now, closedAt: now, openingCashMmk: 0, cashSalesMmk: 2000, digitalSalesMmk: 0, expectedCashMmk: 2000, actualCashMmk: 2000, orderCount: 1 },
  { id: 'e2e-legacy-shift', tenantId, cashierId: undefined, cashierName: 'Legacy Cashier', status: 'closed', openedAt: now, closedAt: now, openingCashMmk: 0, cashSalesMmk: 3000, digitalSalesMmk: 0, expectedCashMmk: 3000, actualCashMmk: 3000, orderCount: 1 },
];

// Give another existing variant the same SKU before the isolated server loads its
// JSON database. Inventory In must still resolve the selected product/variant IDs.
const intakeFixtureProduct = db.products.find((product) => product.id === 'prod_ret_2' && product.tenantId === tenantId);
assert.ok(intakeFixtureProduct, 'Expected the seeded product used by Inventory In E2E.');
const intakeFixtureVariant = intakeFixtureProduct.variants.find((variant) => variant.id === 'var_ret_2a');
assert.ok(intakeFixtureVariant?.sku, 'Inventory In fixture requires a stable SKU.');
const duplicateSkuFixtureVariant = db.products
  .filter((product) => product.tenantId === tenantId)
  .flatMap((product) => product.variants)
  .find((variant) => variant.id !== intakeFixtureVariant.id);
if (duplicateSkuFixtureVariant) duplicateSkuFixtureVariant.sku = intakeFixtureVariant.sku;

const dbFile = path.join(dataDir, 'kala-pos-db.json');
await writeFile(dbFile, JSON.stringify(db), 'utf8');

const env = {
  ...process.env,
  NODE_ENV: 'development',
  AKT_MM_POS_TEST_MODE: '1',
  AKT_MM_POS_DATA_DIR: dataDir,
  AKT_MM_POS_PORT: String(port),
  AKT_MM_POS_SUPABASE_REQUIRED: '0',
  SUPABASE_URL: '',
  SUPABASE_SECRET_KEY: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  SUPABASE_KEY: '',
  SESSION_SECRET: 'isolated-e2e-session-secret-2026-12-16-do-not-use-in-production',
};
const server = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server.ts'], {
  cwd: process.cwd(),
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOutput = '';
server.stdout.on('data', (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on('data', (chunk) => { serverOutput += chunk.toString(); });

let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Isolated server exited early.\n${serverOutput}`);
    try {
      const response = await fetch(`${baseUrl}/api/auth/status`);
      if (response.ok) { ready = true; break; }
    } catch {}
    await delay(500);
  }
  assert.equal(ready, true, `Isolated server did not become ready.\n${serverOutput}`);

  browser = await chromium.launch({ headless: true, dumpio: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  browser.on('disconnected', () => console.error('E2E: Chromium browser disconnected; capturing browser-process diagnostics.'));
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  page.setDefaultNavigationTimeout(15000);
  const pageErrors = [];
  page.on('console', (message) => { if (message.type() === 'error') pageErrors.push(message.text()); });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(baseUrl, { waitUntil: 'commit', timeout: 15000 });
  await page.locator('input[placeholder*="Sign-In ID"]').waitFor({ timeout: 15000 });
  console.log('E2E: staff login screen loaded');
  await page.locator('input[placeholder*="Sign-In ID"]').fill(cashierSignInId);
  await page.locator('input[type="password"]').fill(password);
  const bootstrapPromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
  );
  await page.getByRole('button', { name: 'Continue' }).click();
  console.log(`E2E: staff Sign-In ID ${cashierSignInId} submitted; waiting for authenticated bootstrap`);
  const bootstrapResponse = await bootstrapPromise;
  assert.equal(bootstrapResponse.status(), 200, 'Cashier bootstrap should succeed.');
  const bootstrap = await bootstrapResponse.json();

  assert.deepEqual(
    bootstrap.orders.map((order) => order.displayId),
    ['E2E-OWN-CASHIER'],
    'Server bootstrap must not send another cashier or legacy order to this cashier.',
  );
  assert.deepEqual(
    bootstrap.shifts.map((shift) => shift.id),
    ['e2e-own-shift'],
    'Server bootstrap must not send another cashier or legacy shift to this cashier.',
  );

  console.log('E2E: Sign-In ID browser authentication and server-side cashier data scope verified');

  // Complete a sale through the actual POS UI (catalog card -> cart -> payment -> checkout).
  const saleProduct = bootstrap.products.find((product) =>
    product.tenantId === tenantId &&
    product.variants[0]?.inventoryQty > 0 &&
    product.variants[0]?.priceMmk > 0
  );
  assert.ok(saleProduct, 'Expected a first-variant in-stock product for the isolated POS UI sale.');
  await page.getByPlaceholder('Search item name or SKU...').fill(saleProduct.title);
  const productCard = page.getByRole('button').filter({ hasText: saleProduct.title }).first();
  await productCard.waitFor({ state: 'visible' });
  await productCard.click();
  await page.getByText(saleProduct.title, { exact: true }).last().waitFor({ state: 'visible' });

  const checkoutResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/orders') && response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Complete Sale', exact: true }).click();
  const checkoutResponse = await checkoutResponsePromise;
  assert.equal(checkoutResponse.status(), 201, 'POS UI checkout should create the sale.');
  const checkoutBody = await checkoutResponse.json();
  const createdOrder = checkoutBody.order;
  assert.ok(createdOrder?.id, 'POS checkout response must contain the created order.');
  assert.equal(createdOrder.cashierId, cashierId, 'New order cashierId must equal the authenticated staff ID.');
  assert.equal(createdOrder.cashierName, cashier.name, 'New order cashierName must equal the authenticated staff name.');
  await page.getByText(`Order ${createdOrder.displayId} completed.`, { exact: true }).waitFor({ state: 'visible' });
  console.log(`E2E: POS UI created sale ${createdOrder.displayId} under authenticated cashier ID`);

  // Reload to prove the saved sale returns through a fresh authenticated browser bootstrap.
  await page.reload({ waitUntil: 'commit' });
  await page.locator('input[placeholder*="Sign-In ID"]').waitFor({ timeout: 15000 });
  // Re-authenticate with the permanent Sign-In ID; email is contact metadata only.
  await page.locator('input[placeholder*="Sign-In ID"]').fill(cashierSignInId);
  await page.locator('input[type="password"]').fill(password);
  const refreshedBrowserBootstrap = page.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
  );
  await page.getByRole('button', { name: 'Continue' }).click();
  const browserBootstrapResponse = await refreshedBrowserBootstrap;
  assert.equal(browserBootstrapResponse.status(), 200);
  const browserBootstrap = await browserBootstrapResponse.json();
  assert.ok(
    browserBootstrap.orders.some((order) => order.id === createdOrder.id && order.cashierId === cashierId),
    'Fresh browser login must receive the newly saved sale for this cashier.',
  );

  await page.getByRole('button', { name: /Reports, Shifts & Expenses/ }).click();
  await page.getByText(/My Sales/).waitFor({ timeout: 10000 });
  await page.getByText(createdOrder.displayId, { exact: true }).waitFor({ timeout: 10000 });
  await page.getByText('E2E-OWN-CASHIER', { exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await page.getByText('E2E-OTHER-CASHIER', { exact: true }).count(), 0);
  assert.equal(await page.getByText('E2E-LEGACY-UNASSIGNED', { exact: true }).count(), 0);
  assert.deepEqual(pageErrors, [], `Browser runtime errors: ${pageErrors.join('; ')}`);

  console.log('CASHIER BROWSER E2E PASS');
  console.log('Verified: authenticated cashier sees own sales only; other-cashier and legacy orders/shifts are excluded server-side.');
  // Release the first browser context before the multi-role approval workflow to
  // keep Chromium resource usage bounded in this single-process E2E run.
  await page.context().close();
  console.log('E2E: closed cashier browser context before approval workflows');

  // Manager and Store Owner must retain tenant-wide visibility in both bootstrap and Reports UI.
  for (const account of [
    { id: manager.id, signInId: managerSignInId, role: 'manager' },
    { id: owner.id, signInId: ownerSignInId, role: 'store_owner' },
  ]) {
    const context = await browser.newContext();
    const rolePage = await context.newPage();
    rolePage.setDefaultTimeout(12000);
    await rolePage.goto(baseUrl, { waitUntil: 'commit' });
    await rolePage.locator('input[placeholder*="Sign-In ID"]').waitFor({ timeout: 15000 });
    await rolePage.locator('input[placeholder*="Sign-In ID"]').fill(account.signInId);
    await rolePage.locator('input[type="password"]').fill(password);
    const roleBootstrapPromise = rolePage.waitForResponse((response) =>
      response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
    );
    await rolePage.getByRole('button', { name: 'Continue' }).click();
    const roleBootstrapResponse = await roleBootstrapPromise;
    assert.equal(roleBootstrapResponse.status(), 200, `${account.role} bootstrap should succeed.`);
    const roleBootstrap = await roleBootstrapResponse.json();
    assert.ok(roleBootstrap.orders.some((order) => order.displayId === 'E2E-OWN-CASHIER'), `${account.role} should receive the first cashier order.`);
    assert.ok(roleBootstrap.orders.some((order) => order.displayId === 'E2E-OTHER-CASHIER'), `${account.role} should receive peer-cashier orders.`);
    assert.ok(roleBootstrap.orders.some((order) => order.displayId === 'E2E-LEGACY-UNASSIGNED'), `${account.role} should receive legacy orders.`);
    assert.deepEqual(
      roleBootstrap.shifts.map((shift) => shift.id).sort(),
      ['e2e-legacy-shift', 'e2e-other-shift', 'e2e-own-shift'],
      `${account.role} should receive all tenant shifts.`,
    );
    await rolePage.getByRole('button', { name: /Reports, Shifts & Expenses/ }).click();
    await rolePage.getByText('E2E-OTHER-CASHIER', { exact: true }).waitFor({ timeout: 10000 });
    await rolePage.getByText('E2E-LEGACY-UNASSIGNED', { exact: true }).waitFor({ timeout: 10000 });
    await context.close();
    console.log(`E2E: ${account.role} tenant-wide orders and shifts verified`);
  }
  console.log('MANAGER AND OWNER BROWSER E2E PASS');
  // End-to-end Inventory In UI -> Maker -> Checker approval with isolated JSON fixture.
  // This specifically verifies two independent lots for the same selected catalog variant.
  const intakeProduct = db.products.find((product) => product.id === 'prod_ret_2' && product.tenantId === tenantId);
  assert.ok(intakeProduct, 'Expected the seeded Mingalar Mart tea product for Inventory In E2E.');
  const intakeVariant = intakeProduct.variants.find((variant) => variant.id === 'var_ret_2a');
  assert.ok(intakeVariant?.sku, 'Inventory In E2E requires a stable SKU identity.');
  const originalIntakeQty = intakeVariant.inventoryQty;
  const originalIntakeBatchCount = db.inventoryBatches.filter((batch) =>
    batch.tenantId === tenantId && batch.productId === intakeProduct.id && batch.variantId === intakeVariant.id
  ).length;
  const intakeSummary = 'Inventory In request (2 existing item(s))';

  const intakeMakerContext = await browser.newContext();
  const intakeMakerPage = await intakeMakerContext.newPage();
  intakeMakerPage.setDefaultTimeout(12000);
  await intakeMakerPage.goto(baseUrl, { waitUntil: 'commit' });
  await intakeMakerPage.locator('input[placeholder*="Sign-In ID"]').waitFor({ timeout: 15000 });
  await intakeMakerPage.locator('input[placeholder*="Sign-In ID"]').fill(managerSignInId);
  await intakeMakerPage.locator('input[type="password"]').fill(password);
  const intakeMakerBootstrap = intakeMakerPage.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
  );
  await intakeMakerPage.getByRole('button', { name: 'Continue' }).click();
  assert.equal((await intakeMakerBootstrap).status(), 200, 'Inventory In Maker bootstrap should succeed.');
  await intakeMakerPage.getByRole('button', { name: 'Catalog & Stock' }).click();
  await intakeMakerPage.getByRole('button', { name: 'Existing Product · New Batch', exact: true }).click();
  const intakeDialog = intakeMakerPage.getByRole('dialog', { name: /Existing Product · New Batch/ });
  await intakeDialog.waitFor({ state: 'visible' });
  await intakeDialog.getByPlaceholder('Search product, variant, SKU or barcode').fill(intakeProduct.title);

  // Add the exact same product/variant twice, even though another catalog
  // variant carries the same SKU. Each row represents a distinct receiving lot.
  await intakeDialog.locator('select').selectOption(`${intakeProduct.id}::${intakeVariant.id}`);
  await intakeDialog.getByRole('button', { name: 'Add', exact: true }).click();
  await intakeDialog.getByLabel('Add quantity').nth(0).fill('10');
  await intakeDialog.getByLabel('Unit cost (MMK)').nth(0).fill('1250');
  await intakeDialog.getByLabel('Supplier (optional)').nth(0).fill('E2E Supplier A');
  await intakeDialog.getByLabel('Batch / Lot No. (optional)').nth(0).fill('E2E-LOT-A');
  await intakeDialog.getByLabel('Expiry date (optional)').nth(0).fill('2027-03-31');

  await intakeDialog.locator('select').selectOption(`${intakeProduct.id}::${intakeVariant.id}`);
  await intakeDialog.getByRole('button', { name: 'Add', exact: true }).click();
  await intakeDialog.getByLabel('Add quantity').nth(1).fill('6');
  await intakeDialog.getByLabel('Unit cost (MMK)').nth(1).fill('1400');
  await intakeDialog.getByLabel('Supplier (optional)').nth(1).fill('E2E Supplier B');
  await intakeDialog.getByLabel('Batch / Lot No. (optional)').nth(1).fill('E2E-LOT-B');
  await intakeDialog.getByLabel('Expiry date (optional)').nth(1).fill('2027-06-30');
  await intakeDialog.getByLabel('Purchase reference / invoice number (optional)').fill('E2E-INV-TWO-LOTS');

  const intakeSubmitPromise = intakeMakerPage.waitForResponse((response) =>
    response.url().endsWith('/api/inventory-approvals') && response.request().method() === 'POST'
  );
  await intakeDialog.getByRole('button', { name: /Submit 2 item\(s\) for approval/ }).click();
  const intakeSubmitResponse = await intakeSubmitPromise;
  assert.equal(intakeSubmitResponse.status(), 201, 'Inventory In Maker request should be accepted.');
  const intakeRequest = (await intakeSubmitResponse.json()).request;
  assert.ok(intakeRequest?.id, 'Inventory In request must have an ID.');
  assert.equal(intakeRequest.status, 'pending', 'Inventory In must remain pending before Checker approval.');
  assert.equal(intakeRequest.makerId, manager.id, 'Inventory In request must record the authenticated Maker.');
  assert.equal(intakeRequest.payload.importMode, 'restock_existing');
  assert.equal(intakeRequest.payload.rows.length, 2, 'The same selected variant must be submitted as two independent lot rows.');
  assert.deepEqual(intakeRequest.payload.rows.map((row) => [
    row.productId, row.variantId, row.inventoryQty, row.costMmk, row.supplier, row.batchNo, row.expiryDate,
  ]), [
    [intakeProduct.id, intakeVariant.id, 10, 1250, 'E2E Supplier A', 'E2E-LOT-A', '2027-03-31'],
    [intakeProduct.id, intakeVariant.id, 6, 1400, 'E2E Supplier B', 'E2E-LOT-B', '2027-06-30'],
  ], 'Each repeated product/variant row must preserve its own quantity, cost, supplier, lot and expiry.');
  const intakePendingDb = JSON.parse(await (await import('node:fs/promises')).readFile(dbFile, 'utf8'));
  const intakePendingProduct = intakePendingDb.products.find((product) => product.id === intakeProduct.id);
  const intakePendingVariant = intakePendingProduct.variants.find((variant) => variant.id === intakeVariant.id);
  assert.equal(intakePendingVariant.inventoryQty, originalIntakeQty,
    'Stock quantity must not change while the two-lot Inventory In request is pending.');
  assert.equal(intakePendingDb.inventoryBatches.filter((batch) =>
    batch.tenantId === tenantId && batch.productId === intakeProduct.id && batch.variantId === intakeVariant.id
  ).length, originalIntakeBatchCount,
    'Pending Maker submission must not create inventory batches beyond the pre-existing opening stock layer.');
  console.log('E2E: Inventory In UI submitted two lots for one existing variant; stock and batches unchanged before Checker approval.');
  // Maker work is complete and the isolated DB assertions are done. Close its
  // context before opening the Checker session to avoid retaining two app UIs.
  await intakeMakerContext.close();
  console.log('E2E: closed Maker browser context before Checker login');

  let intakeCheckerContext = await browser.newContext();
  let intakeCheckerPage = await intakeCheckerContext.newPage();
  intakeCheckerContext.on('close', () => console.error('E2E: Inventory In Checker context closed unexpectedly'));
  intakeCheckerPage.on('close', () => console.error('E2E: Inventory In Checker page closed unexpectedly'));
  console.log('E2E: Inventory In Checker context and page created');
  intakeCheckerPage.on('crash', () => console.error('E2E: Inventory In Checker page crashed'));
  intakeCheckerPage.on('pageerror', (error) => console.error('E2E INVENTORY CHECKER PAGE ERROR:', error.message));
  intakeCheckerPage.on('console', (message) => { if (message.type() === 'error') console.error('E2E INVENTORY CHECKER CONSOLE ERROR:', message.text()); });
  intakeCheckerPage.on('framenavigated', (frame) => { if (frame === intakeCheckerPage.mainFrame()) console.log('E2E: Inventory In Checker main-frame navigation:', frame.url()); });
  intakeCheckerPage.on('request', (request) => { if (request.url().includes(`/api/inventory-approvals/${intakeRequest.id}/review`)) console.log('E2E: Checker approval request started:', request.method(), request.url()); });
  intakeCheckerPage.on('requestfailed', (request) => { if (request.url().includes(`/api/inventory-approvals/${intakeRequest.id}/review`)) console.error('E2E: Checker approval request failed:', request.failure()?.errorText); });
  intakeCheckerPage.on('response', (response) => { if (response.url().includes(`/api/inventory-approvals/${intakeRequest.id}/review`)) console.log('E2E: Checker approval response received:', response.status()); });
  intakeCheckerContext.on('page', (newPage) => console.log('E2E: Checker context opened another page:', newPage.url()));
  server.on('exit', (code, signal) => console.error('E2E: Isolated server process exited:', { code, signal }));
  server.on('error', (error) => console.error('E2E: Isolated server process error:', error.message));
  await intakeCheckerPage.addInitScript(() => {
    window.addEventListener('beforeunload', () => console.error('E2E INVENTORY CHECKER beforeunload fired'));
    window.addEventListener('pagehide', () => console.error('E2E INVENTORY CHECKER pagehide fired'));
  });
  browser.on('disconnected', () => console.error('E2E: Chromium browser disconnected during Inventory In Checker flow'));
  intakeCheckerPage.setDefaultTimeout(12000);
  console.log('E2E: Inventory In Checker navigating to login');
  await intakeCheckerPage.goto(baseUrl, { waitUntil: 'commit' });
  console.log('E2E: Inventory In Checker login document committed');
  await intakeCheckerPage.locator('input[placeholder*="Sign-In ID"]').waitFor({ timeout: 15000 });
  console.log('E2E: Inventory In Checker login form ready');
  await intakeCheckerPage.locator('input[placeholder*="Sign-In ID"]').fill(ownerSignInId);
  await intakeCheckerPage.locator('input[type="password"]').fill(password);
  const intakeCheckerBootstrap = intakeCheckerPage.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
  );
  console.log('E2E: Inventory In Checker submitting login');
  await intakeCheckerPage.getByRole('button', { name: 'Continue' }).click();
  assert.equal((await intakeCheckerBootstrap).status(), 200, 'Inventory In Checker bootstrap should succeed.');
  console.log('E2E: Inventory In Checker bootstrap succeeded');
  await intakeCheckerPage.getByRole('button', { name: 'Admin Control' }).click();
  console.log('E2E: Inventory In Checker opened Admin Control');
  await intakeCheckerPage.getByRole('button', { name: /Approval Queue/ }).click();
  console.log('E2E: Inventory In Checker opened Approval Queue');
  const intakeArticle = intakeCheckerPage.locator('article').filter({ hasText: intakeSummary });
  await intakeArticle.waitFor({ state: 'visible' });
  await intakeArticle.getByText('E2E Supplier A', { exact: true }).waitFor();
  await intakeArticle.getByText('E2E-LOT-A', { exact: true }).waitFor();
  await intakeArticle.getByText('E2E Supplier B', { exact: true }).waitFor();
  await intakeArticle.getByText('E2E-LOT-B', { exact: true }).waitFor();
  await intakeArticle.getByText('2027-03-31', { exact: true }).waitFor();
  await intakeArticle.getByText('2027-06-30', { exact: true }).waitFor();

  console.log('E2E: Inventory In Checker approval rows are visible');
  const approveFirstLot = intakeCheckerPage.waitForResponse((response) =>
    response.url().endsWith(`/api/inventory-approvals/${intakeRequest.id}/review`) &&
    response.request().method() === 'POST'
  );
  console.log('E2E: Clicking first Inventory In Approve row; server exitCode:', server.exitCode, 'page closed:', intakeCheckerPage.isClosed());
  await intakeArticle.getByRole('button', { name: 'Approve row', exact: true }).nth(0).click();
  console.log('E2E: First Inventory In Approve row click resolved; page closed:', intakeCheckerPage.isClosed());
  const firstLotApprovalResponse = await approveFirstLot;
  assert.equal(firstLotApprovalResponse.status(), 200, 'Checker approval of first Inventory In lot should succeed.');
  const firstLotApproval = await firstLotApprovalResponse.json();
  assert.equal(firstLotApproval.request.itemReviews['row:0'].status, 'approved');
  assert.equal(firstLotApproval.request.itemReviews['row:1'], undefined,
    'Approving the first lot must leave the second lot independently pending.');

  // A fresh Checker browser context avoids relying on the first review page after
  // its post-response lifecycle. Re-authenticate and prove row:1 is still pending.
  console.log('E2E: Reopening a clean Checker session for the independently pending second lot.');
  // This close is intentional test isolation, not an application/browser failure.
  intakeCheckerPage.removeAllListeners('close');
  intakeCheckerContext.removeAllListeners('close');
  // A prior Chromium context close stalled in CI after the first Checker approval.
  // Bound cleanup so the independent second-lot verification can continue; the
  // final browser.close() below still owns process-wide cleanup.
  await Promise.race([
    intakeCheckerContext.close().catch(() => undefined),
    delay(2000),
  ]);
  console.log('E2E: previous Checker context close settled or reached the 2s cleanup bound');
  intakeCheckerContext = await browser.newContext();
  intakeCheckerPage = await intakeCheckerContext.newPage();
  intakeCheckerPage.setDefaultTimeout(12000);
  await intakeCheckerPage.goto(baseUrl, { waitUntil: 'commit' });
  await intakeCheckerPage.locator('input[placeholder*="Sign-In ID"]').waitFor({ timeout: 15000 });
  await intakeCheckerPage.locator('input[placeholder*="Sign-In ID"]').fill(ownerSignInId);
  await intakeCheckerPage.locator('input[type="password"]').fill(password);
  const secondCheckerBootstrap = intakeCheckerPage.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
  );
  await intakeCheckerPage.getByRole('button', { name: 'Continue' }).click();
  assert.equal((await secondCheckerBootstrap).status(), 200, 'Second Checker session bootstrap should succeed.');
  await intakeCheckerPage.getByRole('button', { name: 'Admin Control' }).click();
  await intakeCheckerPage.getByRole('button', { name: /Approval Queue/ }).click();
  const secondCheckerArticle = intakeCheckerPage.locator('article').filter({ hasText: intakeSummary });
  await secondCheckerArticle.waitFor({ state: 'visible' });
  await secondCheckerArticle.getByText('E2E-LOT-A', { exact: true }).waitFor();
  await secondCheckerArticle.getByText('E2E-LOT-B', { exact: true }).waitFor();
  await secondCheckerArticle.getByText(/APPROVED/i).waitFor();
  const approveSecondLot = intakeCheckerPage.waitForResponse((response) =>
    response.url().endsWith(`/api/inventory-approvals/${intakeRequest.id}/review`) &&
    response.request().method() === 'POST'
  );
  await secondCheckerArticle.getByRole('button', { name: 'Approve row', exact: true }).click();
  const secondLotApprovalResponse = await approveSecondLot;
  assert.equal(secondLotApprovalResponse.status(), 200, 'Checker approval of second Inventory In lot should succeed.');
  const secondLotApproval = await secondLotApprovalResponse.json();
  assert.equal(secondLotApproval.request.itemReviews['row:0'].status, 'approved');
  assert.equal(secondLotApproval.request.itemReviews['row:1'].status, 'approved');
  assert.equal(secondLotApproval.request.status, 'approved', 'Request should complete after both independent lots are approved.');

  const intakeApprovedDb = JSON.parse(await (await import('node:fs/promises')).readFile(dbFile, 'utf8'));
  const intakeApprovedProduct = intakeApprovedDb.products.find((product) => product.id === intakeProduct.id);
  const intakeApprovedVariant = intakeApprovedProduct.variants.find((variant) => variant.id === intakeVariant.id);
  assert.equal(intakeApprovedVariant.inventoryQty, originalIntakeQty + 16,
    'Both approved Inventory In lots must add their quantities exactly once.');
  const intakeBatches = intakeApprovedDb.inventoryBatches.filter((batch) =>
    batch.tenantId === tenantId && batch.productId === intakeProduct.id &&
    batch.variantId === intakeVariant.id && batch.referenceId === 'E2E-INV-TWO-LOTS'
  );
  assert.equal(intakeBatches.length, 2, 'Checker approval must create two independent FIFO batches.');
  assert.deepEqual(intakeBatches.map((batch) => [
    batch.batchNo, batch.receivedQty, batch.remainingQty, batch.unitCostMmk, batch.supplier, batch.expiryDate,
  ]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [
    ['E2E-LOT-A', 10, 10, 1250, 'E2E Supplier A', '2027-03-31'],
    ['E2E-LOT-B', 6, 6, 1400, 'E2E Supplier B', '2027-06-30'],
  ], 'Approved FIFO batches must retain independent lot metadata.');
  const intakeLedger = intakeApprovedDb.itemLedger.filter((entry) =>
    entry.productId === intakeProduct.id && entry.variantId === intakeVariant.id &&
    entry.type === 'purchase_in' && ['E2E-LOT-A', 'E2E-LOT-B'].includes(entry.batchNo)
  );
  assert.equal(intakeLedger.length, 2, 'Each approved lot must write its own purchase-in ledger entry.');
  assert.deepEqual(intakeLedger.map((entry) => [entry.qtyDelta, entry.supplier, entry.batchNo])
    .sort((a, b) => String(a[2]).localeCompare(String(b[2]))), [
    [10, 'E2E Supplier A', 'E2E-LOT-A'],
    [6, 'E2E Supplier B', 'E2E-LOT-B'],
  ]);
  console.log('INVENTORY IN TWO-LOT MAKER-CHECKER BROWSER E2E PASS');
  console.log('Verified: same-variant repeated UI lot rows, pending stock immutability, independent Checker decisions, FIFO batch records and ledger metadata.');
  await intakeMakerContext.close();
  await intakeCheckerContext.close();

  // End-to-end Maker -> independent Checker flow for bulk retail pricing.
  const pricingProduct = db.products.find((product) =>
    product.tenantId === tenantId && Array.isArray(product.variants) && product.variants.length > 0
  );
  assert.ok(pricingProduct, 'Expected a seeded product for the bulk pricing approval E2E.');
  const pricingVariant = pricingProduct.variants[0];
  const originalRetailPrice = pricingVariant.priceMmk;
  const proposedRetailPrice = Math.max(originalRetailPrice, pricingVariant.costMmk) + 100000;

  const makerContext = await browser.newContext();
  const makerPage = await makerContext.newPage();
  makerPage.setDefaultTimeout(12000);
  await makerPage.goto(baseUrl, { waitUntil: 'commit' });
  await makerPage.locator('input[placeholder*="Sign-In ID"]').waitFor({ timeout: 15000 });
  await makerPage.locator('input[placeholder*="Sign-In ID"]').fill(managerSignInId);
  await makerPage.locator('input[type="password"]').fill(password);
  const makerBootstrapPromise = makerPage.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
  );
  await makerPage.getByRole('button', { name: 'Continue' }).click();
  const makerBootstrapResponse = await makerBootstrapPromise;
  assert.equal(makerBootstrapResponse.status(), 200, 'Maker bootstrap should succeed.');
  await makerPage.getByRole('button', { name: 'Catalog & Stock' }).click();
  await makerPage.getByText('Bulk / Global Retail Pricing', { exact: true }).waitFor();

  await makerPage.getByLabel('Apply to').selectOption('selected');
  const productCheckbox = makerPage.locator('label').filter({ hasText: pricingProduct.title }).locator('input[type="checkbox"]').first();
  await productCheckbox.check();
  await makerPage.getByLabel('Pricing formula').selectOption('fixed');
  await makerPage.getByLabel('New retail price (MMK)').fill(String(proposedRetailPrice));

  const bulkRequestPromise = makerPage.waitForResponse((response) =>
    response.url().endsWith('/api/inventory-approvals') && response.request().method() === 'POST'
  );
  await makerPage.getByRole('button', { name: 'Submit bulk price changes for Checker approval' }).click();
  const bulkRequestResponse = await bulkRequestPromise;
  assert.equal(bulkRequestResponse.status(), 201, 'Maker bulk price request should be accepted.');
  const bulkRequestBody = await bulkRequestResponse.json();
  const bulkRequest = bulkRequestBody.request;
  assert.ok(bulkRequest?.id, 'Bulk pricing request should have an ID.');
  assert.equal(bulkRequest.status, 'pending', 'Bulk pricing request must remain pending before Checker approval.');
  assert.equal(bulkRequest.makerId, manager.id, 'Request must be attributed to the authenticated Maker.');
  const pendingDb = JSON.parse(await (await import('node:fs/promises')).readFile(dbFile, 'utf8'));
  const pendingProduct = pendingDb.products.find((product) => product.id === pricingProduct.id);
  const pendingVariant = pendingProduct.variants.find((variant) => variant.id === pricingVariant.id);
  assert.equal(pendingVariant.priceMmk, originalRetailPrice, 'POS retail price must not change before approval.');
  console.log('E2E: Maker submitted bulk retail price change; original POS price remains active');

  const checkerContext = await browser.newContext();
  const checkerPage = await checkerContext.newPage();
  checkerPage.on('close', () => console.error('E2E: checker page closed during cleanup or test'));
  checkerPage.on('crash', () => console.error('E2E: checker page crashed'));
  checkerPage.on('pageerror', (error) => console.error('E2E CHECKER PAGE ERROR:', error.message));
  checkerPage.on('console', (message) => { if (message.type() === 'error') console.error('E2E CHECKER CONSOLE ERROR:', message.text()); });
  checkerPage.setDefaultTimeout(12000);
  console.log('E2E: Checker page created; navigating to login');
  await checkerPage.goto(baseUrl, { waitUntil: 'commit' });
  await checkerPage.locator('input[placeholder*="Sign-In ID"]').waitFor({ timeout: 15000 });
  await checkerPage.locator('input[placeholder*="Sign-In ID"]').fill(ownerSignInId);
  await checkerPage.locator('input[type="password"]').fill(password);
  const checkerBootstrapPromise = checkerPage.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
  );
  console.log('E2E: Checker login submitted');
  await checkerPage.getByRole('button', { name: 'Continue' }).click();
  const checkerBootstrapResponse = await checkerBootstrapPromise;
  assert.equal(checkerBootstrapResponse.status(), 200, 'Checker bootstrap should succeed.');
  console.log('E2E: Checker bootstrap succeeded');
  await checkerPage.getByRole('button', { name: 'Admin Control' }).click();
  console.log('E2E: Checker opened Admin Control');
  await checkerPage.getByRole('button', { name: /Approval Queue/ }).click();
  console.log('E2E: Checker opened Approval Queue');
  const requestArticle = checkerPage.locator('article').filter({ hasText: bulkRequest.summary });
  await requestArticle.waitFor({ state: 'visible' });
  const approveVariantButton = requestArticle.getByRole('button', { name: 'Approve this variant', exact: true });
  const firstApproveVariantButton = approveVariantButton.first();
  const approveVariantCount = await approveVariantButton.count();
  console.log(`E2E: Matching request visible; approve-variant button count=${approveVariantCount}`);
  assert.ok(approveVariantCount >= 1, 'Expected independently approvable variants in the bulk request.');
  const reviewResponsePromise = checkerPage.waitForResponse((response) =>
    response.url().endsWith(`/api/inventory-approvals/${bulkRequest.id}/review`) &&
    response.request().method() === 'POST'
  );
  const [reviewResponse] = await Promise.all([
    reviewResponsePromise,
    firstApproveVariantButton.click(),
  ]);
  assert.equal(reviewResponse.status(), 200, 'Independent Checker approval should succeed.');
  const reviewBody = await reviewResponse.json();
  const reviewedItemKey = `${pricingProduct.id}:${pricingVariant.id}`;
  assert.equal(reviewBody.request.itemReviews[reviewedItemKey].status, 'approved', 'The selected variant must receive its own approved decision.');
  const remainingItem = bulkRequest.payload.items.find((item) =>
    item.productId !== pricingProduct.id || item.variantId !== pricingVariant.id
  );
  assert.equal(reviewBody.request.status, remainingItem ? 'pending' : 'approved',
    'The parent request stays pending until every variant has a decision.');
  const approvedDb = JSON.parse(await (await import('node:fs/promises')).readFile(dbFile, 'utf8'));
  const approvedProduct = approvedDb.products.find((product) => product.id === pricingProduct.id);
  const approvedVariant = approvedProduct.variants.find((variant) => variant.id === pricingVariant.id);
  assert.equal(approvedVariant.priceMmk, proposedRetailPrice, 'Approved bulk retail price must become active.');
  assert.equal(
    approvedDb.inventoryApprovalRequests.find((request) => request.id === bulkRequest.id).status,
    remainingItem ? 'pending' : 'approved',
  );
  if (remainingItem) {
    const otherProduct = approvedDb.products.find((product) => product.id === remainingItem.productId);
    const otherVariant = otherProduct.variants.find((variant) => variant.id === remainingItem.variantId);
    assert.equal(otherVariant.priceMmk, remainingItem.expectedPriceMmk,
      'An unreviewed variant price must remain unchanged.');

    // Reject the remaining variant independently and prove its POS price is untouched.
    const rejectVariantButton = requestArticle.getByRole('button', { name: 'Reject this variant', exact: true }).first();
    await rejectVariantButton.waitFor({ state: 'visible' });
    const rejectResponsePromise = checkerPage.waitForResponse((response) =>
      response.url().endsWith(`/api/inventory-approvals/${bulkRequest.id}/review`) &&
      response.request().method() === 'POST'
    );
    const [rejectResponse] = await Promise.all([
      rejectResponsePromise,
      rejectVariantButton.click(),
    ]);
    assert.equal(rejectResponse.status(), 200, 'Independent Checker rejection should succeed.');
    const rejectBody = await rejectResponse.json();
    const rejectedItemKey = `${remainingItem.productId}:${remainingItem.variantId}`;
    assert.equal(rejectBody.request.itemReviews[rejectedItemKey].status, 'rejected',
      'The remaining variant must receive its own rejected decision.');
    assert.equal(rejectBody.request.status, 'rejected',
      'The parent request must become rejected after the remaining variant is rejected.');
    const rejectedDb = JSON.parse(await (await import('node:fs/promises')).readFile(dbFile, 'utf8'));
    const rejectedProduct = rejectedDb.products.find((product) => product.id === remainingItem.productId);
    const rejectedVariant = rejectedProduct.variants.find((variant) => variant.id === remainingItem.variantId);
    assert.equal(rejectedVariant.priceMmk, remainingItem.expectedPriceMmk,
      'A rejected variant price must remain unchanged.');
    console.log('E2E: independently rejected variant remains at its original POS price');
  }
  await makerContext.close();
  await checkerContext.close();
  console.log('BULK PRICING MAKER-CHECKER BROWSER E2E PASS');
  console.log('Verified: Maker submission stays pending with unchanged POS price; separate Store Owner Checker approval activates the proposed retail price.');
} catch (error) {
  console.error('CASHIER E2E DIAGNOSTICS:', serverOutput);
  throw error;
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => server.once('exit', resolve)), delay(3000)]);
  await rm(dataDir, { recursive: true, force: true });
}
