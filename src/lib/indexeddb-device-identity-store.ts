import type { DeviceIdentityStore } from './tenant-device-identity.ts';

const DATABASE_NAME = 'akt-mm-device-identity';
const DATABASE_VERSION = 1;
const STORE_NAME = 'identity';

function openIdentityDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser context.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to open device identity storage.'));
    request.onblocked = () => reject(new Error('Device identity storage upgrade is blocked by another tab.'));
  });
}

/**
 * Durable browser-profile storage for the non-secret device UUID only.
 * Auth tokens, passwords, staff data and POS transactions must never be stored here.
 */
export class IndexedDbDeviceIdentityStore implements DeviceIdentityStore {
  async get(key: string): Promise<string | null> {
    const database = await openIdentityDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readonly');
        const request = transaction.objectStore(STORE_NAME).get(key);
        request.onsuccess = () => {
          const value = request.result?.value;
          resolve(typeof value === 'string' ? value : null);
        };
        request.onerror = () => reject(request.error ?? new Error('Unable to read device identity.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Device identity read was aborted.'));
      });
    } finally {
      database.close();
    }
  }

  async put(key: string, value: string): Promise<void> {
    const database = await openIdentityDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite', { durability: 'strict' });
        transaction.objectStore(STORE_NAME).put({ key, value });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Unable to write device identity.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Device identity write was aborted.'));
      });
    } finally {
      database.close();
    }
  }
}
