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

### Canonical relational projection comparison

The synthetic importer contract tests now compare every persisted scalar/source field in the fixture across all mapped relational projections:
- Core: tenants, products, variants, customers, orders, order items and order-item modifiers.
- Staff and operations: staff members, all permission flags, local credentials, shifts and restaurant tables.
- Finance/inventory: credit transactions, item ledger, expenses and held tickets.
- Maker–Checker/pricing: approval request columns and derived subject key, plus all pricing-rule columns.
- Platform/admin: audit logs, rental invoices, branch locations, global plan definitions, refund idempotency receipts and local platform config.

The comparisons explicitly check MMK-to-minor-unit conversion, percentage-to-basis-point conversion, canonical quantity text, boolean 0/1 values, JSON serialization/round-trip, nullable/defaulted columns, and intentionally derived values. Node SQLite returns null-prototype row objects; tests spread rows into plain objects before strict comparisons. The importer implementation was not changed by these test additions.

Verified commits and runs:
- `7559a13fa34beeccc905761510c5b10cf34f7f27` — Run #83 PASS: staff, permissions, credentials, shifts, tables, credit transactions and item ledger projections.
- `5c1f0a82d4f638a6e2db77604727a42065e26c2a` — Run #85 PASS: approval, pricing, expense and held-ticket projections.
- `ac511398c74d971287db57cfd40b467c7e3fe9c8` — Run #87 PASS: audit, invoice, location and plan catalog projections.
- `292193f02693a306a020de251ee070146e1df28b` — Run #89 PASS: refund receipt and local platform config projections.

