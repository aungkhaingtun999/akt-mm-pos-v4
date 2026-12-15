# Branch Inventory Cutover Plan

**Status:** Design only — no runtime behavior or data changes.
**Baseline:** `main` at `b94ab4ada4b036e05500fab39947a695533d0f5e` (PR #24 merged).
**Related implementation:** PR #27 adds the branch inventory model and isolated helpers; it remains a draft and is not merged.

## 1. Goals and invariants

- A stock balance is scoped by **tenant + location/branch + product + variant**.
- A new order records an immutable `locationId` at checkout.
- Every stock ledger movement records its `locationId`.
- A refund restores stock to the original order's location, never the currently selected location.
- Existing `ProductVariant.inventoryQty` remains the legacy balance until a verified cutover; do not dual-write or silently reinterpret it.
- Tenant and location ownership must be validated on every read and mutation.

## 2. Legacy data migration — one-time and reconcilable

1. Freeze the migration input set and take a verified backup before any production migration.
2. Identify each tenant's existing Main Branch using the established tenant location record. Do not invent branch IDs.
3. Snapshot legacy quantities from `ProductVariant.inventoryQty` into Main Branch balances exactly once.
4. Record a migration marker/version, source snapshot hash, row count, quantity totals, and completion timestamp.
5. Reconcile per tenant/product/variant: source row count, source quantity total, destination row count, and destination quantity total must match.
6. Make the operation restart-safe: if the marker exists, refuse to apply the same seed again. A mismatch must stop the migration for investigation; never add quantities a second time.
7. Do not assign historical orders/refunds to a branch unless reliable historical evidence exists. Where it does not, mark the record as legacy/unresolved and define a controlled mapping policy before reporting or restocking.

**Gate:** No production backfill until backup/restore is tested, the mapping is reviewed, and reconciliation passes in an isolated copy.

## 3. Checkout flow

- Require an active location belonging to the authenticated tenant.
- Persist the selected `locationId` on the order at creation; treat it as immutable afterwards.
- Aggregate duplicate cart lines by tenant/location/product/variant before checking stock. This prevents separate duplicate lines from each passing a check against the same balance.
- Validate every aggregated line before applying any deduction.
- Apply all deductions and ledger entries atomically; either the whole checkout commits or none of it does.
- Preserve the existing checkout request idempotency key/fingerprint so retries cannot deduct twice.
- Reject stale, inactive, foreign-tenant, or unauthorized locations.

## 4. Refund flow

- Resolve the original order and its immutable `locationId`.
- Restock only to that original location when the refund policy says items are restocked.
- Make each refund/restock request idempotent; repeated requests must not add stock twice.
- Record the refund movement against the original location and retain the original order reference.
- If a legacy order has no trustworthy location mapping, stop automatic restock and require an explicit audited resolution.

## 5. One shared stock-mutation service

Route all stock changes through one validated service, including:
- checkout deductions;
- refund restocks;
- manual stock adjustments;
- stock ledger entries;
- purchase receiving and transfers (when those workflows are introduced);
- maker-checker inventory approvals.

The service must validate tenant/location/product/variant relationships, non-negative safe quantities, idempotency, and atomicity. The approval request must snapshot the target location so approval cannot silently be redirected by a later UI selection.

## 6. Catalog versus stock separation

- Product create/edit changes catalog attributes; it must not silently overwrite a branch balance.
- Opening stock and subsequent quantity changes must be explicit stock movements with a selected location and ledger record.
- CSV product import remains catalog-only. A separate inventory import, if implemented, must require an explicit location and produce auditable movements.
- Keep legacy quantity fields read-only/compatibility-only after cutover until all readers and writers have been migrated and reconciled.

## 7. Persistence and concurrency — blocking architecture decision

The reviewed application path currently uses a local JSON mirror with scheduled whole-state Supabase persistence; this is not the desired SQLite operational source of truth and is not a transactional stock store. Branch inventory must not be enabled for production multi-user checkout on that basis.

Before production stock routing:
1. Establish local SQLite as the operational source of truth for offline operation.
2. Implement transaction boundaries for order + balance + ledger + idempotency record.
3. Define safe synchronization/outbox semantics to the hosted control plane; avoid whole-state last-write-wins overwrites for stock.
4. Define cross-device concurrency/lease policy and conflict handling. Local SQLite transactions alone do not serialize two separate devices.
5. Add crash/restart and duplicate-request tests around transaction commit boundaries.

## 8. Required test gates

- Tenant/location isolation and inactive/foreign location rejection.
- Duplicate cart line aggregation and insufficient aggregate stock rejection.
- Atomic rollback when any line fails.
- Concurrent checkout attempts cannot oversell.
- Checkout retry/idempotency cannot double-deduct.
- Refund restores to original location and retry cannot double-restock.
- Manual adjustment and approval use the snapshotted location.
- Catalog edit/import cannot mutate branch stock.
- One-time migration restart guard and source/destination reconciliation.
- Legacy order/refund mapping and unresolved-record behavior.
- Offline restart, sync retry, and multi-device conflict tests.

## 9. Rollout sequence

1. Approve this design and settle the SQLite/offline persistence architecture.
2. Complete and merge the isolated branch inventory model/helper foundation only after review and CI.
3. Implement and test the SQLite transactional stock service in an isolated branch.
4. Add order location capture and checkout routing.
5. Add refund routing to original order location.
6. Route manual adjustments/approvals/imports through the shared service.
7. Run migration rehearsal against a backup copy and reconcile.
8. Obtain explicit production migration/deployment approval; then perform monitored cutover with rollback plan.

## Explicitly out of scope

This document does not authorize merging PR #27, changing production data, running SQL/RPC, deploying, or backfilling legacy stock.
