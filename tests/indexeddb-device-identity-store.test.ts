import assert from 'node:assert/strict';
import test from 'node:test';
import { IndexedDbDeviceIdentityStore } from '../src/lib/indexeddb-device-identity-store.ts';

test('rejects safely when IndexedDB is unavailable instead of falling back to volatile storage', async () => {
  const store = new IndexedDbDeviceIdentityStore();
  await assert.rejects(store.get('akt-mm:offline-device-id:v1'), /IndexedDB is unavailable/u);
  await assert.rejects(store.put('akt-mm:offline-device-id:v1', '123e4567-e89b-42d3-a456-426614174000'), /IndexedDB is unavailable/u);
});
