import { OpfsSqliteWorkerClient } from '../src/lib/opfs-sqlite-worker-client.ts';
import { IndexedDbDeviceIdentityStore } from '../src/lib/indexeddb-device-identity-store.ts';
import { createTenantDatabaseIdentity, getOrCreateDeviceId } from '../src/lib/tenant-device-identity.ts';
import {
  acknowledgeLocalSyncEvent,
  commitLocalMutation,
  commitLocalMutationIdempotent,
  getLocalRecord,
  getLocalPendingRecord,
  initializeLocalPosSchema,
  listPendingSyncEvents,
  listPendingSyncEventsForIdentity,
  claimPendingSyncEvents,
  acknowledgeLocalSyncEventForIdentity,
  getTenantSyncCursor,
  advanceTenantSyncCursor,
} from '../src/lib/local-pos-database.ts';
import type { SyncEvent } from '../src/lib/offline-sync-contract.ts';
import { acknowledgePendingOfflineCheckout, listPendingOfflineCheckouts, queuePendingOfflineCheckout } from '../src/lib/offline-checkout.ts';
import { acknowledgePendingOfflineInventoryApproval, listPendingOfflineInventoryApprovals, queuePendingOfflineInventoryApproval } from '../src/lib/offline-inventory-approvals.ts';
import { acknowledgePendingOfflineCustomerCommand, listPendingOfflineCustomerCommands, queuePendingOfflineCustomerCommand } from '../src/lib/offline-customer-commands.ts';
import { acknowledgePendingOfflineExpense, listPendingOfflineExpenses, queuePendingOfflineExpense } from '../src/lib/offline-expenses.ts';
import { acknowledgePendingOfflineFloorCommand, listPendingOfflineFloorCommands, queuePendingOfflineFloorCommand } from '../src/lib/offline-floor-commands.ts';
import {
  getLocalBootstrapSnapshot,
  initializeLocalBootstrapSnapshotSchema,
  saveLocalBootstrapSnapshot,
  type LocalBootstrapSnapshot,
} from '../src/lib/local-bootstrap-snapshot.ts';

const output = document.querySelector<HTMLOutputElement>('#result');
if (!output) throw new Error('Test result output is missing.');

const expectedMarkers = [
  'tenant-a-device-a-marker',
  'tenant-a-device-b-marker',
  'tenant-b-device-a-marker',
] as const;

