import type { PaymentMethod, SelectedModifier } from '../types/pos.ts';
import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';
import type { SyncEvent, SyncReceipt } from './offline-sync-contract.ts';
import { commitLocalMutationIdempotent, getLocalPendingRecord, listPendingSyncEventsForIdentity } from './local-pos-database.ts';
import type { OpfsSqliteWorkerClient } from './opfs-sqlite-worker-client.ts';

export interface OfflineCheckoutRequest {
  checkoutRequestId: string;
  tenantId: string;
  /** Shift observed when the cashier created this checkout; null explicitly means no active shift. */
  shiftId?: string | null;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  tableId?: string;
  serviceType?: 'dine_in' | 'takeaway';
  paymentMethod: PaymentMethod;
  paymentReferenceNo?: string;
  cashTenderedMmk?: number;
  splitCashMmk?: number;
  splitDigitalMmk?: number;
  upfrontPaidMmk?: number;
  discountMmk: number;
  /** Cashier-visible total at the time the checkout intent was created; server must match before accepting offline replay. */
  expectedTotalMmk?: number;
  items: Array<{
    productId: string;
    variantId: string;
    quantity: number;
    /** Cashier-visible unit price including selected modifiers at checkout time. */
    expectedUnitPriceMmk?: number;
    modifiers: SelectedModifier[];
    note?: string;
  }>;
}

export interface PendingOfflineCheckout {
  kind: 'pending_offline_checkout';
  status: 'pending_sync';
  checkoutRequestId: string;
  tenantId: string;
  actorId: string;
  deviceId: string;
  createdAt: string;
  /** Original checkout intent; the server must revalidate all prices, stock and permissions. */
  request: OfflineCheckoutRequest;
  /** Last server/network rejection; metadata only, never changes the original checkout intent. */
  lastSyncError?: { status: number | null; message: string; detectedAt: string };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'kbzpay', 'wavepay', 'card', 'split', 'credit'];

