import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isStaffSignInCheckDigitValid, normalizeStaffSignInId } from "./staff-signin-id.ts";
import type { StaffPermissions } from "../src/types/pos.ts";

export interface StaffSignInIdentityRow {
  identityId: string;
  signInId: string;
  tenantId: string;
  staffId: string;
  status: "active" | "revoked";
  formatVersion: number;
  assignedAt: string;
  revokedAt: string | null;
}

export interface StaffSignInResolvedStaff {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  role: string;
  passwordHash: string | null;
  active: boolean;
  permissions: StaffPermissions;
  createdAt: string;
  identity: StaffSignInIdentityRow | null;
}

export interface AssignStaffSignInIdentityInput {
  signInId: string;
  tenantId: string;
  staffId: string;
  assignedAt: string;
  formatVersion?: number;
}

export type StaffSignInIdentityConflictCode =
  | "STAFF_NOT_FOUND"
  | "STAFF_INACTIVE"
  | "IDENTITY_ALREADY_ASSIGNED"
  | "SIGN_IN_ID_ALREADY_USED"
  | "INVALID_SIGN_IN_ID"
  | "INVALID_INPUT";

export class StaffSignInIdentityConflictError extends Error {
  readonly code: StaffSignInIdentityConflictCode;

  constructor(code: StaffSignInIdentityConflictCode, message: string) {
    super(message);
    this.name = "StaffSignInIdentityConflictError";
    this.code = code;
  }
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


function parsePermissions(value: unknown): StaffPermissions {
  if (typeof value !== "string") throw new Error("Staff permissions JSON is missing.");
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error("Staff permissions JSON is invalid."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Staff permissions JSON must be an object.");
  }
  const record = parsed as Record<string, unknown>;
  const required = ["viewCostPrice", "applyDiscount", "processRefund", "manageCatalog", "closeShift", "editSettings"];
  if (required.some((key) => typeof record[key] !== "boolean")) {
    throw new Error("Staff permissions JSON is incomplete.");
  }
  for (const [key, item] of Object.entries(record)) {
    if (key !== "viewCostPrice" && key !== "applyDiscount" && key !== "processRefund"
      && key !== "manageCatalog" && key !== "requestCatalogChanges"
      && key !== "approveCatalogChanges" && key !== "closeShift" && key !== "editSettings") {
      throw new Error("Staff permissions JSON contains an unsupported permission.");
    }
    if (typeof item !== "boolean") throw new Error("Staff permission values must be boolean.");
  }
  return record as unknown as StaffPermissions;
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

/**
 * Isolated SQLite identity repository. Requires the future normalized
 * staff_members table and migration 005. It is not wired into server.ts.
 * It never creates or updates a StaffMember row.
 */
export class StaffSignInIdentitySqliteRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    const fk = this.db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
    if (fk.foreign_keys !== 1) {
      throw new Error("SQLite foreign key enforcement must be enabled.");
    }
    const table = this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'staff_signin_identities'",
    ).get();
    if (!table) throw new Error("staff_signin_identities schema is not installed.");

    // Fail closed if a caller points this repository at a similarly named but
    // incomplete table or one without the required tenant-scoped Staff FK.
    const identityColumns = this.db.prepare(
      "PRAGMA table_info('staff_signin_identities')",
    ).all() as Array<{ name: string }>;
    const requiredIdentityColumns = [
      "identity_id", "sign_in_id", "tenant_id", "staff_id", "status",
      "format_version", "assigned_at", "revoked_at",
    ];
    const actualIdentityColumns = new Set(identityColumns.map((column) => column.name));
    if (requiredIdentityColumns.some((column) => !actualIdentityColumns.has(column))) {
      throw new Error("staff_signin_identities schema is incomplete.");
    }

