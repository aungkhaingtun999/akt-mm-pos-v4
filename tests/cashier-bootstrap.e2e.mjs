import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { hashPassword } from '../server/auth.ts';
import { createInitialDatabase } from '../server/seed.ts';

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

  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  page.setDefaultNavigationTimeout(15000);
  const pageErrors = [];
  page.on('console', (message) => { if (message.type() === 'error') pageErrors.push(message.text()); });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(baseUrl, { waitUntil: 'commit', timeout: 15000 });
  await page.locator('input[type="email"]').waitFor({ timeout: 15000 });
  console.log('E2E: staff login screen loaded');
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  const bootstrapPromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET'
  );
  await page.getByRole('button', { name: 'Continue' }).click();
  console.log('E2E: staff login submitted; waiting for authenticated bootstrap');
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

  console.log('E2E: server bootstrap data scope verified');

  // Complete a fresh cashier sale through the authenticated browser session.
  const saleProduct = bootstrap.products.find((product) =>
    product.tenantId === tenantId &&
    product.variants.some((variant) => variant.inventoryQty > 0 && variant.priceMmk > 0)
  );
  assert.ok(saleProduct, 'Expected an in-stock product for the isolated cashier sale.');
  const saleVariant = saleProduct.variants.find((variant) => variant.inventoryQty > 0 && variant.priceMmk > 0);
  const authorization = bootstrapResponse.request().headers()['authorization'];
  assert.match(authorization || '', /^Bearer\s+\S+$/, 'Authenticated bootstrap request must carry a bearer token.');
  const saleResponse = await page.evaluate(async ({ tenantId, productId, variantId, authorization }) => {
    const response = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authorization },
      body: JSON.stringify({
        checkoutRequestId: crypto.randomUUID(),
        tenantId,
        customerName: 'Cashier E2E Walk-in',
        paymentMethod: 'cash',
        discountMmk: 0,
        items: [{ productId, variantId, quantity: 1, modifiers: [] }],
      }),
    });
    return { status: response.status, body: await response.json() };
  }, { tenantId, productId: saleProduct.id, variantId: saleVariant.id, authorization });
  assert.equal(saleResponse.status, 201, `Cashier checkout should create a sale: ${JSON.stringify(saleResponse.body)}`);
  const createdOrder = saleResponse.body.order;
  assert.ok(createdOrder?.id, 'Checkout response must contain the created order.');
  assert.equal(createdOrder.cashierId, cashierId, 'New order cashierId must equal the authenticated staff ID.');
  assert.equal(createdOrder.cashierName, cashier.name, 'New order cashierName must equal the authenticated staff name.');

  const refreshedBootstrap = await page.evaluate(async (authorization) => {
    const response = await fetch('/api/bootstrap', { headers: { Authorization: authorization } });
    if (!response.ok) throw new Error(`Bootstrap refresh failed: ${response.status}`);
    return response.json();
  }, authorization);
  const persistedOrder = refreshedBootstrap.orders.find((order) => order.id === createdOrder.id);
  assert.ok(persistedOrder, 'Newly created sale must be present in the authenticated cashier bootstrap.');
  assert.equal(persistedOrder.cashierId, cashierId, 'Persisted bootstrap order must retain authenticated cashierId.');
  assert.equal(persistedOrder.cashierName, cashier.name, 'Persisted bootstrap order must retain authenticated cashierName.');
  console.log(`E2E: new sale ${createdOrder.displayId} persisted under authenticated cashier ID`);

  // Reload to prove the saved sale returns through a fresh authenticated browser bootstrap.
  await page.reload({ waitUntil: 'commit' });
  await page.locator('input[type="email"]').waitFor({ timeout: 15000 });
  await page.locator('input[type="email"]').fill(email);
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
} catch (error) {
  console.error('CASHIER E2E DIAGNOSTICS:', serverOutput);
  throw error;
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => server.once('exit', resolve)), delay(3000)]);
  await rm(dataDir, { recursive: true, force: true });
}
