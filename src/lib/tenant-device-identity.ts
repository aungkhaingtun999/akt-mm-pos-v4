import type { AuthUser } from '../types/pos.ts';

export interface DeviceIdentityStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface TenantDatabaseIdentity {
  tenantId: string;
  deviceId: string;
  actorId: string;
  databaseFileName: string;
}

export type IdFactory = () => string;

const DEVICE_ID_KEY = 'akt-mm:offline-device-id:v1';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function requiredId(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 160) {
    throw new Error(`${label} is missing or invalid.`);
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function databaseFileName(tenantId: string, deviceId: string): Promise<string> {
  const input = new TextEncoder().encode(`akt-mm-sqlite-v1\0${tenantId}\0${deviceId}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
  return `akt-mm-${bytesToHex(new Uint8Array(digest))}.sqlite3`;
}

/**
 * A device ID is browser-profile scoped and stored by the supplied durable store
 * (the production adapter will use IndexedDB, never localStorage).
 */
export async function getOrCreateDeviceId(
  store: DeviceIdentityStore,
  createId: IdFactory = () => globalThis.crypto.randomUUID(),
): Promise<string> {
  const existing = await store.get(DEVICE_ID_KEY);
  if (existing !== null) {
    if (!UUID_PATTERN.test(existing)) throw new Error('Stored device identity is invalid; refusing to replace it silently.');
    return existing;
  }
  const created = createId();
  if (!UUID_PATTERN.test(created)) throw new Error('Device ID factory must return a UUID.');
  await store.put(DEVICE_ID_KEY, created);
  const confirmed = await store.get(DEVICE_ID_KEY);
  if (confirmed !== created) throw new Error('Device identity could not be durably confirmed.');
  return created;
}

export async function createTenantDatabaseIdentity(
  user: Pick<AuthUser, 'id' | 'role' | 'tenantId'>,
  deviceId: string,
): Promise<TenantDatabaseIdentity> {
  if (user.role === 'super_admin') throw new Error('Platform Super Admin cannot open a tenant POS database.');
  requiredId(user.tenantId, 'Tenant ID');
  requiredId(user.id, 'Actor ID');
  if (!UUID_PATTERN.test(deviceId)) throw new Error('Device ID must be a UUID.');
  return {
    tenantId: user.tenantId,
    deviceId,
    actorId: user.id,
    databaseFileName: await databaseFileName(user.tenantId, deviceId),
  };
}
