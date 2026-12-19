import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { StaffSignInIdentityOutboxSqliteService } from "../server/staff-signin-identity-outbox-sqlite.ts";

const migration = fs.readFileSync(path.join(process.cwd(), "db/staff-signin/005_staff_signin_identity_mapping_sqlite.sql"), "utf8");
const staffFixture = fs.readFileSync(path.join(process.cwd(), "tests/fixtures/staff-members-sqlite.sql"), "utf8");
const permissions = JSON.stringify({
  viewCostPrice: false, applyDiscount: false, processRefund: false,
  manageCatalog: false, closeShift: false, editSettings: false,
});
const assignedAt = "2026-12-19T00:00:00.000Z";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(staffFixture);
  db.exec(migration);
  db.exec(`
    CREATE TABLE operational_outbox (
      outbox_id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      aggregate_type TEXT NOT NULL,
      aggregate_id TEXT NOT NULL,
      request_id TEXT NOT NULL UNIQUE,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0)
    ) STRICT;
    CREATE INDEX operational_outbox_pending_idx
      ON operational_outbox (created_at, outbox_id) WHERE delivered_at IS NULL;
  `);
  db.prepare("INSERT INTO staff_members (id, tenant_id, name, email, role, password_hash, active, permissions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("stf_stable_001", "tenant-a", "Fixture Cashier", "cashier@example.test", "cashier", "$argon2id$do-not-sync-this-hash", 1, permissions, assignedAt);
  return { db, service: new StaffSignInIdentityOutboxSqliteService(db) };
}

test("identity assignment and allowlisted outbox event commit atomically", () => {
  const { db, service } = setup();
  try {
    const identity = service.assignAndEnqueue({
      operationId: "assign-operation-001", tenantId: "tenant-a",
      staffId: "stf_stable_001", signInId: "akta000014", assignedAt,
    });
    assert.equal(identity.staffId, "stf_stable_001");
    const events = service.listPending();
    assert.equal(events.length, 1);
    assert.equal(events[0]!.requestId, "staff-signin:assign-operation-001");
    assert.equal(events[0]!.eventType, "staff_signin_identity.changed");
    assert.deepEqual(events[0]!.payload, {
      eventVersion: 1, identityId: identity.identityId, signInId: "AKTA000014",
      tenantId: "tenant-a", staffId: "stf_stable_001", status: "active",
      formatVersion: 1, assignedAt, revokedAt: null,
    });
    const serialized = JSON.stringify(events[0]!.payload);
    assert.equal(serialized.includes("$argon2id$"), false);
    for (const forbidden of ["password", "passwordHash", "token", "secret", "privateKey", "email"]) {
      assert.equal(Object.keys(events[0]!.payload).some((key) => key.toLowerCase().includes(forbidden.toLowerCase())), false);
    }
    const staff = db.prepare("SELECT id, password_hash FROM staff_members WHERE id = ?").get("stf_stable_001") as { id: string; password_hash: string };
    assert.deepEqual({ ...staff }, { id: "stf_stable_001", password_hash: "$argon2id$do-not-sync-this-hash" });
  } finally { db.close(); }
});

test("repeating the same operation ID is idempotent and does not duplicate its event", () => {
  const { db, service } = setup();
  try {
    const input = { operationId: "same-operation", tenantId: "tenant-a", staffId: "stf_stable_001", signInId: "AKTA000014", assignedAt };
    const first = service.assignAndEnqueue(input);
    const retry = service.assignAndEnqueue(input);
    assert.equal(retry.identityId, first.identityId);
    assert.equal(service.listPending().length, 1);
    const count = db.prepare("SELECT COUNT(*) AS count FROM operational_outbox").get() as { count: number };
    assert.equal(count.count, 1);
  } finally { db.close(); }
});

test("reusing an operation ID for a different payload fails without partial writes", () => {
  const { db, service } = setup();
  try {
    service.assignAndEnqueue({ operationId: "operation-reused", tenantId: "tenant-a", staffId: "stf_stable_001", signInId: "AKTA000014", assignedAt });
    assert.throws(() => service.assignAndEnqueue({
      operationId: "operation-reused", tenantId: "tenant-a", staffId: "stf_stable_001",
      signInId: "AKTA000014", assignedAt: "2026-12-19T01:00:00.000Z",
    }), /operation ID was already used/u);
    assert.equal(service.listPending().length, 1);
    const mapping = db.prepare("SELECT assigned_at FROM staff_signin_identities WHERE staff_id = ?").get("stf_stable_001") as { assigned_at: string };
    assert.equal(mapping.assigned_at, assignedAt);
  } finally { db.close(); }
});

