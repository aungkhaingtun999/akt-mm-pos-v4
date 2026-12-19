# Staff Sign-In ID — Edge-Case Hardening & Contract Freeze (2026-12-19)

## Scope

This document hardens the Staff Sign-In ID / Offline Staff Registration design on
`feature/staff-signin-id-preservation-20261219`. It is a design contract only.
It does not authorize a database migration, application route, login change,
staff creation, deployment, PR, merge, or production data mutation.

## 1. Frozen invariants

- Sign-In ID shape remains 10 characters: 3 reviewed phonetic letters, 1
  discriminator letter, 5-digit serial (00001–99999), 1 numeric check digit.
- The check-digit algorithm and its test vectors remain **NOT FROZEN** until
  explicit owner approval. A format version must change if the algorithm ever
  changes after release.
- Internal StaffMember ID is immutable. Sign-In ID is an additional lookup key,
  not a replacement primary key.
- Existing email login remains unchanged and backward-compatible.
- App Owner / Super Admin authentication remains separate from staff login.
- SQLite remains the operational source of truth for local POS operation.
  PostgreSQL is limited to authoritative serial coordination, lease registry,
  device registry, and immutable sync evidence.
- Offline registration creates a pending local reservation only. It cannot
  create or activate a StaffMember or set a password.
- Maker–Checker approval and online password setup are required before
  activation.

## 2. API and database contract

### Canonical identity and idempotency

All identifiers are trimmed and validated before persistence. IDs are case
sensitive internally and normalized to uppercase only for the final Sign-In ID.
The following keys are distinct and must never be conflated:

- `request_id`: one client operation; unique by tenant + device.
- `reservation_id`: one permanent offline serial reservation; globally unique.
- `lease_id`: one server-issued, device-bound serial range.
- `local_staff_ref`: stable local pending-staff reference; unique by tenant.
- `serial_number`: globally unique numeric serial, independent of tenant.

An exact retry must match every immutable binding and the SHA-256 digest of the
exact ciphertext bytes. Same request ID with changed payload, lease, reservation,
serial, or local staff reference is a conflict and must be quarantined. Never
silently reinterpret it as a retry.

The existing receipt uniqueness constraints can enforce request idempotency;
a separate idempotency table is not required unless a future API needs to retain
idempotency records independently of receipts. Avoid duplicating sources of
truth.

### Stable error codes

Use machine-readable codes, not message-string parsing:

- `PAYLOAD_INVALID`
- `LEASE_UNKNOWN`
- `LEASE_EXPIRED`
- `LEASE_UNKNOWN`
- `LEASE_REVOKED`
- `LEASE_REVOKED`
- `LEASE_RANGE_EXHAUSTED`
- `DEVICE_BINDING_MISMATCH`
- `REQUEST_ID_CONFLICT`
- `RESERVATION_ID_CONFLICT`
- `SERIAL_ALREADY_CLAIMED`
- `LOCAL_STAFF_REF_CONFLICT`
- `QUARANTINED`
- `RETRYABLE_STORAGE_ERROR`

Do not expose SQL constraint names or internal database details to clients.

### Authoritative transaction

One PostgreSQL transaction must:

1. Lock and validate the lease registry row; compare tenant, device,
   fingerprint, range, signed-envelope digest, expiry and revocation state.
2. Look up `(tenant_id, device_id, request_id)`. Return the original receipt
   only when all immutable fields and ciphertext digest match exactly.
3. Claim the serial in the one shared `staff_signin_global_serial_claims`
   namespace used by both online and offline allocation.
4. Insert the immutable receipt and commit atomically.
5. On a uniqueness race, read the winning row and classify exact retry versus
   conflict. Do not recycle or silently replace the serial.

A receipt must never exist without its corresponding global serial claim.
A serial claim must never be released after a reservation has been issued.
All online allocators must use the same global claim table before global
uniqueness can be claimed.

## 3. Clock skew, expiry and rollback

- Device wall-clock time is untrusted. It may be used as diagnostic evidence,
  never as sole proof that a reservation occurred before lease expiry.
- Verify lease signature and validity using trusted server time when the lease
  is issued/installed. Persist the server-issued lease envelope and its digest.
- Persist a per-device last-seen server-time anchor and a monotonic reservation
  sequence where the platform supports it. Bind sequence, lease ID, serial,
  request ID and payload digest into the device proof.
- If a device detects wall-clock rollback, database rollback, counter rollback,
  or sequence discontinuity, stop new offline reservations and require online
  re-attestation.
- A software-only desktop key cannot provide the same anti-cloning guarantee
  as a hardware-backed key. Mark device assurance level explicitly; do not
  represent software keystore protection as hardware-backed.
- Late sync / post-revocation policy is a release blocker. The server must not
  infer trusted reservation time from `created_at_ms`. Until an explicit policy
  is approved, late or revoked-lease submissions must be quarantined and must
  not activate accounts.

## 4. Backup restore and device cloning

- Prefer non-exportable Android Keystore hardware-backed Ed25519 keys where
  supported; otherwise record the weaker assurance level.
- Desktop devices must use the OS credential store where available and must
  be treated as cloneable unless hardware-backed non-exportability is proven.
