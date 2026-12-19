# Staff Sign-In ID — Device Registration and Key Lifecycle Design

Date: 2026-12-19  
Repository: `aungkhaingtun999/akt-mm-pos-v4`  
Branch: `feature/staff-signin-sqlite-A1-20261219`  
Status: **Design only — no HTTP endpoints or live database changes**

## 1. Verified current state

- Staff Sign-In ID lookup and legacy email login coexist; the internal `StaffMember.id` remains the session/JWT subject.
- Ed25519 signed-lease and device-proof primitives exist in `server/staff-signin-lease.ts`.
- PostgreSQL challenge consumption exists as a conditional single-use `UPDATE ... RETURNING` adapter.
- The challenge table definition is a draft in `db/staff-signin/001_staff_device_challenges.sql`.
- CI #780 passed on commit `281b721d4571e59cc18471ffefa0c41c2ebb7601`: typecheck, build, and 435/435 tests, including PostgreSQL 17 challenge replay integration.
- `server.ts` currently has Super Admin MFA challenges only. It has no staff-device registration, key rotation/revocation, staff device challenge issuance, or serial-lease issuance routes.
- The current POS runtime still persists a JSON state mirror and Supabase snapshot. The isolated SQLite identity and outbox repositories are not wired into the live request path.

## 2. Security boundaries

1. A device generates its Ed25519 private key locally. The private key must remain in OS-protected storage (Android Keystore / platform secure storage); it must never be uploaded, logged, or placed in SQLite outbox payloads.
2. The server stores only the public key in canonical SPKI DER encoding, its SHA-256 fingerprint, tenant/device binding, key version, status, and lifecycle timestamps.
3. The server computes the fingerprint from the parsed public key. It never trusts a client-supplied fingerprint without recomputation.
4. Every proof binds challenge ID, nonce, tenant ID, device ID, request ID, key fingerprint, operation, and expiry.
5. Challenges are random, single-use, short-lived (maximum five minutes), and consumed atomically with the protected state transition.
6. Tenant/device/key lookups are exact and fail closed. No tenant or device fallback is allowed.
7. Revocation is permanent. A revoked device ID or key fingerprint is never silently reactivated.
8. Server lease-signing private keys stay server-side. Clients receive only pinned public keys and key identifiers.
9. Super Admin MFA and App Owner authentication remain separate from Staff Sign-In ID and device-key proof.

## 3. Lifecycle operations

### Register a new device

1. An authenticated tenant owner/admin starts registration. Require the existing authorization policy and an auditable reason; do not accept a tenant ID merely because it appears in the request body.
2. The client submits its public key. Server parses Ed25519 SPKI, recomputes the SHA-256 fingerprint, and rejects malformed or unsupported keys.
3. Server issues a challenge bound to tenant, device installation ID, request ID, operation `register`, and the computed fingerprint.
4. Client signs the canonical challenge payload using its private key.
5. Server verifies proof-of-possession against the submitted public key, then consumes the challenge and inserts device/key state in one transaction.
6. Exact request retry returns the original registration result; reusing the request ID with different bindings is a conflict.

### Rotate a device key

1. Require proof signed by the currently active key and proof signed by the proposed new key. This prevents a caller who only knows a device ID from replacing its key.
2. Bind both challenges to the same tenant, device, operation, and request ID, with distinct old/new fingerprints.
3. In one database transaction, consume both challenges, mark the old key permanently revoked, insert the new key version, and append an audit/outbox event.
4. If any step fails, the whole transaction rolls back. The previous active key remains active.
5. Exact retry is idempotent. A request ID reused with different old/new fingerprints is rejected.

### Revoke a device or key

1. Require an authenticated owner/admin with explicit device-management permission and a written reason.
2. Revoke the active key and device status in one transaction; append an immutable audit event.
3. A revoked key cannot issue challenges, obtain leases, or reconcile offline reservations.
4. Revocation must be distributed to clients/lease validation; offline devices must fail closed when a lease expires or a revocation checkpoint is stale.

## 4. Proposed API contract (not implemented)

- `POST /api/staff-devices/registration-challenge` — authorized owner/admin requests a registration challenge for a submitted public key.
- `POST /api/staff-devices/register` — verifies proof and atomically registers the device/key.
- `POST /api/staff-devices/rotation-challenges` — issues old-key and new-key challenges.
- `POST /api/staff-devices/rotate-key` — verifies both proofs and atomically rotates.
- `POST /api/staff-devices/:deviceId/revoke` — reason-required authorized revocation.
- `GET /api/staff-devices` — tenant-scoped metadata only; never returns private material.

Responses must not reveal whether a device exists in another tenant. Avoid returning public-key material unless needed by an authenticated device. Apply rate limits, request-size limits, schema validation, audit logging, and idempotency keys.

## 5. Persistence contract required before route wiring

The authoritative store must provide transactional operations for:
- device installation identity and tenant binding;
- append-only key versions and permanent revocation;
- persisted single-use challenges;
- request idempotency;
- audit and allowlisted sync/outbox event insertion.

Challenge consumption and the protected registration/rotation/revocation must share the same transaction/connection. A separate `consumeOnce()` call followed by an unrelated insert is not sufficient because a crash can consume the challenge without completing the operation.

Do not store these records only in the current whole-state Supabase JSON snapshot. Do not wire the PostgreSQL adapter into production until the authoritative database target, grants/RLS, migrations, backup/restore, and deployment path are reviewed. The Neon test branch is exhausted and must not be used for new allocation tests without separate approval.

## 6. Lease issuance gate

Serial lease issuance must remain a separate later phase. It requires:
- a registered, active device key and current device status;
- authenticated tenant binding;
- a concurrency-safe authoritative global serial allocator;
- no overlapping or recycled serial ranges;
- signed lease with device-key fingerprint, signing-key fingerprint, issue/expiry, serial range, format version, and idempotency key;
- atomic reservation against online serial claims;
- a revocation/expiry policy and offline sync reconciliation.

No serial should be allocated by local timestamps, random values, in-process counters, or a stale device cache.

## 7. Required tests before implementation is accepted

- invalid/non-Ed25519 public keys and fingerprint mismatch;
- wrong tenant/device/request/operation binding;
- challenge expiry, replay, and concurrent replay;
- register request idempotency and conflicting reuse;
- key rotation requiring both old and new signatures;
- failed rotation rolls back old-key revocation and new-key insertion;
- revoked key cannot register, rotate, obtain a lease, or reconcile;
- cross-tenant enumeration and authorization failures;
- crash/failure injection across challenge consumption, key state, audit, and outbox;
- no private key, password hash, token, or secret in logs, audit payloads, or outbox events;
- restart, backup/restore, and offline revocation-checkpoint behavior.

## 8. Immediate safe next step

Before implementing endpoints, select and verify the authoritative persistence target for device registry/challenges and confirm how the running product will reach it. The current application runtime is not SQLite-operational yet, and the PostgreSQL challenge adapter is not route-wired. Implementing these endpoints directly against the JSON/Supabase snapshot would create a second inconsistent identity/security source of truth.

No endpoint, migration, SQL/RPC, Render environment, live login flow, or production database was changed by this design.
