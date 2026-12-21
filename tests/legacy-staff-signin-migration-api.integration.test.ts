import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import test from "node:test";
import { createStaffSignInId } from "../server/staff-signin-id.ts";

test("legacy Staff Sign-In ID migration is Super Admin-only, confirmed, tenant-scoped, and idempotent", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akt-legacy-signin-migration-"));
  const dataDir = path.join(tempDir, "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const portProbe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    portProbe.once("error", reject);
    portProbe.listen(0, "127.0.0.1", resolve);
  });
  const address = portProbe.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate an isolated test port.");
  const port = address.port;
  await new Promise<void>((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));

  process.env.AKT_MM_POS_TEST_MODE = "1";
  process.env.AKT_MM_POS_DATA_DIR = dataDir;
  process.env.AKT_MM_POS_PORT = String(port);
  process.env.NODE_ENV = "production";
  process.env.SESSION_SECRET = "legacy-signin-migration-integration-test-session-secret";
  process.env.AKT_MM_POS_SUPABASE_REQUIRED = "0";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_KEY;

  const [{ createInitialDatabase }, { hashPassword, signSessionToken }, { startServer }] = await Promise.all([
    import("../server/seed.ts"),
    import("../server/auth.ts"),
    import("../server.ts"),
  ]);

  const db = createInitialDatabase();
  const tenant = db.tenants[0];
  assert.ok(tenant, "seed tenant fixture must exist");
  const owner = db.staff.find((member) => member.tenantId === tenant.id && member.role === "store_owner");
  assert.ok(owner, "seed owner fixture must exist");

  const legacyPasswordHash = hashPassword("Legacy-Staff-Password-2026");
  const activeLegacy = {
    ...owner,
    id: "stf_legacy_active_migration_test",
    name: "Legacy Active Staff",
    email: "legacy-active@example.test",
    role: "cashier" as const,
    passwordHash: legacyPasswordHash,
    active: true,
    createdAt: "2026-12-01T00:00:00.000Z",
  };
  const inactiveLegacy = {
    ...activeLegacy,
    id: "stf_legacy_inactive_migration_test",
    name: "Legacy Inactive Staff",
    email: "legacy-inactive@example.test",
    active: false,
  };
  const preexistingTenantStaff = db.staff.filter((member) => member.tenantId === tenant.id);
  db.staffSignInIdentities = preexistingTenantStaff.map((member, index) => ({
    signInId: createStaffSignInId("OLD", String.fromCharCode(65 + index), index + 1),
    tenantId: tenant.id, staffId: member.id, status: "active" as const,
    formatVersion: 1, assignedAt: "2026-12-01T00:00:00.000Z",
  }));
  const originalMappingCount = db.staffSignInIdentities.length;
  db.staff.push(activeLegacy, inactiveLegacy);
  db.platformConfig.superAdminTotpEnabled = true;
  const originalStaffSnapshot = db.staff.filter((member) => member.tenantId === tenant.id).map((member) => ({
    id: member.id,
    passwordHash: member.passwordHash,
    tenantId: member.tenantId,
    email: member.email,
    active: member.active,
  }));
  const originalOrderCount = db.orders.length;
  const originalAuditCount = db.adminAuditLogs.length;
  fs.writeFileSync(path.join(dataDir, "kala-pos-db.json"), JSON.stringify(db, null, 2), "utf8");

  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    server = await startServer();
    if (!server.listening) {
      await new Promise<void>((resolve, reject) => {
        server!.once("listening", resolve);
        server!.once("error", reject);
      });
    }
    const baseUrl = `http://127.0.0.1:${port}`;
    const ownerToken = signSessionToken({
      id: owner.id,
      role: "store_owner",
      tenantId: tenant.id,
      name: owner.name,
      email: owner.email,
    });
    const superAdminToken = signSessionToken({
      id: "super_admin",
      role: "super_admin",
      name: "Integration Super Admin",
    }, true);
    const endpoint = `/api/platform/tenants/${encodeURIComponent(tenant.id)}/staff-sign-in-ids`;
    const request = async (method: "GET" | "POST", suffix: string, token: string, body?: Record<string, unknown>) => {
      const response = await fetch(`${baseUrl}${endpoint}/${suffix}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };

    const deniedPreview = await request("GET", "preview", ownerToken);
    assert.equal(deniedPreview.status, 403);
    const deniedMigration = await request("POST", "migrate", ownerToken, {
      reason: "Authorized reason for this migration",
      confirmationText: `ASSIGN SIGN-IN IDS ${tenant.id}`,
    });
    assert.equal(deniedMigration.status, 403);

    const preview = await request("GET", "preview", superAdminToken);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.totalStaff, originalStaffSnapshot.length);
    assert.equal(preview.body.eligibleForAssignment, 1);
    assert.equal(preview.body.inactiveSkipped, 1);

    const badReason = await request("POST", "migrate", superAdminToken, {
      reason: "short",
      confirmationText: `ASSIGN SIGN-IN IDS ${tenant.id}`,
    });
    assert.equal(badReason.status, 400);

    const badConfirmation = await request("POST", "migrate", superAdminToken, {
      reason: "Approved legacy identity migration for tenant",
      confirmationText: "ASSIGN SIGN-IN IDS WRONG-TENANT",
    });
    assert.equal(badConfirmation.status, 400);

    const afterRejectedRequests = JSON.parse(fs.readFileSync(path.join(dataDir, "kala-pos-db.json"), "utf8")) as {
      staffSignInIdentities: unknown[];
      adminAuditLogs: unknown[];
    };
    assert.equal(afterRejectedRequests.staffSignInIdentities.length, originalMappingCount);
    assert.equal(afterRejectedRequests.adminAuditLogs.length, originalAuditCount);

    // Two simultaneous confirmations must serialize: one assigns the ID,
    // the second reloads committed state and becomes an idempotent no-op.
    const concurrent = await Promise.all([1, 2].map(() => request("POST", "migrate", superAdminToken, {
      reason: "Approved legacy identity migration for tenant",
      confirmationText: `ASSIGN SIGN-IN IDS ${tenant.id}`,
    })));
    assert.ok(concurrent.every((result) => result.status === 200));
    assert.deepEqual(concurrent.map((result) => result.body.assignedCount).sort(), [0, 1]);
    const migrated = concurrent.find((result) => result.body.assignedCount === 1)!;
    assert.equal(migrated.status, 200);
    assert.equal(migrated.body.assignedCount, 1);
    const assignments = migrated.body.assignments as Array<{ staffId: string; signInId: string }>;
    assert.equal(assignments.length, 1);
    assert.ok(assignments.some((item) => item.staffId === activeLegacy.id));
    assert.ok(!assignments.some((item) => item.staffId === inactiveLegacy.id));
    for (const item of assignments) assert.match(item.signInId, /^[A-Z]{4}[0-9]{6}$/);

    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "kala-pos-db.json"), "utf8")) as {
      staff: Array<{ id: string; passwordHash?: string; tenantId: string; email: string; active: boolean }>;
      staffSignInIdentities: Array<{ staffId: string; tenantId: string; signInId: string; status: string }>;
      adminAuditLogs: Array<{ action: string; detail: string }>;
      orders: unknown[];
    };
    assert.equal(stored.staff.filter((member) => member.tenantId === tenant.id).length, originalStaffSnapshot.length);
    assert.equal(stored.orders.length, originalOrderCount);
    for (const before of originalStaffSnapshot) {
      const after = stored.staff.find((member) => member.id === before.id);
      assert.ok(after, `staff ${before.id} must remain present`);
      assert.equal(after.passwordHash, before.passwordHash);
      assert.equal(after.tenantId, before.tenantId);
      assert.equal(after.email, before.email);
      assert.equal(after.active, before.active);
    }
    assert.equal(stored.staffSignInIdentities.length, originalMappingCount + 1);
    assert.ok(stored.staffSignInIdentities.every((mapping) => mapping.tenantId === tenant.id && mapping.status === "active"));
    assert.equal(stored.adminAuditLogs.length, Math.min(100, originalAuditCount + 1));
    assert.ok(stored.adminAuditLogs.some((entry) => entry.action === "Legacy Staff Sign-In IDs Migrated"));

    const repeatPreview = await request("GET", "preview", superAdminToken);
    assert.equal(repeatPreview.status, 200);
    assert.equal(repeatPreview.body.eligibleForAssignment, 0);
    const auditCountAfterMigration = stored.adminAuditLogs.length;
    const repeated = await request("POST", "migrate", superAdminToken, {
      reason: "Repeat request verifies safe idempotent behavior",
      confirmationText: `ASSIGN SIGN-IN IDS ${tenant.id}`,
    });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.assignedCount, 0);
    const afterRepeat = JSON.parse(fs.readFileSync(path.join(dataDir, "kala-pos-db.json"), "utf8")) as {
      staffSignInIdentities: unknown[];
      adminAuditLogs: unknown[];
    };
    assert.equal(afterRepeat.staffSignInIdentities.length, originalMappingCount + 1);
    assert.equal(afterRepeat.adminAuditLogs.length, auditCountAfterMigration);
  } finally {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
    delete process.env.AKT_MM_POS_TEST_MODE;
    delete process.env.AKT_MM_POS_DATA_DIR;
    delete process.env.AKT_MM_POS_PORT;
    delete process.env.SESSION_SECRET;
  }
});
