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

test('CSV import offers explicit create and additive restock modes without silent upsert', () => {
  assert.match(catalog, /New products only/u);
  assert.match(catalog, /Restock existing only/u);
  assert.match(catalog, /Restock matches \+ create new unmatched/u);
  assert.match(catalog, /importMode/u);
  assert.match(catalog, /upsertBySku: false/u);
  assert.match(catalog, /Restock never overwrites the existing selling price or stock balance/u);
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
  assert.match(pricingPanel, /now\.getFullYear\(\)/u);
  assert.match(pricingPanel, /now\.getMonth\(\) \+ 1/u);
  assert.match(pricingPanel, /now\.getDate\(\)/u);
  assert.match(pricingPanel, /useState\(localDateInputValue\)/u);
  assert.doesNotMatch(pricingPanel, /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/u);
});

test('pricing form resets stale product, variant and customer selections when tenant data changes', () => {
  assert.match(pricingPanel, /Tenant switches can replace the available products\/customers/u);
  assert.match(pricingPanel, /products\.find\(\(item\) => item\.id === productId\)/u);
  assert.match(pricingPanel, /customers\.some\(\(item\) => item\.id === customerId\)/u);
});

test('pricing form uses the local calendar date and validates effective date ranges', () => {
  assert.match(pricingPanel, /getFullYear\(\)/u);
  assert.match(pricingPanel, /getMonth\(\)/u);
  assert.match(pricingPanel, /getDate\(\)/u);
  assert.match(pricingPanel, /Enter a valid effective date range/u);
});

test('pricing form handles empty product and customer lists without submitting invalid rules', () => {
  assert.match(pricingPanel, /Add a product and variant to this store/u);
  assert.match(pricingPanel, /Add a customer to this store/u);
  assert.match(pricingPanel, /customers\.length === 0/u);
});

test('approved pricing rules distinguish scheduled, effective and expired rules', () => {
  assert.match(pricingPanel, /Scheduled/u);
  assert.match(pricingPanel, /Expired/u);
  assert.match(pricingPanel, /Effective/u);
  assert.match(pricingPanel, /Approved rules for selected variant/u);
});

test('minimum selling price UI accepts zero consistently with server validation', () => {
  assert.match(pricingPanel, /min="0" step="0\.01" value=\{minimum\}/u);
});

test('pricing form discards unsent drafts when the active tenant changes', () => {
  assert.match(pricingPanel, /setKind\('promotion'\)[\s\S]*setPrice\(''\)[\s\S]*setMinimum\(''\)[\s\S]*setMinQuantity\('6'\)[\s\S]*setFrom\(localDateInputValue\(\)\)[\s\S]*setTo\(''\)[\s\S]*\}, \[tenantId\]\)/u);
});

