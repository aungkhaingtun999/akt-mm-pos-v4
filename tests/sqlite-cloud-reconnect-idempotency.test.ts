import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalSqliteOutboxPoc, type LocalOutboxOperation } from '../server/local-sqlite-outbox-poc.ts';

type Receipt = {
  operationId: string;
  payloadSha256: string;
  tenantId: string;
  deviceId: string;
  localSequence: number;
  cloudRevision: number;
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value)), 'utf8').digest('hex');
}

/**
 * Synthetic cloud database. Receipt + sale + stock ledger are one transaction.
 * It models the server's idempotency contract; it is not a production adapter.
 */
class SyntheticCloudReceiver {
  private readonly db = new DatabaseSync(':memory:');

  constructor() {
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE cloud_meta (id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
      INSERT INTO cloud_meta (id, revision) VALUES ('primary', 0);
      CREATE TABLE cloud_receipts (
        operation_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        local_sequence INTEGER NOT NULL,
        payload_sha256 TEXT NOT NULL,
        receipt_json TEXT NOT NULL,
        UNIQUE (tenant_id, device_id, local_sequence)
      ) STRICT;
      CREATE TABLE cloud_sales (
        operation_id TEXT PRIMARY KEY REFERENCES cloud_receipts(operation_id),
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        total_mmk INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE cloud_stock_ledger (
        operation_id TEXT NOT NULL REFERENCES cloud_receipts(operation_id),
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        PRIMARY KEY (operation_id, product_id)
      ) STRICT;
    `);
  }

  accept(operation: LocalOutboxOperation): Receipt {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare(
        'SELECT tenant_id, device_id, local_sequence, payload_sha256, receipt_json FROM cloud_receipts WHERE operation_id = ?',
      ).get(operation.operationId) as {
        tenant_id: string; device_id: string; local_sequence: number;
        payload_sha256: string; receipt_json: string;
      } | undefined;

      if (hash(operation.payload) !== operation.payloadSha256) {
        throw new Error('PAYLOAD_HASH_MISMATCH');
      }

      if (existing) {
        if (existing.payload_sha256 !== operation.payloadSha256) {
          throw new Error('IDEMPOTENCY_PAYLOAD_MISMATCH');
        }
        if (existing.tenant_id !== operation.tenantId
          || existing.device_id !== operation.deviceId
          || existing.local_sequence !== operation.localSequence) {
          throw new Error('IDEMPOTENCY_METADATA_MISMATCH');
        }
        this.db.exec('COMMIT');
        return JSON.parse(existing.receipt_json) as Receipt;
      }

      const payload = operation.payload as {
        orderId: string;
        totalMmk: number;
        items: Array<{ productId: string; quantity: number }>;
      };
      const current = this.db.prepare(
        "SELECT revision FROM cloud_meta WHERE id = 'primary'",
      ).get() as { revision: number };
      const cloudRevision = current.revision + 1;
      const receipt: Receipt = {
        operationId: operation.operationId,
        payloadSha256: operation.payloadSha256,
        tenantId: operation.tenantId,
        deviceId: operation.deviceId,
        localSequence: operation.localSequence,
        cloudRevision,
      };

      this.db.prepare(
        "UPDATE cloud_meta SET revision = ? WHERE id = 'primary'",
      ).run(cloudRevision);
      this.db.prepare(`
        INSERT INTO cloud_receipts
          (operation_id, tenant_id, device_id, local_sequence, payload_sha256, receipt_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        operation.operationId, operation.tenantId, operation.deviceId,
        operation.localSequence, operation.payloadSha256, JSON.stringify(receipt),
      );
      this.db.prepare(`
        INSERT INTO cloud_sales (operation_id, tenant_id, order_id, total_mmk)
        VALUES (?, ?, ?, ?)
      `).run(operation.operationId, operation.tenantId, payload.orderId, payload.totalMmk);

      const insertLedger = this.db.prepare(`
        INSERT INTO cloud_stock_ledger (operation_id, tenant_id, product_id, quantity)
        VALUES (?, ?, ?, ?)
      `);
      for (const item of payload.items) {
        insertLedger.run(operation.operationId, operation.tenantId, item.productId, -item.quantity);
      }

      this.db.exec('COMMIT');
      return receipt;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw error;
    }
  }

  counts(): { receipts: number; sales: number; stockLedger: number; cloudRevision: number } {
    const count = (table: string) =>
      Number((this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
    return {
      receipts: count('cloud_receipts'),
      sales: count('cloud_sales'),
      stockLedger: count('cloud_stock_ledger'),
      cloudRevision: Number((this.db.prepare(
        "SELECT revision FROM cloud_meta WHERE id = 'primary'",
      ).get() as { revision: number }).revision),
    };
  }

  close(): void {
    this.db.close();
  }
}

function withLocalStore(run: (store: LocalSqliteOutboxPoc, databasePath: string) => void): void {
  const directory = mkdtempSync(path.join(tmpdir(), 'akt-mm-cloud-reconnect-'));
  const databasePath = path.join(directory, 'local.sqlite');
  const store = new LocalSqliteOutboxPoc(databasePath);
  try {
    run(store, databasePath);
  } finally {
    try { store.close(); } catch { /* already closed for restart simulation */ }
    rmSync(directory, { recursive: true, force: true });
  }
}

test('cloud commits sale then response is lost: reconnect replay acknowledges once without duplicate sale or stock ledger', () => {
  withLocalStore((initialStore, databasePath) => {
    const cloud = new SyntheticCloudReceiver();
    try {
      const payload = {
        orderId: 'synthetic-order-001',
        totalMmk: 12500,
        items: [{ productId: 'synthetic-product-001', quantity: 2 }],
      };
      initialStore.commitMutation(
        { orders: [{ id: payload.orderId, totalMmk: payload.totalMmk, status: 'completed' }] },
        {
          operationId: 'synthetic-sale-op-001',
          tenantId: 'synthetic-tenant-A',
          deviceId: 'synthetic-device-A',
          operationType: 'sale.create',
          schemaVersion: 1,
          payload,
          occurredAt: '2026-12-15T00:00:00.000Z',
        },
      );
      assert.equal(initialStore.markInFlight('synthetic-sale-op-001'), true);
      const sent = initialStore.listOutbox()[0];

      // Cloud transaction commits receipt + sale + stock ledger. Simulate the
      // network dropping before the client receives/records that receipt.
      const firstCloudReceipt = cloud.accept(sent);
      assert.equal(firstCloudReceipt.cloudRevision, 1);
      assert.deepEqual(cloud.counts(), {
        receipts: 1, sales: 1, stockLedger: 1, cloudRevision: 1,
      });

      // Process restart while the acknowledgement was not persisted locally.
      initialStore.close();
      const restartedStore = new LocalSqliteOutboxPoc(databasePath);
      try {
        assert.deepEqual(
          restartedStore.getState()?.state,
          { orders: [{ id: payload.orderId, totalMmk: payload.totalMmk, status: 'completed' }] },
        );
        const recovered = restartedStore.listOutbox()[0];
        assert.equal(recovered.status, 'in_flight');
        assert.equal(recovered.attempts, 1);
        assert.equal(recovered.payloadSha256, sent.payloadSha256);

        // Reconnect sends the same operation ID and canonical payload hash.
        assert.equal(restartedStore.markInFlight(recovered.operationId), true);
        const replayReceipt = cloud.accept(restartedStore.listOutbox()[0]);
        assert.deepEqual(replayReceipt, firstCloudReceipt);
        assert.equal(restartedStore.acknowledge(recovered.operationId, replayReceipt), true);

        assert.deepEqual(cloud.counts(), {
          receipts: 1, sales: 1, stockLedger: 1, cloudRevision: 1,
        });
        const finalOutbox = restartedStore.listOutbox()[0];
        assert.equal(finalOutbox.status, 'acknowledged');
        assert.equal(finalOutbox.attempts, 2);
        assert.deepEqual(finalOutbox.cloudReceipt, firstCloudReceipt);
        assert.equal(hash(finalOutbox.payload), finalOutbox.payloadSha256);
        assert.equal(restartedStore.diagnostics().integrity, 'ok');
      } finally {
        restartedStore.close();
      }
    } finally {
      cloud.close();
    }
  });
});

test('synthetic cloud rejects same operation ID with a different payload hash without a second sale', () => {
  withLocalStore((store) => {
    const cloud = new SyntheticCloudReceiver();
    try {
      store.commitMutation(
        { order: 'order-safe' },
        {
          operationId: 'same-operation-id',
          tenantId: 'synthetic-tenant-A',
          deviceId: 'synthetic-device-A',
          operationType: 'sale.create',
          schemaVersion: 1,
          payload: {
            orderId: 'order-safe', totalMmk: 5000,
            items: [{ productId: 'product-safe', quantity: 1 }],
          },
        },
      );
      const original = store.listOutbox()[0];
      cloud.accept(original);
      const conflicting = {
        ...original,
        payload: {
          orderId: 'order-tampered', totalMmk: 999999,
          items: [{ productId: 'product-safe', quantity: 99 }],
        },
        payloadSha256: hash({
          orderId: 'order-tampered', totalMmk: 999999,
          items: [{ productId: 'product-safe', quantity: 99 }],
        }),
      };
      assert.throws(() => cloud.accept(conflicting), /IDEMPOTENCY_PAYLOAD_MISMATCH/u);
      assert.deepEqual(cloud.counts(), {
        receipts: 1, sales: 1, stockLedger: 1, cloudRevision: 1,
      });
    } finally {
      cloud.close();
    }
  });
});
