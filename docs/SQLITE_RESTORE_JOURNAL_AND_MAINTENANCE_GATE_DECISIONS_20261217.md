# SQLite Restore Journal Strategy Decision Record — 2026-12-17

Status: PROPOSED DESIGN DECISIONS — NOT IMPLEMENTED OR APPROVED FOR PRODUCTION

Repository: `aungkhaingtun999/akt-mm-pos-v4`
Review branch: `review/sqlite-restore-readiness-20261217`
Inputs:
- `docs/SQLITE_RESTORE_READINESS_REVIEW_20261217.md`
- `docs/SQLITE_RESTORE_JOURNAL_DURABILITY_AND_FAILURE_MATRIX_20261217.md`
- `docs/SQLITE_PRODUCTION_RESTORE_DESIGN_20261217.md`

## 1. Purpose

Resolve two open design areas at the contract level:
1. How restore journal history is published and reconciled after crashes.
2. How all application processes coordinate database maintenance.

This is a decision proposal for review. It does not select or call a concrete Windows API, add a dependency, implement a lock, or change runtime behavior.

## 2. Journal publication strategy

### 2.1 Options considered

| Strategy | Advantages | Risks / limitations | Assessment |
|---|---|---|---|
| Rewrite one current journal file in place | Simple path and small storage footprint | Torn writes can destroy the only record; replacement durability differs by platform | Reject as primary strategy |
| Append records to one journal log | Naturally retains history; easy to inspect sequence | Partial tail writes, concurrent appenders, record framing and flush ordering require careful recovery | Possible, but not simplest first implementation |
| Two alternating slots | Keeps a previous record; bounded storage | Slot selection, torn writes, replacement semantics, and equal/conflicting sequence reconciliation are complex | Do not choose for first implementation |
| Immutable one-record-per-sequence files | Prior valid records remain; simple monotonic history; no overwrite | Requires exclusive creation, directory enumeration, durable publication contract, and conflict handling | Preferred proposal, subject to platform proof |

### 2.2 Proposed choice: immutable sequence records

Use one immutable record file per sequence in a unique attempt directory. For example:

- `00000001.record`
- `00000002.record`
- `00000003.record`

The exact extension and encoding are implementation decisions. Sequence width must be fixed and parsing numeric, not lexical-only.

Rules:
1. A sequence record is never edited after publication.
2. A new record is created through a unique temporary file in the same directory.
3. The complete canonical record is written, flushed, closed, and validated before publication.
4. Publication must use a platform-specific operation proven not to overwrite an existing sequence record.
5. The directory entry must be flushed using the supported platform durability mechanism where available.
6. The published record is re-opened and validated before its associated restore operation begins.
7. If publication cannot be proven durable on a supported platform, the restore operation must not proceed on that platform.
8. A previous valid record is never deleted to make room for a new record.
9. A conflicting file for the same sequence is an error, not an overwrite opportunity.

The immutable record chain must include:
- attempt ID;
- sequence;
- previous-record digest;
- state and previous state;
- record checksum;
- artifact identity references;
- stable operation/error codes.

The previous-record digest detects accidental chain breaks and unexpected record substitution. It does not provide authenticity against a local attacker who can rewrite the entire journal. Strong authenticity requires a separate approved key-management design.

### 2.3 Recovery reconciliation

On startup, enumerate all records for an attempt and validate each record independently.

The recovery coordinator must:
- reject malformed names, duplicate numeric sequence values, invalid checksums, invalid attempt IDs, unknown critical versions, and invalid state transitions;
- verify the previous-record digest chain;
- identify gaps and forks;
- verify each referenced artifact exists and matches its recorded identity/digest where possible;
- never assume the highest filename is the latest valid record;
- never choose one fork automatically when two conflicting valid records exist.

