# SQLite Backup, Restore, and Durable Outbox Readiness Design — 2026-12-15

## Status and scope

Design-only checkpoint for the next stage after the synthetic schema/importer contract tests. This document does not implement or enable SQLite runtime use. The current application runtime still reads and writes the local JSON database; the normalized SQLite schema and importer remain isolated work.

No customer JSON, customer SQLite database, production Supabase object, live credential, or deployed service was accessed or changed while preparing this design.

## Current source-grounded findings

1. `server.ts` currently sets `DB_FILE` to `kala-pos-db.json` under the application data directory.
2. `saveDb()` calls `writeLocalDatabaseMirror()` and then schedules Supabase persistence. The JSON file is replaced via a temporary file and rename.
3. `initializeSupabaseDatabase()` loads Supabase state and, when state exists, writes that state to the local JSON mirror. This startup direction must change before local-first SQLite is enabled; cloud state must not silently overwrite newer local committed work.
4. The isolated outbox POC uses `node:sqlite`, WAL, `synchronous=FULL`, foreign keys, `BEGIN IMMEDIATE`, canonical JSON, SHA-256, per-device sequencing, and atomic state-plus-outbox commit. It is not imported by `server.ts`.
5. The normalized schema includes `device_sequences` and `outbox_operations`, but a production cloud ingestion/receipt protocol and reconnect coordinator do not yet exist.
6. The current JSON backup/restore path is not a SQLite/WAL backup implementation. Its JSON checksum, encryption helper, and isolated JSON restore integration test do not qualify WAL snapshot/restore behavior.

## Non-negotiable local-first transaction contract

Every accepted business mutation must be one local SQLite transaction:

1. Validate authenticated user, tenant, role/permission, instance/device binding, request idempotency, and all business invariants before writes where possible.
2. Start `BEGIN IMMEDIATE`.
3. Apply the normalized local business changes (including inventory, finance, refunds, shift and audit effects that belong to the operation).
4. Allocate the next sequence for the authenticated tenant/device pair.
5. Insert one immutable outbox operation containing the operation ID, tenant ID, device ID, sequence, operation/schema type and version, aggregate identity, base/version preconditions where applicable, canonical payload and SHA-256, and occurrence/creation timestamps.
6. Commit once. If any write fails, roll back both business changes and the outbox row.
7. Return local commit success without waiting for the cloud. Cloud unavailability must not undo or hide a successfully committed local sale; the UI must expose pending-sync state.

No cloud network call is allowed inside the SQLite business transaction. The outbox payload must be constructed from an explicit allowlist. Local staff password hashes, owner/platform passwords, TOTP/recovery secrets, encryption keys, and other device-local credentials must never enter cloud payloads.

## Outbox ordering, retry, and receipt contract

- Sequence scope: unique and monotonic by `(tenant_id, device_id)`; never reuse a committed sequence.
- Operation identity: globally unique operation ID. The same ID plus same canonical payload hash is a replay; same ID with a different hash is a hard integrity conflict.
- Ordering: process each tenant/device stream in sequence order. Do not skip an earlier unresolved operation and apply later dependent operations unless the operation contract explicitly declares independence.
- Claiming: use a short SQLite transaction to claim a pending operation with a lease/claim token and increment attempts. Network I/O occurs after the claim transaction commits.
- Retry: transient network/timeouts remain retryable with bounded exponential backoff and jitter. A timeout after cloud commit is safe because the retry uses the same operation ID and hash.
- Acknowledgement: only mark acknowledged after validating a durable cloud receipt that identifies the operation ID, payload hash, tenant/device/sequence, and cloud commit/revision.
- Conflict: invalid schema, tenant/device authorization failure, reused ID with a different hash, stale base version, or business invariant conflict becomes a visible terminal conflict requiring an explicit reconciliation workflow. Never silently discard or rewrite the local operation.
- Cloud ingestion: the receipt and domain changes must commit atomically on the cloud side. The cloud must enforce unique operation ID and unique tenant/device/sequence. Replays with identical content return the original receipt; mismatched replays are rejected.
- Do not implement full-snapshot stale pruning. Reconciliation must be operation/receipt based or use explicit versioned snapshots with a documented merge policy.

