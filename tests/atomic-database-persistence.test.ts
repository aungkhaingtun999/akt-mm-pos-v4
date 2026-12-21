import assert from 'node:assert/strict';
import test from 'node:test';
import { persistDatabaseCandidateAtomically } from '../server/atomic-database-persistence.ts';

test('cloud save failure leaves local mirror untouched', async () => {
  const original = { mappings: ['existing'], audit: [] as string[] };
  const candidate = { mappings: ['existing', 'new'], audit: ['migration'] };
  let local = original;
  let localWrites = 0;
  let failure = '';
  await assert.rejects(
    persistDatabaseCandidateAtomically({
      candidate,
      saveCloud: async () => { throw new Error('simulated cloud outage'); },
      writeLocal: (value) => { local = value; localWrites += 1; },
      onFailure: (message) => { failure = message; },
    }),
    /local database was not changed/,
  );
  assert.equal(local, original);
  assert.equal(localWrites, 0);
  assert.equal(failure, 'simulated cloud outage');
});

test('local mirror updates only after successful cloud commit', async () => {
  const candidate = { mappings: ['existing', 'new'], audit: ['migration'] };
  const events: string[] = [];
  await persistDatabaseCandidateAtomically({
    candidate,
    saveCloud: async (value) => { assert.equal(value, candidate); events.push('cloud'); },
    writeLocal: (value) => { assert.equal(value, candidate); events.push('local'); },
  });
  assert.deepEqual(events, ['cloud', 'local']);
});

test('cloud commit followed by local mirror failure is reported as committed remotely', async () => {
  let cloudCommitted = false;
  let failure = '';
  await assert.rejects(
    persistDatabaseCandidateAtomically({
      candidate: { mappings: ['new'] },
      saveCloud: async () => { cloudCommitted = true; },
      writeLocal: () => { throw new Error('disk full'); },
      onFailure: (message) => { failure = message; },
    }),
    /Cloud database commit succeeded/,
  );
  assert.equal(cloudCommitted, true);
  assert.equal(failure, 'disk full');
});

test('local-only mode writes the candidate without cloud persistence', async () => {
  const candidate = { value: 42 };
  let written: typeof candidate | undefined;
  await persistDatabaseCandidateAtomically({
    candidate,
    writeLocal: (value) => { written = value; },
  });
  assert.equal(written, candidate);
});