Safe classification:
- A single complete, valid, contiguous chain ending in an approved terminal state may be considered for normal-open eligibility after target identity/integrity checks.
- A single valid chain ending in a nonterminal state requires recovery classification and usually blocks writes.
- Any fork, gap, invalid tail, conflicting sequence, missing required artifact, or ambiguous publication result requires `RECOVERY_REQUIRED`.
- A trailing temporary file is evidence to preserve and inspect, not proof that a record was committed.

### 2.4 Durability caveat

Immutable records improve recoverability because prior records are retained, but they do not by themselves guarantee persistence across sudden power loss. The later implementation must document and test:
- file data flush semantics;
- directory-entry durability;
- exclusive no-overwrite publication;
- behavior on NTFS and each supported filesystem;
- behavior under antivirus/indexer interference;
- behavior when storage hardware lies about flush completion.

Do not claim universal power-loss durability from a successful Node file write, close, or rename alone.

## 3. Cross-process maintenance gate

### 3.1 Required ownership model

All processes that can write, migrate, back up, restore, or otherwise mutate the operational database must participate in one maintenance coordination protocol.

The gate has two logical modes:
- `SHARED_OPERATIONAL`: normal business operations may proceed under the approved writer coordination model.
- `EXCLUSIVE_MAINTENANCE`: backup, migration, restore, or integrity maintenance has exclusive ownership; new writes are rejected and existing writes must drain.

A restore must never start merely because it created a lock file. It must prove exclusive ownership and prove all cooperating writers have quiesced.

### 3.2 Proposed abstraction

Define a platform adapter interface before choosing implementation dependencies:

- `acquireShared(ownerMetadata, timeout)`
- `acquireExclusive(ownerMetadata, timeout)`
- `release(lease)`
- `inspectOwnership()`
- `waitForWritersToDrain(timeout)`

The interface is a design shape only. It is not a JavaScript API proposal ready for production use.

Lease metadata should contain:
- application instance ID;
- process ID;
- process start identity (not PID alone, because PIDs are reused);
- host/session scope;
- operation kind;
- acquisition time for diagnostics;
- protocol version.

Metadata is diagnostic evidence. A timestamp or PID alone must never authorize stale-lock deletion.

### 3.3 Platform direction

Windows:
- Prefer a real OS-level named synchronization primitive with explicit namespace and access-control design, rather than an age-based lock file.
- Define whether the gate is local-session or machine-wide. For a local database shared by multiple Windows sessions, the machine-wide scope may be required.
- Define a restrictive security descriptor so unrelated users cannot seize or release the gate.
- Handle abandoned-owner notification conservatively: an abandoned mutex indicates owner termination, not proof that database files are consistent.
- Verify process start identity and re-check database/journal state after acquiring an abandoned gate.
- Test installed and Portable ZIP paths, Windows service/user-session boundaries if applicable, and antivirus/indexer interference.

POSIX:
- Use a documented OS file-locking primitive or equivalent process-shared mechanism with clearly defined descriptor lifetime and fork behavior.
- Do not assume lock-file existence is equivalent to lock ownership.
- Test process termination and descriptor cleanup.

Cross-platform:
- The abstraction must provide equivalent fail-closed semantics even if platform mechanisms differ.
- If a platform cannot establish exclusive ownership, disable restore/maintenance rather than falling back silently to a weaker lock.
- Avoid adding a native dependency until packaging, signing, Windows architecture, and Portable ZIP compatibility are reviewed.

### 3.4 Writer participation contract

A maintenance gate is ineffective if any write path bypasses it.

Before implementation, inventory every path that can mutate business state:
- HTTP/API routes;
- background jobs and timers;
- import/export and migration commands;
- startup seed/bootstrap;
- scheduled cleanup;
- test/admin utilities that may be shipped;
- second application instances and helper processes.

Every mutation must acquire shared operational permission or use a transaction coordinator that is demonstrably subordinate to the gate. Maintenance must stop accepting new writers, wait for active writers to finish, and time out safely.

