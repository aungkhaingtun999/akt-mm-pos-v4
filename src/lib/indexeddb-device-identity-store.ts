import type { DeviceIdentityStore, IdFactory } from './tenant-device-identity.ts';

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
        let value: string | null = null;
        request.onsuccess = () => {
          const record = request.result as { key: string; value: unknown } | undefined;
          if (record !== undefined) {
            if (typeof record.value !== 'string') {
              reject(new Error('Stored device identity record is malformed.'));
              transaction.abort();
              return;
            }
            value = record.value;
          }
        };
        transaction.oncomplete = () => resolve(value);
        transaction.onerror = () => reject(transaction.error ?? new Error('Unable to read device identity.'));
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
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).put({ key, value });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Unable to write device identity.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Device identity write was aborted.'));
      });
    } finally {
      database.close();
    }
  }

  /**
   * The read and first write happen in one readwrite transaction. IndexedDB
   * serializes overlapping readwrite transactions for this object store, so
   * two tabs racing on first launch receive the same persisted device ID.
   */
  async getOrCreate(key: string, create: IdFactory): Promise<string> {
    const database = await openIdentityDatabase();
    try {
      return await new Promise<string>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        const request = store.get(key);
        let value: string | null = null;

        request.onsuccess = () => {
          const record = request.result as { key: string; value: unknown } | undefined;
          if (record !== undefined) {
            if (typeof record.value !== 'string') {
              reject(new Error('Stored device identity record is malformed.'));
              transaction.abort();
              return;
            }
            value = record.value;
            return;
          }
          value = create();
          store.put({ key, value });
        };

        transaction.oncomplete = () => {
          if (value === null) reject(new Error('Device identity transaction completed without a value.'));
          else resolve(value);
        };
        transaction.onerror = () => reject(transaction.error ?? new Error('Unable to create device identity.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Device identity transaction was aborted.'));
      });
    } finally {
      database.close();
    }
  }
}
