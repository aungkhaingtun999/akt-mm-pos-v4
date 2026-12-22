import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';
import type { OpfsSqliteWorkerClient } from './opfs-sqlite-worker-client.ts';
import type { InventoryApprovalRequest } from '../types/pos.ts';
import {
  acknowledgeLocalSyncEventForIdentity,
  commitLocalMutation,
  listPendingSyncEventsForIdentity,
} from './local-pos-database.ts';
import type { SyncEvent, SyncReceipt } from './offline-sync-contract.ts';

export interface PendingOfflineInventoryApproval {
  requestId: string;
  tenantId: string;
  action: InventoryApprovalRequest['action'];
  productId?: string;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

interface OfflineInventoryApprovalEventPayload {
  commandType: 'inventory_approval';
  request: PendingOfflineInventoryApproval;
}

const ALLOWED_ACTIONS: InventoryApprovalRequest['action'][] = [
  'product_create', 'product_update', 'product_delete', 'bulk_import',
  'stock_adjustment', 'ledger_entry', 'pricing_rule_upsert', 'bulk_price_update',
];

function validateRequest(identity: TenantDatabaseIdentity, request: PendingOfflineInventoryApproval): void {
  if (request.tenantId !== identity.tenantId) {
    throw new Error('Offline inventory approval tenant does not match the authenticated local database.');
  }
  if (!request.requestId || !request.summary.trim() || !ALLOWED_ACTIONS.includes(request.action)) {
    throw new Error('Offline inventory approval identity, summary, or action is invalid.');
  }
  if (!request.payload || typeof request.payload !== 'object' || Array.isArray(request.payload)) {
    throw new Error('Offline inventory approval payload must be an object.');
  }
  if (Number.isNaN(Date.parse(request.createdAt))) {
    throw new Error('Offline inventory approval timestamp is invalid.');
  }
}

/** Persist a Maker request locally without applying any inventory or catalog mutation. */
export async function queuePendingOfflineInventoryApproval(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  request: PendingOfflineInventoryApproval,
): Promise<void> {
  validateRequest(identity, request);
  const event: SyncEvent<OfflineInventoryApprovalEventPayload> = {
    eventId: request.requestId,
    tenantId: identity.tenantId,
    deviceId: identity.deviceId,
    actorId: identity.actorId,
    aggregateType: 'approval_request',
    aggregateId: request.requestId,
    operation: 'create',
    baseRevision: 0,
    occurredAt: request.createdAt,
    schemaVersion: 1,
    payload: { commandType: 'inventory_approval', request },
  };
  await commitLocalMutation(client, identity, event);
}

/** Return only the active Maker's private, not-yet-uploaded approval requests. */
export async function listPendingOfflineInventoryApprovals(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
): Promise<PendingOfflineInventoryApproval[]> {
  const events = await listPendingSyncEventsForIdentity<OfflineInventoryApprovalEventPayload>(client, identity);
  return events
    .filter((event) => event.aggregateType === 'approval_request' &&
      event.payload?.commandType === 'inventory_approval' && event.payload.request)
    .map((event) => event.payload.request);
}

/** Acknowledge the server-created approval request and remove only this actor's private intent. */
export async function acknowledgePendingOfflineInventoryApproval(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  requestId: string,
  receipt: SyncReceipt,
): Promise<void> {
  if (receipt.eventId !== requestId) {
    throw new Error('Inventory approval sync receipt does not match the pending request ID.');
  }
  await acknowledgeLocalSyncEventForIdentity(client, identity, receipt, true);
}
