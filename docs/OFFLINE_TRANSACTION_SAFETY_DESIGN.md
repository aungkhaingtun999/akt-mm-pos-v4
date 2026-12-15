# Offline Transaction Safety — Architecture Review and Implementation Contract

Date: 2026-12-15
Repository: `aungkhaingtun999/akt-mm-pos-v4`
Base commit reviewed: `9e3c63151d2ae2f2a832f19013deb20dd22fa2e5`
Branch: `feature/offline-sync-safety-design-20261215`

## Scope and safety boundary

This document records the verified behavior of the current persistence path and defines a safe implementation sequence. It does **not** change runtime behavior, run SQL, apply a Supabase migration, or authorize production deployment.

The required product invariant is:

> A transaction accepted and durably committed by the local store must remain available after network loss, process restart, and cloud reconnection. Retrying synchronization must never duplicate a sale, refund, stock movement, payment, or ledger entry.

## Verified current behavior

### Local persistence

- The current server database file is `.data/kala-pos-db.json` (or the configured `AKT_MM_POS_DATA_DIR` equivalent), not SQLite.
- `writeLocalDatabaseMirror()` serializes the complete `PosDatabase` to a temporary JSON file, parses that temporary file for a basic validity check, then renames it over the local database file.
- `saveDb()` writes this local JSON mirror first and then schedules a Supabase snapshot save.
- This is a local-first write order, but it is not yet proof of a fully offline-capable transaction workflow.

### Cloud startup and writes

- In production, `SUPABASE_REQUIRED` defaults to true unless `AKT_MM_POS_SUPABASE_REQUIRED=0`.
- If Supabase credentials are configured, startup calls `akt_mm_load_state`.
- When the cloud returns a state, startup writes that cloud state over the local JSON mirror. There is no inspected reconciliation step for local transactions newer than the cloud revision.
- When cloud credentials are absent, production startup fails by default unless the required flag is explicitly disabled.
- When an API mutation has scheduled a cloud write, the response waits for that write. A cloud failure changes the response to HTTP 503 and sets a process-level persistence failure latch. Later API requests are rejected until service restart.
- The local file write happens before the cloud write. Therefore a 503 does not mean that the local mutation was rolled back.
- The Supabase store serializes writes and uses an expected global revision. A failed write latches the store fail-closed until a new instance/restart.

### Cloud snapshot semantics

- `akt_mm_save_state` validates the complete state and checks the expected global revision under a row lock.
- The RPC upserts every supplied collection and prunes records missing from the submitted snapshot. The tenant parent collection is pruned after child collections.
- This is an atomic whole-state snapshot replacement with optimistic revision checking, not a per-transaction offline outbox protocol.
- A stale device's full snapshot must not be replayed over newer cloud data. A revision conflict must not be treated as permission to overwrite or automatically merge.

### Existing coverage gap

- The current tests cover local-only runtime paths, Supabase load/save revision behavior, invalid snapshots, and fail-closed writes.
- They do not prove that a locally accepted transaction survives restart while cloud is unavailable, nor that pending local work is reconciled safely after reconnection.
- They do not prove multi-device offline conflict resolution.

## Required architecture before enabling true offline mode

### 1. Durable local commit boundary

- Define the exact point at which a sale/refund/stock/payment operation is committed locally and may be shown as successful.
- Use a transactional local database for related business state and its sync journal/outbox, or an equivalently crash-safe atomic mechanism. Do not claim SQLite exists in the current server path.
- The business mutation and its outbox record must commit atomically.
- Preserve a stable globally unique operation ID and an immutable payload hash for each operation.

### 2. Durable sync outbox

Each outbox item must include at minimum:
- operation ID / idempotency key;
- tenant ID and device/installation identity;
- operation type and schema version;
- created-at timestamp and monotonic local sequence;
- canonical payload and SHA-256 payload hash;
- state: pending, in-flight, acknowledged, or conflict;
- attempt metadata and last error.

Do not delete acknowledged records until a defined retention/backup policy permits it.

### 3. Idempotent cloud ingestion

- Cloud must acknowledge an operation ID exactly once.
- Same operation ID + same payload hash returns the original acknowledgement.
- Same operation ID + different payload hash is rejected as a conflict.
- Cloud must persist the operation receipt and business effects in one transaction.
- Retry after timeout must be safe even if the cloud committed but the client did not receive the response.

### 4. Conflict policy

- Never upload a complete stale local snapshot as a reconnect shortcut.
- Never silently resolve conflicting sales, refunds, payments, stock movements, or pricing approvals by last-write-wins.
- Define per-entity/per-operation conflict rules and an explicit review queue for non-mergeable conflicts.
- Global configuration and tenant/platform control-plane data require separate authority rules from local operational transactions.

### 5. Startup and recovery

- Load the last verified local operational state first.
- If cloud is reachable, synchronize pending operations and then fetch/apply permitted remote changes.
- If cloud is unavailable, allow only explicitly supported local workflows and clearly mark cloud sync as pending.
- On restart, recover the outbox and resume idempotently.
- Never overwrite a local database containing unacknowledged operations with a cloud snapshot.
- Back up the local database and outbox together; verify hashes before restore.

## Implementation phases and acceptance tests

1. **Persistence boundary inventory:** identify every mutation route and every call to `saveDb`; classify local operational writes vs platform/configuration writes.
2. **Local transaction adapter:** introduce a testable local persistence interface and crash-safe transaction boundary. No production switch until behavior is covered.
3. **Outbox schema and tests:** atomic business mutation + outbox insert; restart recovery; corruption handling; backup/restore.
4. **Cloud idempotent ingestion:** server-side operation receipts, payload-hash conflict rejection, atomic effects.
5. **Reconnect coordinator:** ordered replay, acknowledgement persistence, retry/backoff, conflict queue; no full-snapshot overwrite of pending local work.
6. **Offline integration tests:** network unavailable before operation, network loss after cloud commit but before acknowledgement, process crash at each boundary, repeated retries, stale revision, two devices, cross-tenant isolation, and restore from backup.
7. **Staging rehearsal:** separate test tenant/database and explicit operator approval before any production SQL or rollout.

## Release gates

Do not describe the app as fully offline-first until all of the following pass:

- Offline sale/refund/stock/payment accepted locally and survives process restart.
- Reconnect replay is idempotent after ambiguous timeout.
- Conflicting operation IDs with different payloads are rejected without mutation.
- A stale device cannot prune or overwrite newer cloud data.
- Pending outbox survives backup/restore and is tenant-isolated.
- Cloud outage does not cause already committed local work to be reported as lost.
- Typecheck, production build, full regression suite, and offline integration suite pass.

## Explicit non-actions in this review

- No runtime code changed.
- No Supabase SQL/RPC was executed.
- No migration was applied.
- No live customer database was read or modified.
- PR #46 remains a separate draft and must not be merged as part of this design review.
