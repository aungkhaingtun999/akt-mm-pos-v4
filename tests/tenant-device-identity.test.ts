import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTenantDatabaseIdentity,
  getOrCreateDeviceId,
  type DeviceIdentityStore,
} from '../src/lib/tenant-device-identity.ts';

class MemoryIdentityStore implements DeviceIdentityStore {
  readonly values = new Map<string, string>();
  async get(key: string): Promise<string | null> { return this.values.get(key) ?? null; }
  async put(key: string, value: string): Promise<void> { this.values.set(key, value); }
  async getOrCreate(key: string, create: () => string): Promise<string> {
    const existing = this.values.get(key);
    if (existing !== undefined) return existing;
    const value = create();
    this.values.set(key, value);
    return value;
  }
}

const deviceA = '123e4567-e89b-42d3-a456-426614174000';
const deviceB = '123e4567-e89b-42d3-a456-426614174001';

test('creates a durable device ID once and reuses it on later logins', async () => {
  const store = new MemoryIdentityStore();
  let generated = 0;
  const first = await getOrCreateDeviceId(store, () => { generated += 1; return deviceA; });
  const second = await getOrCreateDeviceId(store, () => { generated += 1; return deviceB; });
  assert.equal(first, deviceA);
  assert.equal(second, deviceA);
  assert.equal(generated, 1);
});


test('uses one atomic identity when multiple first-run callers race', async () => {
  const store = new MemoryIdentityStore();
  let generated = 0;
  const [first, second] = await Promise.all([
    getOrCreateDeviceId(store, () => { generated += 1; return deviceA; }),
    getOrCreateDeviceId(store, () => { generated += 1; return deviceB; }),
  ]);
  assert.equal(first, second);
  assert.equal(generated, 1);
});

test('refuses malformed persisted device IDs instead of silently changing device identity', async () => {
  const store = new MemoryIdentityStore();
  store.values.set('akt-mm:offline-device-id:v1', 'not-a-uuid');
  await assert.rejects(getOrCreateDeviceId(store), /Stored device identity is invalid/u);
});

test('isolates database file identity by tenant and device but not by staff actor', async () => {
  const owner = { id: 'staff-owner', role: 'store_owner' as const, tenantId: 'tenant-a' };
  const cashier = { id: 'staff-cashier', role: 'cashier' as const, tenantId: 'tenant-a' };
  const sameDeviceOwner = await createTenantDatabaseIdentity(owner, deviceA);
  const sameDeviceCashier = await createTenantDatabaseIdentity(cashier, deviceA);
  const otherDevice = await createTenantDatabaseIdentity(owner, deviceB);
  const otherTenant = await createTenantDatabaseIdentity({ ...owner, tenantId: 'tenant-b' }, deviceA);
  assert.equal(sameDeviceOwner.databaseFileName, sameDeviceCashier.databaseFileName);
  assert.notEqual(sameDeviceOwner.databaseFileName, otherDevice.databaseFileName);
  assert.notEqual(sameDeviceOwner.databaseFileName, otherTenant.databaseFileName);
  assert.equal(sameDeviceOwner.actorId, 'staff-owner');
  assert.equal(sameDeviceCashier.actorId, 'staff-cashier');
});

test('blocks platform Super Admin and incomplete tenant identities', async () => {
  await assert.rejects(
    createTenantDatabaseIdentity({ id: 'platform', role: 'super_admin' }, deviceA),
    /cannot open a tenant/u,
  );
  await assert.rejects(
    createTenantDatabaseIdentity({ id: 'staff', role: 'cashier', tenantId: undefined }, deviceA),
    /Tenant ID/u,
  );
});
