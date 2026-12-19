import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { StaffSignInIdentitySqliteRepository } from "../server/staff-signin-identity-sqlite.ts";
import { authenticateStaffBySignInId } from "../server/staff-signin-login-sqlite.ts";

const migration = fs.readFileSync(
  path.join(process.cwd(), "db/staff-signin/005_staff_signin_identity_mapping_sqlite.sql"), "utf8",
);
const staffFixture = fs.readFileSync(
  path.join(process.cwd(), "tests/fixtures/staff-members-sqlite.sql"), "utf8",
);
const permissions = JSON.stringify({
  viewCostPrice: false, applyDiscount: true, processRefund: false,
  manageCatalog: false, closeShift: false, editSettings: false,
});
const assignedAt = "2026-12-19T00:00:00.000Z";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(staffFixture);
  db.exec(migration);
  db.prepare(
    "INSERT INTO staff_members (id, tenant_id, name, email, role, password_hash, active, permissions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run("staff-original-id-001", "tenant-a", "Test Cashier", "cashier@example.test",
    "cashier", "$argon2id$existing-hash", 1, permissions, assignedAt);
  const repository = new StaffSignInIdentitySqliteRepository(db);
  repository.assign({
    signInId: "AKTA000014", tenantId: "tenant-a", staffId: "staff-original-id-001", assignedAt,
  });
  return { db, repository };
}

const verify = (password: string, hash: string) =>
  password === "correct-password" && hash === "$argon2id$existing-hash";

test("Sign-In ID login returns existing StaffMember.id and never exposes password hash", () => {
  const { db, repository } = setup();
  try {
    const result = authenticateStaffBySignInId({
      repository, signInId: "akta000017", password: "correct-password", tenantId: "tenant-a",
      verifyPassword: verify,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.user.id, "staff-original-id-001");
    assert.equal(result.user.tenantId, "tenant-a");
    assert.equal(result.user.role, "cashier");
    assert.equal(result.user.permissions.applyDiscount, true);
    assert.equal("passwordHash" in result.user, false);
    const row = db.prepare("SELECT id, password_hash FROM staff_members WHERE id = ?")
      .get("staff-original-id-001") as { id: string; password_hash: string };
    assert.equal(row.id, "staff-original-id-001");
    assert.equal(row.password_hash, "$argon2id$existing-hash");
  } finally { db.close(); }
});

test("wrong password fails and never returns an authenticated user", () => {
  const { db, repository } = setup();
  try {
    const result = authenticateStaffBySignInId({
      repository, signInId: "AKTA000014", password: "wrong-password", tenantId: "tenant-a",
      verifyPassword: verify,
    });
    assert.deepEqual(result, { ok: false, reason: "INVALID_CREDENTIALS" });
  } finally { db.close(); }
});

test("email and malformed identifiers cannot fall back to email authentication", () => {
  const { db, repository } = setup();
  try {
    for (const signInId of ["cashier@example.test", "AKTA00001", "not-an-id"]) {
      const result = authenticateStaffBySignInId({
        repository, signInId, password: "correct-password", tenantId: "tenant-a",
        verifyPassword: verify,
      });
      assert.equal(result.ok, false);
    }
  } finally { db.close(); }
});

test("revoked identity is rejected even when the staff password remains valid", () => {
  const { db, repository } = setup();
  try {
    repository.revoke({ tenantId: "tenant-a", staffId: "staff-original-id-001", revokedAt: assignedAt });
    const result = authenticateStaffBySignInId({
      repository, signInId: "AKTA000014", password: "correct-password", tenantId: "tenant-a",
      verifyPassword: verify,
    });
    assert.deepEqual(result, { ok: false, reason: "IDENTITY_NOT_FOUND" });
  } finally { db.close(); }
});

test("inactive staff is rejected after a previously active identity is disabled", () => {
  const { db, repository } = setup();
  try {
    db.prepare("UPDATE staff_members SET active = 0 WHERE id = ?").run("staff-original-id-001");
    const result = authenticateStaffBySignInId({
      repository, signInId: "AKTA000014", password: "correct-password", tenantId: "tenant-a",
      verifyPassword: verify,
    });
    assert.deepEqual(result, { ok: false, reason: "STAFF_INACTIVE" });
  } finally { db.close(); }
});

test("tenant mismatch and missing tenant context fail closed", () => {
  const { db, repository } = setup();
  try {
    const wrongTenant = authenticateStaffBySignInId({
      repository, signInId: "AKTA000014", password: "correct-password", tenantId: "tenant-b",
      verifyPassword: verify,
    });
    const blankTenant = authenticateStaffBySignInId({
      repository, signInId: "AKTA000014", password: "correct-password", tenantId: " ",
      verifyPassword: verify,
    });
    assert.deepEqual(wrongTenant, { ok: false, reason: "IDENTITY_NOT_FOUND" });
    assert.deepEqual(blankTenant, { ok: false, reason: "IDENTITY_NOT_FOUND" });
  } finally { db.close(); }
});
