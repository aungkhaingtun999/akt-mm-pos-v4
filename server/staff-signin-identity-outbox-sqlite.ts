import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeStaffSignInId } from "./staff-signin-id.ts";
import {
  StaffSignInIdentityConflictError,
  type StaffSignInIdentityRow,
} from "./staff-signin-identity-sqlite.ts";

export interface StaffSignInIdentityOutboxInput {
  operationId: string;
  tenantId: string;
  staffId: string;
  signInId: string;
  formatVersion?: number;
  assignedAt: string;
}

export interface StaffSignInIdentityOutboxEvent {
  outboxId: string;
  requestId: string;
  eventType: "staff_signin_identity.changed";
  aggregateId: string;
  payload: {
    eventVersion: 1;
    identityId: string;
    signInId: string;
    tenantId: string;
    staffId: string;
    status: "active" | "revoked";
    formatVersion: number;
    assignedAt: string;
    revokedAt: string | null;
  };
  createdAt: string;
}

function withImmediateTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = work();
    db.exec("COMMIT;");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch { /* preserve original error */ }
    throw error;
  }
}

function mapIdentity(row: Record<string, unknown>): StaffSignInIdentityRow {
  return {
    identityId: String(row.identity_id),
    signInId: String(row.sign_in_id),
    tenantId: String(row.tenant_id),
    staffId: String(row.staff_id),
    status: row.status as "active" | "revoked",
    formatVersion: Number(row.format_version),
    assignedAt: String(row.assigned_at),
    revokedAt: row.revoked_at === null ? null : String(row.revoked_at),
  };
}

function assertOutboxSchema(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info('operational_outbox')").all() as Array<{ name: string }>;
  const actual = new Set(columns.map((column) => column.name));
  const required = ["outbox_id", "event_type", "aggregate_type", "aggregate_id", "request_id", "payload_json", "created_at", "delivered_at", "attempt_count"];
  if (required.some((column) => !actual.has(column))) {
    throw new Error("The versioned operational_outbox schema is missing or incomplete.");
  }
}

function validateOperationId(value: string): string {
  const operationId = typeof value === "string" ? value.trim() : "";
  if (!operationId || operationId.length > 128 || /[\\u0000-\\u001f\\u007f]/u.test(operationId)) {
    throw new StaffSignInIdentityConflictError("INVALID_INPUT", "A stable, non-empty operation ID (maximum 128 characters) is required.");
  }
  return `staff-signin:${operationId}`;
}

function toEventPayload(identity: StaffSignInIdentityRow) {
  return {
    eventVersion: 1 as const,
    identityId: identity.identityId,
    signInId: identity.signInId,
    tenantId: identity.tenantId,
    staffId: identity.staffId,
    status: identity.status,
    formatVersion: identity.formatVersion,
    assignedAt: identity.assignedAt,
    revokedAt: identity.revokedAt,
  };
}

/**
 * Test-stage SQLite service. Identity mutation and its allowlisted sync event
 * are committed in one SQLite transaction. This class does not send network
 * requests and must not be wired to live routes until the dispatcher is reviewed.
 */
