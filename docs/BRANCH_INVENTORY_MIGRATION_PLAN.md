# Branch-Scoped Inventory Migration Plan

**Status:** Design only — not an implementation or authorization to migrate production data.  
**Date:** 2026-12-15  
**Applies to:** `AKT_MM_POS_V4`  
**Depends on:** Branch Location foundation (PR #24) and Branch Inventory foundation (PR #25).

## 1. Current-state facts and constraints

The current application still uses the legacy global `ProductVariant.inventoryQty` field in its inventory workflows. The current order, order-line, refund-item, and item-ledger types do not yet carry a branch/location identifier.

The server persistence path currently writes a local JSON database mirror and schedules Supabase persistence. This is not the intended offline-first SQLite operational source of truth. That architecture gap must be addressed explicitly; branch inventory must not be described as production-ready while inventory writes lack a reliable local transactional boundary.

PR #25 introduces an additive `BranchInventoryBalance` model and pure quantity/delta helpers. It does not route checkout, refunds, stock adjustments, approvals, or imports through branch balances. It must remain unmerged/unreleased until its mergeability and CI status are resolved and the follow-up integration is designed and tested.

## 2. Target data model

1. Keep `BranchInventoryBalance` uniquely keyed by tenant, location, product, and variant.
2. Add immutable `locationId` to every new Order at checkout. Validate that the location belongs to the order tenant and is active when the order is created.
3. Add `locationId` to inventory ledger movements. Every movement must identify the tenant, location, product, variant, movement type, quantity delta, resulting balance, timestamp, and source/reference.
4. Refund records should retain a reference to the original order and its original location. A refund must restore stock to the original order location, never the currently selected location.
5. Any approval request that changes stock must snapshot the target location and the proposed movement. Checker approval must not silently substitute a different location.
6. Keep the legacy `ProductVariant.inventoryQty` field as compatibility data during migration. Do not allow it and branch balances to become two independently writable stock authorities.

## 3. One-time legacy stock backfill

Backfill legacy on-hand quantity into each tenant's verified Main Branch only after the branch-location records have been reconciled.

Required safeguards:

- Use a versioned migration marker/state record and a deterministic migration identity. Re-running the migration must not add the same opening quantity again.
- Before writing, validate tenant, Main Branch, product, variant, integer quantity, and uniqueness constraints.
- Reject or quarantine negative, fractional, orphaned, duplicate, or cross-tenant records. Do not silently coerce them.
- Record a pre-migration snapshot and counts/totals by tenant and variant.
- Create an explicit opening-balance ledger movement for each migrated balance, with source `legacy_stock_backfill` and the migration identity.
- Reconcile legacy quantity totals against the resulting Main Branch balances and ledger totals before marking the migration complete.
- If a tenant has ambiguous or missing Main Branch mapping, stop that tenant's migration and require resolution. Never invent a location ID.
- Historical orders created before location tracking may be mapped to Main Branch only where the tenant's historical branch situation is verified. Preserve an explicit `legacy_location_mapping` provenance; do not fabricate historical branch choices.

No backfill should run as part of ordinary server startup or an ordinary GET request.

## 4. Checkout requirements

- Require an explicit active location for every new checkout. Validate tenant ownership server-side; never trust a client-supplied location without checking it.
- Aggregate duplicate cart lines by `tenantId + locationId + productId + variantId` before stock validation. Validate the aggregate requested quantity, not each duplicate line independently.
- Validate every line and every resulting balance before applying any stock mutation.
- Apply order creation, order lines, stock balance decrements, and ledger movements atomically in the local operational database transaction.
- Preserve the existing checkout request idempotency contract. Bind the idempotency key to a stable request fingerprint including tenant, location, and normalized cart lines. A replay must return the original result and must not decrement stock again.
- Concurrent checkouts must not oversell. Use a transactional/serialized write boundary with conditional balance checks; a pure in-memory delta helper followed by an unrelated save is insufficient.
- Persist the selected location on the Order permanently.

## 5. Refund requirements

- Resolve the original Order and use its immutable `locationId` for all restock movements.
- Validate remaining refundable quantities and prevent duplicate refund/restock application.
- Apply refund record creation, refunded quantity accounting, branch balance increment, and return ledger movement atomically and idempotently.
- If the original order has no reliable location mapping, stop and require an explicit, audited resolution. Never default to the user's currently selected branch.
- Non-restock refunds must not change inventory balances.

## 6. All stock mutation paths must converge on one service

Before activating branch stock, inventory writes must be routed through a single location-aware service and audited ledger contract:

- Product creation/opening stock
- Product edit (catalog changes must be separated from stock movements)
- Manual stock adjustment
- Ledger entry
- CSV import
- Inventory approval / maker-checker
- Checkout
- Refund / return restock
- Any future transfer, receiving, or stock-count workflow

Catalog-only product edits must not silently overwrite on-hand quantity. CSV product-master imports must not change stock unless the user explicitly chooses a separate inventory-import workflow and a target location; that workflow must create ledger movements. Stock approval requests must include and freeze the target location.

## 7. Persistence and offline-first prerequisite

The intended architecture is local SQLite as the operational source of truth, with hosted PostgreSQL/Supabase used as the cloud/control-plane synchronization target. The currently inspected server path uses a local JSON mirror plus scheduled Supabase persistence, so this is a known architecture gap.

Before production branch stock activation:

1. Establish SQLite transaction semantics for order, refund, balance, and ledger writes.
2. Define durable local idempotency records and safe crash recovery.
3. Define an outbox/sync contract so cloud outages do not block valid local sales and retries do not duplicate movements.
4. Define conflict handling for multiple devices/branches without treating cloud whole-state persistence as an atomic inventory transaction.
5. Test restart, power-loss simulation, sync retry, and duplicate delivery scenarios.

Do not claim offline-first transactional correctness until those tests pass.

## 8. Required test gates

### Domain/unit tests
- Missing balance and zero opening state
- Add/update balance and immutable input handling
- Duplicate balance keys and invalid persisted rows
- Tenant/location/product/variant ownership checks
- Negative/fractional/zero/unsafe delta rejection
- Inactive location rejection for new stock operations

### Runtime/integration tests
- Legacy backfill runs once; second run is a no-op
- Backfill reconciliation matches legacy totals and ledger totals
- Duplicate cart lines cannot oversell
- Two concurrent checkouts cannot oversell the same balance
- Checkout replay does not decrement twice
- Checkout failure rolls back order, balance, and ledger together
- Refund restores to original order location, not current location
- Refund replay does not restock twice
- Refund failure rolls back all related writes
- All adjustment/import/approval paths use the same location-aware service
- Server restart preserves balances, orders, ledger, and idempotency records
- Cloud outage and sync retry do not lose or duplicate local movements

### Release gates
- Typecheck, production build, and full test suite pass.
- Static integrity manifest is regenerated and verified (`MANIFEST_SHA256.json` and `static_verify.py`).
- Migration rehearsal runs against an isolated copy and produces a signed-off reconciliation report.
- Backup/restore rehearsal passes before any production migration.
- PR review confirms no accidental checkout/refund behavior changes outside the intended scope.
- Production data migration, merge, and deployment each require separate explicit authorization.

## 9. Recommended implementation sequence

1. Resolve PR #25 status/mergeability and CI evidence; do not merge merely because a prior run passed.
2. Agree the canonical location-aware data contract and legacy mapping policy.
3. Implement and test the SQLite operational transaction boundary (or document and approve an alternative that preserves the offline-first requirement).
4. Add order/location and ledger/location persistence with backward-compatible parsing.
5. Implement one-time backfill as a separately invoked, dry-run-first migration with reconciliation.
6. Route stock mutation paths through the shared location-aware service.
7. Integrate checkout and refund with atomicity, idempotency, and concurrency tests.
8. Run isolated migration and runtime rehearsals; regenerate integrity artifacts.
9. Only then request separate approval for merge, migration, and deployment.

## 10. Explicit non-goals of this plan

This document does not authorize or perform a schema migration, legacy stock backfill, production data write, checkout/refund cutover, PR merge, or deployment. It does not assign historical orders to branches without evidence. It does not remove `ProductVariant.inventoryQty` before reconciliation and a verified cutover.
