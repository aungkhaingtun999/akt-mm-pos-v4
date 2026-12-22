import { OpfsSqliteWorkerClient } from '../src/lib/opfs-sqlite-worker-client.ts';
import { IndexedDbDeviceIdentityStore } from '../src/lib/indexeddb-device-identity-store.ts';
import { createTenantDatabaseIdentity, getOrCreateDeviceId } from '../src/lib/tenant-device-identity.ts';

const output = document.querySelector<HTMLOutputElement>('#result');
if (!output) throw new Error('Test result output is missing.');

const expectedMarkers = [
  'tenant-a-device-a-marker',
  'tenant-a-device-b-marker',
  'tenant-b-device-a-marker',
] as const;

async function run(): Promise<void> {
  if (!globalThis.isSecureContext || !globalThis.crossOriginIsolated || !navigator.storage?.getDirectory) {
    throw new Error('Browser does not provide secure, cross-origin-isolated OPFS.');
  }

  const identityStore = new IndexedDbDeviceIdentityStore();
  const [deviceIdA, deviceIdB] = await Promise.all([
    getOrCreateDeviceId(identityStore, () => '123e4567-e89b-42d3-a456-426614174010'),
    getOrCreateDeviceId(identityStore, () => '123e4567-e89b-42d3-a456-426614174011'),
  ]);
  if (deviceIdA !== deviceIdB) {
    throw new Error('Concurrent first-run callers created different browser device IDs.');
  }
  output!.dataset.deviceId = deviceIdA;

  const identities = await Promise.all([
    createTenantDatabaseIdentity(
      { id: 'browser-test-owner-a', role: 'store_owner', tenantId: 'browser-test-tenant-a' },
      '123e4567-e89b-42d3-a456-426614174000',
    ),
    createTenantDatabaseIdentity(
      { id: 'browser-test-cashier-a', role: 'cashier', tenantId: 'browser-test-tenant-a' },
      '123e4567-e89b-42d3-a456-426614174001',
    ),
    createTenantDatabaseIdentity(
      { id: 'browser-test-owner-b', role: 'store_owner', tenantId: 'browser-test-tenant-b' },
      '123e4567-e89b-42d3-a456-426614174000',
    ),
  ]);

  const clients: OpfsSqliteWorkerClient[] = [];
  let stage = 'opening tenant/device databases';
  try {
    for (const identity of identities) {
      const client = new OpfsSqliteWorkerClient();
      await client.open(identity);
      clients.push(client);
    }

    stage = 'creating tenant/device isolation probe tables';
    for (const client of clients) {
      await client.exec(
        'CREATE TABLE IF NOT EXISTS browser_persistence_probe (probe_key TEXT PRIMARY KEY, probe_value TEXT NOT NULL)',
      );
    }

    stage = 'reading tenant/device isolation markers';
    const rows = await Promise.all(
      clients.map((client) =>
        client.select<{ probe_value: string }>(
          'SELECT probe_value FROM browser_persistence_probe WHERE probe_key = ?',
          ['tenant-device-marker'],
        ),
      ),
    );

    const allEmpty = rows.every((result) => result.length === 0);
    const allMatch = rows.every(
      (result, index) => result.length === 1 && result[0]?.probe_value === expectedMarkers[index],
    );

    if (allEmpty) {
      stage = 'writing isolated tenant/device markers';
      for (let index = 0; index < clients.length; index += 1) {
        await clients[index]!.exec(
          'INSERT INTO browser_persistence_probe (probe_key, probe_value) VALUES (?, ?)',
          ['tenant-device-marker', expectedMarkers[index]!],
        );
      }
      output!.dataset.status = 'written';
      output!.textContent = 'written';
    } else if (allMatch) {
      output!.dataset.status = 'persisted';
      output!.textContent = 'persisted';
    } else {
      throw new Error('Tenant/device databases contain missing, mixed, or cross-contaminated marker values.');
    }
  } catch (error) {
    throw new Error(`${stage}: ${error instanceof Error ? error.message : 'Unknown SQLite error.'}`);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
  }
}

run().catch((error: unknown) => {
  output!.dataset.status = 'failed';
  output!.textContent = error instanceof Error ? error.message : 'Unknown browser persistence failure.';
});
