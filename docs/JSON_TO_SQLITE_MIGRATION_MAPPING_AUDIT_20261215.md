# JSON to SQLite Migration Mapping Audit — 2026-12-15

## Scope and safety boundary

This is a source-to-schema mapping review for the proposed synthetic JSON-to-SQLite migration harness. It is not a migration implementation and does not read, modify, copy, or convert any customer database. The SQLite migrations remain isolated schema work; no runtime integration, Supabase SQL/RPC, deployment, or PR merge is performed by this audit.

Source reviewed on `feature/sqlite-core-schema-ddl-20261215`:
- `src/types/pos.ts`
- `server/seed.ts`
- `server/sqlite/migrations/0001_core_foundation.sql` through `0005_json_migration_compatibility.sql`
- `server/sqlite/synthetic-core-importer.ts` and its synthetic-only tests
- Existing SQLite schema contract tests.

## Collection mapping

| PosDatabase collection / object | SQLite target | Mapping notes |
|---|---|---|
| `tenants` | `tenants` | Money fields require MMK-to-minor conversion; `taxRatePercent` maps to basis points. |
| `products` | `products` | Product modifiers are JSON; optional descriptive fields map to nullable columns. |
| `products[].variants` | `product_variants` | Price/cost to integer minor units; inventory and threshold quantities remain canonical decimal strings. |
| `orders` | `orders` | Order-level money fields to minor units; tenant/customer links must remain same-tenant. |
| `orders[].items` | `order_items` | Snapshot fields preserved; price, cost and total to minor units; quantity as canonical decimal string. |
| `orders[].items[].modifiers` | `order_item_modifiers` | One row per selected modifier; importer must preserve array order or explicitly document that order is not semantically significant. |
| `customers` | `customers` | Monetary balances/totals to minor units. |
| `creditTransactions` | `credit_transactions` | Append-only; amount and balance to minor units. |
| `itemLedger` | `item_ledger` | Append-only; quantities as canonical decimal strings; optional cost/price to minor units. |
| `tables` | `restaurant_tables` | Tenant-scoped; active order reference must resolve within tenant. |
| `shifts` | `shift_sessions` | Cash totals to minor units; cashier reference must resolve where supplied. |
| `staff` | `staff_members` + `staff_permissions` | Permissions decomposed into boolean columns. |
| staff `passwordHash` / `hasPassword` | `staff_local_credentials` | Local-only; explicitly excluded from cloud snapshots and outbox payloads. |
| `inventoryApprovalRequests` | `inventory_approval_requests` | Payload and before-snapshot stored as JSON; maker/checker references are tenant-scoped. |
| `pricingRules` | `pricing_rules` | Optional legacy collection defaults to empty; prices to minor units; quantities remain decimal strings. |
| `expenses` | `expenses` | Amount to minor units. |
| `heldTickets` | `held_tickets` | Cart items stored as JSON array; discount to minor units. |
| `adminAuditLogs` | `admin_audit_logs` | Append-only; platform-level actor may have no tenant. |
| `rentalInvoices` | `rental_invoices` | Amount to minor units; paid timestamp/status consistency enforced. |
| `locations` | `branch_locations` | Optional legacy collection defaults to empty; code unique per tenant. |
| `planDefinitions` | `platform_plan_definitions` | Global catalog, not tenant-scoped; fee to minor units. |
| `refundIdempotencyRecords` | `refund_idempotency_receipts` | Private receipt response JSON; never publish as tenant bootstrap data. |
| `platformConfig` | `local_platform_config` | Singleton local-only config; secrets/hashes must never enter cloud snapshots/outbox. |

## Mapping decisions and current importer coverage

The initial blocking schema gaps have been addressed additively:
1. `orders.refunded_items_json` preserves optional `Order.refundedItems` as a JSON array.
2. `tenants.custom_max_products`, `custom_max_staff` and `feature_flags_json` preserve durable tenant overrides.
3. Money conversion is implemented by `json-migration-values.ts` using decimal-string arithmetic and explicit half-up rounding to MMK minor units; percentages map to basis points and quantities to canonical decimal text.

`Tenant.assignedPlan` is explicitly bootstrap-only/derived in `src/types/pos.ts` and is not persisted as tenant state. The global plan catalog is persisted separately through `planDefinitions` → `platform_plan_definitions`. This omission is intentional and must remain documented; do not silently treat it as a durable tenant override.

The test-only synthetic importer now covers all `PosDatabase` collections and stores staff credentials/platform secrets only in local-only tables. It is not wired into `server.ts` and must not be run against customer JSON files.

### Important JSON payload semantics

