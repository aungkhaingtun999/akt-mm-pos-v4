import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const catalog = readFileSync(new URL('../src/components/CatalogInventoryView.tsx', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../src/components/AdminControlView.tsx', import.meta.url), 'utf8');
const queue = readFileSync(new URL('../src/components/InventoryApprovalQueue.tsx', import.meta.url), 'utf8');

test('all six catalog and inventory actions submit Maker approval requests', () => {
  for (const action of [
    'product_create',
    'product_update',
    'product_delete',
    'bulk_import',
    'stock_adjustment',
    'ledger_entry',
  ]) {
    assert.match(app, new RegExp(`submitInventoryApproval\\('${action}'`), `Missing ${action} submission`);
  }
});

test('catalog mutation UI is enabled by Maker permission, not legacy manageCatalog', () => {
  assert.match(app, /canManageCatalog=\{activePermissions\.requestCatalogChanges === true\}/u);
});

test('Maker and Checker approval APIs are connected to the UI', () => {
  assert.match(app, /fetch\(`\/api\/inventory-approvals\?tenantId=/u);
  assert.match(app, /\/api\/inventory-approvals\/\$\{encodeURIComponent\(requestId\)\}\/review/u);
  assert.match(admin, /<InventoryApprovalQueue/u);
});

test('approval queue does not offer self-approval', () => {
  assert.match(queue, /request\.makerId === currentUserId/u);
  assert.match(queue, /canReview && request\.status === 'pending' && !ownRequest/u);
});

test('cashier Maker and Checker accounts can open the approval-only Admin view', () => {
  assert.match(app, /activePermissions\.requestCatalogChanges === true \|\| activePermissions\.approveCatalogChanges === true/u);
  assert.match(admin, /operatorRole === 'cashier' && canViewApprovals \? 'approvals' : 'staff'/u);
  assert.match(admin, /tab === 'staff' && operatorRole !== 'cashier'/u);
  assert.match(admin, /tab === 'audit' && operatorRole !== 'cashier'/u);
});

test('catalog reports pending approval rather than claiming the data changed', () => {
  assert.match(catalog, /Product creation submitted for Checker approval\. Product data has not changed yet\./u);
  assert.match(catalog, /Product changes submitted for Checker approval\. Product data has not changed yet\./u);
  assert.match(catalog, /Stock adjustment request submitted/u);
  assert.match(catalog, /Stock ledger entry submitted for Checker approval\. Stock has not changed yet\./u);
  assert.match(catalog, /No products or stock have changed yet\./u);
});

test('catalog UI no longer calls direct manual mutation endpoints', () => {
  assert.doesNotMatch(app, /fetch\(['"]\/api\/products(?:\/|['"])/u);
});


test('pricing rule approvals show a before/after comparison for Checker review', () => {
  assert.match(queue, /Pricing Rule Comparison/u);
  assert.match(queue, /Previous approved rule/u);
  assert.match(queue, /Proposed rule/u);
  assert.match(queue, /Price change:/u);
  assert.match(queue, /effectiveFrom/u);
  assert.match(queue, /beforeSnapshot/u);
});


test('pricing approval queue resolves product, variant and customer names from tenant-scoped data', () => {
  assert.match(app, /products=\{tenantProducts\}/u);
  assert.match(app, /customers=\{tenantCustomers\}/u);
  assert.match(admin, /products: Product\[\]/u);
  assert.match(admin, /customers: Customer\[\]/u);
  assert.match(admin, /products=\{products\}/u);
  assert.match(admin, /customers=\{customers\}/u);
  assert.match(queue, /Product: <strong/u);
  assert.match(queue, /Variant: <strong/u);
  assert.match(queue, /Customer: <strong/u);
  assert.match(queue, /Unknown product/u);
  assert.match(queue, /Unknown variant/u);
  assert.match(queue, /Unknown customer/u);
});


const ordersUi = readFileSync(new URL('../src/components/OrdersKitchenView.tsx', import.meta.url), 'utf8');

test('refund modal identifies each sale line by ID and modifier selection', () => {
  assert.ok(ordersUi.includes("li.id ? `Sale line ${li.id.slice(0, 8)}` : `Legacy sale line ${index + 1} (ID unavailable)`"));
  assert.match(ordersUi, /modifier\.groupName.*modifier\.optionLabel/u);
  assert.match(ordersUi, /Previous refund records do not identify the original sale line/u);
  assert.match(ordersUi, /Ask an Owner to reconcile the legacy refund/u);
});

test('refund modal submits only selected quantities with exact sale line identity', () => {
  assert.match(ordersUi, /orderLineId: line\.id/u);
  assert.match(ordersUi, /quantity: returnQtyMap\[lineKey\(line, index\)\] \|\| 0/u);
  assert.match(ordersUi, /\.filter\(\(item\) => item\.quantity > 0\)/u);
});

const pricingPanel = readFileSync(new URL('../src/components/PricingRulesPanel.tsx', import.meta.url), 'utf8');

test('pricing rule effective-from default uses the local calendar date, not UTC date slicing', () => {
  assert.match(pricingPanel, /date\.getFullYear\(\)/u);
  assert.match(pricingPanel, /date\.getMonth\(\) \+ 1/u);
  assert.match(pricingPanel, /date\.getDate\(\)/u);
  assert.match(pricingPanel, /useState\(getLocalDateInputValue\)/u);
  assert.doesNotMatch(pricingPanel, /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/u);
});
