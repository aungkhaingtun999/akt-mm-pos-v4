# Production SQLite Restore Design — 2026-12-17

Status: DESIGN ONLY — NOT IMPLEMENTED OR APPROVED FOR PRODUCTION

Branch: `design/sqlite-production-restore-20261217`

## 1. Purpose and non-goals

Define the safety contract for a future production restore implementation for Akt_MM_+959267772367. The current `tests/sqlite-restore-safety-rehearsal.test.ts` is a synthetic test harness only. It is not a production restore engine and must not be imported by `server.ts`.

This document does not authorize:
- restoring, replacing, migrating, or modifying any customer database;
- changing the current JSON-backed runtime or enabling SQLite runtime migration;
- uploading local business data, credentials, or backups to cloud services;
- changing Supabase, Render, production configuration, installers, or Portable ZIP packages.

## 2. Non-negotiable data ownership rules

1. Local SQLite remains the operational source of truth while offline.
2. A cloud snapshot, reconnect, or subscription/license response must never overwrite newer committed local business data.
3. Restore must be an explicit, locally authorized operation with a visible target database identity and a clear warning that current local data will be replaced.
4. Restore must not include local-only credentials, owner passwords, TOTP/recovery material, device private keys, or other local authorization secrets in a business-data backup or cloud sync payload.
5. Tenant and branch identifiers, immutable stock movements, payment/refund idempotency records, and audit history must be preserved and validated. No cross-tenant merge or inferred tenant reassignment is allowed.
6. All money remains integer minor units; quantity representation remains canonical decimal text until the schema contract explicitly establishes otherwise.

## 3. Threat and failure model

The implementation must assume:
- candidate file is truncated, corrupt, from the wrong app/schema version, wrong tenant/device, or has an invalid manifest;
- candidate bytes change between initial validation and staging;
- an existing safety backup is present and must not be overwritten;
- process crashes or power is lost before, during, or after file promotion;
- disk space runs out during snapshot, copy, verification, or journal update;
- the database is open in another process, or another restore is already running;
- WAL/SHM sidecar files exist;
- Windows file sharing/rename behavior differs from POSIX behavior;
- a stale-looking lock may belong to a live process whose state cannot safely be inferred;
- a backup is cryptographically valid but semantically belongs to another tenant, branch, installation, or incompatible schema.

Out of scope for the first implementation: protection against a compromised local administrator, malicious kernel/filesystem, or physical storage failure that defeats the operating system's durability guarantees. These limitations must be documented.

## 4. Required backup format and manifest

A backup must be a versioned package, not an unlabelled SQLite file. The manifest should contain at least:
- format identifier and format version;
- application and database schema versions;
- creation timestamp in UTC;
- database identity and installation/device binding policy identifier (never private keys);
- tenant and branch scope identifiers, validated against the local authorization context;
- SQLite library/runtime version and required SQLite features;
- database file byte length and SHA-256;
- declared backup method (WAL-safe SQLite backup API or `VACUUM INTO`);
- migration compatibility range;
- explicit list of excluded local-only secrets and external files;
- optional signature metadata if a signing scheme is approved.

The digest must be computed from the final closed backup artifact and checked against a separately trusted manifest/signature. A hash stored beside an untrusted file is corruption detection, not authenticity. Do not invent a signing key or place a private signing key in the backup.

## 5. Backup creation contract

1. Acquire the same cross-process database maintenance gate used by writes, migrations, and restore. A plain `open(..., 'wx')` lock file alone is not sufficient proof of robust stale-owner detection or crash recovery.
2. Stop accepting new business writes and wait for in-flight write transactions to finish. If the application cannot establish quiescence, abort.
3. Use SQLite's supported online backup mechanism or a tested `VACUUM INTO` flow. Never copy only the main database file while a live WAL database is active.
4. Close backup handles, verify integrity and foreign keys, verify required schema/version metadata, then calculate size and SHA-256.
5. Publish the completed backup under a unique, non-colliding name. Never overwrite an existing backup. If publication fails, retain the previous backup and report failure.
6. Re-open the application only after maintenance state is cleanly released.

## 6. Restore state machine

A production implementation must persist a recovery journal outside the database being replaced, on the same local volume where possible. Each transition must be durable before proceeding.

Suggested states:
- `IDLE`
- `LOCK_ACQUIRED`
- `CANDIDATE_VALIDATED`
- `LIVE_QUIESCED`
- `SAFETY_BACKUP_CREATED`
- `STAGED_COPY_CREATED`
- `STAGED_COPY_VERIFIED`
- `LIVE_DISPLACED`
- `CANDIDATE_PROMOTED`
- `POST_PROMOTION_VERIFIED`
- `COMMITTED`
- `ROLLBACK_REQUIRED`
- `ROLLED_BACK`
- `RECOVERY_REQUIRED`

