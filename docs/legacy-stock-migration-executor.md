# One-time Legacy Stock SQLite Migration Executor

Status: isolated implementation proposal. This module is not wired into application startup, customer routes, checkout, refund, or an operator UI. CI verification for the current PR head is pending; do not merge until typecheck, build, and full tests pass.

## What it does

`migrateLegacyStockToSqlite()` accepts the exact source JSON bytes, the SHA-256 of an independently verified byte-for-byte backup, an already-open local SQLite `DatabaseSync`, and a completion timestamp. It computes the source-byte SHA-256 itself, requires it to match the backup digest, parses those same bytes, and uses that parsed snapshot for both preflight and migration.

Before opening a write transaction it:
- parses the exact supplied source JSON bytes and re-runs `buildLegacyStockPreflightReport()` against that parsed snapshot;
- requires `READY_FOR_REVIEW`, zero blockers, and every source variant validated;
- re-derives tenant/location/product/variant/quantity rows and reconciles row count and total quantity with the preflight report;
- computes the source file digest from the supplied bytes and requires an exact match with the independently verified backup digest; validates the timestamp.

Inside one `BEGIN IMMEDIATE` transaction it:
- creates one singleton `legacy_stock_migration_receipt` guard;
- refuses a second, different migration source;
- refuses any existing balance or movement for a source key when no matching receipt exists;
- inserts one branch balance per source variant (including zero balances);
- inserts immutable `opening_stock` movements for positive opening quantities (zero quantities cannot be movements because the stock ledger requires a non-zero delta);
- inserts the receipt in the same transaction as the balances and movements.

An exact retry (same migration version, source-file SHA-256, and logical fingerprint) returns the stored receipt with `replayed: true`. A different source is rejected. A partial failure rolls back every inserted balance, movement, and receipt.

## Important source-backup contract

This function does **not** read a path or create a backup. It hashes and parses the supplied raw source bytes itself. Before any real invocation, a separate operator workflow must:
1. stop or otherwise safely quiesce writes to the source database;
2. create a byte-for-byte backup of the selected JSON file;
3. independently verify the backup SHA-256 equals the source file SHA-256;
4. pass the exact source file bytes and independently verified backup SHA-256 to this function. The function rejects any mismatch and parses those exact bytes for the audit and migration.

The function cryptographically binds the supplied source bytes to the supplied backup digest, but cannot prove that the backup was stored safely or that writes were quiesced. Do not call it on customer data until that backup-and-quiescence workflow exists and has been reviewed.

## Current safety boundary

- The module has no filesystem access and does not modify the source JSON.
- No `server.ts` startup or route wiring.
- No checkout/refund/stock mutation route changes.
- No Supabase/cloud PostgreSQL writes, SQL/RPC, deployment, or production activation.
- The SQLite transaction protects one local database file only; it is not distributed multi-device coordination.
- The helper creates the receipt table on the supplied SQLite connection. Use a disposable test database for tests.
- A successful synthetic test is not evidence that a real customer source has passed preflight or that a real backup has been verified.

## Verification

Run the focused test with the repository's Node test setup:

```powershell
node --experimental-strip-types --test tests/legacy-stock-migration.test.ts
```

Then run the normal typecheck, production build, and full test suite in CI. Do not merge or activate this PR without separate explicit approval.