export class StaffSignInIdentityOutboxSqliteService {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    const fk = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
    if (fk.foreign_keys !== 1) throw new Error("SQLite foreign key enforcement must be enabled.");
    assertOutboxSchema(db);
    const identityTable = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'staff_signin_identities'").get();
    const staffTable = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'staff_members'").get();
    if (!identityTable || !staffTable) throw new Error("Staff and Sign-In identity schemas must be installed first.");
  }

  assignAndEnqueue(input: StaffSignInIdentityOutboxInput): StaffSignInIdentityRow {
    const requestId = validateOperationId(input.operationId);
    const signInId = normalizeStaffSignInId(input.signInId);
    const tenantId = input.tenantId.trim();
    const staffId = input.staffId.trim();
    const formatVersion = input.formatVersion ?? 1;
    if (!signInId) throw new StaffSignInIdentityConflictError("INVALID_SIGN_IN_ID", "Sign-In ID structure is invalid.");
    if (!tenantId || !staffId || formatVersion !== 1 || !Number.isFinite(Date.parse(input.assignedAt))) {
      throw new StaffSignInIdentityConflictError("INVALID_INPUT", "Tenant, staff, format version, and assignment timestamp are required.");
    }

    return withImmediateTransaction(this.db, () => {
      const staff = this.db.prepare("SELECT id, active FROM staff_members WHERE tenant_id = ? AND id = ?").get(tenantId, staffId) as { id: string; active: number } | undefined;
      if (!staff) throw new StaffSignInIdentityConflictError("STAFF_NOT_FOUND", "The exact tenant-scoped staff identity does not exist.");
      if (staff.active !== 1) throw new StaffSignInIdentityConflictError("STAFF_INACTIVE", "A Sign-In ID cannot be assigned to inactive staff.");

      let identity = this.db.prepare("SELECT * FROM staff_signin_identities WHERE tenant_id = ? AND staff_id = ?").get(tenantId, staffId) as Record<string, unknown> | undefined;
      if (identity) {
        if (identity.sign_in_id !== signInId || identity.status !== "active") {
          throw new StaffSignInIdentityConflictError("IDENTITY_ALREADY_ASSIGNED", "This staff identity already has a permanent Sign-In ID mapping.");
        }
      } else {
        const used = this.db.prepare("SELECT identity_id FROM staff_signin_identities WHERE sign_in_id = ?").get(signInId);
        if (used) throw new StaffSignInIdentityConflictError("SIGN_IN_ID_ALREADY_USED", "This Sign-In ID has already been assigned and cannot be reused.");
        const identityId = randomUUID();
        this.db.prepare("INSERT INTO staff_signin_identities (identity_id, sign_in_id, tenant_id, staff_id, status, format_version, assigned_at, revoked_at) VALUES (?, ?, ?, ?, 'active', ?, ?, NULL)")
          .run(identityId, signInId, tenantId, staffId, formatVersion, input.assignedAt);
        identity = this.db.prepare("SELECT * FROM staff_signin_identities WHERE identity_id = ?").get(identityId) as Record<string, unknown>;
      }

      const mapped = mapIdentity(identity);
      this.enqueue(mapped, requestId);
      return mapped;
    });
  }

  revokeAndEnqueue(input: { operationId: string; tenantId: string; staffId: string; revokedAt: string }): StaffSignInIdentityRow {
    const requestId = validateOperationId(input.operationId);
    const tenantId = input.tenantId.trim();
    const staffId = input.staffId.trim();
    if (!tenantId || !staffId || !Number.isFinite(Date.parse(input.revokedAt))) {
      throw new StaffSignInIdentityConflictError("INVALID_INPUT", "Tenant, staff, and revocation timestamp are required.");
    }

    return withImmediateTransaction(this.db, () => {
      const existing = this.db.prepare("SELECT * FROM staff_signin_identities WHERE tenant_id = ? AND staff_id = ?").get(tenantId, staffId) as Record<string, unknown> | undefined;
      if (!existing) throw new StaffSignInIdentityConflictError("STAFF_NOT_FOUND", "No Sign-In ID mapping exists for this staff identity.");
      if (existing.status === "active") {
        this.db.prepare("UPDATE staff_signin_identities SET status = 'revoked', revoked_at = ? WHERE identity_id = ? AND status = 'active'")
          .run(input.revokedAt, String(existing.identity_id));
      }
      const updated = this.db.prepare("SELECT * FROM staff_signin_identities WHERE identity_id = ?").get(String(existing.identity_id)) as Record<string, unknown>;
      const mapped = mapIdentity(updated);
      this.enqueue(mapped, requestId);
      return mapped;
    });
  }

  /** Pending events are returned oldest-first; a future sender must use requestId for remote idempotency. */
  listPending(limit = 100): StaffSignInIdentityOutboxEvent[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new TypeError("Outbox limit must be an integer from 1 to 500.");
    const rows = this.db.prepare("SELECT * FROM operational_outbox WHERE delivered_at IS NULL AND event_type = 'staff_signin_identity.changed' AND aggregate_type = 'staff_signin_identity' ORDER BY created_at, outbox_id LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      let payload: unknown;
      try { payload = JSON.parse(String(row.payload_json)); } catch { throw new Error("Staff Sign-In outbox payload is corrupt; refusing to dispatch."); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Staff Sign-In outbox payload is invalid.");
      return {
        outboxId: String(row.outbox_id),
        requestId: String(row.request_id),
        eventType: "staff_signin_identity.changed",
        aggregateId: String(row.aggregate_id),
        payload: payload as StaffSignInIdentityOutboxEvent["payload"],
        createdAt: String(row.created_at),
      };
    });
  }

  private enqueue(identity: StaffSignInIdentityRow, requestId: string): void {
    const eventType = "staff_signin_identity.changed";
    const aggregateType = "staff_signin_identity";
    const aggregateId = identity.identityId;
    const payloadJson = JSON.stringify(toEventPayload(identity));
    const existing = this.db.prepare("SELECT event_type, aggregate_type, aggregate_id, payload_json FROM operational_outbox WHERE request_id = ?").get(requestId) as Record<string, unknown> | undefined;
    if (existing) {
      if (existing.event_type !== eventType || existing.aggregate_type !== aggregateType || existing.aggregate_id !== aggregateId || existing.payload_json !== payloadJson) {
        throw new StaffSignInIdentityConflictError("INVALID_INPUT", "The operation ID was already used for a different identity event.");
      }
      return;
    }
    this.db.prepare("INSERT INTO operational_outbox (outbox_id, event_type, aggregate_type, aggregate_id, request_id, payload_json, created_at, delivered_at, attempt_count) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0)")
      .run(randomUUID(), eventType, aggregateType, aggregateId, requestId, payloadJson, new Date().toISOString());
  }
}
