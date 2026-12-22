import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import test from 'node:test';
import { getUnexpiredBatchQuantity } from '../server/inventory-batches.ts';

test('HTTP checkout replay is tenant-scoped and does not mutate data on a foreign replay', async () => {
  const originalEnv = {
    testMode: process.env.AKT_MM_POS_TEST_MODE,
    dataDir: process.env.AKT_MM_POS_DATA_DIR,
    port: process.env.AKT_MM_POS_PORT,
    sessionSecret: process.env.SESSION_SECRET,
    nodeEnv: process.env.NODE_ENV,
  };
  const dataDir = await mkdtemp(path.join(tmpdir(), 'akt-mm-checkout-http-'));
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
    process.env.SESSION_SECRET = 'isolated-http-test-session-secret-not-for-production';
    process.env.NODE_ENV = 'production';

    const { createInitialDatabase } = await import('../server/seed.ts');
    const { signSessionToken } = await import('../server/auth.ts');
    const initial = createInitialDatabase();
    const tenantA = initial.tenants.find((tenant) => tenant.id === 'ten_mingalar_mart');
    const tenantB = initial.tenants.find((tenant) => tenant.id === 'ten_shwe_bistro');
    const maker = initial.staff.find((member) => member.id === 'stf_mm_mgr');
    assert.ok(tenantA && tenantB && maker, 'seed tenants and Tenant A staff must exist');
    initial.tables.push({
      id: 'tbl_http_sync_fixture', tenantId: tenantA.id,
      label: 'Offline Sync Table', seats: 4, status: 'available',
    });

    const makeBody = (tenantId: string, checkoutRequestId: string) => ({
      tenantId,
      checkoutRequestId,
      items: [],
    });
    const fingerprint = (body: ReturnType<typeof makeBody>) => JSON.stringify({
      tenantId: body.tenantId,
      customerId: undefined,
      customerName: undefined,
      customerPhone: undefined,
      tableId: undefined,
      serviceType: undefined,
      paymentMethod: undefined,
      cashTenderedMmk: undefined,
      splitCashMmk: undefined,
      splitDigitalMmk: undefined,
      upfrontPaidMmk: undefined,
      discountMmk: undefined,
      items: body.items,
    });
    const foreignRequestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const ownRequestId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const foreignBody = makeBody(tenantB.id, foreignRequestId);
    const ownBody = makeBody(tenantA.id, ownRequestId);

    const foreignExistingOrder = {
      ...initial.orders.find((order) => order.tenantId === tenantB.id)!,
      id: 'ord_http_foreign_replay_fixture',
      checkoutRequestId: foreignRequestId,
      checkoutRequestFingerprint: fingerprint(foreignBody),
    };
    const ownExistingOrder = {
      ...initial.orders.find((order) => order.tenantId === tenantA.id)!,
      id: 'ord_http_own_replay_fixture',
      checkoutRequestId: ownRequestId,
      checkoutRequestFingerprint: fingerprint(ownBody),
    };
    initial.orders.push(foreignExistingOrder as typeof initial.orders[number], ownExistingOrder as typeof initial.orders[number]);
    initial.platformConfig.superAdminTotpEnabled = true;
    await writeFile(path.join(dataDir, 'kala-pos-db.json'), JSON.stringify(initial, null, 2), 'utf8');

    const { startServer } = await import('../server.ts');
    server = await startServer();
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string', 'test server must bind to a TCP port');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const token = signSessionToken({
      id: maker.id,
      role: maker.role,
      tenantId: maker.tenantId,
      name: maker.name,
      email: maker.email,
    });
    const owner = initial.staff.find((member) => member.id === 'stf_mm_owner');
    assert.ok(owner, 'Tenant A Store Owner fixture must exist');
    const ownerToken = signSessionToken({
      id: owner.id,
      role: owner.role,
      tenantId: owner.tenantId,
      name: owner.name,
      email: owner.email,
    });

    const databasePath = path.join(dataDir, 'kala-pos-db.json');
    const beforeForeignAttempt = await readFile(databasePath, 'utf8');
    const foreignResponse = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(foreignBody),
    });
    const foreignResult = await foreignResponse.json() as { error?: string; order?: { id?: string } };
    const afterForeignAttempt = await readFile(databasePath, 'utf8');

    assert.equal(foreignResponse.status, 403, 'Tenant A must be forbidden from replaying Tenant B checkout');
    assert.match(foreignResult.error || '', /Access denied/i);
    assert.equal(afterForeignAttempt, beforeForeignAttempt, 'foreign replay attempt must not mutate orders, stock, payments, or other local state');

    const ownResponse = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(ownBody),
    });
    const ownResult = await ownResponse.json() as { idempotentReplay?: boolean; order?: { id?: string } };

    assert.equal(ownResponse.status, 200, 'same-tenant retry must remain successful');
    assert.equal(ownResult.idempotentReplay, true);
    assert.equal(ownResult.order?.id, ownExistingOrder.id, 'same-tenant retry must return the original order');

    // Exercise a real offline-checkout replay using the normal server order
    // validation path. A repeated request ID must not deduct stock or write
    // a second order, ledger row, batch allocation or shift movement.
    const syncProduct = initial.products.find((product) =>
      product.tenantId === tenantA.id &&
      !product.modifiers?.some((group) => group.required) &&
      product.variants.some((variant) =>
        variant.priceMmk > 0 &&
        getUnexpiredBatchQuantity(initial.inventoryBatches || [], tenantA.id, product.id, variant.id) > 0
      )
    );
    assert.ok(syncProduct, 'Expected an in-stock product with an unexpired batch for offline replay.');
    const syncVariant = syncProduct.variants.find((variant) =>
      variant.priceMmk > 0 &&
      getUnexpiredBatchQuantity(initial.inventoryBatches || [], tenantA.id, syncProduct.id, variant.id) > 0
    );
    assert.ok(syncVariant, 'Expected an in-stock variant for offline replay.');
    const syncRequestId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const syncBody = {
      tenantId: tenantA.id,
      checkoutRequestId: syncRequestId,
      customerName: 'Offline Sync Replay',
      paymentMethod: 'cash',
      discountMmk: 0,
      items: [{ productId: syncProduct.id, variantId: syncVariant.id, quantity: 1, modifiers: [] }],
    };
    const beforeSyncDb = JSON.parse(await readFile(databasePath, 'utf8'));
    const beforeSyncOrders = beforeSyncDb.orders.length;
    const beforeSyncRevision = beforeSyncDb.tenantSyncRevisions?.[tenantA.id] || 0;
    const beforeSyncStock = beforeSyncDb.products.find((product: typeof syncProduct) => product.id === syncProduct.id)!
      .variants.find((variant: typeof syncVariant) => variant.id === syncVariant.id)!.inventoryQty;
    const beforeSyncSaleLedger = beforeSyncDb.itemLedger.filter((entry: { tenantId: string; productId: string; variantId: string; type: string }) =>
      entry.tenantId === tenantA.id && entry.productId === syncProduct.id && entry.variantId === syncVariant.id && entry.type === 'sale'
    ).length;

    const acceptedResponse = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(syncBody),
    });
    assert.equal(acceptedResponse.status, 201, 'First offline replay attempt should pass normal server checkout validation.');
    const acceptedResult = await acceptedResponse.json() as {
      order?: { id?: string; displayId?: string; tenantId?: string; checkoutRequestId?: string; totalMmk?: number };
      syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
    };
    assert.ok(acceptedResult.order?.id && acceptedResult.order.displayId, 'Accepted checkout must return a canonical server order.');
    assert.deepEqual(acceptedResult.syncReceipt, {
      eventId: syncRequestId, tenantId: tenantA.id, acceptedRevision: beforeSyncRevision + 1,
    }, 'Server must return the next tenant-wide accepted revision for a newly created order aggregate.');
    assert.equal(acceptedResult.order.checkoutRequestId, syncRequestId);
    const afterFirstSyncText = await readFile(databasePath, 'utf8');
    const afterFirstSyncDb = JSON.parse(afterFirstSyncText);
    assert.equal(afterFirstSyncDb.orders.filter((order: { checkoutRequestId?: string }) => order.checkoutRequestId === syncRequestId).length, 1);
    assert.equal(afterFirstSyncDb.orders.length, beforeSyncOrders + 1);
    const afterFirstSyncVariant = afterFirstSyncDb.products.find((product: typeof syncProduct) => product.id === syncProduct.id)!
      .variants.find((variant: typeof syncVariant) => variant.id === syncVariant.id)!;
    assert.equal(afterFirstSyncVariant.inventoryQty, beforeSyncStock - 1, 'Accepted offline checkout must deduct stock exactly once.');
    assert.equal(afterFirstSyncDb.itemLedger.filter((entry: { tenantId: string; productId: string; variantId: string; type: string }) =>
      entry.tenantId === tenantA.id && entry.productId === syncProduct.id && entry.variantId === syncVariant.id && entry.type === 'sale'
    ).length, beforeSyncSaleLedger + 1, 'Accepted offline checkout must create one sale ledger row.');

    const downlinkResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=${beforeSyncRevision}&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(downlinkResponse.status, 200, 'Authenticated tenant staff must be able to read their tenant change feed.');
    const downlink = await downlinkResponse.json() as {
      tenantId?: string;
      changes?: Array<{ eventId: string; aggregateType: string; aggregateId: string; payload?: unknown }>;
      nextCursor?: number;
      latestRevision?: number;
      supportedAggregates?: string[];
    };
    assert.equal(downlink.tenantId, tenantA.id);
    assert.ok((downlink.nextCursor || 0) > beforeSyncRevision, 'Downlink cursor must advance beyond the prior tenant revision.');
    assert.ok(downlink.changes?.some((change) => change.eventId === syncRequestId && change.aggregateType === 'order'),
      'Downlink must include the accepted canonical order.');
    assert.ok(downlink.changes?.some((change) => change.aggregateType === 'product' && change.aggregateId === syncProduct.id),
      'Downlink must include the updated product stock snapshot.');
    assert.ok(downlink.changes?.some((change) => change.aggregateType === 'stock_movement'),
      'Downlink must include the accepted stock movement.');

    const replayResponse = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(syncBody),
    });
    assert.equal(replayResponse.status, 200, 'Exact offline checkout retry must return the original order.');
    const replayResult = await replayResponse.json() as typeof acceptedResult & { idempotentReplay?: boolean };
    assert.equal(replayResult.idempotentReplay, true);
    assert.equal(replayResult.order?.id, acceptedResult.order.id);
    assert.deepEqual(replayResult.syncReceipt, acceptedResult.syncReceipt);
    assert.equal(await readFile(databasePath, 'utf8'), afterFirstSyncText,
      'Exact replay must not mutate stock, batches, ledger, customer, shift or order data.');

    const conflictingSyncResponse = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...syncBody, customerName: 'Changed Offline Sync Payload' }),
    });
    assert.equal(conflictingSyncResponse.status, 409, 'Changed payload under the same checkout request ID must be rejected.');
    assert.equal(await readFile(databasePath, 'utf8'), afterFirstSyncText,
      'Conflicting replay must not mutate any server state.');

    const beforePriceMismatchText = await readFile(databasePath, 'utf8');
    const changedPriceResponse = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...syncBody,
        checkoutRequestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        expectedTotalMmk: 0,
        items: [{ ...syncBody.items[0], expectedUnitPriceMmk: 0 }],
      }),
    });
    assert.equal(changedPriceResponse.status, 409,
      'A stale cashier-visible unit price must be rejected before creating an Order.');
    const changedPriceBody = await changedPriceResponse.json() as { error?: string };
    assert.match(changedPriceBody.error || '', /Selling price changed/i);
    assert.equal(await readFile(databasePath, 'utf8'), beforePriceMismatchText,
      'A price conflict must not mutate stock, batches, orders or ledger.');

    const beforeTotalMismatchText = await readFile(databasePath, 'utf8');
    const changedTotalResponse = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...syncBody,
        checkoutRequestId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        expectedTotalMmk: 0,
      }),
    });
    assert.equal(changedTotalResponse.status, 409,
      'A stale cashier-approved checkout total must be rejected before creating an Order.');
    const changedTotalBody = await changedTotalResponse.json() as { error?: string };
    assert.match(changedTotalBody.error || '', /Checkout total changed/i);
    assert.equal(await readFile(databasePath, 'utf8'), beforeTotalMismatchText,
      'A total conflict must not mutate stock, batches, orders or ledger.');

    const platformOwnerToken = signSessionToken({
      id: 'super_admin',
      role: 'super_admin',
      name: 'Platform Owner',
    }, true);
    const beforePlatformOwnerAttempt = await readFile(databasePath, 'utf8');
    const platformOwnerCheckout = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${platformOwnerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(makeBody(tenantA.id, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')),
    });
    const platformOwnerCheckoutResult = await platformOwnerCheckout.json() as { error?: string; code?: string };
    assert.equal(platformOwnerCheckout.status, 403, 'Platform Owner must not create customer store sales');
    assert.equal(platformOwnerCheckoutResult.code, 'PLATFORM_OWNER_STORE_OPERATION_BLOCKED');
    assert.match(platformOwnerCheckoutResult.error || '', /cannot perform customer store operations/i);
    assert.equal(await readFile(databasePath, 'utf8'), beforePlatformOwnerAttempt, 'blocked Platform Owner checkout must not mutate tenant data');

    const platformOwnerShift = await fetch(`${baseUrl}/api/shifts/open`, {
      method: 'POST',
      headers: { authorization: `Bearer ${platformOwnerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: tenantA.id, openingCashMmk: 0 }),
    });
    assert.equal(platformOwnerShift.status, 403, 'Platform Owner must not open customer cash shifts');
    assert.equal(await readFile(databasePath, 'utf8'), beforePlatformOwnerAttempt, 'blocked Platform Owner shift opening must not mutate tenant data');

    // Shift open/close remain online-only commands, but every accepted state
    // transition must be visible to other authorized tenant devices via feed.
    const beforeInvalidShiftOpen = await readFile(databasePath, 'utf8');
    const invalidShiftOpen = await fetch(`${baseUrl}/api/shifts/open`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: tenantA.id, openingCashMmk: -1 }),
    });
    assert.equal(invalidShiftOpen.status, 400, 'negative opening float must be rejected');
    assert.equal(await readFile(databasePath, 'utf8'), beforeInvalidShiftOpen,
      'invalid opening float must not create a shift or change the tenant revision');
    const nullShiftOpen = await fetch(`${baseUrl}/api/shifts/open`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: tenantA.id, openingCashMmk: null }),
    });
    assert.equal(nullShiftOpen.status, 400, 'explicit null opening float must not silently become zero');

    const beforeShiftOpenRevision = JSON.parse(await readFile(databasePath, 'utf8')).tenantSyncRevisions?.[tenantA.id] || 0;
    const shiftOpenResponse = await fetch(`${baseUrl}/api/shifts/open`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: tenantA.id, openingCashMmk: 125000 }),
    });
    assert.equal(shiftOpenResponse.status, 201, 'authorized tenant staff can open a cash shift online');
    const shiftOpenResult = await shiftOpenResponse.json() as {
      shift?: { id?: string; status?: string; cashierId?: string; openingCashMmk?: number };
      syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
    };
    const openedShiftId = shiftOpenResult.shift?.id;
    assert.ok(openedShiftId, 'server must issue a canonical shift ID');
    assert.equal(shiftOpenResult.shift?.cashierId, maker.id, 'shift actor must come from the authenticated session');
    assert.equal(shiftOpenResult.shift?.openingCashMmk, 125000);
    assert.equal(shiftOpenResult.syncReceipt?.tenantId, tenantA.id);
    assert.ok((shiftOpenResult.syncReceipt?.acceptedRevision || 0) > beforeShiftOpenRevision);
    const shiftOpenFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=${beforeShiftOpenRevision}&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const shiftOpenFeed = await shiftOpenFeedResponse.json() as {
      changes?: Array<{ aggregateType?: string; aggregateId?: string; operation?: string; payload?: { status?: string; openingCashMmk?: number } }>;
    };
    const openedShiftChange = shiftOpenFeed.changes?.find((change) => change.aggregateId === openedShiftId);
    assert.equal(openedShiftChange?.aggregateType, 'shift');
    assert.equal(openedShiftChange?.operation, 'create');
    assert.equal(openedShiftChange?.payload?.status, 'open');
    assert.equal(openedShiftChange?.payload?.openingCashMmk, 125000);

    const beforeInvalidShiftClose = await readFile(databasePath, 'utf8');
    const invalidShiftClose = await fetch(`${baseUrl}/api/shifts/${openedShiftId}/close`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ actualCashMmk: -1 }),
    });
    assert.equal(invalidShiftClose.status, 400, 'negative closing cash count must be rejected');
    assert.equal(await readFile(databasePath, 'utf8'), beforeInvalidShiftClose,
      'invalid closing cash count must not close the shift or change its audit/feed state');
    const nullShiftClose = await fetch(`${baseUrl}/api/shifts/${openedShiftId}/close`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ actualCashMmk: null }),
    });
    assert.equal(nullShiftClose.status, 400, 'explicit null closing cash count must not silently use expected cash');

    const shiftCloseResponse = await fetch(`${baseUrl}/api/shifts/${openedShiftId}/close`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ actualCashMmk: 124000 }),
    });
    assert.equal(shiftCloseResponse.status, 200, 'authorized tenant staff can close their own shift online');
    const shiftCloseResult = await shiftCloseResponse.json() as {
      shift?: { status?: string; expectedCashMmk?: number; actualCashMmk?: number; varianceMmk?: number };
      syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
    };
    assert.equal(shiftCloseResult.shift?.status, 'closed');
    assert.equal(shiftCloseResult.shift?.actualCashMmk, 124000);
    assert.equal(shiftCloseResult.shift?.varianceMmk, -1000);
    assert.equal(shiftCloseResult.syncReceipt?.tenantId, tenantA.id);
    assert.ok((shiftCloseResult.syncReceipt?.acceptedRevision || 0) > (shiftOpenResult.syncReceipt?.acceptedRevision || 0));

    const exactCloseReplay = await fetch(`${baseUrl}/api/shifts/${openedShiftId}/close`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ actualCashMmk: 124000 }),
    });
    assert.equal(exactCloseReplay.status, 200, 'exact same-actor close retry must replay the accepted reconciliation');
    const exactCloseReplayResult = await exactCloseReplay.json() as {
      idempotentReplay?: boolean;
      syncReceipt?: { eventId?: string; acceptedRevision?: number };
    };
    assert.equal(exactCloseReplayResult.idempotentReplay, true);
    assert.equal(exactCloseReplayResult.syncReceipt?.eventId, shiftCloseResult.syncReceipt?.eventId);
    assert.equal(exactCloseReplayResult.syncReceipt?.acceptedRevision, shiftCloseResult.syncReceipt?.acceptedRevision);

    const beforeConflictingClose = await readFile(databasePath, 'utf8');
    const conflictingClose = await fetch(`${baseUrl}/api/shifts/${openedShiftId}/close`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ actualCashMmk: 123000 }),
    });
    assert.equal(conflictingClose.status, 409, 'a different closing count must not overwrite accepted reconciliation');
    assert.equal(await readFile(databasePath, 'utf8'), beforeConflictingClose,
      'conflicting close retry must not mutate the accepted shift or feed revision');

    const beforeStaleShiftCheckout = await readFile(databasePath, 'utf8');
    const staleShiftCheckout = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...makeBody(tenantA.id, '99999999-9999-4999-8999-999999999999'),
        shiftId: openedShiftId,
      }),
    });
    assert.equal(staleShiftCheckout.status, 409,
      'offline checkout must not be reassigned to another active shift when its original shift is closed');
    const staleShiftCheckoutBody = await staleShiftCheckout.json() as { code?: string; error?: string };
    assert.equal(staleShiftCheckoutBody.code, 'CHECKOUT_SHIFT_CONFLICT');
    assert.match(staleShiftCheckoutBody.error || '', /will not be moved to another shift/i);
    assert.equal(await readFile(databasePath, 'utf8'), beforeStaleShiftCheckout,
      'stale shift checkout conflict must not mutate stock, orders, cash or sync feed');

    const malformedShiftCheckout = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...makeBody(tenantA.id, '88888888-8888-4888-8888-888888888888'),
        shiftId: 42,
      }),
    });
    assert.equal(malformedShiftCheckout.status, 400,
      'malformed client shift identity must be rejected rather than falling back to the current shift');

    const shiftCloseFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=${shiftOpenResult.syncReceipt?.acceptedRevision || 0}&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const shiftCloseFeed = await shiftCloseFeedResponse.json() as {
      changes?: Array<{ aggregateType?: string; aggregateId?: string; operation?: string; payload?: { status?: string; actualCashMmk?: number; varianceMmk?: number } }>;
    };
    const closedShiftChange = shiftCloseFeed.changes?.find((change) => change.aggregateId === openedShiftId);
    assert.equal(closedShiftChange?.aggregateType, 'shift');
    assert.equal(closedShiftChange?.operation, 'update');
    assert.equal(closedShiftChange?.payload?.status, 'closed');
    assert.equal(closedShiftChange?.payload?.actualCashMmk, 124000);
    assert.equal(closedShiftChange?.payload?.varianceMmk, -1000);
    const afterShiftAudit = JSON.parse(await readFile(databasePath, 'utf8'));
    assert.ok(afterShiftAudit.adminAuditLogs.some((entry: { action?: string; tenantId?: string }) =>
      entry.action === 'Cash Shift Opened' && entry.tenantId === tenantA.id));
    assert.ok(afterShiftAudit.adminAuditLogs.some((entry: { action?: string; tenantId?: string }) =>
      entry.action === 'Cash Shift Closed' && entry.tenantId === tenantA.id));

    const checker = initial.staff.find((member) => member.tenantId === tenantA.id && member.role === 'store_owner');
    assert.ok(checker, 'Tenant A Checker account must exist');
    const checkerToken = signSessionToken({
      id: checker.id, role: checker.role, tenantId: checker.tenantId, name: checker.name, email: checker.email,
    });
    const beforeApprovalRevision = JSON.parse(await readFile(databasePath, 'utf8')).tenantSyncRevisions?.[tenantA.id] || 0;
    const approvalResponse = await fetch(`${baseUrl}/api/inventory-approvals`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'stock_adjustment', tenantId: tenantA.id, productId: syncProduct.id,
        summary: 'Offline sync feed stock adjustment test',
        payload: { productId: syncProduct.id, variantId: syncVariant.id, delta: 1, note: 'Sync feed integration test' },
        syncEventId: 'abababab-abab-4bab-8bab-abababababab',
      }),
    });
    assert.equal(approvalResponse.status, 201, 'Maker must be able to submit an inventory approval request.');
    const approvalResult = await approvalResponse.json() as {
      request?: { id?: string; status?: string };
      syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
    };
    const approvalId = approvalResult.request?.id;
    assert.ok(approvalId, 'Maker approval request must be persisted.');
    assert.equal(approvalResult.syncReceipt?.tenantId, tenantA.id);
    assert.ok((approvalResult.syncReceipt?.acceptedRevision || 0) > beforeApprovalRevision);

    const exactApprovalReplay = await fetch(`${baseUrl}/api/inventory-approvals`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'stock_adjustment', tenantId: tenantA.id, productId: syncProduct.id,
        summary: 'Offline sync feed stock adjustment test',
        payload: { productId: syncProduct.id, variantId: syncVariant.id, delta: 1, note: 'Sync feed integration test' },
        syncEventId: 'abababab-abab-4bab-8bab-abababababab',
      }),
    });
    assert.equal(exactApprovalReplay.status, 200, 'Exact offline Maker request replay must return the original server approval.');
    const replayedApproval = await exactApprovalReplay.json() as typeof approvalResult;
    assert.equal(replayedApproval.request?.id, approvalId);
    assert.deepEqual(replayedApproval.syncReceipt, approvalResult.syncReceipt);
    const conflictingApprovalReplay = await fetch(`${baseUrl}/api/inventory-approvals`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'stock_adjustment', tenantId: tenantA.id, productId: syncProduct.id,
        summary: 'Offline sync feed stock adjustment test',
        payload: { productId: syncProduct.id, variantId: syncVariant.id, delta: 2, note: 'Changed sync payload' },
        syncEventId: 'abababab-abab-4bab-8bab-abababababab',
      }),
    });
    assert.equal(conflictingApprovalReplay.status, 409, 'Changed inventory payload under the same sync event ID must be rejected.');

    const checkerFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=${beforeApprovalRevision}&limit=200`,
      { headers: { authorization: `Bearer ${checkerToken}` } },
    );
    assert.equal(checkerFeedResponse.status, 200);
    const checkerFeed = await checkerFeedResponse.json() as {
      changes?: Array<{ aggregateType: string; aggregateId: string; payload?: { makerId?: string } }>;
    };
    assert.ok(checkerFeed.changes?.some((change) =>
      change.aggregateType === 'approval_request' && change.aggregateId === approvalId
    ), 'Authorized Checker must receive the maker approval request through downsync.');

    const approvalReviewResponse = await fetch(
      `${baseUrl}/api/inventory-approvals/${encodeURIComponent(approvalId)}/review`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${checkerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', note: 'Approved by sync feed integration test.' }),
      },
    );
    assert.equal(approvalReviewResponse.status, 200, 'Checker must be able to approve the inventory request.');
    const makerFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=${beforeApprovalRevision}&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(makerFeedResponse.status, 200);
    const makerFeed = await makerFeedResponse.json() as {
      changes?: Array<{ aggregateType: string; aggregateId: string; operation: string; payload?: unknown }>;
    };
    assert.ok(makerFeed.changes?.some((change) =>
      change.aggregateType === 'approval_request' && change.aggregateId === approvalResult.request!.id && change.operation === 'update'
    ), 'Maker must receive the Checker decision through downsync.');
    assert.ok(makerFeed.changes?.some((change) =>
      change.aggregateType === 'product' && change.aggregateId === syncProduct.id && change.operation === 'update'
    ), 'Maker must receive the approved product stock snapshot.');
    assert.ok(makerFeed.changes?.some((change) => change.aggregateType === 'stock_movement'),
      'Maker must receive the approved stock ledger movement.');

    const customerCreateEvent = 'caca0001-1111-4111-8111-111111111111';
    const beforeCustomerRevision = JSON.parse(await readFile(databasePath, 'utf8')).tenantSyncRevisions?.[tenantA.id] || 0;
    const customerCreateBody = {
      tenantId: tenantA.id, name: 'Offline Sync Customer', phone: '09123456789',
      email: 'offline-sync@example.test', notes: 'Created while disconnected',
      creditBalanceMmk: 5000, creditLimitMmk: 15000, syncEventId: customerCreateEvent,
    };
    const customerCreateResponse = await fetch(`${baseUrl}/api/customers`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(customerCreateBody),
    });
    assert.equal(customerCreateResponse.status, 201, 'Customer creation must accept a client-generated offline event ID.');
    const customerCreateResult = await customerCreateResponse.json() as {
      customer?: { id: string; tenantId: string; creditBalanceMmk: number };
      syncReceipt?: { eventId: string; tenantId: string; acceptedRevision: number };
    };
    const offlineCustomerId = customerCreateResult.customer?.id;
    assert.equal(offlineCustomerId, `cust_${customerCreateEvent}`, 'Customer ID must remain stable across offline retries.');
    assert.equal(customerCreateResult.customer?.creditBalanceMmk, 5000);
    assert.equal(customerCreateResult.syncReceipt?.eventId, customerCreateEvent);
    assert.equal(customerCreateResult.syncReceipt?.tenantId, tenantA.id);

    const replayCustomerCreate = await fetch(`${baseUrl}/api/customers`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(customerCreateBody),
    });
    assert.equal(replayCustomerCreate.status, 200, 'Exact customer create retry must return the original accepted customer.');
    const replayCustomerResult = await replayCustomerCreate.json() as typeof customerCreateResult;
    assert.equal(replayCustomerResult.customer?.id, offlineCustomerId);
    assert.deepEqual(replayCustomerResult.syncReceipt, customerCreateResult.syncReceipt);

    const changedCustomerCreate = await fetch(`${baseUrl}/api/customers`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...customerCreateBody, phone: '09999999999' }),
    });
    assert.equal(changedCustomerCreate.status, 409, 'Changed customer details under the same event ID must be rejected.');

    const customerUpdateEvent = 'caca0002-2222-4222-8222-222222222222';
    const customerUpdateResponse = await fetch(`${baseUrl}/api/customers/${encodeURIComponent(offlineCustomerId!)}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Offline Sync Customer Updated', notes: 'Updated after reconnect', syncEventId: customerUpdateEvent }),
    });
    assert.equal(customerUpdateResponse.status, 200, 'Customer profile update must publish a sync receipt.');
    const customerUpdateResult = await customerUpdateResponse.json() as {
      customer?: { name: string };
      syncReceipt?: { eventId: string; tenantId: string; acceptedRevision: number };
    };
    assert.equal(customerUpdateResult.customer?.name, 'Offline Sync Customer Updated');
    assert.equal(customerUpdateResult.syncReceipt?.eventId, customerUpdateEvent);

    const creditEvent = 'caca0003-3333-4333-8333-333333333333';
    const creditResponse = await fetch(`${baseUrl}/api/customers/${encodeURIComponent(offlineCustomerId!)}/credit`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'repayment', amountMmk: 500, paymentChannel: 'kbzpay', note: 'Offline repayment after reconnect', syncEventId: creditEvent }),
    });
    assert.equal(creditResponse.status, 201, 'Customer credit repayment must be accepted with an idempotent sync event ID.');
    const creditResult = await creditResponse.json() as {
      customer?: { creditBalanceMmk: number };
      transaction?: { id: string; amountMmk: number; balanceAfterMmk: number };
      syncReceipt?: { eventId: string; tenantId: string; acceptedRevision: number };
    };
    assert.equal(creditResult.customer?.creditBalanceMmk, 4500);
    assert.equal(creditResult.transaction?.balanceAfterMmk, 4500);
    assert.equal(creditResult.syncReceipt?.eventId, creditEvent);

    const replayCredit = await fetch(`${baseUrl}/api/customers/${encodeURIComponent(offlineCustomerId!)}/credit`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'repayment', amountMmk: 500, paymentChannel: 'kbzpay', note: 'Offline repayment after reconnect', syncEventId: creditEvent }),
    });
    assert.equal(replayCredit.status, 200, 'Exact credit retry must not charge the customer twice.');
    const replayCreditResult = await replayCredit.json() as typeof creditResult;
    assert.equal(replayCreditResult.transaction?.id, creditResult.transaction?.id);
    assert.equal(replayCreditResult.customer?.creditBalanceMmk, 4500);

    const conflictingCreditReplay = await fetch(`${baseUrl}/api/customers/${encodeURIComponent(offlineCustomerId!)}/credit`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'repayment', amountMmk: 600, paymentChannel: 'kbzpay', note: 'Changed amount', syncEventId: creditEvent }),
    });
    assert.equal(conflictingCreditReplay.status, 409, 'Changed amount under an accepted credit event ID must be rejected.');

    const customerFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=${beforeCustomerRevision}&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(customerFeedResponse.status, 200);
    const customerFeed = await customerFeedResponse.json() as {
      changes?: Array<{ aggregateType: string; aggregateId: string; eventId: string; operation: string }>;
    };
    assert.ok(customerFeed.changes?.some((change) => change.aggregateType === 'customer' && change.aggregateId === offlineCustomerId && change.operation === 'create'));
    assert.ok(customerFeed.changes?.some((change) => change.aggregateType === 'customer' && change.aggregateId === offlineCustomerId && change.operation === 'update'));
    assert.ok(customerFeed.changes?.some((change) => change.aggregateType === 'customer_credit' && change.eventId === creditEvent));

    const expenseEvent = 'caca0004-4444-4444-8444-444444444444';
    const beforeExpenseRevision = JSON.parse(await readFile(databasePath, 'utf8')).tenantSyncRevisions?.[tenantA.id] || 0;
    const expenseBody = {
      tenantId: tenantA.id, category: 'utilities', title: 'Offline Internet Service',
      amountMmk: 12000, paidFromCashDrawer: false, syncEventId: expenseEvent,
    };
    const expenseResponse = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(expenseBody),
    });
    assert.equal(expenseResponse.status, 201, 'Manager must be able to upload an offline non-cash expense.');
    const expenseResult = await expenseResponse.json() as {
      expense?: { id: string; amountMmk: number; paidFromCashDrawer: boolean };
      syncReceipt?: { eventId: string; tenantId: string; acceptedRevision: number };
    };
    assert.equal(expenseResult.expense?.id, `exp_${expenseEvent}`);
    assert.equal(expenseResult.expense?.amountMmk, 12000);
    assert.equal(expenseResult.expense?.paidFromCashDrawer, false);
    assert.equal(expenseResult.syncReceipt?.eventId, expenseEvent);

    const replayExpense = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(expenseBody),
    });
    assert.equal(replayExpense.status, 200, 'Exact expense retry must return the original expense without double recording.');
    const replayExpenseResult = await replayExpense.json() as typeof expenseResult;
    assert.equal(replayExpenseResult.expense?.id, expenseResult.expense?.id);
    assert.deepEqual(replayExpenseResult.syncReceipt, expenseResult.syncReceipt);

    const conflictingExpense = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...expenseBody, amountMmk: 13000 }),
    });
    assert.equal(conflictingExpense.status, 409, 'Changed expense amount under the same event ID must be rejected.');

    const expenseFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=${beforeExpenseRevision}&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(expenseFeedResponse.status, 200);
    const expenseFeed = await expenseFeedResponse.json() as {
      changes?: Array<{ aggregateType: string; aggregateId: string; eventId: string }>;
    };
    assert.ok(expenseFeed.changes?.some((change) =>
      change.aggregateType === 'expense' && change.aggregateId === expenseResult.expense?.id && change.eventId === expenseEvent
    ), 'Authorized tenant staff must receive the accepted expense through downsync.');

    const heldTicketEvent = 'caca0005-5555-4555-8555-555555555555';
    const beforeHeldTicketRevision = JSON.parse(await readFile(databasePath, 'utf8')).tenantSyncRevisions?.[tenantA.id] || 0;
    const heldTicketBody = {
      tenantId: tenantA.id, label: 'Offline held bill', customerName: 'Offline Guest',
      discountMmk: 0, items: [{
        cartKey: 'offline-held-line', productId: syncProduct.id, variantId: syncVariant.id,
        title: syncProduct.title, variantTitle: syncVariant.title,
        sku: syncVariant.sku, unitPriceMmk: 1000, quantity: 1, modifiers: [],
      }],
      syncEventId: heldTicketEvent,
    };
    const heldTicketResponse = await fetch(`${baseUrl}/api/held-tickets`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(heldTicketBody),
    });
    assert.equal(heldTicketResponse.status, 201, 'Held ticket must be accepted with a client-generated sync event ID.');
    const heldTicketResult = await heldTicketResponse.json() as {
      ticket?: { id: string; label: string };
      syncReceipt?: { eventId: string; tenantId: string; acceptedRevision: number };
    };
    assert.equal(heldTicketResult.ticket?.id, `hold_${heldTicketEvent}`);
    assert.equal(heldTicketResult.syncReceipt?.eventId, heldTicketEvent);

    const heldTicketReplay = await fetch(`${baseUrl}/api/held-tickets`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(heldTicketBody),
    });
    assert.equal(heldTicketReplay.status, 200, 'Exact held ticket retry must not create a duplicate ticket.');
    const heldTicketReplayResult = await heldTicketReplay.json() as typeof heldTicketResult;
    assert.equal(heldTicketReplayResult.ticket?.id, heldTicketResult.ticket?.id);

    const tableForSync = initial.tables.find((table) => table.tenantId === tenantA.id);
    assert.ok(tableForSync, 'Tenant A must have a table fixture for conflict-aware sync.');
    const tableEvent = 'caca0006-6666-4666-8666-666666666666';
    const targetTableStatus = tableForSync.status === 'available' ? 'occupied' : 'available';
    const tableUpdateResponse = await fetch(`${baseUrl}/api/tables/${encodeURIComponent(tableForSync.id)}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ status: targetTableStatus, baseStatus: tableForSync.status, syncEventId: tableEvent }),
    });
    assert.equal(tableUpdateResponse.status, 200, 'Table status must accept a matching base status and return a sync receipt.');
    const tableUpdateResult = await tableUpdateResponse.json() as {
      table?: { id: string; status: string };
      syncReceipt?: { eventId: string; tenantId: string; acceptedRevision: number };
    };
    assert.equal(tableUpdateResult.table?.status, targetTableStatus);
    assert.equal(tableUpdateResult.syncReceipt?.eventId, tableEvent);

    const staleTableEvent = 'caca0007-7777-4777-8777-777777777777';
    const staleTableResponse = await fetch(`${baseUrl}/api/tables/${encodeURIComponent(tableForSync.id)}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        status: tableForSync.status === 'available' ? 'billing' : 'occupied',
        baseStatus: tableForSync.status, syncEventId: staleTableEvent,
      }),
    });
    assert.equal(staleTableResponse.status, 409, 'A stale table base status must be rejected rather than overwriting another device change.');

    const floorFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=${beforeHeldTicketRevision}&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(floorFeedResponse.status, 200);
    const floorFeed = await floorFeedResponse.json() as {
      changes?: Array<{ aggregateType: string; aggregateId: string; eventId: string }>;
    };
    assert.ok(floorFeed.changes?.some((change) =>
      change.aggregateType === 'held_ticket' && change.aggregateId === heldTicketResult.ticket?.id && change.eventId === heldTicketEvent
    ), 'Authorized tenant users must receive accepted held tickets through downsync.');
    assert.ok(floorFeed.changes?.some((change) =>
      change.aggregateType === 'table' && change.aggregateId === tableForSync.id && change.eventId === tableEvent
    ), 'Authorized tenant users must receive accepted table status changes through downsync.');

    const heldTicketDeleteResponse = await fetch(
      `${baseUrl}/api/held-tickets/${encodeURIComponent(heldTicketResult.ticket!.id)}`,
      { method: 'DELETE', headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(heldTicketDeleteResponse.status, 200, 'Held ticket deletion must succeed for an authorized tenant operator.');
    const heldTicketDeleteResult = await heldTicketDeleteResponse.json() as {
      syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
    };
    assert.equal(heldTicketDeleteResult.syncReceipt?.tenantId, tenantA.id);
    assert.ok((heldTicketDeleteResult.syncReceipt?.acceptedRevision || 0) > 0);

    const tableCreateResponse = await fetch(`${baseUrl}/api/tables`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: tenantA.id, label: 'Offline Sync Delete Fixture', seats: 2 }),
    });
    assert.equal(tableCreateResponse.status, 201, 'Authorized settings operator can add a table.');
    const tableCreateResult = await tableCreateResponse.json() as {
      table?: { id?: string; status?: string };
      syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
    };
    assert.ok(tableCreateResult.table?.id);
    assert.equal(tableCreateResult.syncReceipt?.tenantId, tenantA.id);
    const tableCreateFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=0&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const tableCreateFeed = await tableCreateFeedResponse.json() as {
      changes?: Array<{ aggregateType?: string; aggregateId?: string; operation?: string; eventId?: string }>;
    };
    assert.ok(tableCreateFeed.changes?.some((change) =>
      change.aggregateType === 'table' && change.aggregateId === tableCreateResult.table?.id &&
      change.operation === 'create' && change.eventId === tableCreateResult.syncReceipt?.eventId
    ), 'Table creation must reach other authorized tenant devices.');

    const tableDeleteResponse = await fetch(`${baseUrl}/api/tables/${encodeURIComponent(tableCreateResult.table!.id!)}`, {
      method: 'DELETE', headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(tableDeleteResponse.status, 200, 'An available table with no active order can be removed.');
    const tableDeleteResult = await tableDeleteResponse.json() as {
      syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
    };
    assert.equal(tableDeleteResult.syncReceipt?.tenantId, tenantA.id);

    const deletionFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=0&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const deletionFeed = await deletionFeedResponse.json() as {
      changes?: Array<{ aggregateType?: string; aggregateId?: string; operation?: string; eventId?: string }>;
    };
    assert.ok(deletionFeed.changes?.some((change) =>
      change.aggregateType === 'held_ticket' && change.aggregateId === heldTicketResult.ticket?.id &&
      change.operation === 'delete' && change.eventId === heldTicketDeleteResult.syncReceipt?.eventId
    ), 'Held ticket deletions must reach other authorized tenant devices.');
    assert.ok(deletionFeed.changes?.some((change) =>
      change.aggregateType === 'table' && change.aggregateId === tableCreateResult.table?.id &&
      change.operation === 'delete' && change.eventId === tableDeleteResult.syncReceipt?.eventId
    ), 'Table deletions must reach other authorized tenant devices.');
    const beforeCustomerDelete = await readFile(databasePath, 'utf8');
    const customerDeleteResponse = await fetch(`${baseUrl}/api/customers/cust_mm_2`, {
      method: 'DELETE', headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(customerDeleteResponse.status, 409,
      'Customer with outstanding credit and transaction history must not be deleted.');
    assert.equal(await readFile(databasePath, 'utf8'), beforeCustomerDelete,
      'Blocked customer deletion must preserve credit transactions and all tenant data.');

    const historyFreeCustomerCreate = await fetch(`${baseUrl}/api/customers`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: tenantA.id, name: 'Sync Tombstone Customer', phone: '09-00000000',
        syncEventId: 'd0d00010-1010-4010-8010-101010101010',
      }),
    });
    assert.equal(historyFreeCustomerCreate.status, 201, 'A history-free customer can be created.');
    const historyFreeCustomer = await historyFreeCustomerCreate.json() as { customer?: { id?: string } };
    assert.ok(historyFreeCustomer.customer?.id);
    const historyFreeCustomerDelete = await fetch(
      `${baseUrl}/api/customers/${encodeURIComponent(historyFreeCustomer.customer!.id!)}`,
      { method: 'DELETE', headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(historyFreeCustomerDelete.status, 200, 'A customer with no financial or loyalty history can be deleted.');
    const historyFreeCustomerDeleteResult = await historyFreeCustomerDelete.json() as {
      syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
    };
    assert.equal(historyFreeCustomerDeleteResult.syncReceipt?.tenantId, tenantA.id);
    const customerTombstoneFeedResponse = await fetch(
      `${baseUrl}/api/sync/changes?cursor=0&limit=200`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const customerTombstoneFeed = await customerTombstoneFeedResponse.json() as {
      changes?: Array<{ aggregateType?: string; aggregateId?: string; operation?: string; eventId?: string; payload?: { tenantId?: string; id?: string } }>;
    };
    assert.ok(customerTombstoneFeed.changes?.some((change) =>
      change.aggregateType === 'customer' && change.aggregateId === historyFreeCustomer.customer?.id &&
      change.operation === 'delete' && change.eventId === historyFreeCustomerDeleteResult.syncReceipt?.eventId &&
      change.payload?.tenantId === tenantA.id && change.payload.id === historyFreeCustomer.customer?.id
    ), 'History-free customer deletion must be delivered as a tenant-matched tombstone.');

    const orderForKitchenSync = initial.orders.find((order) => order.tenantId === tenantA.id);
    assert.ok(orderForKitchenSync, 'Tenant A must have an order fixture for offline kitchen status sync.');
    const kitchenEvent = 'a0a80008-8888-4888-8888-888888888888';
    const baseKitchenStatus = orderForKitchenSync.kitchenStatus || 'pending';
    const kitchenResponse = await fetch(`${baseUrl}/api/orders/${encodeURIComponent(orderForKitchenSync.id)}/status`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ kitchenStatus: 'preparing', baseKitchenStatus, syncEventId: kitchenEvent }),
    });
    assert.equal(kitchenResponse.status, 200, 'Kitchen status update must accept a matching base status and return a sync receipt.');
    const kitchenResult = await kitchenResponse.json() as {
      order?: { id: string; kitchenStatus?: string };
      syncReceipt?: { eventId: string; tenantId: string; acceptedRevision: number };
    };
    assert.equal(kitchenResult.order?.kitchenStatus, 'preparing');
    assert.equal(kitchenResult.syncReceipt?.eventId, kitchenEvent);

    const replayKitchen = await fetch(`${baseUrl}/api/orders/${encodeURIComponent(orderForKitchenSync.id)}/status`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ kitchenStatus: 'preparing', baseKitchenStatus, syncEventId: kitchenEvent }),
    });
    assert.equal(replayKitchen.status, 200, 'Exact kitchen status retry must return the original receipt.');

    const staleKitchenEvent = 'a0a80009-9999-4999-8999-999999999999';
    const staleKitchen = await fetch(`${baseUrl}/api/orders/${encodeURIComponent(orderForKitchenSync.id)}/status`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ kitchenStatus: 'ready', baseKitchenStatus, syncEventId: staleKitchenEvent }),
    });
    assert.equal(staleKitchen.status, 409, 'A stale kitchen base status must not overwrite another device transition.');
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
