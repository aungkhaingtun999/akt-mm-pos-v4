import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import test from 'node:test';

test('branch inventory balances survive legacy database hydration and a branch API save', async () => {
  const originalEnv = {
    testMode: process.env.AKT_MM_POS_TEST_MODE,
    dataDir: process.env.AKT_MM_POS_DATA_DIR,
    port: process.env.AKT_MM_POS_PORT,
    sessionSecret: process.env.SESSION_SECRET,
    nodeEnv: process.env.NODE_ENV,
  };
  const dataDir = await mkdtemp(path.join(tmpdir(), 'akt-mm-branch-inventory-'));
  const portProbe = createNetServer();
  portProbe.listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const probeAddress = portProbe.address();
  assert.ok(probeAddress && typeof probeAddress !== 'string');
  const testPort = probeAddress.port;
  await new Promise<void>((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));
  let server: Awaited<ReturnType<typeof import('../server.ts').startServer>> | undefined;

  try {
    process.env.AKT_MM_POS_TEST_MODE = '1';
    process.env.AKT_MM_POS_DATA_DIR = dataDir;
    process.env.AKT_MM_POS_PORT = String(testPort);
    process.env.SESSION_SECRET = 'isolated-branch-inventory-runtime-test-secret';
    process.env.NODE_ENV = 'production';

    const { createInitialDatabase } = await import('../server/seed.ts');
    const { signSessionToken } = await import('../server/auth.ts');
    const initial = createInitialDatabase();
    const tenant = initial.tenants.find((row) => row.id === 'ten_mingalar_mart');
    const owner = initial.staff.find((row) => row.id === 'stf_mm_owner');
    const product = initial.products.find((row) => row.tenantId === tenant?.id);
    const variant = product?.variants[0];
    assert.ok(tenant && owner && product && variant, 'seed tenant, owner, product, and variant must exist');

    const seededBalance = {
      id: 'branch_stock:seed:main:product:variant',
      tenantId: tenant.id,
      locationId: tenant.stockLocationId,
      productId: product.id,
      variantId: variant.id,
      quantity: 17,
      updatedAt: '2026-12-15T10:00:00.000Z',
    };
    initial.branchInventory = [seededBalance];
    await writeFile(path.join(dataDir, 'kala-pos-db.json'), JSON.stringify(initial, null, 2), 'utf8');

    const { startServer } = await import('../server.ts');
    server = await startServer();
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string', 'test server must bind to a TCP port');
    const token = signSessionToken({
      id: owner.id, role: owner.role, tenantId: owner.tenantId, name: owner.name, email: owner.email,
    });
    const response = await fetch(`http://127.0.0.1:${address.port}/api/tenants/${tenant.id}/locations`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as { locations?: Array<{ id: string; code: string }> };
    assert.ok(payload.locations?.some((location) => location.id === tenant.stockLocationId && location.code === 'MAIN'));

    const persisted = JSON.parse(await readFile(path.join(dataDir, 'kala-pos-db.json'), 'utf8')) as {
      branchInventory?: Array<typeof seededBalance>;
      products: Array<{ id: string; variants: Array<{ id: string; inventoryQty: number }> }>;
    };
    assert.deepEqual(persisted.branchInventory, [seededBalance], 'branch inventory must survive ensureDb hydration and saveDb');
    assert.equal(
      persisted.products.find((row) => row.id === product.id)?.variants.find((row) => row.id === variant.id)?.inventoryQty,
      variant.inventoryQty,
      'legacy product stock must remain unchanged',
    );
  } finally {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    }
    await rm(dataDir, { recursive: true, force: true });
    if (originalEnv.testMode === undefined) delete process.env.AKT_MM_POS_TEST_MODE; else process.env.AKT_MM_POS_TEST_MODE = originalEnv.testMode;
    if (originalEnv.dataDir === undefined) delete process.env.AKT_MM_POS_DATA_DIR; else process.env.AKT_MM_POS_DATA_DIR = originalEnv.dataDir;
    if (originalEnv.port === undefined) delete process.env.AKT_MM_POS_PORT; else process.env.AKT_MM_POS_PORT = originalEnv.port;
    if (originalEnv.sessionSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = originalEnv.sessionSecret;
    if (originalEnv.nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalEnv.nodeEnv;
  }
});
