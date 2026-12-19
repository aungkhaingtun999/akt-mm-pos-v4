import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  createFreshPosSqliteDatabase,
  inspectPosSqliteDatabase,
} from "../server/pos-sqlite-foundation.ts";
import { StaffSignInIdentitySqliteRepository } from "../server/staff-signin-identity-sqlite.ts";

const staffFixture = fs.readFileSync(
  path.join(process.cwd(), "tests/fixtures/staff-members-sqlite.sql"),
  "utf8",
);
const identityMigration = fs.readFileSync(
  path.join(process.cwd(), "db/staff-signin/005_staff_signin_identity_mapping_sqlite.sql"),
  "utf8",
);
const permissions = JSON.stringify({
  viewCostPrice: false,
  applyDiscount: false,
  processRefund: false,
  manageCatalog: false,
  closeShift: false,
  editSettings: false,
});
const assignedAt = "2026-12-19T00:00:00.000Z";

function sqlString(value: string): string {
  return `'${value.replace(/'/gu, "''")}'`;
}

test("synthetic SQLite backup and restore preserves staff identity, Sign-In mapping, and linked history", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "akt-pos-sqlite-restore-"));
  const sourcePath = path.join(directory, "source.sqlite");
  const backupPath = path.join(directory, "backup.sqlite");
  const restoredPath = path.join(directory, "restored.sqlite");
  let source: DatabaseSync | undefined;
  let restored: DatabaseSync | undefined;

  try {
    source = createFreshPosSqliteDatabase(sourcePath);
    source.exec("PRAGMA foreign_keys = ON;");
    source.exec(staffFixture);
    source.exec(identityMigration);
    source.prepare(
      "INSERT INTO staff_members (id, tenant_id, name, email, role, password_hash, active, permissions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      "stf_restore_001",
      "tenant-restore",
      "Restore Fixture",
      "restore@example.test",
      "cashier",
      "$argon2id$restore-fixture-hash",
      1,
      permissions,
      assignedAt,
    );

    source.exec(`
      CREATE TABLE orders (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        cashier_id TEXT NOT NULL,
        order_total TEXT NOT NULL,
        FOREIGN KEY (tenant_id, cashier_id)
          REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        subject_staff_id TEXT NOT NULL,
        FOREIGN KEY (tenant_id, subject_staff_id)
          REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
      CREATE TABLE audit_logs (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        actor_staff_id TEXT NOT NULL,
        actor_name_snapshot TEXT NOT NULL,
        FOREIGN KEY (tenant_id, actor_staff_id)
          REFERENCES staff_members (tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
      ) STRICT;
    `);
    source.exec(`
      INSERT INTO orders VALUES ('ord-restore-001', 'tenant-restore', 'stf_restore_001', '12500.00');
      INSERT INTO sessions VALUES ('session-restore-001', 'tenant-restore', 'stf_restore_001');
      INSERT INTO audit_logs VALUES ('audit-restore-001', 'tenant-restore', 'stf_restore_001', 'Restore Fixture');
    `);

    const repository = new StaffSignInIdentitySqliteRepository(source);
    repository.assign({
      signInId: "AKTR000017",
      tenantId: "tenant-restore",
      staffId: "stf_restore_001",
      assignedAt,
    });

    source.prepare(
      "INSERT INTO operational_outbox (outbox_id, event_type, aggregate_type, aggregate_id, request_id, payload_json, created_at, delivered_at, attempt_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      "outbox-pending-001", "staff.identity.assigned", "staff", "stf_restore_001",
      "request-restore-001", JSON.stringify({ staffId: "stf_restore_001", signInId: "AKTR000017" }),
      assignedAt, null, 0,
    );
    source.prepare(
      "INSERT INTO operational_outbox (outbox_id, event_type, aggregate_type, aggregate_id, request_id, payload_json, created_at, delivered_at, attempt_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      "outbox-delivered-001", "staff.identity.audit", "staff", "stf_restore_001",
      "request-restore-002", JSON.stringify({ staffId: "stf_restore_001", outcome: "recorded" }),
      assignedAt, "2026-12-19T00:01:00.000Z", 1,
    );

    const sourceHealth = inspectPosSqliteDatabase(source);
    assert.equal(sourceHealth.applicationId, "akt-mm-pos");
    assert.equal(sourceHealth.schemaVersion, 1);
    assert.equal(sourceHealth.foreignKeysEnabled, true);
    assert.equal(sourceHealth.journalMode.toLowerCase(), "wal");
    assert.equal(sourceHealth.pendingOutboxCount, 1);

    // VACUUM INTO creates a consistent standalone backup, including committed WAL data.
    // The destination is a new file inside this disposable test directory only.
    source.exec(`VACUUM INTO ${sqlString(backupPath)};`);
    assert.equal(fs.existsSync(backupPath), true);
    assert.ok(fs.statSync(backupPath).size > 0);

    // Restore into a second, previously absent disposable file without overwriting.
    fs.copyFileSync(backupPath, restoredPath, fs.constants.COPYFILE_EXCL);
    assert.ok(fs.statSync(restoredPath).size > 0);

    // VACUUM INTO produces a portable standalone DELETE-journal image.
    // Restore then re-enables the operational WAL durability settings.
    assert.throws(
      () => source!.exec(`VACUUM INTO ${sqlString(backupPath)};`),
      /already exists|file exists|cannot open/iu,
    );

    source.close();
    source = undefined;

    restored = new DatabaseSync(restoredPath, { enableForeignKeyConstraints: true });
    restored.exec("PRAGMA foreign_keys = ON;");
    restored.exec("PRAGMA journal_mode = WAL;");
    restored.exec("PRAGMA synchronous = FULL;");
    restored.exec("PRAGMA busy_timeout = 5000;");
    const restoredHealth = inspectPosSqliteDatabase(restored);
    assert.deepEqual(restoredHealth, sourceHealth);
    const restoredPending = restored.prepare(
      "SELECT outbox_id, request_id, payload_json, delivered_at, attempt_count FROM operational_outbox WHERE outbox_id = ?",
    ).get("outbox-pending-001") as {
      outbox_id: string; request_id: string; payload_json: string;
      delivered_at: string | null; attempt_count: number;
    };
    assert.deepEqual({ ...restoredPending }, {
      outbox_id: "outbox-pending-001",
      request_id: "request-restore-001",
      payload_json: JSON.stringify({ staffId: "stf_restore_001", signInId: "AKTR000017" }),
      delivered_at: null,
      attempt_count: 0,
    });
    const restoredDelivered = restored.prepare(
      "SELECT delivered_at, attempt_count FROM operational_outbox WHERE outbox_id = ?",
    ).get("outbox-delivered-001") as { delivered_at: string; attempt_count: number };
    assert.deepEqual({ ...restoredDelivered }, {
      delivered_at: "2026-12-19T00:01:00.000Z",
      attempt_count: 1,
    });

    const restoredRepository = new StaffSignInIdentitySqliteRepository(restored);
    const resolved = restoredRepository.resolve("AKTR000017", "tenant-restore");
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]!.id, "stf_restore_001");
    assert.equal(resolved[0]!.tenantId, "tenant-restore");
    assert.equal(resolved[0]!.passwordHash, "$argon2id$restore-fixture-hash");
    assert.equal(resolved[0]!.identity?.status, "active");

    const order = restored.prepare(
      "SELECT cashier_id, order_total FROM orders WHERE id = ?",
    ).get("ord-restore-001") as { cashier_id: string; order_total: string };
    assert.deepEqual({ ...order }, {
      cashier_id: "stf_restore_001",
      order_total: "12500.00",
    });
    const session = restored.prepare(
      "SELECT subject_staff_id FROM sessions WHERE id = ?",
    ).get("session-restore-001") as { subject_staff_id: string };
    assert.equal(session.subject_staff_id, "stf_restore_001");
    const audit = restored.prepare(
      "SELECT actor_staff_id, actor_name_snapshot FROM audit_logs WHERE id = ?",
    ).get("audit-restore-001") as { actor_staff_id: string; actor_name_snapshot: string };
    assert.deepEqual({ ...audit }, {
      actor_staff_id: "stf_restore_001",
      actor_name_snapshot: "Restore Fixture",
    });

    const integrity = restored.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    assert.equal(integrity.integrity_check, "ok");
    assert.deepEqual(restored.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(Number((restored.prepare(
      "SELECT COUNT(*) AS count FROM staff_signin_identities",
    ).get() as { count: number }).count), 1);

  } finally {
    try { source?.close(); } catch { /* best-effort cleanup */ }
    try { restored?.close(); } catch { /* best-effort cleanup */ }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
