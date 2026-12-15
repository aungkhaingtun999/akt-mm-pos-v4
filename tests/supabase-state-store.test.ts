import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialDatabase } from '../server/seed.ts';
import { SupabaseStateStore } from '../server/supabase-store.ts';

const API_KEY = 'sb_secret_runtime_test_key';

function response(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('Supabase state store loads a validated snapshot and advances the expected revision exactly once', async () => {
  const state = createInitialDatabase();
  const calls: Array<{ url: string; body: any }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body || '{}'));
    calls.push({ url, body });
    if (url.endsWith('/akt_mm_load_state')) {
      return response({ state, revision: 7, appSettings: { appName: 'Akt_MM_Runtime_Test' } });
    }
    return response({ revision: 8 });
  };

  const store = new SupabaseStateStore({
    url: 'https://example.supabase.co',
    apiKey: API_KEY,
    fetcher,
  });

  const loaded = await store.load();
  assert.equal(loaded.revision, 7);
  assert.equal(loaded.appName, 'Akt_MM_Runtime_Test');
  assert.deepEqual(loaded.state, state);

  const nextRevision = await store.save(state, 'Akt_MM_Runtime_Test');
  assert.equal(nextRevision, 8);
  assert.equal(store.currentRevision, 8);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.p_expected_revision, 7);
  assert.equal(calls[1].body.p_state.appSettings.appName, 'Akt_MM_Runtime_Test');
});

test('Supabase state store rejects incomplete cloud snapshots without accepting them as current state', async () => {
  const store = new SupabaseStateStore({
    url: 'https://example.supabase.co',
    apiKey: API_KEY,
    fetcher: async () => response({
      state: { tenants: [], products: [], platformConfig: {} },
      revision: 12,
      appSettings: {},
    }),
  });

  await assert.rejects(store.load(), /incomplete or has an unsupported schema/);
  assert.equal(store.currentRevision, 0);
});

test('a failed Supabase write latches fail-closed and prevents subsequent remote writes', async () => {
  const state = createInitialDatabase();
  let remoteWrites = 0;
  const store = new SupabaseStateStore({
    url: 'https://example.supabase.co',
    apiKey: API_KEY,
    fetcher: async (input) => {
      if (String(input).endsWith('/akt_mm_load_state')) {
        return response({ state: null, revision: 3, appSettings: {} });
      }
      remoteWrites += 1;
      return response({ message: 'simulated revision conflict' }, 409);
    },
  });

  await store.load();
  await assert.rejects(store.save(state, 'Akt_MM_Runtime_Test'), /Supabase akt_mm_save_state failed/);
  await assert.rejects(store.save(state, 'Akt_MM_Runtime_Test'), /fail-closed/);
  assert.equal(remoteWrites, 1);
  assert.equal(store.currentRevision, 3);
});
