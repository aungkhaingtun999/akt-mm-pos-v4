# AKT MM POS V4 — Maker–Checker Implementation Status

Date: 2026-12-13
Source baseline: `AKT_MAKER_CHECKER_SOURCE_20261213.zip`
Isolated working copy: `akt_mc_work`
GitHub repository: `aungkhaingtun999/akt-mm-pos-v4`
Feature branch: `feature/maker-checker-inventory-pricing`

## MC-01 to MC-06 — foundation
- Confirmed direct manual mutation routes: product create, CSV bulk import, product update, product delete, quick stock adjustment, manual item-ledger posting.
- Confirmed POS order and refund endpoints are separate operational routes and must remain outside manual inventory approval controls.
- Added `InventoryApprovalRequest`, action/status types, and `PosDatabase.inventoryApprovalRequests`.
- Added backward-compatible DB migration to initialize the collection and assign legacy defaults: Manager = Maker request permission; Store Owner = Checker permission.
- Added Maker and Checker permission toggles to Staff Management UI.
- Added server-side validation preventing one staff account from holding both Maker and Checker permissions.
- Included approval requests in tenant backup/restore collection handling, tenant bootstrap filtering, and tenant deletion cleanup.

## MC-07 — backend approval API
- `POST /api/inventory-approvals`: Maker submits a pending request; submission does not mutate business data.
- `GET /api/inventory-approvals`: tenant-scoped listing; Maker sees own requests, Checker sees the tenant queue.
- `POST /api/inventory-approvals/:id/review`: Checker can approve or reject a pending request.
- Self-approval and duplicate review are rejected.
- Product edit/delete approval checks the original product snapshot to avoid applying stale changes.
- Stock adjustments apply as deltas against the current balance, preserving intervening POS stock movements.
- Supported actions: product create/update/delete, CSV bulk import, stock adjustment, and manual ledger entry.
- Approval is applied to a cloned database object and saved only after successful validation; failed application leaves the stored request pending.

## MC-08 — mandatory backend gate for direct manual mutation routes
- Added a common `APPROVAL_REQUIRED` response pointing clients to `/api/inventory-approvals`.
- Enforced the gate on all six direct manual mutation routes: product create, CSV bulk import, product/pricing update, product delete, quick stock adjustment, and manual ledger posting.
- The gate applies even when the caller has legacy `manageCatalog` permission or is `super_admin`; these routes cannot bypass Maker–Checker.
- POS sale `POST /api/orders` and refund `POST /api/orders/:id/refund` are explicitly excluded from the direct-mutation gate.
- Added route-wiring tests to ensure all six manual routes remain protected and POS sale/refund remain outside the gate.

## Validation performed in isolated source copy
- `node --experimental-strip-types --test tests/*.test.ts`: **14/14 PASS**.
- `node --experimental-strip-types --check server.ts`: **PASS** (syntax check only).
- `python generate_manifest.py`: **48 files recorded**.
- `python static_verify.py`: **PASS**.
- Full TypeScript typecheck/Vite build: **NOT VERIFIED**; `node_modules` is absent in this environment. Do not treat syntax check as a full build.
- End-to-end API integration and live POS sale/refund runtime tests: **PENDING**.

## Remaining work
- MC-09: Catalog create, update, delete, CSV import, quick stock adjustment, and manual ledger UI actions now submit approval requests instead of calling direct mutation routes.
- MC-09: Added permission-gated Approval Queue UI. Makers see only their own requests; Checkers see the tenant queue, review details, and approve/reject with an optional note. The UI prevents presenting a Maker's own pending request as reviewable.
- MC-09: Cashier accounts with Maker/Checker permission can open the approval-only Admin view; staff and audit tabs remain hidden from cashier accounts.
- MC-09: Catalog submission notices explicitly state that product/stock data has not changed until approval. CSV submission no longer displays a false "Import Complete" result.
- MC-10: run end-to-end API tests and POS Sale/Refund regression tests, then full typecheck/build. Full TypeScript validation has not yet been performed.
- Do not deploy this work to production until MC-09/MC-10 validation is complete.

## Data and production safety
- Work was performed on an isolated extracted source copy.
- No production database, credentials, or live business data were accessed or changed.
