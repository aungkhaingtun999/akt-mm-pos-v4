import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalSqliteOutboxPoc } from '../server/local-sqlite-outbox-poc.ts';

function withStore(run: (store: LocalSqliteOutboxPoc, databasePath: string) => void): void {
  const directory = mkdtempSync(path.join(tmpdir(), 'akt-mm-sqlite-outbox-poc-'));
  const databasePath = path.join(directory, 'offline-poc.sqlite');
  const store = new LocalSqliteOutboxPoc(databasePath);
  try {
    run(store, databasePath);
  } finally {
    try { store.close(); } catch { /* test already closed/reopened the handle */ }
    rmSync(directory, { recursive: true, force: true });
  }
}

function operation(operationId: string, deviceId = 'device-A', payload: unknown = { orderId: 'order-1' }, tenantId = 'tenant-A') {
  return {
    operationId,
    tenantId,
    deviceId,
    operationType: 'sale.create',
    schemaVersion: 1,
    payload,
    occurredAt: '2026-12-15T00:00:00.000Z',
  };
}

test('state and outbox commit together and survive close/reopen', () => {
  withStore((store, databasePath) => {
    const result = store.commitMutation(
      { orders: [{ id: 'order-1', totalMmk: 12500 }] },
      operation('op-1'),
    );
    assert.equal(result.stateRevision, 1);
    assert.equal(result.localSequence, 1);
    assert.equal(store.listOutbox('pending').length, 1);
    store.close();

    const reopened = new LocalSqliteOutboxPoc(databasePath);
    try {
      assert.deepEqual(reopened.getState()?.state, { orders: [{ id: 'order-1', totalMmk: 12500 }] });
      assert.equal(reopened.listOutbox()[0].operationId, 'op-1');
      assert.equal(reopened.listOutbox()[0].status, 'pending');
      assert.equal(reopened.diagnostics().integrity, 'ok');
    } finally {
      reopened.close();
    }
  });
});

test('duplicate operation ID rolls back the new state and sequence increment', () => {
  withStore((store) => {
    store.commitMutation({ value: 'committed' }, operation('same-op'));
    assert.throws(
      () => store.commitMutation({ value: 'must-rollback' }, operation('same-op')),
      /UNIQUE constraint failed: outbox_operations\.operation_id/u,
    );
    assert.deepEqual(store.getState()?.state, { value: 'committed' });
    assert.equal(store.listOutbox().length, 1);

    const next = store.commitMutation({ value: 'next' }, operation('next-op'));
    assert.equal(next.localSequence, 2);
    assert.deepEqual(store.getState()?.state, { value: 'next' });
  });
});

test('local sequence is monotonic per device and independent across devices', () => {
  withStore((store) => {
    assert.equal(store.commitMutation({ n: 1 }, operation('a-1', 'device-A')).localSequence, 1);
    assert.equal(store.commitMutation({ n: 2 }, operation('b-1', 'device-B')).localSequence, 1);
    assert.equal(store.commitMutation({ n: 3 }, operation('a-2', 'device-A')).localSequence, 2);
    assert.deepEqual(
      store.listOutbox().map((row) => [row.deviceId, row.localSequence]),
      [['device-A', 1], ['device-A', 2], ['device-B', 1]],
    );
  });
});

test('acknowledgement and conflict transitions are persisted and terminal', () => {
  withStore((store) => {
    store.commitMutation({ n: 1 }, operation('ack-op'));
    store.commitMutation({ n: 2 }, operation('conflict-op'));
    assert.equal(store.markInFlight('ack-op'), true);
    assert.equal(store.listOutbox().find((row) => row.operationId === 'ack-op')?.attempts, 1);
    assert.equal(store.acknowledge('ack-op', { cloudRevision: 7 }), true);
    assert.equal(store.acknowledge('ack-op', { cloudRevision: 8 }), false);
    assert.equal(store.markConflict('ack-op', 'must not replace acknowledgement'), false);
    assert.equal(store.markConflict('conflict-op', 'revision conflict'), true);
    const rows = store.listOutbox();
    assert.equal(rows.find((row) => row.operationId === 'ack-op')?.status, 'acknowledged');
    assert.deepEqual(rows.find((row) => row.operationId === 'ack-op')?.cloudReceipt, { cloudRevision: 7 });
    assert.equal(rows.find((row) => row.operationId === 'conflict-op')?.status, 'conflict');
  });
});

test('payload hashing is independent of object key insertion order', () => {
  withStore((store) => {
    const first = store.commitMutation({ n: 1 }, operation('hash-1', 'device-A', { z: 2, a: { y: 1, x: 0 } }));
    const second = store.commitMutation({ n: 2 }, operation('hash-2', 'device-A', { a: { x: 0, y: 1 }, z: 2 }));
    assert.equal(first.payloadSha256, second.payloadSha256);
  });
});

test('SQLite durability diagnostics confirm WAL, FULL sync and integrity', () => {
  withStore((store) => {
    const info = store.diagnostics();
    assert.equal(info.journalMode.toLowerCase(), 'wal');
    assert.equal(info.synchronous, 2);
    assert.equal(info.foreignKeys, 1);
    assert.equal(info.integrity, 'ok');
    assert.equal(info.schemaVersion, 1);
  });
});


test('non-JSON payloads are rejected before a local commit', () => {
  withStore((store) => {
    assert.throws(
      () => store.commitMutation({ value: 1 }, { ...operation('bad-payload'), payload: undefined }),
      /JSON-serializable/u,
    );
    assert.equal(store.getState(), null);
    assert.equal(store.listOutbox().length, 0);
  });
});

test('state and outbox checksums detect persisted content tampering', () => {
  withStore((store, databasePath) => {
    store.commitMutation({ safe: true }, operation('integrity-op'));
    const tamper = new DatabaseSync(databasePath);
    try {
      tamper.prepare("UPDATE local_state SET state_json = ? WHERE id = 'primary'").run('{"safe":false}');
      assert.throws(() => store.getState(), /state checksum mismatch/u);
      tamper.prepare("UPDATE local_state SET state_json = ? WHERE id = 'primary'").run('{"safe":true}');
      tamper.prepare("UPDATE outbox_operations SET payload_json = ? WHERE operation_id = ?")
        .run('{"orderId":"tampered"}', 'integrity-op');
      assert.throws(() => store.listOutbox(), /payload checksum mismatch/u);
    } finally {
      tamper.close();
    }
  });
});


test('local sequence is isolated by tenant and device pair', () => {
  withStore((store) => {
    assert.equal(store.commitMutation({ n: 1 }, operation('tenant-A-1', 'shared-device', { n: 1 }, 'tenant-A')).localSequence, 1);
    assert.equal(store.commitMutation({ n: 2 }, operation('tenant-B-1', 'shared-device', { n: 2 }, 'tenant-B')).localSequence, 1);
    assert.equal(store.commitMutation({ n: 3 }, operation('tenant-A-2', 'shared-device', { n: 3 }, 'tenant-A')).localSequence, 2);
    assert.equal(store.commitMutation({ n: 4 }, operation('tenant-B-2', 'shared-device', { n: 4 }, 'tenant-B')).localSequence, 2);
    assert.deepEqual(
      store.listOutbox().map((row) => [row.tenantId, row.deviceId, row.localSequence]),
      [
        ['tenant-A', 'shared-device', 1],
        ['tenant-A', 'shared-device', 2],
        ['tenant-B', 'shared-device', 1],
        ['tenant-B', 'shared-device', 2],
      ],
    );
  });
});
