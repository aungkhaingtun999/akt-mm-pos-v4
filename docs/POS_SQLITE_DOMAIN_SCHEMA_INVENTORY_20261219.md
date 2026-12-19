# POS SQLite Domain Schema Inventory and Transaction Boundaries

Date: 2026-12-19  
Repository: `aungkhaingtun999/akt-mm-pos-v4`  
Branch: `feature/staff-signin-id-preservation-20261219`  
Status: **READ-ONLY DESIGN INVENTORY — NOT A MIGRATION — NOT APPROVED FOR RUNTIME USE**

## 1. Purpose and safety boundary

This document maps the current TypeScript `PosDatabase` contract in `src/types/pos.ts` into a proposed relational SQLite domain model. It is a design inventory only.

- No SQL migration was applied.
- No live database, local customer database, Render, Neon, or Supabase resource was changed.
- No data was imported or copied.
- No current `server.ts` runtime or login path was modified.
- Existing staff internal IDs, password hashes, sessions, audit records, and business history remain untouched.
- Fresh SQLite remains the only intended starting point for the future test-stage operational database. Do not import legacy JSON/SQLite/cloud snapshots.

## 2. Current collection inventory

The current `PosDatabase` contract contains the following collections and singleton data:

| Current collection / property | Proposed relational storage | Important notes |
|---|---|---|
| `tenants` | `tenants` | Tenant root; retain stable tenant ID. |
| `locations` | `locations` | Optional in legacy type; tenant-scoped unique location code. |
| `planDefinitions` | `plan_definitions` | Platform configuration; version or snapshot plan assignment on tenant as required. |
| `products` | `products` | Tenant-scoped product identity. |
| `Product.variants[]` | `product_variants` | Move nested variants to rows; preserve variant IDs and SKU/barcode policy after explicit review. |
| `Product.modifiers[]` and options | `product_modifier_groups`, `product_modifier_options` | Normalize nested groups/options; preserve labels and extra-price snapshots on order lines. |
| `orders` | `orders` | Financial transaction root; immutable stable order ID and tenant binding. |
| `Order.items[]` | `order_lines` | Preserve sale-time title, SKU, price, cost and applied-pricing snapshots. |
| `OrderLineItem.modifiers[]` | `order_line_modifiers` | Sale-time snapshot; do not depend on current product modifier definitions. |
| `Order.refundedItems[]` and refund fields | `refunds`, `refund_items` | Keep original order and order-line references; refund idempotency is separate. |
| `refundIdempotencyRecords` | `refund_idempotency_receipts` | Private server-side replay protection; unique tenant/order/request key. |
| `tables` | `restaurant_tables` | Tenant-scoped; active order reference must be tenant-safe. |
| `shifts` | `shift_sessions` | Preserve original cashier Staff ID and financial totals. |
| `staff` | `staff_members` | Immutable internal `id` and `tenantId`; password hash stays local and must never enter sync outbox. |
| Sign-In mapping (future) | `staff_signin_identities` | Separate identifier mapping; never replace `staff_members.id`. Check digit algorithm remains unapproved. |
| `customers` | `customers` | Tenant-scoped customer identity; credit balances need transactionally consistent updates. |
| `creditTransactions` | `credit_transactions` | Link customer and optional order; `recordedBy` is currently text, not proven Staff ID. Preserve it as a snapshot; do not backfill by name. |
| `inventoryBatches` | `inventory_batches` | Lot-level quantity and cost; tenant/product/variant/location references. |
| `inventoryBatchAllocations` | `inventory_batch_allocations` | Exact batch-to-order-line provenance for FIFO COGS and returns. |
| `itemLedger` | `item_ledger_entries` | Append-only movement history; `actorName` is currently display text, not a proven Staff ID. |
| `expenses` | `expense_records` | `recordedBy` is currently display text; retain snapshot, do not infer identity. |
| `heldTickets` and nested cart items | `held_tickets`, `held_ticket_lines`, `held_ticket_modifiers` | Tenant-scoped operational drafts; define expiry/retention separately. |
| `inventoryApprovalRequests` | `inventory_approval_requests`, `inventory_approval_item_reviews` | Maker/checker references remain original Staff IDs; payload snapshots need strict validation/versioning. |
| `pricingRules` | `pricing_rules` | Tenant/product/variant/customer references; preserve version and approval status. |
| `adminAuditLogs` | `admin_audit_logs` | Existing actor name/role snapshots remain immutable; nullable Staff ID only for future trusted events. |
| `rentalInvoices` | `rental_invoices` | Platform billing records; immutable invoice identifiers and audit-safe status transitions. |
| `platformConfig` | `platform_config` | Singleton platform settings. MFA secrets, password hashes, recovery-code hashes and token hashes are local security data; never sync in operational outbox. |

## 3. Tenant-safe identity and reference rules

