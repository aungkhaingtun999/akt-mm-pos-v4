import type { Customer, CreditTransaction } from '../types/pos.ts';
import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';
import type { OpfsSqliteWorkerClient } from './opfs-sqlite-worker-client.ts';
import {
  acknowledgeLocalSyncEventForIdentity,
  commitLocalMutation,
  listPendingSyncEventsForIdentity,
} from './local-pos-database.ts';
import type { SyncEvent, SyncReceipt } from './offline-sync-contract.ts';

export type OfflineCustomerCommand =
  | { commandType: 'customer_create'; customer: Omit<Customer, 'id' | 'createdAt' | 'loyaltyPoints' | 'totalSpentMmk' | 'visitCount'> }
  | { commandType: 'customer_update'; customerId: string; patch: Partial<Pick<Customer, 'name' | 'phone' | 'address' | 'email' | 'notes' | 'creditLimitMmk'>> }
  | { commandType: 'customer_credit'; customerId: string; transaction: Omit<Pick<CreditTransaction, 'type' | 'amountMmk' | 'paymentChannel' | 'note'>, 'note'> & { note?: string; deltaSign?: 1 | -1 } };

export interface PendingOfflineCustomerCommand {
  eventId: string;
  tenantId: string;
  aggregateId: string;
  operation: 'create' | 'update';
  occurredAt: string;
  command: OfflineCustomerCommand;
}

function validateCommand(identity: TenantDatabaseIdentity, pending: PendingOfflineCustomerCommand): void {
  if (pending.tenantId !== identity.tenantId || !pending.eventId || !pending.aggregateId ||
      Number.isNaN(Date.parse(pending.occurredAt))) {
    throw new Error('Offline customer command identity or timestamp is invalid.');
  }
  const command = pending.command;
  if (command.commandType === 'customer_create') {
    const customer = command.customer;
    if (customer.tenantId !== identity.tenantId || !customer.name?.trim() || !customer.phone?.trim()) {
      throw new Error('Offline customer creation requires this tenant, a name, and a phone number.');
    }
  } else if (command.commandType === 'customer_update') {
    if (!command.customerId || !Object.keys(command.patch).length) {
      throw new Error('Offline customer update requires a customer ID and at least one supported field.');
    }
  } else if (command.commandType === 'customer_credit') {
    const tx = command.transaction;
    if (!command.customerId || !Number.isSafeInteger(tx.amountMmk) || tx.amountMmk <= 0 ||
        !['repayment', 'credit_sale', 'manual_adjustment'].includes(tx.type)) {
      throw new Error('Offline customer credit command is invalid.');
    }
  }
}

export async function queuePendingOfflineCustomerCommand(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  pending: PendingOfflineCustomerCommand,
): Promise<void> {
  validateCommand(identity, pending);
  const event: SyncEvent<PendingOfflineCustomerCommand> = {
    eventId: pending.eventId,
    tenantId: identity.tenantId,
    deviceId: identity.deviceId,
    actorId: identity.actorId,
    aggregateType: 'customer',
    aggregateId: pending.aggregateId,
    operation: pending.operation,
    baseRevision: 0,
    occurredAt: pending.occurredAt,
    schemaVersion: 1,
    payload: pending,
  };
  await commitLocalMutation(client, identity, event);
}

export async function listPendingOfflineCustomerCommands(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
): Promise<PendingOfflineCustomerCommand[]> {
  const events = await listPendingSyncEventsForIdentity<PendingOfflineCustomerCommand>(client, identity);
  return events
    .filter((event) => event.aggregateType === 'customer' &&
      event.payload?.command && ['customer_create', 'customer_update', 'customer_credit'].includes(event.payload.command.commandType))
    .map((event) => event.payload);
}

export async function acknowledgePendingOfflineCustomerCommand(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  eventId: string,
  receipt: SyncReceipt,
): Promise<void> {
  if (receipt.eventId !== eventId || receipt.tenantId !== identity.tenantId) {
    throw new Error('Customer sync receipt does not match the pending tenant/event identity.');
  }
  await acknowledgeLocalSyncEventForIdentity(client, identity, receipt, true);
}