test("outbox insert failure rolls back the identity mapping in the same transaction", () => {
  const { db, service } = setup();
  try {
    db.exec("CREATE TRIGGER reject_signin_outbox BEFORE INSERT ON operational_outbox BEGIN SELECT RAISE(ABORT, 'simulated outbox failure'); END;");
    assert.throws(() => service.assignAndEnqueue({
      operationId: "rollback-operation", tenantId: "tenant-a", staffId: "stf_stable_001",
      signInId: "AKTA000014", assignedAt,
    }), /simulated outbox failure/u);
    const identities = db.prepare("SELECT COUNT(*) AS count FROM staff_signin_identities").get() as { count: number };
    const events = db.prepare("SELECT COUNT(*) AS count FROM operational_outbox").get() as { count: number };
    assert.equal(identities.count, 0);
    assert.equal(events.count, 0);
  } finally { db.close(); }
});

test("revocation and its sync event are atomic and retain the permanent mapping", () => {
  const { db, service } = setup();
  try {
    const assigned = service.assignAndEnqueue({
      operationId: "assign-before-revoke", tenantId: "tenant-a", staffId: "stf_stable_001",
      signInId: "AKTA000014", assignedAt,
    });
    const revokedAt = "2026-12-19T02:00:00.000Z";
    const revoked = service.revokeAndEnqueue({
      operationId: "revoke-operation", tenantId: "tenant-a", staffId: "stf_stable_001", revokedAt,
    });
    assert.equal(revoked.identityId, assigned.identityId);
    assert.equal(revoked.status, "revoked");
    assert.equal(revoked.revokedAt, revokedAt);
    const events = service.listPending();
    assert.equal(events.length, 2);
    const revocationEvent = events.find((event) => event.requestId === "staff-signin:revoke-operation");
    assert.ok(revocationEvent, "the revocation operation must have its own pending sync event");
    assert.equal(revocationEvent.payload.status, "revoked");
    assert.equal(revocationEvent.payload.revokedAt, revokedAt);
    assert.throws(() => db.prepare("DELETE FROM staff_signin_identities WHERE identity_id = ?").run(assigned.identityId), /permanent/u);
    const retained = db.prepare("SELECT COUNT(*) AS count FROM staff_signin_identities").get() as { count: number };
    assert.equal(retained.count, 1);
  } finally { db.close(); }
});

test("outbox refuses payloads with fields outside the strict sync allowlist", () => {
  const { db, service } = setup();
  try {
    service.assignAndEnqueue({
      operationId: "tamper-check", tenantId: "tenant-a", staffId: "stf_stable_001",
      signInId: "AKTA000014", assignedAt,
    });
    db.prepare("UPDATE operational_outbox SET payload_json = json_set(payload_json, '$.email', 'private@example.test')").run();
    assert.throws(() => service.listPending(), /unsupported fields/u);
  } finally { db.close(); }
});

test("invalid operation IDs and invalid Sign-In IDs fail closed", () => {
  const { db, service } = setup();
  try {
    assert.throws(() => service.assignAndEnqueue({
      operationId: "bad\u000aoperation", tenantId: "tenant-a", staffId: "stf_stable_001",
      signInId: "bad-id", assignedAt,
    }));
    assert.equal(service.listPending().length, 0);
    assert.throws(() => service.listPending(501), /1 to 500/u);
  } finally { db.close(); }
});


test("outbox assignment rejects a structurally valid but checksum-invalid Sign-In ID", () => {
  const { db, service } = setup();
  try {
    assert.throws(() => service.assignAndEnqueue({
      operationId: "bad-check-digit", tenantId: "tenant-a",
      staffId: "stf_stable_001", signInId: "AKTA000017", assignedAt,
    }), /MOD-10 check digit is invalid/u);
    assert.equal(service.listPending().length, 0);
    const count = db.prepare("SELECT COUNT(*) AS count FROM staff_signin_identities").get() as { count: number };
    assert.equal(count.count, 0);
  } finally { db.close(); }
});
