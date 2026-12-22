import type { PosDatabase, TenantSyncChange, OperatorRole } from '../src/types/pos.ts';

export interface AppendTenantSyncChangeInput {
  tenantId: string;
  eventId: string;
  aggregateType: TenantSyncChange['aggregateType'];
  aggregateId: string;
  operation: TenantSyncChange['operation'];
  actorId: string;
  actorRole: OperatorRole;
  occurredAt?: string;
  payload: unknown;
  payloadFingerprint?: string;
}

/** Append one server-accepted tenant change. Replaying an event ID is a no-op. */
export function appendTenantSyncChange(
  db: PosDatabase,
  input: AppendTenantSyncChangeInput,
): TenantSyncChange {
  if (!input.tenantId.trim() || !input.eventId.trim() || !input.aggregateId.trim() || !input.actorId.trim()) {
    throw new Error('Tenant sync change identity is incomplete.');
  }
  if (!Number.isFinite(Date.parse(input.occurredAt ?? new Date().toISOString()))) {
    throw new Error('Tenant sync change timestamp is invalid.');
  }
  if (!Array.isArray(db.tenantSyncChanges)) db.tenantSyncChanges = [];
  if (!db.tenantSyncRevisions || typeof db.tenantSyncRevisions !== 'object') db.tenantSyncRevisions = {};
  const existing = db.tenantSyncChanges.find(
    (change) => change.tenantId === input.tenantId && change.eventId === input.eventId,
  );
  if (existing) {
    const exactRetry =
      existing.aggregateType === input.aggregateType &&
      existing.aggregateId === input.aggregateId &&
      existing.operation === input.operation &&
      existing.actorId === input.actorId &&
      existing.actorRole === input.actorRole &&
      existing.occurredAt === (input.occurredAt || existing.occurredAt) &&
      existing.payloadFingerprint === input.payloadFingerprint &&
      JSON.stringify(existing.payload) === JSON.stringify(input.payload);
    if (!exactRetry) throw new Error('Tenant sync event ID was reused with different accepted change data.');
    return existing;
  }

  const currentRevision = db.tenantSyncRevisions[input.tenantId] ?? 0;
  if (!Number.isSafeInteger(currentRevision) || currentRevision < 0) {
    throw new Error('Stored tenant sync revision is invalid.');
  }
  const revision = currentRevision + 1;
  if (!Number.isSafeInteger(revision)) throw new Error('Tenant sync revision is out of range.');
  const change: TenantSyncChange = {
    tenantId: input.tenantId,
    revision,
    eventId: input.eventId,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    operation: input.operation,
    actorId: input.actorId,
    actorRole: input.actorRole,
    occurredAt: input.occurredAt || new Date().toISOString(),
    payload: structuredClone(input.payload),
    ...(input.payloadFingerprint ? { payloadFingerprint: input.payloadFingerprint } : {}),
  };
  db.tenantSyncRevisions[input.tenantId] = revision;
  db.tenantSyncChanges.push(change);
  return change;
}

export function readTenantSyncChanges(
  db: PosDatabase,
  tenantId: string,
  afterRevision: number,
  limit = 100,
): { changes: TenantSyncChange[]; nextCursor: number; latestRevision: number; hasMore: boolean } {
  if (!Number.isSafeInteger(afterRevision) || afterRevision < 0) {
    throw new Error('Sync cursor must be a non-negative safe integer.');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new Error('Sync page size must be between 1 and 200.');
  }
  const latestRevision = db.tenantSyncRevisions?.[tenantId] || 0;
  const ordered = (db.tenantSyncChanges || [])
    .filter((change) => change.tenantId === tenantId && change.revision > afterRevision)
    .sort((a, b) => a.revision - b.revision);
  const page = ordered.slice(0, limit);
  const nextCursor = page.length ? page[page.length - 1]!.revision : Math.max(afterRevision, latestRevision);
  return {
    changes: page.map((change) => structuredClone(change)),
    nextCursor,
    latestRevision,
    hasMore: ordered.length > page.length,
  };
}