- Bind every lease to tenant, device ID, public-key fingerprint, range and
  lease ID. Re-registration creates a new device identity and requires online
  attestation.
- Server-side uniqueness of serial, reservation ID and request ID is the final
  cross-clone arbitration boundary. If two clones submit the same serial,
  only one can win; the other is quarantined. Never issue the losing clone a
  replacement serial automatically.
- Restoring an older SQLite backup must invalidate the device's offline
  allocation capability until online reconciliation confirms the server
  checkpoint / monotonic sequence. SQLite-only clock guards are insufficient.
- Do not back up private keys as ordinary application data. A copied database
  without its protected key must not be able to sign new reservations.

## 5. Quarantine and operator SOP

Quarantine is an evidence state, not a deletion state.

1. Preserve the original request, reservation, lease, serial, ciphertext digest,
   device proof, receipt timestamps and conflict reason as immutable evidence.
2. Do not edit the receipt, delete the serial claim, reuse the serial, or
   rewrite the local staff reference.
3. An authorized reviewer checks device ownership, lease status, request
   history, existing staff identity and duplicate/collision evidence.
4. Maker records the resolution; a different Checker approves it. Record both
   actor IDs, timestamps, reason, evidence references and decision.
5. If identity is valid but its serial is unusable, the old reservation remains
   permanently quarantined. A new serial may be issued only through a fresh
   online-authorized request and a new auditable reservation. Never mutate the
   old reservation to the new serial.
6. Only after approval, authenticated decryption, plaintext schema validation,
   prefix/discriminator review and online password setup may a StaffMember be
   created/activated. Preserve the existing internal staff ID and all historical
   references.

## 6. Prefix/discriminator exhaustion

- Each reviewed three-letter phonetic prefix has at most 26 discriminator
  assignments (A–Z).
- Assignment is permanent and idempotently bound to the same
  (tenant_id, staff_id). No reassignment after staff deactivation.
- At exhaustion, stop and require a reviewed alternate phonetic prefix.
- Manual review may choose a new valid prefix; it may not bypass the four-letter
  prefix/discriminator shape, the serial allocator, or the approved check-digit
  algorithm.
- No manual override may directly write a final Sign-In ID.

## 7. Encryption contract

- The envelope is versioned AES-256-GCM:
  `v1.<12-byte nonce>.<ciphertext>.<16-byte tag>`.
- Nonce uniqueness must be guaranteed per encryption key. Never reuse a nonce
  with the same key.
- A SHA-256 digest detects ciphertext substitution; it does not authenticate
  the GCM tag or replace AEAD verification.
- Only an approved server-side key service may authenticate/decrypt the
  envelope and validate the plaintext schema. No StaffMember creation may
  occur from shape-only validation.
- Keys must be separated by environment and tenant policy; key rotation and
  recovery must not make old pending records silently unreadable.

## 8. Staged implementation gates

1. Freeze API types, canonical payload encoding, error codes, ID format version,
   and idempotency bindings. Keep check-digit algorithm explicitly pending.
2. Static-review PostgreSQL DDL; add range-overlap protection and least-
   privilege grants based on the actual deployment role model.
3. Implement the authoritative PostgreSQL repository behind an injected
   transaction interface. Do not add a new database driver until the existing
   deployment/database architecture is selected and approved.
4. Add real disposable-PostgreSQL tests for concurrent serial claims,
   concurrent exact retries, changed-payload retries, rollback, lease revoke,
   expiry, and transaction failure.
5. Inspect and select the actual local SQLite runtime/driver. Integrate the
   cursor only through the app's existing persistence boundary; do not create
   a parallel database or claim offline-first readiness before that is proven.
6. Add Android/desktop device assurance and anti-rollback adapters.
7. Implement immutable quarantine review and Maker–Checker resolution.
8. Only after separate approval, add staff creation/password setup and
   backward-compatible Sign-In ID lookup. Shadow-validate existing data first.
9. Pilot with a small controlled lease range, then expand only after the full
   regression and recovery matrix passes.

## 9. Release-blocking acceptance tests

- Concurrent online/offline claim for the same serial: exactly one succeeds.
- Same request + same payload: same receipt returned.
- Same request + changed payload: conflict and quarantine.
- Same reservation ID with changed binding: conflict and quarantine.
- Device clone / restored backup submitting a previously claimed serial:
  rejected without serial reuse.
- Expired or revoked lease: quarantine according to the approved policy.
- Clock rollback / sequence rollback: offline allocation fails closed.
- 26 discriminators exhausted: allocation stops; no wraparound.
- GCM tag tampering: decryption/authentication fails; no StaffMember created.
- Maker and Checker cannot be the same actor; activation requires both approvals.
- Existing email login, internal staff IDs, cashier attribution, orders,
  audit history and session subjects remain unchanged.

## 10. Explicit decisions still requiring owner approval

- Exact check-digit algorithm and published test vectors.
- Late-sync and post-revocation acceptance policy.
- Hardware-backed key requirement by device platform and fallback policy.
- Actual authoritative PostgreSQL target and deployment role/grant model.
- Actual local SQLite runtime/driver and migration boundary.
- Whether a new serial after quarantine is allowed only after an online
  identity re-verification (recommended), or never for that identity.
