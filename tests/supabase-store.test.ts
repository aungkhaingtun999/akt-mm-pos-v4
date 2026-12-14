import assert from 'node:assert/strict';
import test from 'node:test';
import { SupabaseStateStore } from '../server/supabase-store.ts';
import type { PosDatabase } from '../src/types/pos.ts';

function makeState(): PosDatabase {
  return {
    tenants: [], products: [], orders: [], tables: [], shifts: [], staff: [], customers: [],
    creditTransactions: [], itemLedger: [], inventoryApprovalRequests: [], expenses: [],
    heldTickets: [], adminAuditLogs: [], rentalInvoices: [], platformConfig: { defaultTrialDays: 14, enforcePlanLimits: true, maintenanceReadOnly: false },
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function legacyServiceRoleKey(): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url');
  return `${header}.${payload}.signature`;
}

test('Supabase Secret key is sent only in apikey header and URL trailing slash is normalized', async () => {
  let url = '';
  let request: RequestInit | undefined;
  const store = new SupabaseStateStore({
    url: 'https://project.supabase.co/',
    apiKey: 'sb_secret_test_secret_key',
    fetcher: async (input, init) => {
      url = String(input);
      request = init;
      return jsonResponse({ state: null, revision: 0, appSettings: { appName: 'Akt_MM' } });
    },
  });
  const loaded = await store.load();
  assert.equal(loaded.state, null);
  assert.equal(loaded.revision, 0);
  assert.equal(loaded.appName, 'Akt_MM');
  assert.equal(url, 'https://project.supabase.co/rest/v1/rpc/akt_mm_load_state');
  const headers = new Headers(request?.headers);
  assert.equal(headers.get('apikey'), 'sb_secret_test_secret_key');
  assert.equal(headers.get('Authorization'), null);
});

test('legacy service_role JWT is accepted and sent as a Bearer token', async () => {
  let request: RequestInit | undefined;
  const key = legacyServiceRoleKey();
  const store = new SupabaseStateStore({
    url: 'https://project.supabase.co',
    apiKey: key,
    fetcher: async (_input, init) => {
      request = init;
      return jsonResponse({ state: null, revision: 0, appSettings: { appName: 'Akt_MM' } });
    },
  });
  await store.load();
  const headers = new Headers(request?.headers);
  assert.equal(headers.get('apikey'), key);
  assert.equal(headers.get('Authorization'), `Bearer ${key}`);
});

test('publishable, anon, and unrelated keys are rejected before network access', () => {
  assert.throws(() => new SupabaseStateStore({ url: 'https://project.supabase.co', apiKey: 'sb_publishable_test' }), /server Secret key or legacy service_role JWT/u);
  const anon = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.signature`;
  assert.throws(() => new SupabaseStateStore({ url: 'https://project.supabase.co', apiKey: anon }), /server Secret key or legacy service_role JWT/u);
});

test('cloud state is validated and its revision is loaded', async () => {
  const state = makeState();
  const store = new SupabaseStateStore({
    url: 'https://project.supabase.co',
    apiKey: 'sb_secret_test_secret_key',
    fetcher: async () => jsonResponse({ state, revision: 12, appSettings: { appName: 'Akt_MM_+959267772367' } }),
  });
  const loaded = await store.load();
  assert.deepEqual(loaded.state, state);
  assert.equal(loaded.revision, 12);
  assert.equal(store.currentRevision, 12);
  assert.equal(loaded.appName, 'Akt_MM_+959267772367');
});

test('save includes app settings and uses monotonically increasing revisions', async () => {
  const calls: Array<{ args: Record<string, unknown>; url: string }> = [];
  let revision = 0;
  const store = new SupabaseStateStore({
    url: 'https://project.supabase.co',
    apiKey: 'sb_secret_test_secret_key',
    fetcher: async (input, init) => {
      calls.push({ args: JSON.parse(String(init?.body)) as Record<string, unknown>, url: String(input) });
      revision += 1;
      return jsonResponse({ revision });
    },
  });
  await Promise.all([store.save(makeState(), 'Akt_MM One'), store.save(makeState(), 'Akt_MM Two')]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.p_expected_revision, 0);
  assert.equal(calls[1].args.p_expected_revision, 1);
  assert.equal((calls[0].args.p_state as Record<string, unknown>).appSettings && ((calls[0].args.p_state as Record<string, unknown>).appSettings as Record<string, unknown>).appName, 'Akt_MM One');
  assert.equal((calls[1].args.p_state as Record<string, unknown>).appSettings && ((calls[1].args.p_state as Record<string, unknown>).appSettings as Record<string, unknown>).appName, 'Akt_MM Two');
  assert.equal(store.currentRevision, 2);
});

test('failed remote write blocks later writes until service restart', async () => {
  let calls = 0;
  const store = new SupabaseStateStore({
    url: 'https://project.supabase.co',
    apiKey: 'sb_secret_test_secret_key',
    fetcher: async () => {
      calls += 1;
      return jsonResponse({ message: 'database unavailable' }, 503);
    },
  });
  await assert.rejects(store.save(makeState(), 'Akt_MM'), /Supabase akt_mm_save_state failed/u);
  await assert.rejects(store.save(makeState(), 'Akt_MM'), /fail-closed/u);
  assert.equal(calls, 1);
});

test('invalid app names and non-HTTPS production URLs are rejected', async () => {
  const store = new SupabaseStateStore({ url: 'https://project.supabase.co', apiKey: 'sb_secret_test_secret_key', fetcher: async () => jsonResponse({ revision: 1 }) });
  await assert.rejects(store.save(makeState(), 'bad<name'), /invalid application name/u);
  assert.throws(() => new SupabaseStateStore({ url: 'http://project.supabase.co', apiKey: 'sb_secret_test_secret_key' }), /HTTPS/u);
});


test('two independently loaded instances cannot both commit a stale checkout stock snapshot', async () => {
  // Simulate the database row lock + expected-revision check in akt_mm_save_state.
  // Both application instances load revision 0 and each tries to sell the last unit.
  let committedRevision = 0;
  let committedStock = 1;
  let committedWrites = 0;

  const makeInstance = () => new SupabaseStateStore({
    url: 'https://project.supabase.co',
    apiKey: 'sb_secret_test_secret_key',
    fetcher: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/akt_mm_load_state')) {
        const state = makeState();
        state.products = [{
          id: 'prod_1',
          tenantId: 'tenant_1',
          title: 'Last unit',
          variants: [{
            id: 'var_1',
            title: 'Default',
            sku: 'LAST-1',
            inventoryQty: committedStock,
            costMmk: 100,
            priceMmk: 200,
            lowStockThreshold: 0,
          }],
        }] as unknown as PosDatabase['products'];
        return jsonResponse({ state, revision: committedRevision, appSettings: { appName: 'Akt_MM' } });
      }

      const args = JSON.parse(String(init?.body)) as {
        p_state: PosDatabase;
        p_expected_revision: number;
      };
      if (args.p_expected_revision !== committedRevision) {
        return jsonResponse({
          code: 'P0001',
          message: `AKT_MM_STATE_REVISION_CONFLICT: expected ${args.p_expected_revision}, current ${committedRevision}`,
        }, 409);
      }

      committedStock = args.p_state.products[0].variants[0].inventoryQty;
      committedRevision += 1;
      committedWrites += 1;
      return jsonResponse({ revision: committedRevision });
    },
  });

  const first = makeInstance();
  const second = makeInstance();
  const [firstLoaded, secondLoaded] = await Promise.all([first.load(), second.load()]);
  assert.equal(firstLoaded.revision, 0);
  assert.equal(secondLoaded.revision, 0);

  const firstSnapshot = structuredClone(firstLoaded.state!);
  const secondSnapshot = structuredClone(secondLoaded.state!);
  firstSnapshot.products[0].variants[0].inventoryQty -= 1;
  secondSnapshot.products[0].variants[0].inventoryQty -= 1;

  const outcomes = await Promise.allSettled([
    first.save(firstSnapshot, 'Akt_MM'),
    second.save(secondSnapshot, 'Akt_MM'),
  ]);

  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter((result) => result.status === 'rejected').length, 1);
  assert.equal(committedWrites, 1);
  assert.equal(committedRevision, 1);
  assert.equal(committedStock, 0, 'the last unit must not be sold twice');
  await assert.rejects(
    (first.currentRevision === 0 ? first : second).save(makeState(), 'Akt_MM'),
    /fail-closed/u,
  );
});
