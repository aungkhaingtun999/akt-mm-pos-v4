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
let serverOutput = '';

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
const writeDb = async (db: unknown) => writeFile(dbPath(), JSON.stringify(db, null, 2), 'utf8');

async function waitForServer(child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated test server exited with code ${child.exitCode}. Output: ${serverOutput}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/auth/status`);
      if (response.ok) return;
    } catch { /* wait for startup */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Isolated test server did not become ready. Output: ${serverOutput}`);
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'akt-mm-checkout-stock-aggregate-'));
  port = await unusedPort();

  const [{ createInitialDatabase }, { signSessionToken }] = await Promise.all([
    import('../server/seed.ts'),
    import('../server/auth.ts'),
  ]);
  const db = createInitialDatabase();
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
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout?.on('data', (chunk: Buffer) => { serverOutput = (serverOutput + chunk.toString()).slice(-8000); });
  server.stderr?.on('data', (chunk: Buffer) => { serverOutput = (serverOutput + chunk.toString()).slice(-8000); });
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

test('checkout rejects duplicate cart lines whose aggregate quantity exceeds available stock without changing data', async () => {
  const before = await readDb();
  const beforeVariant = before.products.find((item: any) => item.id === productId)
    .variants.find((item: any) => item.id === variantId);
  assert.equal(beforeVariant.inventoryQty, 5);

  const response = await fetch(`http://127.0.0.1:${port}/api/orders`, {
    method: 'POST',
    headers: { authorization: `Bearer ${makerToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      checkoutRequestId: 'a7000000-0000-4000-8000-000000000001',
      tenantId,
      customerName: 'Synthetic Aggregate Stock Regression',
      paymentMethod: 'cash',
      discountMmk: 0,
      items: [
        { productId, variantId, quantity: 4, modifiers: [] },
        { productId, variantId, quantity: 4, modifiers: [] },
      ],
    }),
  });
  const result = await response.json() as any;

  assert.equal(response.status, 400, JSON.stringify(result));
  assert.match(String(result.error || ''), /aggregate stock/i);

  const after = await readDb();
  assert.deepEqual(after, before, 'rejected checkout must not mutate orders, stock, ledgers, shifts, customers, or any other persisted data');
});
