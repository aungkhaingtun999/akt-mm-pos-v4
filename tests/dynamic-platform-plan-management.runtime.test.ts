import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import test from 'node:test';

test('dynamic plans support create, edit, assignment, audited deactivation, and safe retention over HTTP', async () => {
  const originalEnv = {
    testMode: process.env.AKT_MM_POS_TEST_MODE,
    dataDir: process.env.AKT_MM_POS_DATA_DIR,
    port: process.env.AKT_MM_POS_PORT,
    sessionSecret: process.env.SESSION_SECRET,
    nodeEnv: process.env.NODE_ENV,
  };
  const dataDir = await mkdtemp(path.join(tmpdir(), 'akt-mm-dynamic-plans-'));
  const portProbe = createNetServer();
  portProbe.listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const probeAddress = portProbe.address();
  assert.ok(probeAddress && typeof probeAddress !== 'string');
  const testPort = probeAddress.port;
  await new Promise<void>((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));
  let server: Awaited<ReturnType<typeof import('../server.ts').startServer>> | undefined;

  try {
    process.env.AKT_MM_POS_TEST_MODE = '1';
    process.env.AKT_MM_POS_DATA_DIR = dataDir;
    process.env.AKT_MM_POS_PORT = String(testPort);
    process.env.SESSION_SECRET = 'isolated-dynamic-plan-http-test-secret-not-for-production';
    process.env.NODE_ENV = 'production';

    const { createInitialDatabase } = await import('../server/seed.ts');
    const { signSessionToken } = await import('../server/auth.ts');
    const initial = createInitialDatabase();
    // Simulate an older/partial persisted catalog: built-in Enterprise is absent.
    initial.planDefinitions = (initial.planDefinitions || []).filter((plan) => plan.tier !== 'enterprise');
    initial.platformConfig.superAdminTotpEnabled = true;
    const tenantA = initial.tenants.find((tenant) => tenant.id === 'ten_mingalar_mart');
    const tenantB = initial.tenants.find((tenant) => tenant.id === 'ten_shwe_bistro');
    const manager = initial.staff.find((member) => member.id === 'stf_mm_mgr');
    const storeOwner = initial.staff.find((member) => member.id === 'stf_mm_owner');
    assert.ok(tenantA && tenantB && manager && storeOwner, 'seed tenants, maker, and checker must exist');
    await writeFile(path.join(dataDir, 'kala-pos-db.json'), JSON.stringify(initial, null, 2), 'utf8');

    const { startServer } = await import('../server.ts');
    server = await startServer();
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string', 'test server must bind to a TCP port');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const ownerToken = signSessionToken({ id: 'super_admin', role: 'super_admin', name: 'Platform Owner' }, true);
    const managerToken = signSessionToken({
      id: manager.id, role: manager.role, tenantId: manager.tenantId, name: manager.name, email: manager.email,
    });
    const storeOwnerToken = signSessionToken({
      id: storeOwner.id, role: storeOwner.role, tenantId: storeOwner.tenantId, name: storeOwner.name, email: storeOwner.email,
    });
    const ownerHeaders = { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' };
    const managerHeaders = { authorization: `Bearer ${managerToken}`, 'content-type': 'application/json' };
    const checkerHeaders = { authorization: `Bearer ${storeOwnerToken}`, 'content-type': 'application/json' };
    const request = async (url: string, method: string, body?: unknown, headers = ownerHeaders) =>
      fetch(`${baseUrl}${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const databasePath = path.join(dataDir, 'kala-pos-db.json');

    const forbiddenCatalog = await request('/api/plans', 'GET', undefined, managerHeaders);
    assert.equal(forbiddenCatalog.status, 403, 'non-Super Admin cannot read the global plan catalog');

    const invalidPlanCreations = [null, [], 'invalid', 123];
    for (const invalidBody of invalidPlanCreations) {
      const invalidResponse = await request('/api/plans', 'POST', invalidBody);
      assert.equal(invalidResponse.status, 400, 'malformed plan creation bodies must return HTTP 400');
    }
    const validCreatePayload = {
      tier: 'invalid_type', name: 'Invalid Type Plan', targetAudience: 'Growing shops',
      monthlyFeeMmk: 10000, maxProducts: 100, maxStaff: 5, maxLocations: 1,
      offlineSync: true, reason: 'Reject malformed field types in plan creation.',
      confirmationText: 'CREATE PLAN INVALID_TYPE',
    };
    for (const invalidFields of [
      { tier: { value: 'invalid_type' } }, { name: { value: 'Invalid Type Plan' } },
      { reason: { value: 'Reject malformed field types in plan creation.' } },
      { targetAudience: { value: 'Growing shops' } }, { targetAudience: 'x'.repeat(121) },
    ]) {
      const invalidResponse = await request('/api/plans', 'POST', { ...validCreatePayload, ...invalidFields });
      assert.equal(invalidResponse.status, 400, 'malformed plan creation field types must return HTTP 400');
    }

    const invalidDeactivations = [null, [], 'invalid', 123];
    for (const invalidBody of invalidDeactivations) {
      const invalidResponse = await request('/api/plans/starter/deactivate', 'POST', invalidBody);
      assert.equal(invalidResponse.status, 400, 'malformed deactivation bodies must return HTTP 400');
    }

    const invalidPlanUpdates = [
      { name: 123 },
      { targetAudience: { unexpected: true } },
      { offlineSync: 'yes' },
      { monthlyFeeMmk: '225000' },
      { maxStaff: 0 },
    ];
    for (const invalidFields of invalidPlanUpdates) {
      const invalidResponse = await request('/api/plans/starter', 'PATCH', {
        ...invalidFields,
        reason: 'Reject malformed plan update values.',
        confirmationText: 'SAVE PLAN STARTER',
      });
      assert.equal(invalidResponse.status, 400, 'malformed plan updates must return a validation response, not a server error');
    }

    const created = await request('/api/plans', 'POST', {
      tier: 'custom_gold',
      name: 'Custom Gold',
      targetAudience: 'Growing multi-branch shops',
      monthlyFeeMmk: 220000,
      maxProducts: 1500,
      maxStaff: 30,
      maxLocations: 8,
      offlineSync: true,
      reason: 'Create a custom tier for growing stores.',
      confirmationText: 'CREATE PLAN CUSTOM_GOLD',
    });
    assert.equal(created.status, 201);
    const createdPayload = await created.json() as { plan?: { tier?: string; isActive?: boolean } };
    assert.equal(createdPayload.plan?.tier, 'custom_gold');
    assert.equal(createdPayload.plan?.isActive, true);

    const edited = await request('/api/plans/custom_gold', 'PATCH', {
      monthlyFeeMmk: 225000,
      maxProducts: 1,
      maxStaff: 1,
      reason: 'Set deliberately low limits to verify runtime quota enforcement.',
      confirmationText: 'SAVE PLAN CUSTOM_GOLD',
    });
    assert.equal(edited.status, 200);
    const editedPayload = await edited.json() as { plan?: { monthlyFeeMmk?: number; maxProducts?: number; maxStaff?: number } };
    assert.equal(editedPayload.plan?.monthlyFeeMmk, 225000);
    assert.equal(editedPayload.plan?.maxProducts, 1);
    assert.equal(editedPayload.plan?.maxStaff, 1);

    const assigned = await request(`/api/tenants/${tenantA.id}`, 'PATCH', {
      planTier: 'custom_gold',
      reason: 'Assign the new custom plan to an existing store.',
      confirmationText: `SAVE ${tenantA.name}`,
    });
    assert.equal(assigned.status, 200, 'an active custom plan can be assigned to an existing tenant');
    const assignedPayload = await assigned.json() as { tenant?: { planTier?: string } };
    assert.equal(assignedPayload.tenant?.planTier, 'custom_gold', 'tenant must retain the selected custom plan');
    const planCatalogResponse = await request('/api/plans', 'GET');
    assert.equal(planCatalogResponse.status, 200);
    const planCatalogPayload = await planCatalogResponse.json() as { plans?: Array<{ tier: string; maxLocations: number }> };
    assert.equal(planCatalogPayload.plans?.find((plan) => plan.tier === 'custom_gold')?.maxLocations, 8,
      'custom plan catalog must retain maxLocations 8 after assignment');

    // Branch/location APIs enforce the assigned plan limit and tenant boundary.
    const branchList = await request(`/api/tenants/${tenantA.id}/locations`, 'GET', undefined, checkerHeaders);
    assert.equal(branchList.status, 200);
    const branchListPayload = await branchList.json() as { locations?: Array<{ id: string; code: string; isActive: boolean }> };
    assert.equal(branchListPayload.locations?.length, 1, 'legacy tenants receive one migrated Main Branch');
    assert.equal(branchListPayload.locations?.[0]?.code, 'MAIN');
    const crossTenantBranchRead = await request(`/api/tenants/${tenantB.id}/locations`, 'GET', undefined, managerHeaders);
    assert.equal(crossTenantBranchRead.status, 403, 'tenant staff cannot read another tenant branch list');
    const badBranchConfirmation = await request(`/api/tenants/${tenantA.id}/locations`, 'POST', {
      name: 'Second Branch', code: 'SECOND', confirmationText: 'CREATE BRANCH WRONG',
    }, checkerHeaders);
    assert.equal(badBranchConfirmation.status, 400, 'branch creation requires exact typed confirmation');
    let lastBranchId = '';
    for (let index = 2; index <= 8; index += 1) {
      const code = `BRANCH_${index}`;
      const response = await request(`/api/tenants/${tenantA.id}/locations`, 'POST', {
        name: `Branch ${index}`, code, confirmationText: `CREATE BRANCH Branch ${index}`,
      }, checkerHeaders);
      assert.equal(response.status, 201, `branch ${index} should fit within maxLocations 8`);
      const payload = await response.json() as { location?: { id?: string } };
      lastBranchId = payload.location?.id || '';
      assert.ok(lastBranchId);
    }
    const beforeOverLimit = await request(`/api/tenants/${tenantA.id}/locations`, 'GET', undefined, checkerHeaders);
    assert.equal(beforeOverLimit.status, 200);
    const beforeOverLimitPayload = await beforeOverLimit.json() as { locations?: Array<{ isActive: boolean }> };
    assert.equal(beforeOverLimitPayload.locations?.filter((item) => item.isActive).length, 8,
      'exactly eight active branches must exist before testing the ninth');
    const overBranchLimit = await request(`/api/tenants/${tenantA.id}/locations`, 'POST', {
      name: 'Branch Nine', code: 'BRANCH_9', confirmationText: 'CREATE BRANCH Branch Nine',
    }, checkerHeaders);
    const overBranchLimitBody = await overBranchLimit.text();
    assert.equal(overBranchLimit.status, 409,
      `branch creation must stop at assigned plan maxLocations; response=${overBranchLimitBody}`);
    const branchLimitPayload = JSON.parse(overBranchLimitBody) as { code?: string };
    assert.equal(branchLimitPayload.code, 'LOCATION_LIMIT_REACHED');
    const finalBranchDeactivate = await request(`/api/tenants/${tenantA.id}/locations/${branchListPayload.locations![0].id}`, 'PATCH', {
      isActive: false, confirmationText: 'DEACTIVATE BRANCH MAIN',
    }, checkerHeaders);
    assert.equal(finalBranchDeactivate.status, 200, 'main branch can be deactivated when other active branches exist');
    const replacementBranch = await request(`/api/tenants/${tenantA.id}/locations`, 'POST', {
      name: 'Branch Nine', code: 'BRANCH_9', confirmationText: 'CREATE BRANCH Branch Nine',
    }, checkerHeaders);
    assert.equal(replacementBranch.status, 201, 'a new branch can use the freed active slot');
    const overReactivate = await request(`/api/tenants/${tenantA.id}/locations/${branchListPayload.locations![0].id}`, 'PATCH', {
      isActive: true, confirmationText: 'ACTIVATE BRANCH MAIN',
    }, checkerHeaders);
    assert.equal(overReactivate.status, 409, 'reactivating a branch must also respect maxLocations');
    const overReactivatePayload = await overReactivate.json() as { code?: string };
    assert.equal(overReactivatePayload.code, 'LOCATION_LIMIT_REACHED');
    const branchPersisted = JSON.parse(await readFile(databasePath, 'utf8')) as {
      locations: Array<{ id: string; tenantId: string; isActive: boolean }>;
      adminAuditLogs: Array<{ action: string }>;
    };
    assert.equal(branchPersisted.locations.filter((location) => location.tenantId === tenantA.id && location.isActive).length, 8);
    assert.ok(branchPersisted.adminAuditLogs.some((entry) => entry.action === 'Branch Created'));
    assert.ok(branchPersisted.adminAuditLogs.some((entry) => entry.action === 'Branch Deactivated'));

    // Exercise real tenant HTTP routes against the dynamically assigned limits.
    const productRequest = await request('/api/inventory-approvals', 'POST', {
      tenantId: tenantA.id,
      action: 'product_create',
      summary: 'Runtime quota guard product creation',
      payload: {
        title: 'Must Be Blocked By Dynamic Product Quota',
        priceMmk: 2500,
        inventoryQty: 0,
      },
    }, managerHeaders);
    assert.equal(productRequest.status, 201, 'Maker can submit product creation through the approval workflow');
    const productRequestPayload = await productRequest.json() as { request?: { id?: string } };
    assert.ok(productRequestPayload.request?.id, 'product approval request id must be returned');
    const productAtLimit = await request(`/api/inventory-approvals/${productRequestPayload.request.id}/review`, 'POST', {
      decision: 'approve',
    }, checkerHeaders);
    assert.equal(productAtLimit.status, 409, 'Checker approval must enforce the assigned plan maxProducts at runtime');
    const productLimitPayload = await productAtLimit.json() as { error?: string };
    assert.match(productLimitPayload.error || '', /product limit reached/i, 'quota failure must be distinguishable from approval workflow guards');

    const staffAtLimit = await request('/api/staff', 'POST', {
      tenantId: tenantA.id,
      name: 'Must Be Blocked By Dynamic Staff Quota',
      email: 'quota-blocked-staff@example.invalid',
      role: 'cashier',
      password: 'StrongRuntimePassword!2026',
      reason: 'Verify assigned plan staff quota is enforced.',
    });
    assert.equal(staffAtLimit.status, 403, 'staff creation must enforce the assigned plan maxStaff at runtime');

    const provisioned = await request('/api/tenants', 'POST', {
      name: 'Dynamic Plan Runtime Shop',
      city: 'Yangon',
      ownerName: 'Runtime Test Owner',
      ownerEmail: 'dynamic-plan-runtime@example.invalid',
      businessMode: 'retail',
      planTier: 'custom_gold',
    });
    assert.equal(provisioned.status, 201, 'an active custom plan can provision a new tenant');
    const provisionedPayload = await provisioned.json() as { tenant?: { id?: string; planTier?: string; monthlyFeeMmk?: number } };
    assert.equal(provisionedPayload.tenant?.planTier, 'custom_gold');
    assert.equal(provisionedPayload.tenant?.monthlyFeeMmk, 225000);

    const deactivated = await request('/api/plans/custom_gold/deactivate', 'POST', {
      reason: 'Retire this plan from future tenant assignments.',
      confirmationText: 'DEACTIVATE PLAN CUSTOM_GOLD',
    });
    assert.equal(deactivated.status, 200);
    const deactivatedPayload = await deactivated.json() as { plan?: { isActive?: boolean }; assignedTenantCount?: number };
    assert.equal(deactivatedPayload.plan?.isActive, false);
    assert.equal(deactivatedPayload.assignedTenantCount, 2);

    const persisted = JSON.parse(await readFile(databasePath, 'utf8')) as {
      planDefinitions: Array<{ tier: string; isActive?: boolean }>;
      tenants: Array<{ id: string; planTier: string; monthlyFeeMmk: number }>;
      adminAuditLogs: Array<{ action: string }>;
    };
    assert.equal(persisted.planDefinitions.find((plan) => plan.tier === 'custom_gold')?.isActive, false);
    assert.equal(persisted.tenants.find((tenant) => tenant.id === tenantA.id)?.planTier, 'custom_gold');
    assert.equal(persisted.tenants.find((tenant) => tenant.id === provisionedPayload.tenant?.id)?.monthlyFeeMmk, 225000);
    assert.ok(persisted.adminAuditLogs.some((entry) => entry.action === 'Subscription Plan Created'));
    assert.ok(persisted.adminAuditLogs.some((entry) => entry.action === 'Subscription Plan Updated'));
    assert.ok(persisted.adminAuditLogs.some((entry) => entry.action === 'Plan Updated'));
    assert.ok(persisted.adminAuditLogs.some((entry) => entry.action === 'Subscription Plan Deactivated'));

    const rejectedProvision = await request('/api/tenants', 'POST', {
      name: 'Should Not Be Created',
      ownerName: 'Blocked Owner',
      ownerEmail: 'blocked-plan@example.invalid',
      planTier: 'custom_gold',
    });
    assert.equal(rejectedProvision.status, 400, 'deactivated plans cannot be assigned to new tenants');

    const rejectedSwitch = await request(`/api/tenants/${tenantB.id}`, 'PATCH', {
      planTier: 'custom_gold',
      reason: 'Attempt to assign a retired plan to another tenant.',
      confirmationText: `SAVE ${tenantB.name}`,
    });
    assert.equal(rejectedSwitch.status, 400, 'deactivated plans cannot be newly assigned to existing tenants');

    for (const tier of ['pro', 'enterprise']) {
      const response = await request(`/api/plans/${tier}/deactivate`, 'POST', {
        reason: `Retire ${tier} during final-plan guard test.`,
        confirmationText: `DEACTIVATE PLAN ${tier.toUpperCase()}`,
      });
      assert.equal(response.status, 200);
    }
    const finalPlanAttempt = await request('/api/plans/starter/deactivate', 'POST', {
      reason: 'Attempt to retire the final active plan.',
      confirmationText: 'DEACTIVATE PLAN STARTER',
    });
    assert.equal(finalPlanAttempt.status, 409, 'the final active plan must remain available');

    const finalState = JSON.parse(await readFile(databasePath, 'utf8')) as {
      planDefinitions: Array<{ tier: string; isActive?: boolean }>;
    };
    assert.notEqual(finalState.planDefinitions.find((plan) => plan.tier === 'starter')?.isActive, false);
  } finally {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    }
    await rm(dataDir, { recursive: true, force: true });
    if (originalEnv.testMode === undefined) delete process.env.AKT_MM_POS_TEST_MODE; else process.env.AKT_MM_POS_TEST_MODE = originalEnv.testMode;
    if (originalEnv.dataDir === undefined) delete process.env.AKT_MM_POS_DATA_DIR; else process.env.AKT_MM_POS_DATA_DIR = originalEnv.dataDir;
    if (originalEnv.port === undefined) delete process.env.AKT_MM_POS_PORT; else process.env.AKT_MM_POS_PORT = originalEnv.port;
    if (originalEnv.sessionSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = originalEnv.sessionSecret;
    if (originalEnv.nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalEnv.nodeEnv;
  }
});
