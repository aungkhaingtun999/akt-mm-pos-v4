import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const sessionSecret = 'checkout-stock-aggregate-test-secret-2026-12-17';
process.env.SESSION_SECRET = sessionSecret;
const tenantId = 'ten_mingalar_mart';
const productId = 'prod_ret_1';
const variantId = 'var_ret_1a';
const makerId = 'stf_mm_mgr';
let dataDir = '';
let port = 0;
let server: ChildProcess | undefined;
let makerToken = '';
let createInitialDatabase: (() => any) | undefined;

async function unusedPort(): Promise<number> {
  const listener = net.createServer();
  await new Promise<void>((resolve, reject) => listener.listen(0, '127.0.0.1', resolve).once('error', reject));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate isolated test port.');
  const selected = address.port;
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return selected;
}

const dbPath = () => path.join(dataDir, 'kala-pos-db.json');
const readDb = async () => JSON.parse(await readFile(dbPath(), 'utf8'));
const writeDb = async (db: any) => writeFile(dbPath(), JSON.stringify(db, null, 2), 'utf8');

async function waitForServer(child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Isolated test server exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/auth/status`);
      if (response.ok) return;
    } catch { /* wait for startup */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Isolated test server did not become ready.');
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'akt-mm-checkout-stock-aggregate-'));
  port = await unusedPort();

  const [{ createInitialDatabase: createDb }, { signSessionToken }] = await Promise.all([
    import('../server/seed.ts'),
    import('../server/auth.ts'),
  ]);
  createInitialDatabase = createDb;
  const db = createDb();
  const maker = db.staff.find((member: any) => member.id === makerId);
  const product = db.products.find((item: any) => item.id === productId && item.tenantId === tenantId);
  const variant = product?.variants.find((item: any) => item.id === variantId);
  assert.ok(maker && product && variant, 'synthetic seed must contain the checkout fixture');
  variant.inventoryQty = 5;
  await writeDb(db);

  makerToken = signSessionToken({
    id: maker.id, role: maker.role, tenantId, name: maker.name, email: maker.email,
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

test('characterization: duplicate cart lines can sell more than aggregate available stock', async () => {
  assert.ok(createInitialDatabase);
  const before = await readDb();
  const beforeProduct = before.products.find((item: any) => item.id === productId);
  const beforeVariant = beforeProduct.variants.find((item: any) => item.id === variantId);
  assert.equal(beforeVariant.inventoryQty, 5);

  const response = await fetch(`http://127.0.0.1:${port}/api/orders`, {
    method: 'POST',
    headers: { authorization: `Bearer ${makerToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      checkoutRequestId: 'a7000000-0000-4000-8000-000000000001',
      tenantId,
      customerName: 'Synthetic Aggregate Stock Reproduction',
      paymentMethod: 'cash',
      discountMmk: 0,
      items: [
        { productId, variantId, quantity: 4, modifiers: [] },
        { productId, variantId, quantity: 4, modifiers: [] },
      ],
    }),
  });
  const result = await response.json() as any;

  // This test intentionally characterizes the currently observed defect.
  // After the production fix, replace these assertions with the safe contract:
  // HTTP 400, unchanged stock=5, no order, and no sale ledger entries.
  assert.equal(response.status, 201, JSON.stringify(result));
  assert.equal(result.order.items.reduce((sum: number, item: any) => sum + item.quantity, 0), 8);

  const after = await readDb();
  const afterVariant = after.products.find((item: any) => item.id === productId)
    .variants.find((item: any) => item.id === variantId);
  assert.equal(afterVariant.inventoryQty, 0);
  const saleEntries = after.itemLedger.filter((entry: any) =>
    entry.referenceId === result.order.displayId && entry.type === 'sale'
  );
  assert.equal(saleEntries.reduce((sum: number, entry: any) => sum + Math.abs(entry.qtyDelta), 0), 8);
});
