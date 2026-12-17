# SQLite Production Restore Readiness Review — 2026-12-17

Status: REVIEW ONLY — NO PRODUCTION IMPLEMENTATION AUTHORIZED

Repository: `aungkhaingtun999/akt-mm-pos-v4`
Review branch: `review/sqlite-restore-readiness-20261217`
Review base: `design/sqlite-production-restore-20261217`
Production design source: `docs/SQLITE_PRODUCTION_RESTORE_DESIGN_20261217.md`
PR #65 under review: https://github.com/aungkhaingtun999/akt-mm-pos-v4/pull/65

## 1. Executive assessment

The current work is a useful and appropriately isolated foundation:
- PR #64 is a synthetic restore-safety rehearsal, not a production restore engine.
- PR #65 adds a pure state-transition and conservative recovery-classification model, plus CI coverage.
- The production restore design documents important data-ownership, backup, recovery, Windows, semantic-validation, and release-gate requirements.

PR #65's current head `b564190ec7b2a0d58a9ea853142eb1606f861fc7` has successful GitHub Actions runs for both `pull_request` (run 166) and `push` (run 165). Both runs completed successfully. The PR remains Open and Draft. CI success validates the checked-in tests and build; it does not qualify production restore behavior.

**Decision:** retain PR #64 and PR #65 as Draft. Do not merge, wire into `server.ts`, change runtime persistence, or run against customer data.

## 2. Verified scope of PR #65

The PR adds:
- A typed restore-state list and explicit allowed-transition table.
- A transition guard that rejects illegal state changes.
- Recovery disposition classification.
- Synthetic tests for the happy path, illegal transitions, pre-displacement abort, displaced/promoted states, rollback failure, and commit gating.
- CI execution of the new test file.

The test module explicitly states that it performs no filesystem or database operations and is not imported by `server.ts`. This is the correct boundary for a model-only change.

## 3. Readiness gaps — not failures of the current model

The following are not proven by PR #65 and remain implementation/release gates:

### R1 — Durable journal contract
The model is in-memory. It does not define or test journal serialization, atomic/durable journal updates, journal corruption handling, versioning, or reconciliation when the journal and filesystem disagree.

Required next design decision:
- Specify a versioned journal record, allowed fields, monotonic attempt identifier, state sequence number, integrity strategy, and durable-write protocol.
- Keep the journal outside the database being replaced and on the same local volume where feasible.
- Define how partial/torn journal writes are detected and fail closed.

### R2 — Cross-process maintenance coordination
PR #64's exclusive-create lock rehearsal and PR #65's state model do not prove safe coordination between independent application processes, active writers, migrations, backup, and restore.

Required next design decision:
- Select a Windows-compatible cross-process gate.
- Define ownership evidence, timeout behavior, process exit/restart behavior, and stale-owner handling.
- Never remove a lock solely because it appears old.
- Test two independent processes and active writer contention.

### R3 — Filesystem promotion and crash recovery
The state model does not execute file operations. The rehearsal's same-directory rename is not a complete cross-platform crash-safety guarantee.

Required next design decision:
- Specify platform-specific replacement semantics and durability boundaries.
- Define preservation of live, staged, safety-backup, and displaced artifacts at every failure point.
- Test process termination and restart at every durable transition on supported Windows and POSIX environments.
- Never delete WAL/SHM sidecars by guesswork.

### R4 — Candidate identity and trust
A SHA-256 digest alone detects byte changes only when compared with a trusted expected digest; a manifest stored beside an untrusted candidate does not authenticate its origin.

Required next design decision:
- Define the trusted manifest/signature source and key lifecycle before implementing authenticity checks.
- Bind candidate app/schema, installation/device policy, tenant, and branch identity to local authorization context.
- Do not invent or embed private signing keys in backups.

### R5 — Semantic business-data validation
SQLite integrity and foreign-key checks are insufficient to prove business correctness.

Required next design decision:
- Specify deterministic checks for tenant/branch ownership, stock movement/balance reconciliation, sales/payment/refund/idempotency links, approval/audit consistency, integer money columns, canonical quantity representation, and local-secret separation.
- Any unexplained mismatch blocks restore; no silent repair or inferred reassignment.

### R6 — Operator authorization and recovery UX
The model does not implement local authorization, target identity confirmation, typed confirmation, operator reporting, or safe manual recovery instructions.

Required next design decision:
- Define local-only authorization and explicit target database identity display.
- Ensure logs/reports exclude passwords, tokens, recovery codes, private keys, and sensitive business payloads.
- Define an operator workflow for `RECOVERY_REQUIRED` that preserves artifacts and blocks normal writes.

## 4. Suggested next work sequence

1. Keep PR #64 and PR #65 Draft.
2. Review and approve the journal record schema and durable-write contract as a design-only change.
3. Define the cross-process maintenance-gate contract, including Windows process ownership and fail-closed behavior.
4. Write a failure-point matrix mapping every durable state to expected artifacts, permitted recovery action, and whether normal writes remain blocked.
5. Only after design review, create a separate isolated implementation branch for a journal module with synthetic temporary-directory tests.
6. Add child-process crash/restart tests and Windows-specific tests before any production integration proposal.
7. Keep runtime integration, customer migration, Installer/Portable ZIP qualification, merge, and deployment behind separate explicit approvals.

## 5. Data-safety boundaries

- Local SQLite remains the intended operational source of truth while offline.
- Cloud snapshots or reconnect/license responses must never overwrite newer committed local business data.
- No customer database, real backup, business payload, credentials, TOTP/recovery material, device private key, or other local-only secret may be uploaded to cloud or committed to GitHub.
- Do not change the current JSON-backed runtime or claim SQLite runtime migration is complete.
- Do not run SQL/RPC, modify production DBs, deploy, merge, or incur paid-service costs as part of this review.
- All tests must use generated synthetic data and disposable temporary directories.
- Any later production operation requires a separate explicit approval.

## 6. Review conclusion

PR #65 is CI-green as a synthetic state-machine model. It is not a production restore implementation. The safest next engineering increment is a design-only journal durability contract and failure-point matrix, followed by a separately reviewed cross-process maintenance-gate design. No production restore code should be wired into the running application until those contracts and the full release gates are satisfied.