async function run(): Promise<void> {
  if (!globalThis.isSecureContext || !globalThis.crossOriginIsolated || !navigator.storage?.getDirectory) {
    throw new Error('Browser does not provide secure, cross-origin-isolated OPFS.');
  }

  const identityStore = new IndexedDbDeviceIdentityStore();
  const [deviceIdA, deviceIdB] = await Promise.all([
    getOrCreateDeviceId(identityStore, () => '123e4567-e89b-42d3-a456-426614174010'),
    getOrCreateDeviceId(identityStore, () => '123e4567-e89b-42d3-a456-426614174011'),
  ]);
  if (deviceIdA !== deviceIdB) {
    throw new Error('Concurrent first-run callers created different browser device IDs.');
  }
  output!.dataset.deviceId = deviceIdA;

  const identities = await Promise.all([
    createTenantDatabaseIdentity(
      { id: 'browser-test-owner-a', role: 'store_owner', tenantId: 'browser-test-tenant-a' },
      '123e4567-e89b-42d3-a456-426614174000',
    ),
    createTenantDatabaseIdentity(
      { id: 'browser-test-cashier-a', role: 'cashier', tenantId: 'browser-test-tenant-a' },
      '123e4567-e89b-42d3-a456-426614174001',
    ),
    createTenantDatabaseIdentity(
      { id: 'browser-test-owner-b', role: 'store_owner', tenantId: 'browser-test-tenant-b' },
      '123e4567-e89b-42d3-a456-426614174000',
    ),
  ]);

  const clients: OpfsSqliteWorkerClient[] = [];
  let stage = 'opening tenant/device databases';
  try {
    for (const identity of identities) {
      const client = new OpfsSqliteWorkerClient();
      await client.open(identity);
      clients.push(client);
      await initializeLocalPosSchema(client);
      await initializeLocalBootstrapSnapshotSchema(client);
    }

    stage = 'creating tenant/device isolation probe tables';
    for (const client of clients) {
      await client.exec(
        'CREATE TABLE IF NOT EXISTS browser_persistence_probe (probe_key TEXT PRIMARY KEY, probe_value TEXT NOT NULL)',
      );
    }

    stage = 'reading tenant/device isolation markers';
    const rows = await Promise.all(
      clients.map((client) =>
        client.select<{ probe_value: string }>(
          'SELECT probe_value FROM browser_persistence_probe WHERE probe_key = ?',
          ['tenant-device-marker'],
        ),
      ),
    );

    const allEmpty = rows.every((result) => result.length === 0);
    const allMatch = rows.every(
      (result, index) => result.length === 1 && result[0]?.probe_value === expectedMarkers[index],
    );

    if (allEmpty) {
      stage = 'writing isolated tenant/device markers';
      for (let index = 0; index < clients.length; index += 1) {
        await clients[index]!.exec(
          'INSERT INTO browser_persistence_probe (probe_key, probe_value) VALUES (?, ?)',
          ['tenant-device-marker', expectedMarkers[index]!],
        );
      }
    } else if (!allMatch) {
      throw new Error('Tenant/device databases contain missing, mixed, or cross-contaminated marker values.');
    }

    stage = 'verifying durable local POS records and outbox';
    const orderEvent: SyncEvent<{ displayId: string; totalMmk: number }> = {
      eventId: '123e4567-e89b-42d3-a456-426614174020',
      tenantId: identities[0]!.tenantId,
      deviceId: identities[0]!.deviceId,
      actorId: identities[0]!.actorId,
      aggregateType: 'order',
      aggregateId: 'browser-test-order-1',
      operation: 'create',
      baseRevision: 0,
      occurredAt: '2026-12-22T00:00:00.000Z',
      schemaVersion: 1,
      payload: { displayId: 'BROWSER-TEST-001', totalMmk: 12500 },
    };

    let localOrder = await getLocalPendingRecord<{ displayId: string; totalMmk: number }>(
      clients[0]!, identities[0]!, 'order', orderEvent.aggregateId,
    );
    const hadLocalOrder = Boolean(localOrder);
    if (!localOrder) {
      await commitLocalMutation(clients[0]!, identities[0]!, orderEvent);
      localOrder = await getLocalPendingRecord<{ displayId: string; totalMmk: number }>(
        clients[0]!, identities[0]!, 'order', orderEvent.aggregateId,
      );
    }
    if (!localOrder || localOrder.payload.displayId !== orderEvent.payload.displayId ||
        localOrder.payload.totalMmk !== orderEvent.payload.totalMmk || localOrder.localRevision !== 1) {
      throw new Error('Local order record did not persist with the expected tenant-scoped payload.');
    }

    const pending = await listPendingSyncEvents<{ displayId: string; totalMmk: number }>(
      clients[0]!, orderEvent.tenantId,
    );
    if (!pending.some((event) => event.eventId === orderEvent.eventId)) {
      throw new Error('Local order outbox event was not persisted as pending.');
    }

    let wrongTenantReceiptRejected = false;
    try {
      await acknowledgeLocalSyncEvent(clients[0]!, {
        eventId: orderEvent.eventId,
        tenantId: 'another-tenant',
        acceptedRevision: 1,
      });
    } catch {
      wrongTenantReceiptRejected = true;
    }
    if (!wrongTenantReceiptRejected) throw new Error('Outbox accepted a receipt from another tenant.');

    const isolatedRecordA = await getLocalRecord(clients[1]!, orderEvent.tenantId, 'order', orderEvent.aggregateId);
    const isolatedRecordB = await getLocalRecord(clients[2]!, orderEvent.tenantId, 'order', orderEvent.aggregateId);
    if (isolatedRecordA || isolatedRecordB) {
      throw new Error('Local POS record leaked across device or tenant database boundaries.');
    }

    let duplicateRejected = false;
    try {
      await commitLocalMutation(clients[0]!, identities[0]!, orderEvent);
    } catch {
      duplicateRejected = true;
    }
    if (!duplicateRejected) throw new Error('Non-idempotent duplicate outbox event ID was not rejected atomically.');
    const afterDuplicate = await getLocalPendingRecord(clients[0]!, identities[0]!, 'order', orderEvent.aggregateId);
    if (afterDuplicate?.localRevision !== 1) {
      throw new Error('Rejected duplicate event changed the local POS record.');
    }

    stage = 'verifying transaction-safe idempotent outbox retries';
    const retryEvent: SyncEvent<{ displayId: string; totalMmk: number }> = {
      ...orderEvent,
      eventId: '123e4567-e89b-42d3-a456-426614174021',
      aggregateId: 'browser-test-order-retry',
      payload: { displayId: 'RETRY-001', totalMmk: 25000 },
    };
    await commitLocalMutationIdempotent(clients[0]!, identities[0]!, retryEvent);
    await commitLocalMutationIdempotent(clients[0]!, identities[0]!, retryEvent);
    const retryRecord = await getLocalPendingRecord<{ displayId: string; totalMmk: number }>(clients[0]!, identities[0]!, 'order', retryEvent.aggregateId);
    if (retryRecord?.localRevision !== 1 || retryRecord.payload.totalMmk !== 25000) {
      throw new Error('Exact idempotent retry changed the local aggregate or revision.');
    }
    const retryOutbox = await clients[0]!.select<{ event_id: string }>(
      'SELECT event_id FROM local_sync_outbox WHERE event_id = ?',
      [retryEvent.eventId],
    );
    if (retryOutbox.length !== 1) throw new Error('Exact retry created duplicate outbox entries.');

    let changedPayloadConflict = false;
    try {
      await commitLocalMutationIdempotent(clients[0]!, identities[0]!, {
        ...retryEvent,
        payload: { displayId: 'RETRY-001-CHANGED', totalMmk: 25000 },
      });
    } catch (error) {
      changedPayloadConflict = error instanceof Error && error.message.includes('Conflicting retry');
    }
    if (!changedPayloadConflict) throw new Error('Idempotent retry accepted a changed payload.');
    const afterConflict = await getLocalPendingRecord(clients[0]!, identities[0]!, 'order', retryEvent.aggregateId);
    if (afterConflict?.localRevision !== 1) throw new Error('Conflicting retry changed the aggregate revision.');

    stage = 'verifying actor-scoped outbox isolation on a shared tenant/device database';
    const sameDeviceCashier = await createTenantDatabaseIdentity(
      { id: 'browser-test-cashier-shared-device', role: 'cashier', tenantId: identities[0]!.tenantId },
      identities[0]!.deviceId,
    );
    await advanceTenantSyncCursor(clients[0]!, identities[0]!, 5);
    await advanceTenantSyncCursor(clients[0]!, sameDeviceCashier, 2);
    if (await getTenantSyncCursor(clients[0]!, identities[0]!) !== 5 ||
        await getTenantSyncCursor(clients[0]!, sameDeviceCashier) !== 2) {
      throw new Error('Downsync cursors were not isolated by authenticated actor on the same device.');
    }
    const pendingApproval = {
      requestId: crypto.randomUUID(),
      tenantId: identities[0]!.tenantId,
      action: 'stock_adjustment' as const,
      productId: 'browser-test-product',
      summary: 'Browser OPFS offline Maker approval',
      payload: { productId: 'browser-test-product', variantId: 'browser-test-variant', delta: 2 },
      createdAt: new Date().toISOString(),
    };
    await queuePendingOfflineInventoryApproval(clients[0]!, identities[0]!, pendingApproval);
    const ownerPendingApprovals = await listPendingOfflineInventoryApprovals(clients[0]!, identities[0]!);
    const cashierPendingApprovals = await listPendingOfflineInventoryApprovals(clients[0]!, sameDeviceCashier);
    if (ownerPendingApprovals.length !== 1 || ownerPendingApprovals[0]?.requestId !== pendingApproval.requestId ||
        cashierPendingApprovals.length !== 0) {
      throw new Error('Offline Maker approval intent was not private to its authenticated actor/device.');
    }
    await acknowledgePendingOfflineInventoryApproval(clients[0]!, identities[0]!, pendingApproval.requestId, {
      eventId: pendingApproval.requestId, tenantId: identities[0]!.tenantId, acceptedRevision: 1,
    });
    if ((await listPendingOfflineInventoryApprovals(clients[0]!, identities[0]!)).length !== 0) {
      throw new Error('Acknowledged offline Maker approval remained in the private pending queue.');
    }
    const pendingCustomerCreate = {
      eventId: crypto.randomUUID(),
      tenantId: identities[0]!.tenantId,
      aggregateId: `cust_${crypto.randomUUID()}`,
      operation: 'create' as const,
      occurredAt: new Date().toISOString(),
      command: {
        commandType: 'customer_create' as const,
        customer: {
          tenantId: identities[0]!.tenantId, name: 'Offline Browser Customer',
          phone: '09123456789', creditBalanceMmk: 0,
        },
      },
    };
    await queuePendingOfflineCustomerCommand(clients[0]!, identities[0]!, pendingCustomerCreate);
    const ownerPendingCustomers = await listPendingOfflineCustomerCommands(clients[0]!, identities[0]!);
    const cashierPendingCustomers = await listPendingOfflineCustomerCommands(clients[0]!, sameDeviceCashier);
    if (ownerPendingCustomers.length !== 1 || ownerPendingCustomers[0]?.eventId !== pendingCustomerCreate.eventId ||
        cashierPendingCustomers.length !== 0) {
      throw new Error('Offline customer command was not isolated to its authenticated actor on the shared device.');
    }
    await acknowledgePendingOfflineCustomerCommand(clients[0]!, identities[0]!, pendingCustomerCreate.eventId, {
      eventId: pendingCustomerCreate.eventId, tenantId: identities[0]!.tenantId, acceptedRevision: 1,
    });
    if ((await listPendingOfflineCustomerCommands(clients[0]!, identities[0]!)).length !== 0) {
      throw new Error('Acknowledged customer command remained in the private pending queue.');
    }
    const pendingExpense = {
      eventId: crypto.randomUUID(),
      tenantId: identities[0]!.tenantId,
      aggregateId: `exp_${crypto.randomUUID()}`,
      occurredAt: new Date().toISOString(),
      expense: {
        category: 'utilities' as const, title: 'Offline Browser Internet Expense',
        amountMmk: 5000, paidFromCashDrawer: false as const,
      },
    };
    await queuePendingOfflineExpense(clients[0]!, identities[0]!, pendingExpense);
    const ownerPendingExpenses = await listPendingOfflineExpenses(clients[0]!, identities[0]!);
    const cashierPendingExpenses = await listPendingOfflineExpenses(clients[0]!, sameDeviceCashier);
    if (ownerPendingExpenses.length !== 1 || ownerPendingExpenses[0]?.eventId !== pendingExpense.eventId ||
        cashierPendingExpenses.length !== 0) {
      throw new Error('Offline expense command was not isolated to its authorized actor on the shared device.');
    }
    await acknowledgePendingOfflineExpense(clients[0]!, identities[0]!, pendingExpense.eventId, {
      eventId: pendingExpense.eventId, tenantId: identities[0]!.tenantId, acceptedRevision: 1,
    });
    if ((await listPendingOfflineExpenses(clients[0]!, identities[0]!)).length !== 0) {
      throw new Error('Acknowledged offline expense remained in the private pending queue.');
    }
    const pendingHeldTicket = {
      eventId: crypto.randomUUID(),
      tenantId: identities[0]!.tenantId,
      aggregateId: `hold_${crypto.randomUUID()}`,
      operation: 'create' as const,
      occurredAt: new Date().toISOString(),
      command: {
        commandType: 'held_ticket_create' as const,
        ticket: {
          tenantId: identities[0]!.tenantId, label: 'Private offline held ticket',
          customerName: 'Browser Guest', discountMmk: 0,
          items: [{
            cartKey: 'browser-held-line', productId: 'browser-product', variantId: 'browser-variant',
            title: 'Browser Product', variantTitle: 'Default', sku: 'BROWSER-1',
            unitPriceMmk: 1000, quantity: 1, modifiers: [],
          }],
        },
      },
    };
    await queuePendingOfflineFloorCommand(clients[0]!, identities[0]!, pendingHeldTicket);
    const ownerPendingFloor = await listPendingOfflineFloorCommands(clients[0]!, identities[0]!);
    const cashierPendingFloor = await listPendingOfflineFloorCommands(clients[0]!, sameDeviceCashier);
    if (ownerPendingFloor.length !== 1 || ownerPendingFloor[0]?.eventId !== pendingHeldTicket.eventId ||
        cashierPendingFloor.length !== 0) {
      throw new Error('Offline held ticket was not private to its authenticated actor on the shared device.');
    }
    await acknowledgePendingOfflineFloorCommand(clients[0]!, identities[0]!, pendingHeldTicket.eventId, {
      eventId: pendingHeldTicket.eventId, tenantId: identities[0]!.tenantId, acceptedRevision: 1,
    });
    if ((await listPendingOfflineFloorCommands(clients[0]!, identities[0]!)).length !== 0) {
      throw new Error('Acknowledged offline held ticket remained in the private pending queue.');
    }
    const pendingKitchenStatus = {
      eventId: crypto.randomUUID(),
      tenantId: identities[0]!.tenantId,
      aggregateId: 'browser-test-order',
      operation: 'update' as const,
      occurredAt: new Date().toISOString(),
      command: {
        commandType: 'order_kitchen_status' as const,
        orderId: 'browser-test-order',
        baseStatus: 'pending' as const,
        status: 'preparing' as const,
      },
    };
    await queuePendingOfflineFloorCommand(clients[0]!, identities[0]!, pendingKitchenStatus);
    const ownerPendingKitchen = await listPendingOfflineFloorCommands(clients[0]!, identities[0]!);
    const cashierPendingKitchen = await listPendingOfflineFloorCommands(clients[0]!, sameDeviceCashier);
    if (ownerPendingKitchen.length !== 1 || ownerPendingKitchen[0]?.eventId !== pendingKitchenStatus.eventId ||
        cashierPendingKitchen.length !== 0) {
      throw new Error('Offline kitchen status intent was not private to its authenticated actor on the shared device.');
    }
    await acknowledgePendingOfflineFloorCommand(clients[0]!, identities[0]!, pendingKitchenStatus.eventId, {
      eventId: pendingKitchenStatus.eventId, tenantId: identities[0]!.tenantId, acceptedRevision: 1,
    });
    const actorAEvent: SyncEvent<{ marker: string }> = {
      eventId: crypto.randomUUID(),
      tenantId: identities[0]!.tenantId, deviceId: identities[0]!.deviceId,
      actorId: identities[0]!.actorId, aggregateType: 'customer', aggregateId: `actor-a-customer-${crypto.randomUUID()}`,
      operation: 'create', baseRevision: 0, occurredAt: '2026-12-22T00:05:00.000Z',
      schemaVersion: 1,
      payload: { marker: 'owner-private-pending' },
    };
    const actorBEvent: SyncEvent<{ marker: string }> = {
      ...actorAEvent, eventId: crypto.randomUUID(),
      actorId: sameDeviceCashier.actorId, aggregateId: `actor-b-customer-${crypto.randomUUID()}`,
      payload: { marker: 'cashier-private-pending' },
    };
    await commitLocalMutation(clients[0]!, identities[0]!, actorAEvent);
    await commitLocalMutation(clients[0]!, sameDeviceCashier, actorBEvent);
    const ownerPrivateRecord = await getLocalPendingRecord<{ marker: string }>(clients[0]!, identities[0]!, 'customer', actorAEvent.aggregateId);
    const cashierPrivateRecord = await getLocalPendingRecord<{ marker: string }>(clients[0]!, sameDeviceCashier, 'customer', actorBEvent.aggregateId);
    const crossActorRecord = await getLocalPendingRecord(clients[0]!, identities[0]!, 'customer', actorBEvent.aggregateId);
    const sharedUnacceptedA = await getLocalRecord(clients[0]!, identities[0]!.tenantId, 'customer', actorAEvent.aggregateId);
    const sharedUnacceptedB = await getLocalRecord(clients[0]!, identities[0]!.tenantId, 'customer', actorBEvent.aggregateId);
    if (ownerPrivateRecord?.payload.marker !== 'owner-private-pending' ||
        cashierPrivateRecord?.payload.marker !== 'cashier-private-pending' ||
        crossActorRecord || sharedUnacceptedA || sharedUnacceptedB) {
      throw new Error('Private pending records leaked across actors or into the shared accepted-data table.');
    }
    const ownerVisible = await listPendingSyncEventsForIdentity(clients[0]!, identities[0]!);
    const cashierVisible = await listPendingSyncEventsForIdentity(clients[0]!, sameDeviceCashier);
    if (ownerVisible.some((event) => event.eventId === actorBEvent.eventId) ||
        cashierVisible.some((event) => event.eventId === actorAEvent.eventId)) {
      throw new Error('Actor-scoped outbox listing exposed another actor pending event.');
    }
    const ownerClaim = await claimPendingSyncEvents(clients[0]!, identities[0]!, '2026-12-22T00:06:00.000Z');
    if (!ownerClaim.some((event) => event.eventId === actorAEvent.eventId) ||
        ownerClaim.some((event) => event.actorId !== identities[0]!.actorId)) {
      throw new Error('Actor-scoped claim included another actor or omitted the current actor event.');
    }
    const cashierStillPending = await listPendingSyncEventsForIdentity(clients[0]!, sameDeviceCashier);
    if (!cashierStillPending.some((event) => event.eventId === actorBEvent.eventId) ||
        cashierStillPending.some((event) => event.eventId === actorAEvent.eventId)) {
      throw new Error('Claiming one actor event changed another actor pending event.');
    }
    let crossActorAckRejected = false;
    try {
      await acknowledgeLocalSyncEventForIdentity(clients[0]!, identities[0]!, {
        eventId: actorBEvent.eventId, tenantId: actorBEvent.tenantId, acceptedRevision: 1,
      });
    } catch { crossActorAckRejected = true; }
    if (!crossActorAckRejected) throw new Error('Actor A acknowledged Actor B pending event.');
    await acknowledgeLocalSyncEventForIdentity(clients[0]!, identities[0]!, {
      eventId: actorAEvent.eventId, tenantId: actorAEvent.tenantId, acceptedRevision: 1,
    });
    const cashierAfterOwnerAck = await listPendingSyncEventsForIdentity(clients[0]!, sameDeviceCashier);
    if (!cashierAfterOwnerAck.some((event) => event.eventId === actorBEvent.eventId) ||
        cashierAfterOwnerAck.some((event) => event.eventId === actorAEvent.eventId)) {
      throw new Error('Acknowledging Actor A event altered Actor B pending event.');
    }

    stage = 'verifying durable pending offline checkout queue integration';
    const offlineCheckoutRequest = {
      checkoutRequestId: crypto.randomUUID(),
      tenantId: identities[0]!.tenantId,
      customerName: 'Browser Offline Test',
      paymentMethod: 'cash' as const,
      discountMmk: 0,
      items: [{ productId: 'browser-product', variantId: 'browser-variant', quantity: 1, modifiers: [] }],
    };
    const queuedCheckout = await queuePendingOfflineCheckout(
      clients[0]!, identities[0]!, offlineCheckoutRequest, '2026-12-22T00:03:00.000Z',
    );
    await queuePendingOfflineCheckout(
      clients[0]!, identities[0]!, offlineCheckoutRequest, '2026-12-22T00:03:00.000Z',
    );
    const queuedRecord = await getLocalPendingRecord<{
      kind: string; status: string; checkoutRequestId: string;
    }>(clients[0]!, identities[0]!, 'order', offlineCheckoutRequest.checkoutRequestId);
    const queuedRows = await clients[0]!.select<{ event_id: string; status: string }>(
      'SELECT event_id, status FROM local_sync_outbox WHERE event_id = ?',
      [offlineCheckoutRequest.checkoutRequestId],
    );
    const isPendingCheckout = queuedRecord?.payload.status === 'pending_sync' &&
      queuedRecord.localRevision === 1 && queuedRows[0]?.status === 'pending';
    const isAlreadySyncedCheckout = queuedRecord?.payload.status === 'synced' &&
      queuedRecord.localRevision === 2 && queuedRows[0]?.status === 'acknowledged';
    if (queuedCheckout.payload.status !== 'pending_sync' ||
        queuedRecord?.payload.kind !== 'pending_offline_checkout' ||
        queuedRecord.payload.checkoutRequestId !== offlineCheckoutRequest.checkoutRequestId ||
        queuedRows.length !== 1 || (!isPendingCheckout && !isAlreadySyncedCheckout)) {
      throw new Error('Offline checkout did not persist as one pending or acknowledged local event.');
    }
    let checkoutConflict = false;
    try {
      await queuePendingOfflineCheckout(
        clients[0]!, identities[0]!,
        { ...offlineCheckoutRequest, discountMmk: 500 },
        '2026-12-22T00:03:00.000Z',
      );
    } catch (error) {
      checkoutConflict = error instanceof Error && error.message.includes('Conflicting retry');
    }
    if (!checkoutConflict) throw new Error('Offline checkout retry accepted a changed request payload.');
    const visiblePendingCheckouts = await listPendingOfflineCheckouts(clients[0]!, identities[0]!);
    if (isPendingCheckout) {
      if (visiblePendingCheckouts.length !== 1 || visiblePendingCheckouts[0]?.checkoutRequestId !== offlineCheckoutRequest.checkoutRequestId) {
        throw new Error('Pending checkout list did not return exactly the current actor/device checkout intent.');
      }
    } else if (visiblePendingCheckouts.length !== 0) {
      throw new Error('Acknowledged checkout remained visible in the pending list after reload.');
    }
    const otherActorPending = await listPendingOfflineCheckouts(clients[0]!, { ...identities[0]!, actorId: 'browser-test-cashier-a' });
    if (otherActorPending.length !== 0) throw new Error('Pending checkout list exposed another actor checkout intent.');
    stage = 'verifying atomic server acknowledgement of a pending offline checkout';
    const acceptedServerOrder = {
      id: 'browser-server-order-1',
      displayId: 'POS-BROWSER-SYNC-001',
      tenantId: identities[0]!.tenantId,
      checkoutRequestId: offlineCheckoutRequest.checkoutRequestId,
      totalMmk: 12500,
    };
    const acceptedReceipt = {
      eventId: offlineCheckoutRequest.checkoutRequestId,
      tenantId: identities[0]!.tenantId,
      // Tenant-wide revisions are shared across domains; checkout need not be revision 1.
      acceptedRevision: 17,
    };
    await acknowledgePendingOfflineCheckout(
      clients[0]!, identities[0]!, offlineCheckoutRequest.checkoutRequestId,
      acceptedReceipt, acceptedServerOrder, '2026-12-22T00:04:00.000Z',
    );
    await acknowledgePendingOfflineCheckout(
      clients[0]!, identities[0]!, offlineCheckoutRequest.checkoutRequestId,
      acceptedReceipt, acceptedServerOrder, '2026-12-22T00:04:00.000Z',
    );
    const afterAcknowledgement = await getLocalRecord<Record<string, unknown>>(
      clients[0]!, identities[0]!.tenantId, 'order', offlineCheckoutRequest.checkoutRequestId,
    );
    const acknowledgedOutbox = await clients[0]!.select<{ status: string; acknowledged_revision: number }>(
      'SELECT status, acknowledged_revision FROM local_sync_outbox WHERE event_id = ?',
      [offlineCheckoutRequest.checkoutRequestId],
    );
    if (afterAcknowledgement?.localRevision !== 2 ||
        afterAcknowledgement.payload.status !== 'synced' ||
        afterAcknowledgement.payload.serverOrderId !== acceptedServerOrder.id ||
        acknowledgedOutbox.length !== 1 || acknowledgedOutbox[0]?.status !== 'acknowledged' ||
        acknowledgedOutbox[0]?.acknowledged_revision !== 17) {
      throw new Error('Server acknowledgement did not atomically mark the local order and outbox as synced.');
    }
    const pendingAfterAcknowledgement = await listPendingOfflineCheckouts(clients[0]!, identities[0]!);
    if (pendingAfterAcknowledgement.length !== 0) throw new Error('Acknowledged checkout remained in the pending list.');
    let conflictingAcknowledgementRejected = false;
    try {
      await acknowledgePendingOfflineCheckout(
        clients[0]!, identities[0]!, offlineCheckoutRequest.checkoutRequestId,
        acceptedReceipt, { ...acceptedServerOrder, id: 'different-server-order' },
        '2026-12-22T00:04:01.000Z',
      );
    } catch {
      conflictingAcknowledgementRejected = true;
    }
    if (!conflictingAcknowledgementRejected) throw new Error('A conflicting server order acknowledgement was accepted.');


    stage = 'verifying actor-scoped bootstrap snapshots in one tenant/device database';
    const ownerIdentity = identities[0]!;
    const cashierIdentity = await createTenantDatabaseIdentity(
      { id: 'browser-test-cashier-a', role: 'cashier', tenantId: ownerIdentity.tenantId },
      ownerIdentity.deviceId,
    );
    const ownerSnapshot: LocalBootstrapSnapshot = {
      tenantId: ownerIdentity.tenantId,
      actorId: ownerIdentity.actorId,
      role: 'store_owner',
      fetchedAt: '2026-12-22T00:01:00.000Z',
      payload: {
        currentUser: { id: ownerIdentity.actorId, tenantId: ownerIdentity.tenantId, role: 'store_owner' },
        tenants: [{ id: ownerIdentity.tenantId }],
        orders: [{ id: 'owner-order', tenantId: ownerIdentity.tenantId, cashierId: 'browser-test-cashier-a' }],
      },
    };
    const cashierSnapshot: LocalBootstrapSnapshot = {
      tenantId: cashierIdentity.tenantId,
      actorId: cashierIdentity.actorId,
      role: 'cashier',
      fetchedAt: '2026-12-22T00:02:00.000Z',
      payload: {
        currentUser: { id: cashierIdentity.actorId, tenantId: cashierIdentity.tenantId, role: 'cashier' },
        tenants: [{ id: cashierIdentity.tenantId }],
        orders: [{ id: 'cashier-order', tenantId: cashierIdentity.tenantId, cashierId: cashierIdentity.actorId }],
        shifts: [],
        inventoryBatches: [],
        inventoryBatchAllocations: [],
      },
    };
    await saveLocalBootstrapSnapshot(clients[0]!, ownerIdentity, ownerSnapshot);
    await saveLocalBootstrapSnapshot(clients[0]!, cashierIdentity, cashierSnapshot);
    const ownerRead = await getLocalBootstrapSnapshot(clients[0]!, ownerIdentity);
    const cashierRead = await getLocalBootstrapSnapshot(clients[0]!, cashierIdentity);
    if (ownerRead?.payload.orders instanceof Array &&
        (ownerRead.payload.orders[0] as { id?: string }).id !== 'owner-order') {
      throw new Error('Owner snapshot was overwritten by the cashier snapshot.');
    }
    if (cashierRead?.payload.orders instanceof Array &&
        (cashierRead.payload.orders[0] as { id?: string }).id !== 'cashier-order') {
      throw new Error('Cashier snapshot was overwritten by the owner snapshot.');
    }
    if (!ownerRead || !cashierRead) {
      throw new Error('Actor-scoped snapshots did not persist for both users.');
    }
    let crossActorSaveRejected = false;
    try {
      await saveLocalBootstrapSnapshot(clients[0]!, ownerIdentity, cashierSnapshot);
    } catch {
      crossActorSaveRejected = true;
    }
    if (!crossActorSaveRejected) throw new Error('Snapshot save accepted another actor identity.');
    let crossTenantSaveRejected = false;
    try {
      await saveLocalBootstrapSnapshot(clients[0]!, identities[2]!, ownerSnapshot);
    } catch {
      crossTenantSaveRejected = true;
    }
    if (!crossTenantSaveRejected) throw new Error('Snapshot save accepted another tenant identity.');

    output!.dataset.status = hadLocalOrder ? 'persisted' : 'written';
    output!.textContent = hadLocalOrder ? 'persisted' : 'written';
  } catch (error) {
    throw new Error(`${stage}: ${error instanceof Error ? error.message : 'Unknown SQLite error.'}`);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
  }
}

run().catch((error: unknown) => {
  output!.dataset.status = 'failed';
  output!.textContent = error instanceof Error ? error.message : 'Unknown browser persistence failure.';
});
