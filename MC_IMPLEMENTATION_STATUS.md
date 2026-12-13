# AKT MM POS V4 — Maker–Checker Implementation Status

Date: 2026-12-13
Source: `AKT_MAKER_CHECKER_SOURCE_20261213.zip`
Working copy: isolated extraction under `/mnt/data/akt_mc_work`
GitHub repository: `aungkhaingtun999/akt-mm-pos-v4`
GitHub branch prepared: `feature/maker-checker-inventory-pricing`

## MC-01 to MC-06 — foundation
- Confirmed direct manual mutation routes: product create, CSV bulk import, product update, product delete, quick stock adjustment, manual item-ledger posting.
- Confirmed POS order and refund endpoints are separate operational routes and must remain outside manual inventory approval controls.
- Added `InventoryApprovalRequest`, action/status types, and `PosDatabase.inventoryApprovalRequests`.
- Added backward-compatible DB migration to initialize the collection and assign legacy defaults: Manager = Maker request permission; Store Owner = Checker permission.
- Added Maker and Checker permission toggles to Staff Management UI.
- Added server-side validation preventing one staff account from holding both Maker and Checker permissions.
- Included approval requests in tenant backup/restore collection handling, tenant bootstrap filtering, and tenant deletion cleanup.

## MC-07 — backend approval API
- `POST /api/inventory-approvals`: Maker submits a pending request; no business data is changed at submission time.
- `GET /api/inventory-approvals`: tenant-scoped listing, Maker sees own requests, Checker can see the tenant queue.
- `POST /api/inventory-approvals/:id/review`: Checker can approve or reject a pending request.
- Self-approval and duplicate review are rejected.
- Product edit/delete approval checks the original product snapshot to avoid applying stale changes.
- Stock adjustments apply as deltas against the current balance, preserving intervening POS stock movements.
- Supported approval actions: product create/update/delete, CSV bulk import, stock adjustment, and manual ledger entry.
- Approval is applied to a cloned database object and saved only after successful validation; failed application leaves the stored request pending.

## Validation
- `node --experimental-strip-types --test tests/*.test.ts`: 11/11 PASS (7 Maker–Checker guard tests + 4 existing order-status tests).
- `node --experimental-strip-types --check server.ts`: PASS (syntax check only).
- `python generate_manifest.py`: 47 files recorded.
- `python static_verify.py`: PASS.
- Full TypeScript typecheck/build is NOT verified: dependencies are not installed; `npm ci` timed out and `tsc` reports missing `vite/client` definitions.

## Not complete — do not deploy
- Existing direct product mutation endpoints have not yet been converted to mandatory approval routing (MC-08).
- Catalog UI submission flow and Checker review queue have not yet been wired (MC-09).
- End-to-end API integration tests and POS Sale/Refund regression tests remain pending (MC-10).
- No production database or user data was accessed or changed.

## GitHub sync status
- Repository `aungkhaingtun999/akt-mm-pos-v4` currently has only its initial `.gitattributes` commit on `main`.
- Branch `feature/maker-checker-inventory-pricing` has been created from `main`.
- The working source changes have NOT yet been pushed. Use the included `SYNC_AKT_MC07_TO_GITHUB.ps1` with this ZIP on the Windows development machine to commit and push the verified working copy to that branch.