## Startup and reconnect contract

1. Acquire an application-level single-writer/process lock for the database file. Multiple app processes against one data directory are not supported until specifically tested.
2. Open SQLite and validate schema migration checksums/version. Let SQLite recover its WAL; never manually delete or ignore WAL/SHM files.
3. Run a startup integrity check appropriate to the recovery policy and fail visibly without seeding or replacing business data if the database is unreadable.
4. Serve from committed local SQLite state first. Do not fetch a cloud snapshot and overwrite local state at startup.
5. Start the outbox worker after local readiness. Reconnect sync is ordered, idempotent and receipt-driven.
6. Remote changes from another device require an explicit pull/apply protocol with version checks and conflict handling; they are not applied by replacing the whole local database.
7. Keep device/Instance Key binding intact. Restore to a different computer or change a device binding only through the existing explicit, audited authorization/recovery process. Never rotate the key silently.

## WAL-safe backup contract

- Never back up an active WAL database by copying only the main `.sqlite` file.
- Prefer SQLite's online backup API for a consistent live snapshot. A separately qualified `VACUUM INTO` path may be evaluated as an alternative. A WAL checkpoint alone is not a backup protocol.
- Write to a unique temporary destination on the target volume. Complete the SQLite backup, close the destination, run `PRAGMA integrity_check` (and `foreign_key_check`), verify schema version and expected migration checksums, compute a SHA-256 digest, flush the file, then atomically rename to the final backup name.
- Include a manifest with format/version, app version, schema version, migration checksums, creation time, source instance/device identity metadata (non-secret identifiers only), database size, SHA-256, and whether pending/conflict outbox operations are present.
- Preserve all committed outbox rows and their status/sequence in the snapshot. Do not mark operations acknowledged as part of backup.
- Encrypt off-device backups. Password hashes, TOTP/recovery secrets, and other local-only settings may be included only in an explicitly encrypted full-device backup; they must never be sent to cloud sync.
- Keep at least one verified backup on a separate physical or separately managed storage target. Local-disk retention alone does not protect against device loss or ransomware.

## Restore contract

1. Require the authorized application owner, a reason, and exact destructive-action confirmation.
2. Validate backup envelope, checksum, manifest, schema compatibility, and the backup database's integrity and foreign keys before touching the live database.
3. Quiesce writes and sync, acquire the exclusive process lock, and close every connection to the live database.
4. Create a verified pre-restore safety snapshot using the same WAL-safe backup mechanism.
5. Restore into a new temporary database file, run integrity/foreign-key/schema checks, then atomically replace the live database while no process holds it open.
6. Reopen the restored database and verify migration state, tenant/business row counts, local-only credential presence, and outbox pending/conflict counts before reporting success.
7. Preserve device binding. A backup from another device must enter the explicit audited device-transfer/recovery flow; it must not silently authorize a second PC.
8. If any step fails, retain both the original live database and the pre-restore safety backup; never initialize demo data or delete WAL/SHM files as a workaround.

## Synthetic-only backup/restore rehearsal matrix

Before runtime integration, add a dedicated temporary-directory test suite with:

- Backup while WAL contains committed changes and a writer is active; restore must include every committed row and exclude an uncommitted transaction.
- Backup with pending, in-flight, acknowledged, and conflict outbox rows; all statuses and sequences must survive exactly.
- Reopen and integrity checks on both source and restored databases.
- Restore from a backup produced while WAL mode is active, without copying only the main database file.
- Corrupt/truncated backup, wrong checksum, unsupported schema version, and missing migration checksum rejection before live replacement.
- Failure injection during backup creation, validation, safety snapshot, temporary restore, and final replacement; original data must remain recoverable.
- Large database and disk-full simulation where supported by the test environment.
- Process-lock contention and second-process refusal.
- Device-binding mismatch must require explicit recovery; no automatic key rotation.
- SHA-256 and file-size verification of the synthetic source and resulting backup; never use a customer file in these tests.

