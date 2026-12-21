import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import test from "node:test";
import { createStaffSignInId } from "../server/staff-signin-id.ts";

test("staff Sign-In ID API authenticates the existing staff identity without changing it", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akt-staff-login-api-"));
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
  process.env.SESSION_SECRET = "staff-signin-api-integration-test-session-secret";
  process.env.AKT_MM_POS_SUPABASE_REQUIRED = "0";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_KEY;

  const [{ createInitialDatabase }, { hashPassword, verifySessionToken }, { startServer }] = await Promise.all([
    import("../server/seed.ts"),
    import("../server/auth.ts"),
    import("../server.ts"),
  ]);

  const db = createInitialDatabase();
  const originalStaff = db.staff.find((member) => member.id === "stf_mm_cashier");
  assert.ok(originalStaff, "seed cashier fixture must exist");
  const originalStaffId = originalStaff.id;
  const originalEmail = originalStaff.email;
  const owner = db.staff.find((member) => member.id === "stf_mm_owner");
  assert.ok(owner, "seed store owner fixture must exist");
  const ownerPassword = "Integration-Only-Owner-Password-2026";
  const ownerHash = hashPassword(ownerPassword);
  owner.passwordHash = ownerHash;
  const ownerSignInId = createStaffSignInId("OWN", "A", 2);
  const targetStaff = db.staff.find((member) => member.id === "stf_mm_mgr");
  assert.ok(targetStaff, "seed manager fixture must exist");
  const targetStaffId = targetStaff.id;
  const targetStaffPassword = "Integration-Only-Manager-Password-2026";
  targetStaff.passwordHash = hashPassword(targetStaffPassword);
  const password = "Integration-Only-Strong-Password-2026";
  const originalHash = hashPassword(password);
  originalStaff.passwordHash = originalHash;
  db.staffSignInIdentities = [{
    signInId: "AKTA000014",
    tenantId: originalStaff.tenantId,
    staffId: originalStaff.id,
    status: "active",
    formatVersion: 1,
    assignedAt: "2026-12-19T00:00:00.000Z",
  }, {
    signInId: ownerSignInId, tenantId: owner.tenantId, staffId: owner.id,
    status: "active", formatVersion: 1, assignedAt: "2026-12-19T00:00:00.000Z",
  }];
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
    const login = async (body: Record<string, unknown>) => {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };

    const byId = await login({
      mode: "staff", identifier: "akta000014", password, storeId: originalStaff.tenantId,
    });
    assert.equal(byId.status, 200);
    const idUser = byId.body.user as Record<string, unknown>;
    assert.equal(idUser.id, originalStaffId);
    assert.equal(idUser.email, originalEmail);
    assert.equal("passwordHash" in idUser, false);
    assert.equal(typeof byId.body.token, "string");
    const idSession = verifySessionToken(String(byId.body.token));
    assert.equal(idSession?.sub, originalStaffId);
    assert.equal(idSession?.tenantId, originalStaff.tenantId);

    const byEmail = await login({
      mode: "staff", identifier: originalEmail, password, storeId: originalStaff.tenantId,
    });
    assert.equal(byEmail.status, 401);

    const wrongTenant = await login({
      mode: "staff", identifier: "AKTA000014", password, storeId: "ten_shwe_bistro",
    });
    assert.equal(wrongTenant.status, 401);

    const badChecksum = await login({
      mode: "staff", identifier: "AKTA000017", password, storeId: originalStaff.tenantId,
    });
    assert.equal(badChecksum.status, 401);

    const wrongPassword = await login({
      mode: "staff", identifier: "AKTA000014", password: "incorrect-password", storeId: originalStaff.tenantId,
    });
    assert.equal(wrongPassword.status, 401);

    const ownerLogin = await login({
      mode: "staff", identifier: ownerSignInId, password: ownerPassword, storeId: owner.tenantId,
    });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = String(ownerLogin.body.token);

    const createStaff = await fetch(`${baseUrl}/api/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({
        tenantId: owner.tenantId, name: "Auto ID Staff", email: "auto-id-staff@example.test",
        role: "cashier", password: "Integration-Only-New-Staff-Password-2026",
      }),
    });
    const createdStaff = await createStaff.json() as { staff: { id: string; signInId: string } };
    assert.equal(createStaff.status, 201);
    assert.match(createdStaff.staff.signInId, /^[A-Z]{4}[0-9]{6}$/);
    const autoIdLogin = await login({
      mode: "staff", identifier: createdStaff.staff.signInId,
      password: "Integration-Only-New-Staff-Password-2026", storeId: owner.tenantId,
    });
    assert.equal(autoIdLogin.status, 200);
    assert.equal((autoIdLogin.body.user as Record<string, unknown>).id, createdStaff.staff.id);
    const autoIdEmailLogin = await login({
      mode: "staff", identifier: "auto-id-staff@example.test",
      password: "Integration-Only-New-Staff-Password-2026", storeId: owner.tenantId,
    });
    assert.equal(autoIdEmailLogin.status, 401);

    const pendingPasswordStaffResponse = await fetch(`${baseUrl}/api/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({
        tenantId: owner.tenantId, name: "Tenant Password Setup Staff",
        email: "tenant-password-setup@example.test", role: "cashier",
      }),
    });
    const pendingPasswordStaff = await pendingPasswordStaffResponse.json() as {
      staff: { id: string; signInId: string; hasPassword?: boolean };
    };
    assert.equal(pendingPasswordStaffResponse.status, 201);
    assert.match(pendingPasswordStaff.staff.signInId, /^[A-Z]{4}[0-9]{6}$/);
    assert.equal(pendingPasswordStaff.staff.hasPassword, false);
    const pendingPasswordLogin = await login({
      mode: "staff", identifier: pendingPasswordStaff.staff.signInId,
      password: "Any-Temporary-Password-2026", storeId: owner.tenantId,
    });
    assert.equal(pendingPasswordLogin.status, 401);

    const tenantSetsPassword = await fetch(`${baseUrl}/api/staff/${pendingPasswordStaff.staff.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ password: "Tenant-Assigned-Password-2026" }),
    });
    assert.equal(tenantSetsPassword.status, 200);
    const tenantPasswordLogin = await login({
      mode: "staff", identifier: pendingPasswordStaff.staff.signInId,
      password: "Tenant-Assigned-Password-2026", storeId: owner.tenantId,
    });
    assert.equal(tenantPasswordLogin.status, 200);

    const assign = await fetch(`${baseUrl}/api/staff/${targetStaffId}/sign-in-id`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ phoneticPrefix: "AYE" }),
    });
    const assigned = await assign.json() as Record<string, unknown>;
    assert.equal(assign.status, 201);
    assert.equal(typeof assigned.signInId, "string");
    assert.match(String(assigned.signInId), /^AYE[A-Z][0-9]{6}$/);
    assert.equal(assigned.staffId, targetStaffId);
    assert.equal(assigned.tenantId, originalStaff.tenantId);

    const duplicateAssign = await fetch(`${baseUrl}/api/staff/${targetStaffId}/sign-in-id`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ phoneticPrefix: "AYE" }),
    });
    assert.equal(duplicateAssign.status, 409);

    const bootstrapResponse = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(bootstrapResponse.status, 200);
    const bootstrap = await bootstrapResponse.json() as { staff: Array<{ id: string; signInId?: string }> };
    assert.equal(bootstrap.staff.find((member) => member.id === targetStaffId)?.signInId, assigned.signInId);

    const loginByAssignedId = await login({
      mode: "staff", identifier: String(assigned.signInId).toLowerCase(), password: targetStaffPassword, storeId: targetStaff.tenantId,
    });
    assert.equal(loginByAssignedId.status, 200);
    assert.equal((loginByAssignedId.body.user as Record<string, unknown>).id, targetStaffId);

    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "kala-pos-db.json"), "utf8")) as {
      staff: Array<{ id: string; email: string; passwordHash?: string }>;
      staffSignInIdentities: Array<{ staffId: string; signInId: string }>;
    };
    const after = stored.staff.find((member) => member.id === originalStaffId);
    assert.equal(after?.id, originalStaffId);
    assert.equal(after?.email, originalEmail);
    assert.equal(after?.passwordHash, originalHash);
    assert.equal(stored.staffSignInIdentities[0]?.staffId, originalStaffId);
    assert.equal(stored.staffSignInIdentities[0]?.signInId, "AKTA000014");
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
