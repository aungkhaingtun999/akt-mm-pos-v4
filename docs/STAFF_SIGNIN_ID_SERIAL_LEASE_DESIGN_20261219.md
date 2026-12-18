# Staff Sign-In ID — Global Serial Allocator & Offline Lease Design (2026-12-19)

Status: architecture design record. A disposable Neon child-branch allocator test schema and an isolated Ed25519 signed-lease utility prototype were added after this design was written. See `docs/STAFF_SIGNIN_ID_SIGNED_LEASE_IMPLEMENTATION_20261219.md` for exact implementation status and limitations. No Production, Supabase, Render, Neon parent `main`, or application login/staff runtime integration was changed.

## 1. Decision summary

Use a single authoritative PostgreSQL allocator for the global five-digit serial namespace (00001–99999). The allocator issues non-overlapping, durable serial ranges as device-bound leases. A device may create an offline Sign-In ID only from an unconsumed serial in its own valid lease.

Do not use:
- process-local counters, timestamps, random numbers, or per-tenant counters;
- a JavaScript mutex as the global lock;
- the existing whole-database JSON snapshot / `akt_mm_save_state` RPC as the allocator;
- serial reuse after lease expiry, staff deletion/deactivation, cancellation, device loss, or failed onboarding.

The existing POS state is persisted as a whole JSON document through a revision-checked RPC. That is not a suitable atomic serial allocator: multiple application instances can race, and embedding serial allocation inside a snapshot save would couple ID issuance to unrelated POS writes. Keep allocation in a dedicated relational transaction boundary.

## 2. Namespace and invariants

- Serial range: 00001 through 99999 inclusive; 00000 is invalid.
- Every serial is globally reserved at most once.
- Every full Sign-In ID is globally unique.
- A serial is never returned to the pool, even if its lease expires unused.
- Each lease belongs to exactly one tenant and one cryptographically identified device installation.
- A lease has a bounded range; different leases never overlap.
- Offline devices may only consume serials from their own persisted lease.
- Local consumption must be transactional and idempotent on a stable staff-creation request ID.
- Sync retries must return the original assignment for the same idempotency key, not allocate another serial.
- If the lease is absent, exhausted, expired under policy, revoked and known to the device, or bound to a different device key, offline creation remains pending; it must not mint a final Sign-In ID.
- Existing `StaffMember.id`, `tenantId`, `passwordHash`, order cashier IDs, audit rows, and session `sub` remain unchanged.

## 3. Authoritative PostgreSQL model (proposal, not executed SQL)

A dedicated relational schema should contain these logical records:

### `staff_signin_allocator`
- Singleton allocator row, primary key constrained to one known key.
- `next_serial` integer, initially 1, constrained to 1..100000.
- Updated only inside the allocator transaction.
- A row-level lock / atomic conditional UPDATE serializes range reservations across all app instances.

### `staff_signin_leases`
- `lease_id` UUID primary key.
- `tenant_id` and `device_id` (or device public-key fingerprint).
- `range_start`, `range_end`, `next_serial` with checks ensuring 1 <= start <= next <= end <= 99999.
- `status`: active, exhausted, expired, revoked.
- `issued_at`, `expires_at`, `revoked_at`.
- `idempotency_key`; unique with device identity.
- Exclusion constraint (or equivalent transaction-enforced check) preventing overlapping reserved ranges.

### `staff_signin_assignments`
- `serial` integer primary key; this is the global no-reuse guarantee.
- `sign_in_id` text unique and validated against the approved 10-character format/check digit.
- `tenant_id`, existing immutable `staff_id`, `lease_id`, `device_id`.
- `request_id` unique for idempotent retries.
- `created_at`.
- Unique `(tenant_id, staff_id)` so a staff record receives at most one Sign-In ID.
- A foreign key to the lease; ensure the serial is inside that lease's range.

The precise DDL, RLS/permissions, retention, and integration mapping must be reviewed before any migration is authored or applied. Do not store password hashes or session secrets in these allocator tables.

## 4. Atomic range reservation

Within one PostgreSQL transaction:
1. Validate caller authorization, tenant, device identity, requested range size, and idempotency key.
2. If the same device/idempotency key already has a lease, return that exact lease (idempotent retry).
3. Atomically lock and advance the singleton allocator row using a conditional UPDATE ... RETURNING (or SELECT ... FOR UPDATE followed by UPDATE).
4. Fail closed if the requested range would exceed 99999. Never wrap around to 00001.
5. Insert the lease row with the exact reserved interval before commit.
6. Return a signed lease token only after commit.

The range reservation and lease insertion must commit or roll back together. A lost HTTP response is handled by retrying with the same idempotency key. The retry must return the same lease, not burn a second range.

## 5. Device lease security

The lease payload should include:
- schema / algorithm version;
- lease ID, tenant ID, device ID or public-key fingerprint;
- serial range and issue/expiry timestamps;
- permitted Sign-In ID format version;
- unique request/idempotency key.

Sign the canonical payload with a server-held asymmetric signing key (e.g. Ed25519). The client verifies with a pinned public key. Never embed a signing secret in the client app.

