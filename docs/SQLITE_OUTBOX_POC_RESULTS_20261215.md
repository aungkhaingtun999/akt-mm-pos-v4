# SQLite Outbox POC — 2026-12-15

## Scope

This is an isolated proof of concept, not a production database migration. It is not imported by `server.ts` and does not read or modify the current JSON database.

## Implementation tested

- Built-in Node `node:sqlite` via `DatabaseSync`.
- File-backed SQLite with WAL journal mode, synchronous=FULL, foreign keys enabled, and a 5-second busy timeout.
- A single `BEGIN IMMEDIATE` transaction writes a JSON state envelope and a durable outbox operation. This envelope is only a transaction-boundary POC; it is not the final normalized SQLite schema for every POS collection.
- Each device has its own monotonic local sequence.
- Operation IDs are primary keys; duplicate IDs cause the entire transaction, including state update and sequence increment, to roll back.
- Canonical JSON and SHA-256 payload hash are persisted.
- Outbox status transitions include pending, in_flight, acknowledged, and conflict.
- Reopen test verifies state and pending outbox rows survive process-handle close/reopen.

## Required tests

1. State + outbox atomic commit and restart survival.
2. Duplicate operation ID rollback.
3. Per-device sequence ordering.
4. Persisted in-flight attempt count and terminal acknowledgement/conflict states.
5. Canonical payload hash independent of object key insertion order.
6. WAL, FULL synchronous mode, foreign-key setting, and integrity check.
7. Non-JSON payload rejection before commit.
8. State and outbox checksum tamper detection.

## Runtime qualification

The POC pins Node 24.19.0. Official Node.js documentation lists `node:sqlite` as a release candidate beginning in Node 24.15.0, not a fully stable API. This must remain an evaluation until API stability and the exact Windows runtime/package distribution are approved.

Official reference: https://nodejs.org/download/release/v24.20.0/docs/api/sqlite.html

## Validation status

- GitHub Actions Run #10: PASS — [SQLite Outbox Proof of Concept](https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49557578645).
- The `sqlite-poc` job completed successfully.
- `npm ci`: PASS.
- `npm run typecheck`: PASS.
- `npm run build`: PASS.
- `node --experimental-strip-types --test tests/sqlite-outbox-poc.test.ts`: PASS.
- All eight focused SQLite POC tests passed.
- This is CI evidence for the isolated POC only; it does not establish production route integration or Windows packaging readiness.

## Not yet proven

- Actual Akt_MM order/refund/stock route integration.
- SQLite schema for all current PosDatabase collections.
- Backup/restore under WAL mode, crash/power-loss behavior, disk-full behavior, or corruption recovery.
- Multiple application processes accessing the same database.
- Windows Installer and Portable ZIP runtime availability.
- Cloud ingestion, operation receipts, conflict resolution, and reconnect coordinator.
- Migration from existing customer JSON databases.

## Safety

No production code, customer data, local JSON database, or live Supabase state was changed. No runtime dependency was added.