This establishes field-by-field persistence mapping for the current synthetic fixture. A test-only reconstruction now reads tenants, products/variants, customers, orders/items/modifiers back from SQLite and compares the canonical core projection against the source fixture after documented normalization. The test uses its own SQL mapping and does not call importer conversion helpers. A separate synthetic-file test hashes the serialized source fixture with SHA-256 and verifies the file bytes and length remain unchanged during import. Latest verified commit `8283da609e752b92bbe03e71dfeffaa34a1a6da1` (Run #93): core canonical reconstruction PASS. Latest verified commit `0ef7c06ee302da7687c5793c564fe0fad202f1bb` (Run #95): synthetic source byte/hash integrity test PASS.

A multi-record/edge-case synthetic test now adds second records across staff/permissions/credentials, shifts, restaurant tables, credit transactions, item ledger, approvals, pricing rules, expenses, held tickets, audit logs, invoices, branch locations, plan catalog and refund receipts. It exercises closed-shift cash totals, inactive staff/branch/plan flags, missing optional fields, local credential nullability, optional ledger costs, checker metadata, minimum-price rules, pending invoices, global audit records, and optional platform security fields. The test checks expected row counts and persisted representations. Latest verified commit `dfff4e6a16eb5e65b2b85aa6de39cbea49345ec4` (Run #99): Typecheck, Build, all SQLite schema/migration tests and synthetic importer tests PASS.

Canonical reconstruction coverage has now been extended to staff members, all permission flags, local credentials, shifts, restaurant tables, credit transactions and item-ledger entries. The reconstruction reads persisted SQLite rows into canonical source-shaped objects and compares sorted collections against the fixture after documented normalization. Verified commit `62e6aa2e6b1e332b3159b04769193f1f9948be03` (Run #103): Typecheck, Build and all SQLite schema/migration/importer tests PASS.

Canonical reconstruction has now also been added for Maker–Checker approval requests and pricing rules. Approval comparisons include derived `subject_key`, maker/checker identity, review/apply timestamps and JSON payload/before-snapshot round-trip. Pricing comparisons include all rule kinds/statuses, version, optional customer/quantity/effective dates and MMK-to-minor conversion. The test includes pending and approved requests, approved customer-special pricing with half-up money rounding, and rejected wholesale pricing. Verified commit `c72d8a3892b6e5d3c48dc9453a38ffa0340648b9` (Run #107): Typecheck, Build and all SQLite schema/migration/importer tests PASS.

Canonical reconstruction now also covers expenses and held tickets. Tests compare expense identity/category/description/recording metadata and minor-unit amount conversion, including half-up rounding at 0.005 MMK. Held-ticket comparisons include optional customer/table/service fields, discount conversion and the full serialized cart-item/modifier/note snapshot. Verified commit `e672fb6931922b45cb684c962a7d21e9989e3528` (Run #111): Typecheck, Build and all SQLite schema/migration/importer tests PASS.

Canonical reconstruction now also covers admin audit logs, rental invoices, branch locations, global plan definitions, refund idempotency receipts and local platform config. Tests include global audit entries without tenant scope, pending invoices without paid timestamps, optional location fields, default-active plan behavior, refund amount rounding, and complete local-only platform credential/TOTP/recovery configuration reconstruction. Verified commit `7601322030e8c0b18e3e6f214b5d67907b63b158` (Run #115): Typecheck, Build and all SQLite schema/migration/importer tests PASS.

This is **not yet a full canonical export/import equivalence proof**: canonical reconstruction now covers every persisted `PosDatabase` collection and local-only configuration in the current fixture. Remaining gates are broader malformed/precision/duplicate/reference edge cases, multi-tenant stress fixtures, independent full-projection comparison for optional/empty legacy collections, and production backup/restore plus source-byte verification against a controlled customer-data copy only after explicit approval. The synthetic hash test remains synthetic-only. The synthetic file hash test does not hash or touch any customer JSON file. Full collection reconstruction, broader malformed/precision/duplicate/reference edge cases, and production backup/restore gates remain mandatory before any real migration.

### Remaining audit blockers

1. **Full migration equivalence and customer-data gates remain incomplete.** Every persisted `PosDatabase` collection now has canonical reconstruction coverage in the current synthetic fixture. Broader malformed/precision/duplicate/reference cases, multi-tenant stress, optional/empty legacy collection fixtures, production backup/restore and source-byte integrity on a controlled copy remain outstanding. Synthetic hashing does not establish customer-file integrity. SHA-256/file-byte verification is synthetic-only and does not inspect customer JSON. Broader malformed/precision/duplicate/reference edge cases and production backup/restore tests remain mandatory before migration approval.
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

Do not implement the importer until gaps 1–3 have an explicit schema/mapping decision. The additive schema proposal and synthetic importer contract harness now exist, and canonical reconstruction now covers all persisted collections for the current synthetic fixture. The next safe action is broader malformed-input, money-precision, duplicate-ID, cross-tenant/reference and empty/legacy-collection fixtures, followed by controlled backup/restore rehearsal design. Source-file hash verification remains synthetic-only. Do not wire the importer into runtime or process customer files until those gates and the offline-first recovery/outbox design are approved.

### Multi-tenant and malformed-input test expansion — 2026-12-15

The synthetic-only importer suite has been extended with the following cases:

- A two-tenant fixture with tenant-specific products/variants, customers, staff, shifts, tables, orders and order items; persisted rows are independently queried and asserted to retain their tenant ownership and references.
- Duplicate product primary IDs; the test asserts the failed import leaves all checked core tables empty.
- Invalid numeric notation for money and quantity fields, and an MMK value that exceeds JavaScript's safe-integer range after conversion; each rejected import must leave no tenant row behind.
- Missing optional legacy collections (pricingRules, locations, planDefinitions, refundIdempotencyRecords) and explicit null values for those optional collections; both are treated as empty collections.
- Missing optional staff password fields; the local credential row is reconstructed with a null hash and false has_password.

Verification:
- Commit fed82ed9ebf6ade1a86cf1711e88d4770f701436 added the expanded test cases.
- Commit 1b03a85ef673782144acb519751f33f1f9fc3589 normalized Node SQLite result rows for stable structural assertions.
- Push Run #121: PASS — https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49572546884.
- Pull request Run #122: PASS — https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49572563013.
- Both runs completed npm install, typecheck, build, all schema/compatibility/value suites and the expanded synthetic importer suite successfully.

These tests remain synthetic-only. No customer JSON, customer SQLite database, runtime route, production Supabase object, or deployment was accessed or changed. The tests do not establish customer-file byte integrity or production backup/restore readiness.

### Exact rounding boundaries and large-value checks — 2026-12-15

The pure conversion contract suite now explicitly verifies:
- MMK rounding immediately below, at, and above half-cent boundaries (0.0049, 0.0050, 0.0051; and 1.0049, 1.0050, 1.0051).
- Negative half-up behavior at -0.0050.
- The largest supported integer minor-unit value (Number.MAX_SAFE_INTEGER) and rejection of the next cent above that limit.
- Large quantity decimal strings and very small fractional quantities remain exact canonical TEXT without conversion through JavaScript Number or SQLite REAL.

Verification:
- Commit 6c745d5ab35e98f3c6f996528ed6e31421c6ba13 added the boundary tests.
- Push Run #125: PASS — https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49572945353.
- Pull request Run #126: PASS — https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49572961553.

These are synthetic conversion contracts only. They do not qualify production database backup/restore, customer-file integrity, runtime migration, or cloud synchronization.