Rules:
- Validate package format, manifest, digest/signature, app/schema compatibility, tenant/branch identity, and authorization before modifying the live database.
- Refuse to proceed if the safety-backup destination already exists. Require an explicit, separately audited operator action to archive/rename an older backup; never silently replace it.
- Create and verify a new safety backup of the current live DB before any displacement.
- Stage the candidate in the same directory/volume as the live DB. Recompute its digest after copying and run integrity, foreign-key, required-table, migration-version, and tenant/branch consistency checks on the staged copy.
- Ensure all database connections are closed and WAL checkpoint/sidecar handling is completed according to the selected SQLite backup/restore API. Do not delete WAL/SHM files by guesswork.
- Use a platform-tested atomic replacement strategy. Same-directory rename alone is not a complete cross-platform crash-safety guarantee.
- Keep the displaced original until post-promotion verification succeeds and the recovery journal has durably recorded commit.
- On any error, do not report success. Restore the original if safe and possible; otherwise enter `RECOVERY_REQUIRED`, preserve every candidate/safety/displaced artifact, block normal writes, and present operator recovery instructions.
- Never auto-delete a stale-looking lock or recovery artifact. Fail closed and require a safe, auditable recovery procedure.

## 7. Windows and cross-process coordination

Before production use, select and test a real cross-process maintenance gate suitable for supported Windows versions and portable/installed deployment modes. It must:
- serialize database writes, migrations, backup, and restore;
- identify owner process/session sufficiently to avoid unsafe stale-lock deletion;
- handle process exit and OS restart without silently treating uncertain ownership as safe;
- use a documented timeout and fail-closed behavior;
- be tested with separate processes, multiple application instances, installer paths, portable paths, and antivirus/file-indexer interference where feasible.

The current exclusive-create lock-file rehearsal only proves that a second process cannot create the same path while it exists. It does not establish the above production guarantees.

## 8. Semantic validation before enabling writes

Integrity check and foreign-key check are necessary but insufficient. Validate:
- supported schema and migration version;
- tenant and branch ownership of all tenant-scoped rows;
- primary/unique keys and required indexes/triggers;
- stock movement/balance reconciliation and immutable ledger invariants;
- sales, payments, refunds, and idempotency references;
- approval state and audit chain consistency;
- integer money columns and canonical quantity representation;
- local-only credential separation;
- outbox state and sequence uniqueness, without replaying or acknowledging messages during restore.

Any unexplained mismatch must block restore. Do not silently repair, drop, reassign, or synthesize financial or inventory rows.

## 9. Recovery and observability

Provide an operator-facing report with:
- restore attempt ID;
- source package identity and digest;
- target local database identity;
- detected schema/app versions;
- each completed state transition;
- safety backup path and digest;
- validation results;
- final status: `COMMITTED`, `ROLLED_BACK`, or `RECOVERY_REQUIRED`.

Logs must not contain passwords, tokens, private keys, recovery codes, or sensitive business payloads. Keep an append-only local audit record. Do not send backup contents or local secrets to cloud services.

## 10. Required test gates before production qualification

All tests use generated synthetic databases and temporary directories only.

### Functional and corruption tests
- valid restore and post-restore semantic checks;
- truncated, malformed, wrong-hash, wrong-signature, wrong-app-version, and wrong-schema candidates;
- tenant/branch mismatch and cross-tenant row injection;
- missing tables, indexes, triggers, constraints, and foreign-key violations;
- candidate mutation between validation and staging, plus staged-copy re-hash mismatch;
- pre-existing safety backup collision without overwrite.

### Failure and crash tests
- snapshot failure, staging copy failure, simulated ENOSPC at each I/O boundary;
- failure before displacement, after displacement, after promotion, and during post-promotion verification;
- child-process termination at every durable state transition;
- restart/recovery from each journal state;
- inability to rollback must preserve artifacts and enter `RECOVERY_REQUIRED`.

### Platform and concurrency tests
- supported Windows versions and POSIX CI;
- two independent app processes contending for maintenance gate;
- live writer contention and shutdown timeout;
- WAL with committed and uncommitted transactions;
- paths with spaces and non-ASCII characters;
- long paths, file permission errors, antivirus/indexer locks, and same-volume constraints;
- installer and Portable ZIP layout qualification.

### Release gates
- full typecheck, build, regression suite, and platform matrix PASS;
- backup/restore round-trip on disposable synthetic data;
- independent review of recovery state machine and Windows behavior;
- manifest and static integrity verification;
- explicit owner approval before any production integration or customer-data operation.

## 11. Current status and next decision

Current PR #64 remains a Draft synthetic rehearsal. Its test harness is not a production implementation. The design above is a proposal only.

Next safe work should be a design review and a focused implementation plan, followed by a separate production restore module and tests on an isolated branch. Do not wire restore into `server.ts`, change the runtime database source, migrate customer data, merge, or deploy until all release gates and explicit approvals are satisfied.
