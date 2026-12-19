import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  StaffSignInIdentityConflictError,
  StaffSignInIdentitySqliteRepository,
} from "../server/staff-signin-identity-sqlite.ts";

const migration = fs.readFileSync(
  path.join(process.cwd(), "db/staff-signin/005_staff_signin_identity_mapping_sqlite.sql"),
  "utf8",
);
const staffFixture = fs.readFileSync(
  path.join(process.cwd(), "tests/fixtures/staff-members-sqlite.sql"),
  "utf8",
);
const defaultPermissions = JSON.stringify({
  viewCostPrice: false,
  applyDiscount: false,
  processRefund: false,
  manageCatalog: false,
  closeShift: false,
  editSettings: false,
});

function createRepository() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(staffFixture);
  db.exec(migration);
  const repository = new StaffSignInIdentitySqliteRepository(db);
  const insert = db.prepare(
    "INSERT INTO staff_members (id, tenant_id, name, email, role, password_hash, active, permissions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insert.run("stf_stable_001", "tenant-a", "Fixture Cashier", "cashier@example.test", "cashier", "$argon2id$fixture-hash-A", 1, defaultPermissions, "2026-01-01T00:00:00.000Z");
  insert.run("stf_stable_002", "tenant-b", "Other Tenant", "cashier@example.test", "cashier", "$argon2id$fixture-hash-B", 1, defaultPermissions, "2026-01-01T00:00:00.000Z");
  insert.run("stf_disabled_003", "tenant-a", "Disabled Cashier", "disabled@example.test", "cashier", "$argon2id$fixture-hash-C", 0, defaultPermissions, "2026-01-01T00:00:00.000Z");
  return { db, repository };
}

const timestamp = "2026-12-19T00:00:00.000Z";

