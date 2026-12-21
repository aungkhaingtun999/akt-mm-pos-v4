import { OpfsSqliteWorkerClient } from '../src/lib/opfs-sqlite-worker-client.ts';

const output = document.querySelector<HTMLOutputElement>('#result');
if (!output) throw new Error('Test result output is missing.');

async function run(): Promise<void> {
  if (!globalThis.isSecureContext || !globalThis.crossOriginIsolated || !navigator.storage?.getDirectory) {
    throw new Error('Browser does not provide secure, cross-origin-isolated OPFS.');
  }

  const identity = {
    tenantId: 'browser-opfs-persistence-test-tenant',
    deviceId: '00000000-0000-4000-8000-000000000001',
    actorId: 'browser-opfs-persistence-test-actor',
    databaseFileName: `akt-mm-${'a'.repeat(64)}.sqlite3`,
  };
  const client = new OpfsSqliteWorkerClient();
  let stage = 'opening OPFS database';
  try {
    await client.open(identity);
    stage = 'creating probe table';
    await client.exec('CREATE TABLE IF NOT EXISTS browser_persistence_probe (probe_key TEXT PRIMARY KEY, probe_value TEXT NOT NULL)');
    stage = 'reading existing probe row';
    const rows = await client.select<{ probe_value: string }>(
      'SELECT probe_value FROM browser_persistence_probe WHERE probe_key = ?',
      ['reload-marker'],
    );
    if (rows.length === 0) {
      stage = 'inserting persistence marker';
      await client.exec(
        'INSERT INTO browser_persistence_probe (probe_key, probe_value) VALUES (?, ?)',
        ['reload-marker', 'opfs-data-survived-worker-close-and-page-reload'],
      );
      output!.dataset.status = 'written';
      output!.textContent = 'written';
    } else if (rows[0]?.probe_value === 'opfs-data-survived-worker-close-and-page-reload') {
      output!.dataset.status = 'persisted';
      output!.textContent = 'persisted';
    } else {
      throw new Error('Persisted OPFS probe value did not match.');
    }
  } catch (error) {
    throw new Error(`${stage}: ${error instanceof Error ? error.message : 'Unknown SQLite error.'}`);
  } finally {
    await client.close();
  }
}

run().catch((error: unknown) => {
  output!.dataset.status = 'failed';
  output!.textContent = error instanceof Error ? error.message : 'Unknown browser persistence test failure.';
});