function finiteNonNegative(value: unknown, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite non-negative amount.`);
  }
}

/**
 * Wrap a checkout intent for durable local queuing.
 *
 * This deliberately does not calculate authoritative totals, allocate stock,
 * create a completed Order, or claim that payment has been settled. The server
 * remains responsible for all business-rule validation during synchronization.
 */
export function createPendingOfflineCheckoutEvent(
  identity: TenantDatabaseIdentity,
  request: OfflineCheckoutRequest,
  createdAt = new Date().toISOString(),
): SyncEvent<PendingOfflineCheckout> {
  if (!identity || !request) throw new Error('Authenticated identity and checkout request are required.');
  if (!UUID_PATTERN.test(request.checkoutRequestId)) {
    throw new Error('Checkout request ID must be a UUID.');
  }
  if (request.tenantId !== identity.tenantId) {
    throw new Error('Checkout tenant does not match the authenticated local database.');
  }
  if (!identity.tenantId.trim() || !identity.actorId.trim() || !identity.deviceId.trim()) {
    throw new Error('Tenant, actor and device identity are required.');
  }
  if (typeof request.customerName !== 'string' || typeof request.discountMmk !== 'number') {
    throw new Error('Checkout customer name and discount are required.');
  }
  finiteNonNegative(request.discountMmk, 'Discount');
  if (request.expectedTotalMmk !== undefined) finiteNonNegative(request.expectedTotalMmk, 'Expected total');
  if (!PAYMENT_METHODS.includes(request.paymentMethod)) {
    throw new Error('Unsupported checkout payment method.');
  }
  for (const [key, value] of Object.entries({
    cashTenderedMmk: request.cashTenderedMmk,
    splitCashMmk: request.splitCashMmk,
    splitDigitalMmk: request.splitDigitalMmk,
    upfrontPaidMmk: request.upfrontPaidMmk,
  })) {
    if (value !== undefined) finiteNonNegative(value, key);
  }
  if (!Array.isArray(request.items) || request.items.length === 0) {
    throw new Error('Offline checkout cannot queue an empty cart.');
  }
  for (const item of request.items) {
    if (!item || typeof item.productId !== 'string' || !item.productId.trim() ||
        typeof item.variantId !== 'string' || !item.variantId.trim()) {
      throw new Error('Every offline checkout line requires a product and variant ID.');
    }
    if (item.expectedUnitPriceMmk !== undefined) finiteNonNegative(item.expectedUnitPriceMmk, 'Expected unit price');
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('Offline checkout quantities must be positive whole numbers.');
    }
    if (!Array.isArray(item.modifiers) || item.modifiers.some((modifier) =>
      !modifier || typeof modifier.groupName !== 'string' ||
      typeof modifier.optionLabel !== 'string' ||
      typeof modifier.extraMmk !== 'number' || !Number.isFinite(modifier.extraMmk)
    )) {
      throw new Error('Offline checkout modifiers are invalid.');
    }
  }
  if (Number.isNaN(Date.parse(createdAt))) throw new Error('Offline checkout timestamp is invalid.');

  const pending: PendingOfflineCheckout = {
    kind: 'pending_offline_checkout',
    status: 'pending_sync',
    checkoutRequestId: request.checkoutRequestId,
    tenantId: identity.tenantId,
    actorId: identity.actorId,
    deviceId: identity.deviceId,
    createdAt,
    request: structuredClone(request),
  };

  return {
    eventId: request.checkoutRequestId,
    tenantId: identity.tenantId,
    deviceId: identity.deviceId,
    actorId: identity.actorId,
    aggregateType: 'order',
    aggregateId: request.checkoutRequestId,
    operation: 'create',
    baseRevision: 0,
    occurredAt: createdAt,
    schemaVersion: 1,
    payload: pending,
  };
}


/** Persist a checkout intent and its outbox event atomically; exact retries are no-ops. */
/** Persist a sync failure as review metadata without changing the original checkout intent or outbox event. */
export async function recordPendingOfflineCheckoutSyncError(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  checkoutRequestId: string,
  failure: { status: number | null; message: string },
  detectedAt = new Date().toISOString(),
): Promise<void> {
  if (!UUID_PATTERN.test(checkoutRequestId)) throw new Error('Checkout request ID must be a UUID.');
  if (failure.status !== null && (!Number.isSafeInteger(failure.status) || failure.status < 0 || failure.status > 599)) {
    throw new Error('Sync failure status is invalid.');
  }
  const message = typeof failure.message === 'string' ? failure.message.trim().slice(0, 1000) : '';
  if (!message || Number.isNaN(Date.parse(detectedAt))) throw new Error('Sync failure message and timestamp are required.');

  await client.exec('BEGIN IMMEDIATE');
  try {
    const outboxRows = await client.select<Record<string, unknown>>(
      `SELECT tenant_id, device_id, actor_id, aggregate_type, aggregate_id, operation, status
       FROM local_sync_outbox WHERE event_id = ?`,
      [checkoutRequestId],
    );
    const outbox = outboxRows[0];
    if (!outbox || outbox.tenant_id !== identity.tenantId || outbox.device_id !== identity.deviceId ||
        outbox.actor_id !== identity.actorId || outbox.aggregate_type !== 'order' ||
        outbox.aggregate_id !== checkoutRequestId || outbox.operation !== 'create' || outbox.status !== 'pending') {
      throw new Error('Only this authenticated actor/device pending checkout can receive sync failure metadata.');
    }

    const rows = await client.select<Record<string, unknown>>(
      `SELECT payload_json, local_revision FROM local_pending_records
       WHERE tenant_id = ? AND device_id = ? AND actor_id = ?
         AND aggregate_type = 'order' AND aggregate_id = ?`,
      [identity.tenantId, identity.deviceId, identity.actorId, checkoutRequestId],
    );
    const row = rows[0];
    if (!row || typeof row.payload_json !== 'string') throw new Error('Pending checkout local record is missing.');
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(row.payload_json) as Record<string, unknown>; }
    catch { throw new Error('Pending checkout local record contains invalid JSON.'); }
    if (payload.kind !== 'pending_offline_checkout' || payload.status !== 'pending_sync' ||
        payload.checkoutRequestId !== checkoutRequestId || payload.tenantId !== identity.tenantId ||
        payload.actorId !== identity.actorId || payload.deviceId !== identity.deviceId) {
      throw new Error('Pending checkout local record identity or state is invalid.');
    }

    const updated = {
      ...payload,
      lastSyncError: { status: failure.status, message, detectedAt },
    };
    await client.exec(
      `UPDATE local_pending_records
       SET payload_json = ?, local_revision = local_revision + 1, updated_at = ?
       WHERE tenant_id = ? AND device_id = ? AND actor_id = ?
         AND aggregate_type = 'order' AND aggregate_id = ?`,
      [JSON.stringify(updated), detectedAt, identity.tenantId, identity.deviceId, identity.actorId, checkoutRequestId],
    );
    await client.exec('COMMIT');
  } catch (error) {
    try { await client.exec('ROLLBACK'); } catch { /* preserve the original failure */ }
    throw error;
  }
}

export async function queuePendingOfflineCheckout(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  request: OfflineCheckoutRequest,
  createdAt = new Date().toISOString(),
): Promise<SyncEvent<PendingOfflineCheckout>> {
  const event = createPendingOfflineCheckoutEvent(identity, request, createdAt);
  await commitLocalMutationIdempotent(client, identity, event);
  return event;
}


/** List only this authenticated actor's pending checkout intents on this tenant/device DB. */
export async function listPendingOfflineCheckouts(client: OpfsSqliteWorkerClient, identity: TenantDatabaseIdentity, limit = 1000): Promise<PendingOfflineCheckout[]> {
  const events = await listPendingSyncEventsForIdentity<PendingOfflineCheckout>(client, identity, limit);
  const scopedEvents = events.filter((event) =>
    event.aggregateType === 'order' && event.operation === 'create'
  );
  // Read the aggregate payload, not the immutable outbox event payload. Sync
  // failure metadata belongs to the local record and must not alter retry identity.
  const records = await Promise.all(scopedEvents.map((event) =>
    getLocalPendingRecord<PendingOfflineCheckout>(client, identity, 'order', event.aggregateId)
  ));
  return records.map((record) => record?.payload).filter((payload): payload is PendingOfflineCheckout => {
    if (!payload) return false;
    return payload.kind === 'pending_offline_checkout' &&
      payload.status === 'pending_sync' && payload.tenantId === identity.tenantId &&
      payload.actorId === identity.actorId && payload.deviceId === identity.deviceId;
  });
}


export interface SyncedOfflineCheckout extends Omit<PendingOfflineCheckout, 'status'> {
  status: 'synced';
  syncedAt: string;
  serverOrderId: string;
  serverDisplayId: string;
  serverTotalMmk: number;
}

interface AcceptedServerOrder {
  id: string;
  displayId: string;
  tenantId: string;
  checkoutRequestId: string;
  totalMmk: number;
}

/**
 * Atomically acknowledges a server-accepted create-order event and stores the
 * server's canonical order identity beside the local intent. Tenant revisions
 * are global across domains, so any positive server-accepted revision is valid.
 */
export async function acknowledgePendingOfflineCheckout(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  checkoutRequestId: string,
  receipt: SyncReceipt,
  order: AcceptedServerOrder,
  syncedAt = new Date().toISOString(),
): Promise<void> {
  if (!UUID_PATTERN.test(checkoutRequestId)) throw new Error('Checkout request ID must be a UUID.');
  if (receipt.eventId !== checkoutRequestId || receipt.tenantId !== identity.tenantId ||
      !Number.isSafeInteger(receipt.acceptedRevision) || receipt.acceptedRevision <= 0) {
    throw new Error('Server sync receipt does not match the pending checkout create event.');
  }
  if (!order || typeof order.id !== 'string' || !order.id.trim() ||
      typeof order.displayId !== 'string' || !order.displayId.trim() ||
      order.tenantId !== identity.tenantId || order.checkoutRequestId !== checkoutRequestId ||
      typeof order.totalMmk !== 'number' || !Number.isFinite(order.totalMmk) || order.totalMmk < 0) {
    throw new Error('Server order does not match the pending checkout tenant, request ID or amount.');
  }
  if (Number.isNaN(Date.parse(syncedAt))) throw new Error('Checkout sync timestamp is invalid.');

  await client.exec('BEGIN IMMEDIATE');
  try {
    const outboxRows = await client.select<Record<string, unknown>>(
      `SELECT tenant_id, device_id, actor_id, aggregate_type, aggregate_id,
              operation, base_revision, status, acknowledged_revision
       FROM local_sync_outbox WHERE event_id = ?`,
      [checkoutRequestId],
    );
    const outbox = outboxRows[0];
    if (!outbox || outbox.tenant_id !== identity.tenantId ||
        outbox.device_id !== identity.deviceId || outbox.actor_id !== identity.actorId ||
        outbox.aggregate_type !== 'order' || outbox.aggregate_id !== checkoutRequestId ||
        outbox.operation !== 'create' || Number(outbox.base_revision) !== 0) {
      throw new Error('Pending checkout outbox event does not match the authenticated tenant/device/actor.');
    }

    const recordRows = await client.select<Record<string, unknown>>(
      `SELECT payload_json, local_revision FROM local_pending_records
       WHERE tenant_id = ? AND device_id = ? AND actor_id = ?
         AND aggregate_type = 'order' AND aggregate_id = ?`,
      [identity.tenantId, identity.deviceId, identity.actorId, checkoutRequestId],
    );
    const record = recordRows[0];
    if (!record || typeof record.payload_json !== 'string') {
      if (outbox.status === 'acknowledged') {
        const acceptedRows = await client.select<Record<string, unknown>>(
          `SELECT payload_json FROM local_pos_records
           WHERE tenant_id = ? AND aggregate_type = 'order' AND aggregate_id = ?`,
          [identity.tenantId, checkoutRequestId],
        );
        const accepted = acceptedRows[0];
        if (accepted && typeof accepted.payload_json === 'string') {
          const acceptedPayload = JSON.parse(accepted.payload_json) as Record<string, unknown>;
          if (acceptedPayload.status === 'synced' && acceptedPayload.serverOrderId === order.id &&
              acceptedPayload.serverDisplayId === order.displayId &&
              Number(acceptedPayload.serverTotalMmk) === order.totalMmk &&
              Number(outbox.acknowledged_revision) === receipt.acceptedRevision) {
            await client.exec('COMMIT');
            return;
          }
        }
      }
      throw new Error('Pending checkout local record is missing.');
    }
    let currentPayload: Record<string, unknown>;
    try {
      currentPayload = JSON.parse(record.payload_json) as Record<string, unknown>;
    } catch {
      throw new Error('Pending checkout local record contains invalid JSON.');
    }
    if (currentPayload.kind !== 'pending_offline_checkout' ||
        currentPayload.checkoutRequestId !== checkoutRequestId ||
        currentPayload.tenantId !== identity.tenantId ||
        currentPayload.actorId !== identity.actorId ||
        currentPayload.deviceId !== identity.deviceId) {
      throw new Error('Pending checkout local record identity is invalid.');
    }

    if (outbox.status === 'acknowledged') {
      if (Number(outbox.acknowledged_revision) === receipt.acceptedRevision &&
          currentPayload.status === 'synced' && currentPayload.serverOrderId === order.id &&
          currentPayload.serverDisplayId === order.displayId && Number(currentPayload.serverTotalMmk) === order.totalMmk) {
        await client.exec('COMMIT');
        return;
      }
      throw new Error('Conflicting acknowledgement for an already synced offline checkout.');
    }
    if (outbox.status !== 'pending' || currentPayload.status !== 'pending_sync') {
      throw new Error('Offline checkout is not in a pending state and cannot be acknowledged.');
    }

    const syncedPayload: SyncedOfflineCheckout = {
      ...(currentPayload as unknown as PendingOfflineCheckout),
      status: 'synced',
      syncedAt,
      serverOrderId: order.id,
      serverDisplayId: order.displayId,
      serverTotalMmk: order.totalMmk,
    };
    await client.exec(
      `INSERT INTO local_pos_records
        (tenant_id, aggregate_type, aggregate_id, payload_json, local_revision, is_deleted, updated_at)
       VALUES (?, 'order', ?, ?, ?, 0, ?)
       ON CONFLICT (tenant_id, aggregate_type, aggregate_id) DO UPDATE SET
         payload_json = excluded.payload_json,
         local_revision = local_pos_records.local_revision + 1,
         is_deleted = 0,
         updated_at = excluded.updated_at`,
      [identity.tenantId, checkoutRequestId, JSON.stringify(syncedPayload), Number(record.local_revision) + 1, syncedAt],
    );
    await client.exec(
      `DELETE FROM local_pending_records
       WHERE tenant_id = ? AND device_id = ? AND actor_id = ?
         AND aggregate_type = 'order' AND aggregate_id = ?`,
      [identity.tenantId, identity.deviceId, identity.actorId, checkoutRequestId],
    );
    await client.exec(
      `UPDATE local_sync_outbox
       SET status = 'acknowledged', acknowledged_revision = ?
       WHERE event_id = ? AND tenant_id = ? AND device_id = ? AND actor_id = ? AND status = 'pending'`,
      [receipt.acceptedRevision, checkoutRequestId, identity.tenantId, identity.deviceId, identity.actorId],
    );
    const confirmedRows = await client.select<Record<string, unknown>>(
      'SELECT status, acknowledged_revision FROM local_sync_outbox WHERE event_id = ? AND tenant_id = ? AND device_id = ? AND actor_id = ?',
      [checkoutRequestId, identity.tenantId, identity.deviceId, identity.actorId],
    );
    if (confirmedRows[0]?.status !== 'acknowledged' ||
        Number(confirmedRows[0]?.acknowledged_revision) !== receipt.acceptedRevision) {
      throw new Error('Local outbox acknowledgement could not be confirmed.');
    }
    await client.exec('COMMIT');
  } catch (error) {
    try { await client.exec('ROLLBACK'); } catch { /* preserve the original failure */ }
    throw error;
  }
}
