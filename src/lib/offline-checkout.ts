import type { PaymentMethod, SelectedModifier } from '../types/pos.ts';
import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';
import type { SyncEvent } from './offline-sync-contract.ts';
import { commitLocalMutationIdempotent, listPendingSyncEvents } from './local-pos-database.ts';
import type { OpfsSqliteWorkerClient } from './opfs-sqlite-worker-client.ts';

export interface OfflineCheckoutRequest {
  checkoutRequestId: string;
  tenantId: string;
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
  items: Array<{
    productId: string;
    variantId: string;
    quantity: number;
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
    payload: pending,
  };
}


/** Persist a checkout intent and its outbox event atomically; exact retries are no-ops. */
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
export async function listPendingOfflineCheckouts(client: OpfsSqliteWorkerClient, identity: TenantDatabaseIdentity, limit = 100): Promise<PendingOfflineCheckout[]> {
  const events = await listPendingSyncEvents<PendingOfflineCheckout>(client, identity.tenantId, limit);
  return events.filter((event) => event.actorId === identity.actorId && event.deviceId === identity.deviceId)
    .map((event) => event.payload)
    .filter((payload) => Boolean(payload) && payload.kind === 'pending_offline_checkout' && payload.status === 'pending_sync' && payload.tenantId === identity.tenantId && payload.actorId === identity.actorId && payload.deviceId === identity.deviceId);
}