The device should:
- generate a device installation key pair and keep its private key in OS-protected, non-exportable storage where available;
- persist lease metadata and next-serial cursor in local SQLite in the same transaction as the pending staff record;
- enforce unique serial and unique Sign-In ID constraints locally;
- bind the lease to the installation key and reject copied lease files on another installation;
- persist each allocation with a stable request ID so app restarts/retries do not consume a second serial.

Important limitation: ordinary file backup/restore can clone local SQLite state. If the platform cannot protect a non-exportable device key and reliable installation identity, offline ID issuance must remain disabled on that device. A lease expiry alone cannot stop a fully offline cloned device from reusing a copied local cursor. Do not claim clone resistance without platform-specific tests.

## 6. Offline create and sync protocol

1. Online: device authenticates and requests a lease for a small range, initially configurable (suggested pilot size: 10–20 serials; do not hard-code before operational review).
2. Server atomically reserves the range and returns the signed lease.
3. Offline: local SQLite transaction checks device binding, lease state, available range, and uniqueness; increments the cursor and inserts a pending staff record plus reserved serial.
4. The ID generator composes the 10-character value using the already reserved serial and approved check digit. Prefix/discriminator remain human-reviewed and separately checked for uniqueness.
5. On reconnect: sync sends lease ID, serial, Sign-In ID, tenant, existing staff ID, request ID, and a signed device proof.
6. Server validates signature, lease/device binding, serial membership, format/check digit, request idempotency, tenant authorization, and global uniqueness.
7. Server commits the assignment atomically. A retry with the same request ID returns the prior result.
8. If a conflict or invalid proof occurs, do not silently reassign a different serial or overwrite a staff record. Keep the local item in a visible conflict/pending state for authorized review.

The allocator reserves serials globally before offline use, so two legitimate leases cannot contain the same serial. Local uniqueness constraints and device binding protect normal use. Server uniqueness remains the final integrity boundary.

## 7. Prefix and discriminator allocation

Serial uniqueness does not by itself prevent two staff from receiving the same complete ID if prefix/discriminator handling is faulty. Before assignment:
- Require a human-reviewed three-letter phonetic prefix.
- Allocate the fourth letter within that prefix group using a concurrency-safe unique constraint.
- Enforce global uniqueness on `sign_in_id` and uniqueness on `serial`.
- If all 26 discriminators are occupied for a prefix, stop and request a reviewed alternative prefix; never wrap, overwrite, or guess by matching names.
- Do not regenerate an ID after a staff name edit.

## 8. Operational safeguards

- Start with a small lease size and explicit device registration; monitor unused reserved serials.
- Never reclaim unused serials after expiry/revocation; mark the lease status and leave the reserved range burned.
- Revocation prevents future online validation/sync; it cannot instantly inform a device that is disconnected. Therefore minimize lease sizes and protect device keys.
- Rate-limit lease issuance and audit who requested, approved, and received each lease.
- Keep allocator service permissions separate from general POS snapshot save permissions.
- Provide read-only allocator health/remaining-serial metrics; do not expose lease signing keys.
- At serial 99999, fail closed and require a reviewed format migration; never reset the counter.

## 9. Required tests before staging implementation

### Pure unit tests
- serial bounds, zero-padding, format and checksum;
- invalid / uppercase / lowercase / malformed serial values;
- lease signature tampering and wrong algorithm version;
- device key mismatch and tenant mismatch;
- expired, revoked, exhausted, and unknown lease behavior;
- local cursor monotonicity and transactional rollback.

### Database concurrency tests (real PostgreSQL, not an in-memory mock)
- 100 concurrent lease requests from multiple simulated app instances never overlap;
- simultaneous requests at the final serial boundary never exceed 99999;
- retrying the same idempotency key returns the same lease and range;
- different idempotency keys reserve disjoint ranges;
- transaction failure between counter update and lease insert rolls back both;
- unique constraints reject duplicate serial, Sign-In ID, staff assignment, and request ID;
- concurrent prefix discriminator claims cannot assign the same discriminator twice.

### Offline and recovery tests
- offline consumption survives process restart;
- local transaction failure does not advance cursor without recording pending staff;
- lease exhaustion blocks final ID issuance;
- cloned/restored database without the original protected device key cannot consume the lease;
- reconnect retries are idempotent;
- conflicting sync is quarantined for review and does not rewrite staff, orders, or audit history;
- backup/restore and device replacement require a new lease, never a recycled range.

## 10. Current platform fit and rollout boundary

Current main branch persists the operational POS database as a JSON snapshot through Supabase RPC with revision checking. Neon staging has previously been inspected as a separate database containing only empty staff-session support tables; it has not been established as the authoritative staff allocator. Neither resource is approved for this feature's writes.

Recommended next decision:
- choose the dedicated allocator database/service and its ownership/availability model;
- confirm the device platforms and whether they provide protected non-exportable device keys;
- then create DDL and a disposable PostgreSQL concurrency test harness on an explicitly approved non-production target.

Until those decisions are approved, keep this as a design and test specification. Do not connect it to login, staff creation, production, Supabase, Neon, Render, or live customer data.