No forced termination of a writer is allowed as a normal quiescence mechanism. If writers do not drain, abort maintenance and preserve the live database.

## 4. Proposed acquisition and release protocol

### Exclusive maintenance acquisition
1. Request exclusive gate with a bounded timeout.
2. If acquisition fails, do not touch database or journal artifacts.
3. Once acquired, inspect ownership and active-operation evidence.
4. Detect any prior nonterminal restore journal before allowing new maintenance.
5. Stop new writes through the application-level gate.
6. Wait for all active write transactions and database handles to drain.
7. Verify no known cooperating writer remains.
8. Only then record `LOCK_ACQUIRED` and continue the restore contract.

### Release
1. Release only after a verified terminal journal state and required target checks.
2. Re-read journal and artifact references immediately before release.
3. If release fails or ownership is uncertain, keep startup/business writes blocked and report operator recovery.
4. Never delete a gate object based solely on elapsed time or a missing heartbeat.

## 5. Failure behavior

| Condition | Required behavior |
|---|---|
| Gate unavailable or unsupported | Disable maintenance; no fallback to weaker lock |
| Another writer is active | Wait within bounded timeout; then abort |
| Writer does not drain | Abort; keep original database unchanged |
| Gate owner process exits | Treat as abandoned ownership; inspect journal and DB; do not assume safe |
| Multiple active restore attempts | Block all writes; operator reconciliation |
| PID reused / process identity uncertain | Ownership uncertain; fail closed |
| Gate release uncertain | Keep writes blocked until verified |
| Non-cooperating process may be writing | Do not proceed; require stronger coordination/operational isolation |

## 6. Required tests before choosing concrete APIs

Journal publication:
- create immutable records without overwrite;
- simulate short writes and flush/close/publish failures;
- crash before and after publication;
- detect torn temporary records, sequence gaps, forks, and chain digest mismatch;
- prove previous valid record remains readable;
- prove same sequence cannot be published by two competing processes.

Maintenance gate:
- two independent processes acquire shared mode concurrently where supported;
- exclusive mode blocks new shared acquisitions;
- exclusive mode waits for existing shared leases to drain;
- timeout does not leave a false exclusive owner;
- process termination/abandoned ownership is detected but not auto-cleared;
- PID reuse and stale metadata do not grant ownership;
- multiple app instances and supported Windows sessions behave correctly;
- all application write paths participate;
- package tests cover Installer and Portable ZIP layouts.

## 7. Decisions still requiring explicit technical review

This document recommends an immutable sequence-record journal and an OS-backed maintenance-gate abstraction. The following remain unresolved and must be proven before implementation:
1. Exact Windows named primitive, namespace, security descriptor, and abandoned-owner handling.
2. Exact POSIX primitive and process lifecycle semantics.
3. Exact Node/runtime integration approach and whether a native dependency is needed.
4. Exact file flush and directory durability operations for supported Windows filesystems.
5. Atomic no-overwrite publication mechanism and its guarantees.
6. Supported Windows versions and deployment/session topology.
7. Full inventory of all database mutation paths.
8. Whether the application can reliably stop new writes and drain every open database handle.

## 8. Recommended next step

Before code, perform a read-only architecture inventory of the current repository:
- enumerate all JSON persistence and database mutation entry points;
- identify every process/background task that can write;
- locate the current startup/initialization and shutdown lifecycle;
- map all places that open the current JSON-backed store or future SQLite connections;
- identify any current file locks or maintenance coordination.

The inventory must not modify `server.ts`, runtime persistence, production configuration, or data. It should be a separate documentation-only review based on current repository source. Because the current runtime is still JSON-backed, do not claim a SQLite maintenance gate can be integrated safely until the data ownership and writer inventory are complete.

## 9. Safety boundary

No implementation, runtime integration, customer migration, production database operation, cloud write, secret upload, merge, deployment, paid service, or Installer/Portable ZIP change is authorized by this document.