## Gates before any customer-data migration

1. Complete the synthetic WAL backup/restore matrix.
2. Confirm exact Node runtime/API support and run Windows Installer and Portable ZIP tests on the shipped runtime. The current POC's Node 24.19.0 `node:sqlite` API evaluation is not by itself packaging approval.
3. Build and test a durable production outbox and cloud receipt/ingestion contract, including replay, timeout-after-commit, conflict, reconnect, and multi-device ordering.
4. Implement startup local-first recovery and remove cloud-snapshot overwrite behavior only in an isolated implementation branch with focused regression tests.
5. Define and test a versioned JSON-to-SQLite import against synthetic fixtures, then a controlled copy only after explicit approval. Record pre/post SHA-256 and byte length of the controlled source copy and preserve it unchanged.
6. Rehearse backup, restore, and rollback on a disposable environment. Do not run production SQL/RPC or change live Supabase as part of these gates.
7. Obtain explicit approval before any customer database is opened for migration, runtime is switched, production schema is changed, PR is merged, or deployment occurs.

## Current decision

Continue with synthetic tests and isolated design/POC work. Do not wire the importer or outbox POC into `server.ts`, do not switch runtime persistence from JSON to SQLite, and do not perform a customer-data or production migration yet.

## First synthetic WAL rehearsal results — 2026-12-15

A test-only rehearsal suite now exists at `tests/sqlite-wal-backup-rehearsal.test.ts`, and the SQLite workflow runs it. It uses temporary databases only and does not import the helper into application runtime.

Verified cases:
- `VACUUM INTO` produced a standalone snapshot while a separate connection held an active uncommitted write transaction in WAL mode.
- The snapshot included previously committed business data and excluded the uncommitted row.
- Pending, in-flight, acknowledged, and conflict outbox statuses and their per-device sequences survived the snapshot.
- The snapshot passed `PRAGMA integrity_check` and `PRAGMA foreign_key_check`.
- A truncated snapshot was rejected by integrity verification while source data remained readable and unchanged at the row level.
- Copying the completed snapshot to a separate temporary restore target produced a healthy, readable database.

CI:
- Push Run #134: PASS — https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49574018112.
- Pull request Run #135: PASS — https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49574033873.

Limitations: this is an initial synthetic WAL snapshot rehearsal, not a production backup service. It does not yet test application process locking, full restore replacement, disk-full/crash injection, Windows file replacement semantics, encryption packaging, or device-transfer recovery.
## Tenant-scoped outbox sequence POC verification — 2026-12-15

Code inspection found the isolated outbox POC keyed `device_sequences` by `device_id` alone. This did not match the design contract, which requires independent monotonic streams for each `(tenant_id, device_id)` pair.

Correction made in the isolated POC only:
- `device_sequences` now uses composite primary key `(tenant_id, device_id)`.
- Outbox uniqueness now enforces `(tenant_id, device_id, local_sequence)`.
- Pending index and list ordering now include tenant, device, and sequence.
- A synthetic regression test reuses one device ID across two tenants and verifies each tenant independently receives sequence 1, then 2.

Verification:
- Push Run #143: PASS — https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49575648713.
- Pull request Run #144: PASS — https://github.com/aungkhaingtun999/akt-mm-pos-v4/actions/runs/49575663422.
- Typecheck, build, all schema/importer/value/WAL tests, and isolated outbox POC tests passed.

Scope: this correction remains in `server/local-sqlite-outbox-poc.ts`, which is not imported by `server.ts` and is not runtime persistence. It does not yet implement cloud receipt validation, worker leasing, cross-process locks, or production idempotent ingestion.