    const staffTable = this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'staff_members'",
    ).get();
    if (!staffTable) throw new Error("staff_members schema is not installed.");

    const staffColumns = this.db.prepare(
      "PRAGMA table_info('staff_members')",
    ).all() as Array<{ name: string }>;
    const actualStaffColumns = new Set(staffColumns.map((column) => column.name));
    if (["id", "tenant_id", "name", "email", "role", "password_hash", "active", "permissions_json", "created_at"].some((column) => !actualStaffColumns.has(column))) {
      throw new Error("staff_members schema is incomplete for identity resolution.");
    }

    const foreignKeys = this.db.prepare(
      "PRAGMA foreign_key_list('staff_signin_identities')",
    ).all() as Array<{ table: string; from: string; to: string }>;
    const hasTenantScopedStaffForeignKey =
      foreignKeys.some((key) => key.table === "staff_members" && key.from === "tenant_id" && key.to === "tenant_id")
      && foreignKeys.some((key) => key.table === "staff_members" && key.from === "staff_id" && key.to === "id");
    if (!hasTenantScopedStaffForeignKey) {
      throw new Error("staff_signin_identities must reference staff_members by tenant_id and staff_id.");
    }
  }

  assign(input: AssignStaffSignInIdentityInput): StaffSignInIdentityRow {
    const signInId = normalizeStaffSignInId(input.signInId);
    const tenantId = input.tenantId.trim();
    const staffId = input.staffId.trim();
    const formatVersion = input.formatVersion ?? 1;

    if (!signInId || !isStaffSignInCheckDigitValid(signInId)) {
      throw new StaffSignInIdentityConflictError("INVALID_SIGN_IN_ID", "Sign-In ID structure or MOD-10 check digit is invalid.");
    }
    if (!tenantId || !staffId || formatVersion !== 1 || !Number.isFinite(Date.parse(input.assignedAt))) {
      throw new StaffSignInIdentityConflictError("INVALID_INPUT", "Tenant, staff, format version, and assignment timestamp are required.");
    }

    return withImmediateTransaction(this.db, () => {
      const staff = this.db.prepare(
        "SELECT id, tenant_id, active FROM staff_members WHERE tenant_id = ? AND id = ?",
      ).get(tenantId, staffId) as { id: string; tenant_id: string; active: number } | undefined;

      if (!staff) {
        throw new StaffSignInIdentityConflictError("STAFF_NOT_FOUND", "The exact tenant-scoped staff identity does not exist.");
      }
      if (staff.active !== 1) {
        throw new StaffSignInIdentityConflictError("STAFF_INACTIVE", "A Sign-In ID cannot be initially assigned to inactive staff.");
      }

      const existing = this.db.prepare(
        "SELECT * FROM staff_signin_identities WHERE tenant_id = ? AND staff_id = ?",
      ).get(tenantId, staffId) as Record<string, unknown> | undefined;

      if (existing) {
        if (existing.sign_in_id === signInId && existing.status === "active") return mapIdentity(existing);
        throw new StaffSignInIdentityConflictError(
          "IDENTITY_ALREADY_ASSIGNED",
          "This staff identity already has a permanent Sign-In ID mapping; reissue requires a separate reviewed workflow.",
        );
      }

      const used = this.db.prepare(
        "SELECT identity_id FROM staff_signin_identities WHERE sign_in_id = ?",
      ).get(signInId);
      if (used) {
        throw new StaffSignInIdentityConflictError("SIGN_IN_ID_ALREADY_USED", "This Sign-In ID has already been assigned and cannot be reused.");
      }

      const identityId = randomUUID();
      this.db.prepare(
        "INSERT INTO staff_signin_identities (identity_id, sign_in_id, tenant_id, staff_id, status, format_version, assigned_at, revoked_at) VALUES (?, ?, ?, ?, 'active', ?, ?, NULL)",
      ).run(identityId, signInId, tenantId, staffId, formatVersion, input.assignedAt);

      const created = this.db.prepare(
        "SELECT * FROM staff_signin_identities WHERE identity_id = ?",
      ).get(identityId) as Record<string, unknown>;
      return mapIdentity(created);
    });
  }

  revoke(input: { tenantId: string; staffId: string; revokedAt: string }): StaffSignInIdentityRow {
    const tenantId = input.tenantId.trim();
    const staffId = input.staffId.trim();
    if (!tenantId || !staffId || !Number.isFinite(Date.parse(input.revokedAt))) {
      throw new StaffSignInIdentityConflictError("INVALID_INPUT", "Tenant, staff, and revocation timestamp are required.");
    }

    return withImmediateTransaction(this.db, () => {
      const existing = this.db.prepare(
        "SELECT * FROM staff_signin_identities WHERE tenant_id = ? AND staff_id = ?",
      ).get(tenantId, staffId) as Record<string, unknown> | undefined;
      if (!existing) {
        throw new StaffSignInIdentityConflictError("STAFF_NOT_FOUND", "No Sign-In ID mapping exists for this staff identity.");
      }
      if (existing.status === "revoked") return mapIdentity(existing);

      this.db.prepare(
        "UPDATE staff_signin_identities SET status = 'revoked', revoked_at = ? WHERE identity_id = ? AND status = 'active'",
      ).run(input.revokedAt, String(existing.identity_id));
      const updated = this.db.prepare(
        "SELECT * FROM staff_signin_identities WHERE identity_id = ?",
      ).get(String(existing.identity_id)) as Record<string, unknown>;
      return mapIdentity(updated);
    });
  }

  /**
   * Resolves only a Sign-In ID. This is the strict entry point for the
   * Sign-In-ID-only login flow; email addresses and malformed values never
   * fall back to another identity lookup path.
   */
  resolveBySignInId(signInIdInput: string, tenantId?: string): StaffSignInResolvedStaff[] {
    const signInId = normalizeStaffSignInId(signInIdInput);
    if (!signInId || !isStaffSignInCheckDigitValid(signInId)) return [];
    const tenant = tenantId?.trim() ?? null;
    if (tenantId !== undefined && !tenant) return [];

    const rows = this.db.prepare(
      "SELECT s.id, s.tenant_id, s.name, s.email, s.role, s.password_hash, s.active, s.permissions_json, s.created_at, i.identity_id, i.sign_in_id, i.status AS identity_status, i.format_version, i.assigned_at, i.revoked_at FROM staff_members s JOIN staff_signin_identities i ON i.tenant_id = s.tenant_id AND i.staff_id = s.id WHERE i.sign_in_id = ? AND i.status = 'active' AND (? IS NULL OR s.tenant_id = ?) ORDER BY s.id",
    ).all(signInId, tenant, tenant) as Array<Record<string, unknown>>;

    // The database has a UNIQUE constraint, but still fail closed if a
    // damaged or hand-built test database returns ambiguous results.
    if (rows.length !== 1) return [];
    const row = rows[0]!;
    return [{
      id: String(row.id),
      tenantId: String(row.tenant_id),
      name: String(row.name),
      email: String(row.email),
      role: String(row.role),
      passwordHash: row.password_hash === null ? null : String(row.password_hash),
      active: row.active === 1,
      permissions: parsePermissions(row.permissions_json),
      createdAt: String(row.created_at),
      identity: mapIdentity({
        identity_id: row.identity_id, sign_in_id: row.sign_in_id,
        tenant_id: row.tenant_id, staff_id: row.id, status: row.identity_status,
        format_version: row.format_version, assigned_at: row.assigned_at,
        revoked_at: row.revoked_at,
      }),
    }];
  }

  resolve(identifier: string, tenantId?: string): StaffSignInResolvedStaff[] {
    const value = identifier.trim();
    if (!value) return [];
    const signInId = normalizeStaffSignInId(value);
    const tenant = tenantId?.trim() ?? null;

    if (signInId) {
      if (!isStaffSignInCheckDigitValid(signInId)) return [];
      const rows = this.db.prepare(
        "SELECT s.id, s.tenant_id, s.name, s.email, s.role, s.password_hash, s.active, s.permissions_json, s.created_at, i.identity_id, i.sign_in_id, i.status AS identity_status, i.format_version, i.assigned_at, i.revoked_at FROM staff_members s JOIN staff_signin_identities i ON i.tenant_id = s.tenant_id AND i.staff_id = s.id WHERE i.sign_in_id = ? AND i.status = 'active' AND (? IS NULL OR s.tenant_id = ?) ORDER BY s.id",
      ).all(signInId, tenant, tenant) as Array<Record<string, unknown>>;
      return rows.map((row) => ({
        id: String(row.id),
        tenantId: String(row.tenant_id),
        name: String(row.name),
        email: String(row.email),
        role: String(row.role),
        passwordHash: row.password_hash === null ? null : String(row.password_hash),
        active: row.active === 1,
        permissions: parsePermissions(row.permissions_json),
        createdAt: String(row.created_at),
        identity: mapIdentity({
          identity_id: row.identity_id, sign_in_id: row.sign_in_id,
          tenant_id: row.tenant_id, staff_id: row.id, status: row.identity_status,
          format_version: row.format_version, assigned_at: row.assigned_at,
          revoked_at: row.revoked_at,
        }),
      }));
    }

    if (!value.includes("@")) return [];
    const rows = this.db.prepare(
      "SELECT s.id, s.tenant_id, s.name, s.email, s.role, s.password_hash, s.active, s.permissions_json, s.created_at FROM staff_members s WHERE lower(trim(s.email)) = lower(?) AND (? IS NULL OR s.tenant_id = ?) ORDER BY s.id",
    ).all(value, tenant, tenant) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      name: String(row.name),
      email: String(row.email),
      role: String(row.role),
      passwordHash: row.password_hash === null ? null : String(row.password_hash),
      active: row.active === 1,
      permissions: parsePermissions(row.permissions_json),
      createdAt: String(row.created_at),
      identity: null,
    }));
  }
}