Some source fields are intentionally retained as JSON snapshots rather than normalized relational columns:
- `products[].modifiers`, `heldTickets[].items`, `inventoryApprovalRequests[].payload/beforeSnapshot`, and `refundIdempotencyRecords[].responseOrder`.
- These JSON payloads preserve their original source representation, including nested MMK-denominated values. Those nested amounts are not yet rewritten into integer minor units. Any future query/reporting path must not mistake them for normalized `*_minor` columns; a later schema revision may normalize them if arithmetic/reporting over those snapshots becomes necessary.

### Runtime shape validation implemented (synthetic importer only)

`validatePosDatabaseShape()` now runs before `BEGIN IMMEDIATE`. It rejects unknown root keys, collection keys and known nested-object keys before the first database write. It also checks the documented dynamic variant-options map contains string values. Approval payload/before-snapshot JSON remains intentionally open-ended because the complete object is stored in the JSON column; the refund receipt response order is checked against the known Order shape.

New synthetic contract tests cover:
- unknown root field rejection;
- unknown nested variant and order-item field rejection;
- zero rows written when validation rejects the source;
- accepted variant options, approval payload extension fields and bootstrap-only `assignedPlan`.

Latest verified CI run for commit `506cc7c45dc992d1c33f2b438cca3216ee080f51`: synthetic importer tests 6/6 PASS. This is still a test-only importer; no production/customer JSON is read or modified.

### Expanded persistence verification

The latest synthetic importer contract test verifies expected row counts for all mapped tables, including the one-to-many product variants, order items and modifiers, and separate staff identity/permission/local-credential tables. It also verifies exact JSON parse round-trip for product modifier groups, variant option maps, approval payloads, held-ticket item snapshots and refund idempotency response orders. Local staff password hashes and platform secrets are asserted in their dedicated local-only tables.

This is a meaningful persistence check, not yet a complete canonical export/compare. It does not reconstruct every relational row into a canonical `PosDatabase`, nor hash the original customer JSON file bytes. Those are still required before any real migration.

### Core relational projection comparison

A further synthetic contract test now compares every persisted source field for the core tenant, product, variant, customer, order, order-item and order-item-modifier projections against their SQLite columns. It checks explicit MMK-to-minor-unit conversion, percentage-to-basis-point conversion, canonical quantity text, nullable/defaulted columns, and derived modifier row identity.

The first run exposed a test-harness-only mismatch: Node SQLite returns null-prototype row objects. The assertion was corrected to compare plain projections, without changing importer behavior. Latest verified run on commit `447e0cd855a848021cc36f8d17c69a7d121db742`: core relational projection test PASS; synthetic importer suite 8/8 PASS.

This is still **not** full coverage of every scalar field in every collection. Staff, shifts, credit transactions, item ledger, approvals, pricing, expenses, held tickets, audit logs, invoices, locations, plan catalog, refund receipts and platform config still need the same complete per-field projection comparison before claiming canonical equivalence.

### Remaining audit blockers

1. **Full canonical round-trip verification remains incomplete.** The expanded synthetic contract test now checks expected row counts for every mapped table and exact JSON round-trip for modifier, variant-options, approval-payload, held-ticket and refund-response snapshots. Existing tests also check selected normalized values and source-object immutability. It does not yet reconstruct every relational row into canonical PosDatabase JSON, hash original source-file bytes, or prove all scalar fields across every collection. Those gates remain mandatory before migration approval.
2. **Runtime validator scope is deliberately explicit.** Root keys, all persisted collection records and known nested records are allowlisted. Dynamic maps remain allowed only where the source contract defines them (`variant.options`, approval `payload`/`beforeSnapshot`); these are persisted as JSON snapshots. `Tenant.assignedPlan` is accepted as a documented bootstrap-only field and intentionally not persisted.

## Required harness behavior

- Operate only on in-memory or uniquely named temporary SQLite databases and synthetic JSON fixtures.
- Never import the production `.data/kala-pos-db.json` or any customer database.
- Validate the complete source object before beginning writes.
- Use one SQLite transaction for the full import; injected failure must roll back every inserted row.
- Preserve tenant boundaries and reject missing/cross-tenant foreign-key references, including order cashier/shift/table links (deferred composite FKs).
- Verify row counts and canonicalized round-trip content, with explicit allowlists for derived/defaulted fields.
- Verify re-running is rejected or safely idempotent without duplicate rows.
- Verify local-only staff credentials and platform secrets are absent from all cloud/export payloads.
- Verify the source fixture is byte-for-byte unchanged.
- Test malformed JSON, invalid enum values, fractional/unsafe money, invalid quantities, duplicate IDs, missing references, and rollback.
- Report every intentionally non-persisted/derived field; no silent field dropping.
- Add runtime unknown-key rejection before considering any customer-data migration.

## Decision gate

Do not implement the importer until gaps 1–3 have an explicit schema/mapping decision. The next safe action is a small additive schema proposal for the missing durable order refund-item snapshot and tenant override fields, followed by contract tests. Only then should the synthetic importer harness be authored.