1. Every tenant-owned entity must carry `tenant_id` and use composite foreign keys where the referenced entity is tenant-owned: `FOREIGN KEY (tenant_id, referenced_id) REFERENCES parent(tenant_id, id)`.
2. Parent tables must expose a matching `UNIQUE(tenant_id, id)` key for composite references.
3. Internal Staff IDs and tenant bindings are immutable. Do not update historical rows to a Sign-In ID.
4. Staff records with history are deactivated/archived, not deleted. Use restrictive foreign keys for historical references.
5. Existing `Order.cashierId`, `Order.refundedBy`, `ShiftSession.cashierId`, and approval `makerId/checkerId` values are internal Staff IDs and must remain so.
6. `CreditTransaction.recordedBy`, `ItemLedgerEntry.actorName`, and `ExpenseRecord.recordedBy` are display text in the current type contract. Do not match/backfill by staff name, email, or current display name.
7. `AdminAuditLog` has no actor Staff ID in the current contract. A future nullable `actor_staff_id` can be added only for newly recorded events with trusted exact identity provenance; retain actor name and role snapshots.
8. `SessionPayload.sub` for staff remains the original internal Staff ID. Sign-In ID is a login alias only, not a session subject.
9. App Owner and Super Admin authentication/MFA remain separate from staff identity mapping.

## 4. Transaction groups that must be atomic

| Business operation | Rows that must commit or roll back together |
|---|---|
| Checkout | Order, order lines/modifiers, batch allocations, inventory batch balances, item ledger, customer totals/loyalty/credit, shift totals, idempotency receipt, outbox event. |
| Refund | Refund receipt, refund/refund lines, original order refund state, restored batch quantities/cost provenance, item ledger, customer credit offset if applicable, shift totals, outbox event. |
| Inventory receipt | Batch, batch quantity, item ledger, product/variant stock projection if retained, idempotency receipt, outbox event. |
| Stock adjustment | Approval state where required, batch quantity/allocation changes, ledger entry, outbox event. |
| Maker-checker review | Approval request transition, checker identity and snapshot, applied domain changes, audit event, outbox event. |
| Shift open/close | Shift state, cash reconciliation totals, associated audit/outbox event. |
| Staff create/update/deactivate | Staff record, permission snapshot, sessions invalidation where required, audit event. Sign-In mapping assignment is a separate guarded operation in the same local transaction only after lease verification. |
| Credit repayment/adjustment | Credit transaction, customer credit balance, cash/shift effects where applicable, audit/outbox event. |

The outbox event must be inserted in the same SQLite transaction as the business mutation. Delivery is at-least-once with server-side idempotent receipts; retries must not repeat financial effects.

## 5. Snapshot fields versus normalized references

Keep sale-time and audit-time snapshots even when normalized references exist:
- order line product title, variant title, SKU, unit price, unit cost and pricing-rule version;
- customer and staff display names as captured at the time of transaction;
- maker/checker names and roles;
- audit actor name and role;
- refund line descriptions and amounts.

A current product, staff, or customer record must never rewrite historical snapshots. Optional references can point to the normalized entity, but snapshot values remain the historical record.

## 6. Schema design blockers

- The full field constraints and deletion/update policies for every table still require detailed review.
- SKU/barcode uniqueness policy is not finalized; do not add a global unique constraint without accounting for approved batch/restock workflow.
- Monetary values should use integer MMK minor units or an explicitly tested fixed-decimal representation; do not use SQLite floating-point REAL for financial truth.
- Nested JSON payloads such as approval payloads and modifier snapshots need versioned schemas and validation. They must not become a substitute for normalized inventory/financial rows.
- Product variants and order lines require carefully ordered migration dependencies and stable IDs.
- The current `pos_state` whole-state JSON adapter is transitional only and must not coexist as a second writable source of truth with normalized tables.
- No runtime sync outbox writer or server receipt integration exists yet.
- Backup/restore prototype tests pass, but hosted persistent-disk, single-writer topology, crash recovery, and deployment durability are not yet verified.
- Staff Sign-In ID checksum formula remains unapproved.

## 7. Verified isolated test gates

- CI #626: synthetic linked POS history preservation, 361/361 tests passed.
- CI #630: synthetic SQLite backup/restore with Staff identity, linked history and pending/delivered outbox preservation, 362/362 tests passed.
- Typecheck and production build passed in CI #630.
- These tests validate isolated fixtures only. They do not mean `server.ts` uses SQLite or that a production schema has been migrated.

## 8. Recommended next implementation sequence

1. Build the complete test-only normalized schema in a brand-new disposable SQLite database; no customer or legacy data import.
2. Add schema-level tests for every table, composite tenant FK, immutable key, delete restriction, and numeric money constraint.
3. Add typed repository contracts for read-only queries first; keep `server.ts` unchanged.
4. Add transaction-level tests for checkout/refund/inventory/shift/approval before implementing write repositories.
5. Add an outbox repository and server receipt contract only after business writes are atomic.
6. Implement one vertical slice at a time in isolated code and test branches; do not replace JSON persistence or startup loading until all collections and mutation boundaries are mapped.
7. Prepare a separate cutover proposal after restart, offline, concurrency, backup/restore, regression and hosting-durability gates pass.

**No live integration, SQL/RPC, PR merge, or deployment is authorized by this design document.**
