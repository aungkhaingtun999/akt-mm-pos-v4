# PostgreSQL Offline Sync Repository Adapter (2026-12-19)

## Scope and status

`server/staff-signin-offline-postgres-repository.ts` is an isolated adapter
implementation on the Staff Sign-In feature branch. It implements the existing
`StaffOfflineSyncRepository` contract using an injected PostgreSQL transaction
provider.

It is not wired into `server.ts`, SupabaseStateStore, any API route, or a live
database. No database package was added and no SQL was executed. The adapter
cannot be considered production-ready until a real driver/provider and
PostgreSQL integration tests are supplied.

## Transaction behavior

The adapter performs the following within one provider-managed transaction:

1. Locks the authoritative lease row using `SELECT ... FOR UPDATE`.
2. Requires the database clock to consider the lease unexpired and checks the
   signed issue time, tenant, device, fingerprint, serial range, revocation
   state and signed-envelope digest.
3. Looks up the request idempotency key. An exact immutable match returns the
   original receipt; changed data returns `REQUEST_ID_CONFLICT`.
4. Converts the exact pre-reserved `offline_lease` serial claim to
   `offline_reservation`. It never allocates a new serial during sync.
5. Inserts the immutable offline receipt.
6. If either insert loses a uniqueness race, throws an internal conflict signal
   so the transaction provider must ROLLBACK. A fresh read after rollback
   classifies request, reservation, serial and local-staff-reference conflicts.

Locking the lease row serializes reservations using the same lease. The global
serial primary key arbitrates claims across different leases and online
allocators, provided every online allocator uses that same table.

## Canonical lease digest

The adapter computes SHA-256 over a fixed-position JSON array containing all
lease payload fields in the exact order used by
`canonicalLeasePayload()`, followed by the Ed25519 signature. The lease
issuer/registry writer must use this identical encoding when storing
`signed_lease_sha256`. Do not substitute ordinary object JSON serialization
or a different property order.

## Time policy

Lease expiry is checked using PostgreSQL `transaction_timestamp()`, not the
device clock or application server clock. The device-created timestamp is
stored as evidence and compared to the signed lease's issuance boundary, but
is not treated as proof of trusted time.

This adapter currently returns a distinct `LEASE_EXPIRED` quarantine decision
when a lease has expired by the time sync arrives, even if the device claims it
reserved the serial before expiry. It also distinguishes unknown and revoked
leases with separate error codes. That
is a conservative temporary behavior, not a final product policy. The owner
must explicitly approve the late-sync/post-revocation policy before production
use.

## Mandatory integration gates

- Implement and test the actual transaction provider with guaranteed
  BEGIN/COMMIT/ROLLBACK on one connection.
- Add disposable PostgreSQL integration tests for exact concurrent retries,
  changed request payload, duplicate reservation, duplicate serial across
  leases, duplicate local staff reference, lease expiry/revocation, transaction
  rollback and database outage.
- Ensure the lease issuer stores the canonical digest exactly as described.
- Implement lease issuance so it atomically inserts the lease registry row
  and pre-claims every serial in the lease range as `offline_lease`.
- Ensure online serial allocation uses
  `staff_signin_global_serial_claims`; otherwise global uniqueness is not
  guaranteed.
- Review actual database roles and add least-privilege grants for the only
  approved repository write path.
- Resolve the late-sync policy and device anti-cloning/monotonic-counter
  requirements.
- Authenticate/decrypt AES-GCM ciphertext through the separately approved key
  service before any human review can use plaintext data.
- Keep Maker–Checker staff creation/activation separate. This repository only
  records an immutable `accepted_for_review` receipt.

No StaffMember, password, final Sign-In ID, internal staff ID, order, cashier
attribution, audit history, session subject, login route, or operational
SQLite data is modified by this adapter.
