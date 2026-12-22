export type SyncAggregateType =
  | 'order'
  | 'stock_movement'
  | 'product'
  | 'customer'
  | 'shift'
  | 'expense'
  | 'staff'
  | 'table'
  | 'approval_request'
  | 'customer_credit'
  | 'held_ticket';

export type SyncOperation = 'create' | 'update' | 'delete';

export interface SyncEvent<TPayload = unknown> {
  eventId: string;
  tenantId: string;
  deviceId: string;
  actorId: string;
  aggregateType: SyncAggregateType;
  aggregateId: string;
  operation: SyncOperation;
  baseRevision: number;
  occurredAt: string;
  schemaVersion: number;
  payload: TPayload;
}

export type OutboxStatus = 'pending' | 'in_flight' | 'acknowledged';

export interface OutboxEntry<TPayload = unknown> {
  event: SyncEvent<TPayload>;
  status: OutboxStatus;
  attempts: number;
  lastAttemptAt: string | null;
  acknowledgedRevision: number | null;
}

export interface SyncReceipt {
  eventId: string;
  tenantId: string;
  acceptedRevision: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function requiredText(value: unknown, label: string, maxLength = 160): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`${label} is required and must be at most ${maxLength} characters.`);
  }
}

export function validateSyncEvent(event: SyncEvent): void {
  if (!event || typeof event !== 'object') throw new Error('Sync event is required.');
  if (!UUID_PATTERN.test(event.eventId)) throw new Error('Sync event ID must be a UUID.');
  requiredText(event.tenantId, 'Tenant ID');
  requiredText(event.deviceId, 'Device ID');
  requiredText(event.actorId, 'Actor ID');
  requiredText(event.aggregateId, 'Aggregate ID');
  if (!['order', 'stock_movement', 'product', 'customer', 'shift', 'expense', 'staff', 'table', 'approval_request', 'customer_credit', 'held_ticket'].includes(event.aggregateType)) {
    throw new Error('Unsupported sync aggregate type.');
  }
  if (!['create', 'update', 'delete'].includes(event.operation)) {
    throw new Error('Unsupported sync operation.');
  }
  if (!Number.isSafeInteger(event.baseRevision) || event.baseRevision < 0) {
    throw new Error('Base revision must be a non-negative safe integer.');
  }
  if (typeof event.occurredAt !== 'string' || Number.isNaN(Date.parse(event.occurredAt))) {
    throw new Error('Sync event timestamp must be a valid date.');
  }
  if (!Number.isSafeInteger(event.schemaVersion) || event.schemaVersion !== 1) {
    throw new Error('Unsupported sync event schema version.');
  }
  if (event.payload === undefined) throw new Error('Sync event payload is required.');
  try {
    const serialized = JSON.stringify(event.payload);
    if (serialized === undefined) throw new Error('not serializable');
  } catch {
    throw new Error('Sync event payload must be JSON serializable.');
  }
}

export function createOutboxEntry<TPayload>(event: SyncEvent<TPayload>): OutboxEntry<TPayload> {
  validateSyncEvent(event);
  return {
    event: structuredClone(event),
    status: 'pending',
    attempts: 0,
    lastAttemptAt: null,
    acknowledgedRevision: null,
  };
}

export function markOutboxAttempt<TPayload>(
  entry: OutboxEntry<TPayload>,
  attemptedAt: string,
): OutboxEntry<TPayload> {
  if (entry.status === 'acknowledged') {
    throw new Error('Acknowledged outbox entries cannot be sent again.');
  }
  if (Number.isNaN(Date.parse(attemptedAt))) throw new Error('Attempt timestamp must be valid.');
  return {
    ...entry,
    status: 'in_flight',
    attempts: entry.attempts + 1,
    lastAttemptAt: attemptedAt,
  };
}

export function acknowledgeOutboxEntry<TPayload>(
  entry: OutboxEntry<TPayload>,
  receipt: SyncReceipt,
): OutboxEntry<TPayload> {
  if (receipt.eventId !== entry.event.eventId || receipt.tenantId !== entry.event.tenantId) {
    throw new Error('Sync receipt does not match the outbox event and tenant.');
  }
  if (!Number.isSafeInteger(receipt.acceptedRevision) ||
      receipt.acceptedRevision <= entry.event.baseRevision) {
    throw new Error('Accepted revision must advance beyond the event base revision.');
  }
  if (entry.status === 'acknowledged') {
    if (entry.acknowledgedRevision !== receipt.acceptedRevision) {
      throw new Error('Conflicting acknowledgement received for an already acknowledged event.');
    }
    return entry;
  }
  return { ...entry, status: 'acknowledged', acknowledgedRevision: receipt.acceptedRevision };
}

export function returnOutboxEntryToPending<TPayload>(
  entry: OutboxEntry<TPayload>,
): OutboxEntry<TPayload> {
  if (entry.status === 'acknowledged') {
    throw new Error('Acknowledged outbox entries cannot return to pending.');
  }
  return { ...entry, status: 'pending' };
}