test('mobile approval queue supports safe multi-select and batch review actions', () => {
  assert.match(queue, /reviewableRequests = useMemo/u);
  assert.match(queue, /request\.makerId !== currentUserId/u);
  assert.match(queue, /aria-label=\{`Select \$\{request\.action === 'ledger_entry'/u);
  assert.match(queue, /Approve selected/u);
  assert.match(queue, /Reject selected/u);
  assert.match(queue, /const selectAll = \(\)/u);
  assert.match(queue, /const clearSelection = \(\)/u);
  assert.match(queue, /window\.confirm/u);
  assert.match(queue, /for \(const target of targets\)/u);
  assert.match(queue, /completed\} completed; \$\{failed\.length\} failed/u);
});

test('bulk pricing approval card summarizes variants and hides raw JSON by default', () => {
  assert.match(queue, /Products \/ variants/u);
  assert.match(queue, /Before:/u);
  assert.match(queue, /Proposed/u);
  assert.match(queue, /bulkItems\.slice\(0, 4\)/u);
  assert.match(queue, /more variants/u);
  assert.doesNotMatch(queue, /JSON\.stringify\(request\.payload, null, 2\)[\s\S]*bulk_price_update/u);
});

test('mobile approval selection uses an accessible touch-friendly button checkbox', () => {
  assert.match(queue, /type="button"[\s\S]*?role="checkbox"/u);
  assert.match(queue, /aria-checked=\{selected\}/u);
  assert.match(queue, /h-12 w-12 shrink-0 touch-manipulation/u);
  assert.match(queue, /onClick=\{\(\) => toggleSelected\(request\.id\)\}/u);
  assert.match(queue, /disabled=\{batchBusy \|\| Boolean\(busyId\)\}/u);
});

test('bulk pricing variants can be expanded and collapsed on mobile', () => {
  assert.match(queue, /expandedBulkIds\.includes\(request\.id\) \? bulkItems : bulkItems\.slice\(0, 4\)/u);
  assert.match(queue, /aria-expanded=\{expandedBulkIds\.includes\(request\.id\)\}/u);
  assert.match(queue, /Show \$\{bulkItems\.length - 4\} more variants/u);
  assert.match(queue, /Show fewer variants/u);
  assert.match(queue, /setExpandedBulkIds/u);
});


test('bulk pricing approval exposes independent pending variant decisions', () => {
  assert.match(queue, /request\.itemReviews\?\.\[itemKey\]/u);
  assert.match(queue, /Select \$\{product\?\.title \|\| 'Product'\} \$\{variant\?\.title \|\| 'Variant'\}/u);
  assert.match(queue, /Approve this variant/u);
  assert.match(queue, /Reject this variant/u);
  assert.match(queue, /itemReviews\?\./u);
  assert.match(queue, /Other variants remain pending/u);
  assert.match(queue, /request\.itemReviews\?\.\[itemKey\]/u);
  assert.match(queue, /const reviewTargets: Array<\{ token: string; requestId: string; itemKey\?: string; label: string \}> = reviewableRequests\.flatMap/u);
  assert.match(queue, /target\.itemKey/u);
});

test('per-variant approval decisions are sent to the server and applied to only one variant', () => {
  assert.match(app, /itemKey\?: string/u);
  assert.match(app, /\.\.\.\(itemKey \? \{ itemKey \} : \{\}\)/u);
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(server, /body\.itemKey !== undefined/u);
  assert.match(server, /items\.find\(\(item\) => .*body\.itemKey/u);
  assert.match(server, /items: \[targetItem\]/u);
  assert.match(server, /Bulk Pricing Variant Approved/u);
  assert.match(server, /Bulk Pricing Variant Rejected/u);
  assert.match(server, /allDecided/u);
  assert.match(server, /This bulk request has per-variant decisions/u);
});

test('batch variant review continues after an individual item failure and reports partial completion', () => {
  const start = queue.indexOf('const submitBatch = async');
  const end = queue.indexOf('const money =', start);
  const batch = queue.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(batch, /for \(const target of targets\)/u);
  assert.match(batch, /await onReview\(target\.requestId, decision, notes\[target\.requestId\] \|\| '', target\.itemKey\)/u);
  assert.match(batch, /catch \(err\)/u);
  assert.match(batch, /failed\.push\(/u);
  assert.match(batch, /\$\{completed\} completed; \$\{failed\.length\} failed/u);
});

test('each per-variant review records an identifiable audit action and actor', () => {
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const start = server.indexOf("if (body.itemKey !== undefined)");
  const end = server.indexOf("} else {", start);
  const review = server.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(review, /Bulk Pricing Variant Approved/u);
  assert.match(review, /Bulk Pricing Variant Rejected/u);
  assert.match(review, /String\(targetItem\.productId\).*String\(targetItem\.variantId\).*body\.decision.*auth\.name/u);
  assert.match(review, /checkerId: auth\.id/u);
  assert.match(review, /checkerName: auth\.name/u);
  assert.match(review, /reviewedAt/u);
});


test('CSV bulk-import approval requests render a readable row review instead of raw JSON', () => {
  assert.ok(queue.includes("request.action === 'bulk_import'"));
  assert.match(queue, /CSV Import Review/u);
  for (const label of ['Product', 'Category', 'Variant', 'SKU', 'Barcode', 'Unit', 'Supplier', 'Batch', 'Description', 'Price (MMK)', 'Cost (MMK)', 'Opening stock']) {
    assert.ok(queue.includes(label), `Missing CSV review column: ${label}`);
  }
  assert.match(queue, /No import rows were found in this request/u);
  assert.match(queue, /Review the imported values above before approving/u);
  const bulkImportBranch = queue.indexOf("request.action === 'bulk_import'");
  assert.ok(bulkImportBranch >= 0, 'bulk_import must have a dedicated renderer');
  assert.doesNotMatch(queue, /JSON\.stringify\(request\.payload, null, 2\)/u, 'approval payloads must never fall back to raw JSON');
});

test('bulk-import review displays the fields actually submitted by the CSV importer', () => {
  for (const field of ['title', 'category', 'variantTitle', 'sku', 'barcode', 'unit', 'supplier', 'batchNo', 'description', 'priceMmk', 'costMmk', 'inventoryQty']) {
    assert.ok(catalog.includes(field), `CSV importer is missing ${field}`);
    assert.ok(queue.includes(field), `Approval review is missing ${field}`);
  }
});


test('CSV import supports independent row selection and Maker-Checker decisions', () => {
  assert.match(queue, /const isBulkImport = request.action === 'bulk_import'/u);
  assert.match(queue, /Select CSV row/u);
  assert.match(queue, /Approve row/u);
  assert.match(queue, /Reject row/u);
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(server, /approval.action === 'bulk_import'/u);
  assert.match(server, /rows: \[targetRow\]/u);
  assert.match(server, /CSV Import Row Approved/u);
  assert.match(server, /CSV Import Row Rejected/u);
});