test("assigns mapping to an existing staff row without changing primary ID or password hash", () => {
  const { db, repository } = createRepository();
  try {
    const before = db.prepare("SELECT * FROM staff_members WHERE id = ?").get("stf_stable_001");
    const mapping = repository.assign({ signInId: "akta000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp });
    const after = db.prepare("SELECT * FROM staff_members WHERE id = ?").get("stf_stable_001");
    assert.ok(before);
    assert.ok(after);
    assert.equal(mapping.signInId, "AKTA000014");
    assert.equal(mapping.staffId, "stf_stable_001");
    assert.equal(after.id, before.id);
    assert.equal(after.password_hash, before.password_hash);
    const staffCount = db.prepare("SELECT COUNT(*) AS count FROM staff_members").get() as { count: number };
    assert.equal(staffCount.count, 3);
  } finally { db.close(); }
});

test("email and Sign-In ID resolve to the same internal staff ID and password hash", () => {
  const { db, repository } = createRepository();
  try {
    repository.assign({ signInId: "AKTA000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp });
    const email = repository.resolve(" CASHIER@EXAMPLE.TEST ", "tenant-a");
    const signIn = repository.resolve("akta000014", "tenant-a");
    assert.equal(email.length, 1);
    assert.equal(signIn.length, 1);
    assert.equal(email[0]!.id, "stf_stable_001");
    assert.equal(signIn[0]!.id, "stf_stable_001");
    assert.equal(email[0]!.passwordHash, "$argon2id$fixture-hash-A");
    assert.equal(signIn[0]!.passwordHash, "$argon2id$fixture-hash-A");
  } finally { db.close(); }
});

test("strict Sign-In ID resolver accepts only a mapped ID and never email fallback", () => {
  const { db, repository } = createRepository();
  try {
    repository.assign({ signInId: "AKTA000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp });
    const resolved = repository.resolveBySignInId(" akta000014 ", "tenant-a");
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]!.id, "stf_stable_001");
    assert.equal(resolved[0]!.identity?.signInId, "AKTA000014");
    assert.deepEqual(repository.resolveBySignInId("cashier@example.test", "tenant-a"), []);
    assert.deepEqual(repository.resolveBySignInId("AKTA00001", "tenant-a"), []);
    assert.deepEqual(repository.resolveBySignInId("AKTA000014", "tenant-b"), []);
    assert.deepEqual(repository.resolveBySignInId("AKTA000014", " "), []);
    assert.deepEqual(repository.resolveBySignInId("AKTA000017", "tenant-a"), []);
    assert.deepEqual(repository.resolve("AKTA000017", "tenant-a"), []);
  } finally { db.close(); }
});

test("repository refuses a same-named identity table without the composite Staff foreign key", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(`
      CREATE TABLE staff_members (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL,
        email TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT,
        active INTEGER NOT NULL, permissions_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE staff_signin_identities (
        identity_id TEXT PRIMARY KEY, sign_in_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
        staff_id TEXT NOT NULL, status TEXT NOT NULL, format_version INTEGER NOT NULL,
        assigned_at TEXT NOT NULL, revoked_at TEXT
      );
    `);
    assert.throws(() => new StaffSignInIdentitySqliteRepository(db), /tenant_id and staff_id/u);
  } finally { db.close(); }
});

test("tenant scoping prevents cross-tenant resolution", () => {
  const { db, repository } = createRepository();
  try {
    repository.assign({ signInId: "AKTA000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp });
    assert.deepEqual(repository.resolve("cashier@example.test", "tenant-c"), []);
    assert.deepEqual(repository.resolve("AKTA000014", "tenant-b"), []);
    const tenantB = repository.resolve("cashier@example.test", "tenant-b");
    assert.equal(tenantB.length, 1);
    assert.equal(tenantB[0]!.id, "stf_stable_002");
  } finally { db.close(); }
});

test("exact assignment retry is idempotent and a different ID cannot overwrite mapping", () => {
  const { db, repository } = createRepository();
  try {
    const input = { signInId: "AKTA000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp };
    const first = repository.assign(input);
    const retry = repository.assign(input);
    assert.equal(retry.identityId, first.identityId);
    assert.throws(() => repository.assign({ ...input, signInId: "AKTA000022" }),
      (error: unknown) => error instanceof StaffSignInIdentityConflictError && error.code === "IDENTITY_ALREADY_ASSIGNED");
    const mappingCount = db.prepare("SELECT COUNT(*) AS count FROM staff_signin_identities").get() as { count: number };
    assert.equal(mappingCount.count, 1);
  } finally { db.close(); }
});

test("duplicate Sign-In ID fails closed and failed assignment leaves no partial row", () => {
  const { db, repository } = createRepository();
  try {
    repository.assign({ signInId: "AKTA000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp });
    assert.throws(() => repository.assign({ signInId: "AKTA000014", tenantId: "tenant-b", staffId: "stf_stable_002", assignedAt: timestamp }),
      (error: unknown) => error instanceof StaffSignInIdentityConflictError && error.code === "SIGN_IN_ID_ALREADY_USED");
    const mappingCount = db.prepare("SELECT COUNT(*) AS count FROM staff_signin_identities").get() as { count: number };
    assert.equal(mappingCount.count, 1);
    const resolved = repository.resolve("AKTA000014");
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]!.id, "stf_stable_001");
  } finally { db.close(); }
});

test("cross-tenant staff binding and inactive staff assignment fail closed", () => {
  const { db, repository } = createRepository();
  try {
    assert.throws(() => repository.assign({ signInId: "AKTB000021", tenantId: "tenant-b", staffId: "stf_stable_001", assignedAt: timestamp }),
      (error: unknown) => error instanceof StaffSignInIdentityConflictError && error.code === "STAFF_NOT_FOUND");
    assert.throws(() => repository.assign({ signInId: "AKTC000038", tenantId: "tenant-a", staffId: "stf_disabled_003", assignedAt: timestamp }),
      (error: unknown) => error instanceof StaffSignInIdentityConflictError && error.code === "STAFF_INACTIVE");
    const mappingCount = db.prepare("SELECT COUNT(*) AS count FROM staff_signin_identities").get() as { count: number };
    assert.equal(mappingCount.count, 0);
  } finally { db.close(); }
});

test("revocation is permanent, blocks Sign-In ID lookup, and cannot be reversed or deleted", () => {
  const { db, repository } = createRepository();
  try {
    const assigned = repository.assign({ signInId: "AKTA000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp });
    const revoked = repository.revoke({ tenantId: "tenant-a", staffId: "stf_stable_001", revokedAt: "2026-12-19T01:00:00.000Z" });
    assert.equal(revoked.status, "revoked");
    assert.equal(repository.resolve("AKTA000014").length, 0);
    assert.equal(repository.resolve("cashier@example.test", "tenant-a")[0].id, "stf_stable_001");
    assert.throws(() => repository.assign({ signInId: "AKTA000022", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp }),
      (error: unknown) => error instanceof StaffSignInIdentityConflictError && error.code === "IDENTITY_ALREADY_ASSIGNED");
    assert.throws(() => db.prepare("DELETE FROM staff_signin_identities WHERE identity_id = ?").run(assigned.identityId), /permanent/u);
    assert.throws(() => db.prepare("UPDATE staff_signin_identities SET status = 'active', revoked_at = NULL WHERE identity_id = ?").run(assigned.identityId), /immutable/u);
  } finally { db.close(); }
});

test("malformed ID-like values do not fall through to email lookup", () => {
  const { db, repository } = createRepository();
  try {
    repository.assign({ signInId: "AKTA000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp });
    for (const identifier of ["AKTA00001", "AKTA000017X", "AKT-000017", "1234567890"]) {
      assert.deepEqual(repository.resolve(identifier), []);
    }
  } finally { db.close(); }
});

test("mapping identity columns cannot be rewritten after assignment", () => {
  const { db, repository } = createRepository();
  try {
    const mapping = repository.assign({ signInId: "AKTA000014", tenantId: "tenant-a", staffId: "stf_stable_001", assignedAt: timestamp });
    assert.throws(() => db.prepare("UPDATE staff_signin_identities SET staff_id = 'stf_stable_002' WHERE identity_id = ?").run(mapping.identityId), /immutable/u);
    assert.throws(() => db.prepare("UPDATE staff_signin_identities SET sign_in_id = 'AKTA000022' WHERE identity_id = ?").run(mapping.identityId), /immutable/u);
  } finally { db.close(); }
});

test("failed post-insert constraint rolls back the complete identity assignment transaction", () => {
  const { db, repository } = createRepository();
  try {
    db.exec(
      "CREATE TRIGGER force_identity_insert_failure AFTER INSERT ON staff_signin_identities BEGIN SELECT RAISE(ABORT, 'forced test failure'); END;",
    );
    assert.throws(() => repository.assign({
      signInId: "AKTA000014", tenantId: "tenant-a",
      staffId: "stf_stable_001", assignedAt: timestamp,
    }), /forced test failure/u);
    const afterFailure = db.prepare("SELECT COUNT(*) AS count FROM staff_signin_identities").get() as { count: number };
    assert.equal(afterFailure.count, 0);

    db.exec("DROP TRIGGER force_identity_insert_failure;");
    const retry = repository.assign({
      signInId: "AKTA000014", tenantId: "tenant-a",
      staffId: "stf_stable_001", assignedAt: timestamp,
    });
    assert.equal(retry.signInId, "AKTA000014");
  } finally { db.close(); }
});

test("identity mapping survives SQLite close and reopen without changing staff identity", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "staff-signin-identity-"));
  const file = path.join(directory, "identity.sqlite");
  let db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(
      staffFixture,
    );
    db.exec(migration);
    db.prepare(
      "INSERT INTO staff_members (id, tenant_id, name, email, role, password_hash, active, permissions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("stf_restart_001", "tenant-restart", "Restart Fixture", "restart@example.test", "cashier",
      "$argon2id$restart-hash", 1, defaultPermissions, timestamp);
    const firstRepository = new StaffSignInIdentitySqliteRepository(db);
    firstRepository.assign({
      signInId: "AKTR000017", tenantId: "tenant-restart",
      staffId: "stf_restart_001", assignedAt: timestamp,
    });
    db.close();

    db = new DatabaseSync(file);
    db.exec("PRAGMA foreign_keys = ON;");
    const reopenedRepository = new StaffSignInIdentitySqliteRepository(db);
    const resolved = reopenedRepository.resolve("AKTR000017", "tenant-restart");
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]!.id, "stf_restart_001");
    assert.equal(resolved[0]!.passwordHash, "$argon2id$restart-hash");
    const integrity = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    assert.equal(integrity.integrity_check, "ok");
  } finally {
    try { db.close(); } catch { /* already closed */ }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("synthetic StaffMember schema prevents changing internal ID or tenant binding", () => {
  const { db } = createRepository();
  try {
    assert.throws(() => db.prepare(
      "UPDATE staff_members SET id = 'stf_replaced' WHERE id = 'stf_stable_001'",
    ).run(), /immutable/u);
    assert.throws(() => db.prepare(
      "UPDATE staff_members SET tenant_id = 'tenant-b' WHERE id = 'stf_stable_001'",
    ).run(), /immutable/u);
    const original = db.prepare(
      "SELECT id, tenant_id, password_hash FROM staff_members WHERE id = ?",
    ).get("stf_stable_001") as { id: string; tenant_id: string; password_hash: string };
    assert.deepEqual({ ...original }, {
      id: "stf_stable_001",
      tenant_id: "tenant-a",
      password_hash: "$argon2id$fixture-hash-A",
    });
  } finally { db.close(); }
});

test("synthetic StaffMember schema enforces case-insensitive email uniqueness per tenant", () => {
  const { db } = createRepository();
  try {
    assert.throws(() => db.prepare(
      "INSERT INTO staff_members (id, tenant_id, name, email, role, password_hash, active, permissions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("stf_duplicate_email", "tenant-a", "Duplicate Email", " CASHIER@example.test ", "cashier",
      "$argon2id$other", 1, defaultPermissions, timestamp), /UNIQUE constraint failed/u);
    const sameEmailOtherTenant = db.prepare(
      "INSERT INTO staff_members (id, tenant_id, name, email, role, password_hash, active, permissions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("stf_other_tenant_email", "tenant-c", "Other Tenant Email", "cashier@example.test", "cashier",
      "$argon2id$other-tenant", 1, defaultPermissions, timestamp);
    assert.equal(Number(sameEmailOtherTenant.changes), 1);
  } finally { db.close(); }
});


test("synthetic POS history foreign keys remain bound to the original staff ID after Sign-In ID assignment and revocation", () => {
  const { db, repository } = createRepository();
  try {
    db.exec(`
      CREATE TABLE orders (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        cashier_id TEXT,
        refunded_by TEXT,
        cashier_name_snapshot TEXT NOT NULL,
        FOREIGN KEY (tenant_id, cashier_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        FOREIGN KEY (tenant_id, refunded_by) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE refund_events (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        refunded_by TEXT NOT NULL,
        refunded_by_name_snapshot TEXT NOT NULL,
        FOREIGN KEY (tenant_id, refunded_by) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        FOREIGN KEY (order_id) REFERENCES orders (id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE shifts (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        cashier_id TEXT,
        cashier_name_snapshot TEXT NOT NULL,
        FOREIGN KEY (tenant_id, cashier_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE credit_transactions (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        recorded_by_staff_id TEXT,
        recorded_by_name_snapshot TEXT NOT NULL,
        FOREIGN KEY (tenant_id, recorded_by_staff_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE item_ledger (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        actor_staff_id TEXT,
        actor_name_snapshot TEXT NOT NULL,
        FOREIGN KEY (tenant_id, actor_staff_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE expenses (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        recorded_by_staff_id TEXT,
        recorded_by_name_snapshot TEXT NOT NULL,
        FOREIGN KEY (tenant_id, recorded_by_staff_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE inventory_approval_requests (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        maker_id TEXT NOT NULL,
        checker_id TEXT,
        maker_name_snapshot TEXT NOT NULL,
        checker_name_snapshot TEXT,
        FOREIGN KEY (tenant_id, maker_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        FOREIGN KEY (tenant_id, checker_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE admin_audit_logs (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT,
        actor_staff_id TEXT,
        actor_name_snapshot TEXT NOT NULL,
        actor_role_snapshot TEXT NOT NULL,
        FOREIGN KEY (tenant_id, actor_staff_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        subject_staff_id TEXT NOT NULL,
        FOREIGN KEY (tenant_id, subject_staff_id) REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
    `);

    db.exec(`
      INSERT INTO orders VALUES ('ord-history-1', 'tenant-a', 'stf_stable_001', 'stf_stable_001', 'Fixture Cashier');
      INSERT INTO refund_events VALUES ('ref-history-1', 'tenant-a', 'ord-history-1', 'stf_stable_001', 'Fixture Cashier');
      INSERT INTO shifts VALUES ('shift-history-1', 'tenant-a', 'stf_stable_001', 'Fixture Cashier');
      INSERT INTO credit_transactions VALUES ('credit-history-1', 'tenant-a', 'stf_stable_001', 'Fixture Cashier');
      INSERT INTO item_ledger VALUES ('ledger-history-1', 'tenant-a', 'stf_stable_001', 'Fixture Cashier');
      INSERT INTO expenses VALUES ('expense-history-1', 'tenant-a', 'stf_stable_001', 'Fixture Cashier');
      INSERT INTO inventory_approval_requests VALUES ('approval-history-1', 'tenant-a', 'stf_stable_001', 'stf_stable_001', 'Fixture Cashier', 'Fixture Cashier');
      INSERT INTO admin_audit_logs VALUES ('audit-history-1', 'tenant-a', 'stf_stable_001', 'Fixture Cashier', 'cashier');
      INSERT INTO sessions VALUES ('session-history-1', 'tenant-a', 'stf_stable_001');
    `);

    const historyTables = [
      "orders",
      "refund_events",
      "shifts",
      "credit_transactions",
      "item_ledger",
      "expenses",
      "inventory_approval_requests",
      "admin_audit_logs",
      "sessions",
    ];
    const before = historyTables.map((table) => ({
      table,
      row: db.prepare(`SELECT * FROM ${table} ORDER BY id`).get(),
    }));

    const staffBefore = db.prepare(
      "SELECT id, tenant_id, password_hash FROM staff_members WHERE id = ?",
    ).get("stf_stable_001") as { id: string; tenant_id: string; password_hash: string };
    repository.assign({
      signInId: "AKTA000014",
      tenantId: "tenant-a",
      staffId: "stf_stable_001",
      assignedAt: timestamp,
    });
    repository.revoke({
      tenantId: "tenant-a",
      staffId: "stf_stable_001",
      revokedAt: "2026-12-19T02:00:00.000Z",
    });

    const after = historyTables.map((table) => ({
      table,
      row: db.prepare(`SELECT * FROM ${table} ORDER BY id`).get(),
    }));
    assert.deepEqual(after, before);

    const staffAfter = db.prepare(
      "SELECT id, tenant_id, password_hash FROM staff_members WHERE id = ?",
    ).get("stf_stable_001") as { id: string; tenant_id: string; password_hash: string };
    assert.deepEqual({ ...staffAfter }, { ...staffBefore });

    assert.throws(() => db.prepare(
      "UPDATE staff_members SET id = 'stf_new_internal_id' WHERE id = 'stf_stable_001'",
    ).run(), /immutable/u);
    assert.throws(() => db.prepare(
      "DELETE FROM staff_members WHERE id = 'stf_stable_001' AND tenant_id = 'tenant-a'",
    ).run(), /FOREIGN KEY constraint failed/u);

    assert.throws(() => db.prepare(
      "INSERT INTO orders (id, tenant_id, cashier_id, refunded_by, cashier_name_snapshot) VALUES (?, ?, ?, ?, ?)",
    ).run("ord-cross-tenant", "tenant-b", "stf_stable_001", null, "Fixture Cashier"),
      /FOREIGN KEY constraint failed/u);

    const session = db.prepare(
      "SELECT subject_staff_id FROM sessions WHERE id = ?",
    ).get("session-history-1") as { subject_staff_id: string };
    assert.equal(session.subject_staff_id, "stf_stable_001");
    assert.equal(repository.resolve("AKTA000014", "tenant-a").length, 0);
    assert.equal(repository.resolve("cashier@example.test", "tenant-a")[0]!.id, "stf_stable_001");
    assert.equal(Number((db.prepare("PRAGMA foreign_key_check").all() as unknown[]).length), 0);
  } finally { db.close(); }
});


test("SQLite assignment rejects a structurally valid but checksum-invalid Sign-In ID", () => {
  const { db, repository } = createRepository();
  try {
    assert.throws(() => repository.assign({
      signInId: "AKTA000017", tenantId: "tenant-a", staffId: "stf_stable_001",
      assignedAt: timestamp,
    }), /MOD-10 check digit is invalid/u);
    const count = db.prepare("SELECT COUNT(*) AS count FROM staff_signin_identities").get() as { count: number };
    assert.equal(count.count, 0);
  } finally { db.close(); }
});
