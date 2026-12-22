import type { HeldTicket, KitchenStatus, Order, RestaurantTable } from '../types/pos.ts';
import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';
import type { OpfsSqliteWorkerClient } from './opfs-sqlite-worker-client.ts';
import {
  acknowledgeLocalSyncEventForIdentity,
  commitLocalMutation,
  listPendingSyncEventsForIdentity,
} from './local-pos-database.ts';
import type { SyncEvent, SyncReceipt } from './offline-sync-contract.ts';

export type OfflineFloorCommand =
  | { commandType: 'held_ticket_create'; ticket: Omit<HeldTicket, 'id' | 'createdAt'> }
  | { commandType: 'table_status'; tableId: string; baseStatus: RestaurantTable['status']; status: RestaurantTable['status'] }
  | { commandType: 'order_kitchen_status'; orderId: string; baseStatus: KitchenStatus; status: KitchenStatus };

export interface PendingOfflineFloorCommand {
  eventId: string;
  tenantId: string;
  aggregateId: string;
  operation: 'create' | 'update';
  occurredAt: string;
  command: OfflineFloorCommand;
}

export function validatePendingOfflineFloorCommand(
  identity: TenantDatabaseIdentity,
  pending: PendingOfflineFloorCommand,
): void {
  if (pending.tenantId !== identity.tenantId || !pending.eventId || !pending.aggregateId ||
      Number.isNaN(Date.parse(pending.occurredAt))) {
    throw new Error('Offline floor command identity or timestamp is invalid.');
  }
  if (pending.command.commandType === 'held_ticket_create') {
    const ticket = pending.command.ticket;
    if (ticket.tenantId !== identity.tenantId || !Array.isArray(ticket.items) || ticket.items.length === 0) {
      throw new Error('Offline held ticket must contain this tenant and at least one cart item.');
    }
  } else if (pending.command.commandType === 'table_status') {
    if (!pending.command.tableId || !['available', 'occupied', 'billing'].includes(pending.command.status) ||
        !['available', 'occupied', 'billing'].includes(pending.command.baseStatus)) {
      throw new Error('Offline table status command is invalid.');
    }
  } else if (!pending.command.orderId ||
      !['pending', 'preparing', 'ready', 'served'].includes(pending.command.status) ||
      !['pending', 'preparing', 'ready', 'served'].includes(pending.command.baseStatus)) {
    throw new Error('Offline kitchen status command is invalid.');
  }
}

export async function queuePendingOfflineFloorCommand(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  pending: PendingOfflineFloorCommand,
): Promise<void> {
  validatePendingOfflineFloorCommand(identity, pending);
  const event: SyncEvent<PendingOfflineFloorCommand> = {
    eventId: pending.eventId,
    tenantId: identity.tenantId,
    deviceId: identity.deviceId,
    actorId: identity.actorId,
    aggregateType: pending.command.commandType === 'held_ticket_create' ? 'held_ticket' : pending.command.commandType === 'table_status' ? 'table' : 'order',
    aggregateId: pending.aggregateId,
    operation: pending.operation,
    baseRevision: 0,
    occurredAt: pending.occurredAt,
    schemaVersion: 1,
    payload: pending,
  };
  await commitLocalMutation(client, identity, event);
}

export async function listPendingOfflineFloorCommands(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
): Promise<PendingOfflineFloorCommand[]> {
  const events = await listPendingSyncEventsForIdentity<PendingOfflineFloorCommand>(client, identity);
  return events.filter((event) =>
    (event.aggregateType === 'held_ticket' || event.aggregateType === 'table' || event.aggregateType === 'order') && event.payload?.command
  ).map((event) => event.payload);
}

export async function acknowledgePendingOfflineFloorCommand(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  eventId: string,
  receipt: SyncReceipt,
): Promise<void> {
  if (receipt.eventId !== eventId || receipt.tenantId !== identity.tenantId) {
    throw new Error('Floor sync receipt does not match the pending tenant/event identity.');
  }
  await acknowledgeLocalSyncEventForIdentity(client, identity, receipt, true);
}
