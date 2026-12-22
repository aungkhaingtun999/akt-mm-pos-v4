import type { ExpenseCategory, ExpenseRecord } from '../types/pos.ts';
import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';
import type { OpfsSqliteWorkerClient } from './opfs-sqlite-worker-client.ts';
import {
  acknowledgeLocalSyncEventForIdentity,
  commitLocalMutation,
  listPendingSyncEventsForIdentity,
} from './local-pos-database.ts';
import type { SyncEvent, SyncReceipt } from './offline-sync-contract.ts';

export interface PendingOfflineExpense {
  eventId: string;
  tenantId: string;
  aggregateId: string;
  occurredAt: string;
  expense: Pick<ExpenseRecord, 'category' | 'title' | 'amountMmk'> & { paidFromCashDrawer: false };
}

export function validatePendingOfflineExpense(identity: TenantDatabaseIdentity, pending: PendingOfflineExpense): void {
  if (pending.tenantId !== identity.tenantId || !pending.eventId || !pending.aggregateId ||
      Number.isNaN(Date.parse(pending.occurredAt)) || !pending.expense.title.trim() ||
      !Number.isSafeInteger(pending.expense.amountMmk) || pending.expense.amountMmk <= 0 ||
      pending.expense.paidFromCashDrawer !== false) {
    throw new Error('Offline expense must be tenant-scoped, valid, and non-cash-drawer.');
  }
}

export async function queuePendingOfflineExpense(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  pending: PendingOfflineExpense,
): Promise<void> {
  validatePendingOfflineExpense(identity, pending);
  const event: SyncEvent<PendingOfflineExpense> = {
    eventId: pending.eventId,
    tenantId: identity.tenantId,
    deviceId: identity.deviceId,
    actorId: identity.actorId,
    aggregateType: 'expense',
    aggregateId: pending.aggregateId,
    operation: 'create',
    baseRevision: 0,
    occurredAt: pending.occurredAt,
    schemaVersion: 1,
    payload: pending,
  };
  await commitLocalMutation(client, identity, event);
}

export async function listPendingOfflineExpenses(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
): Promise<PendingOfflineExpense[]> {
  const events = await listPendingSyncEventsForIdentity<PendingOfflineExpense>(client, identity);
  return events.filter((event) => event.aggregateType === 'expense' && event.payload?.expense)
    .map((event) => event.payload);
}

export async function acknowledgePendingOfflineExpense(
  client: OpfsSqliteWorkerClient,
  identity: TenantDatabaseIdentity,
  eventId: string,
  receipt: SyncReceipt,
): Promise<void> {
  if (receipt.eventId !== eventId || receipt.tenantId !== identity.tenantId) {
    throw new Error('Expense sync receipt does not match the pending tenant/event identity.');
  }
  await acknowledgeLocalSyncEventForIdentity(client, identity, receipt, true);
}
