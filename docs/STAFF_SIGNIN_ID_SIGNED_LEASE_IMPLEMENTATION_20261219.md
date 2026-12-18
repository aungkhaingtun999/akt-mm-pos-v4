# Staff Sign-In ID — Signed Lease Prototype Status (2026-12-19)

## Scope

This is an isolated prototype on `feature/staff-signin-id-preservation-20261219`. It does not change the application login flow, staff creation/update flow, existing staff IDs, orders, audit records, password hashes, session subjects, Production, Supabase, Render, or GitHub `main`.

The PostgreSQL allocator schema and test data were created only on Neon child branch `staff-signin-id-allocator-test-20261219` (`br-steep-surf-bicbfh5e`), parented to the staging project's `main`. The parent branch was verified to retain only its pre-existing staff-session tables.

## Prototype files

- `server/staff-signin-id.ts`: pure 10-character ID composition and validation helpers.
- `server/staff-signin-lease.ts`: Ed25519 lease payload signing/verification and device proof-of-possession helpers.
- `tests/staff-signin-id.test.ts`: Sign-In ID helper tests.
- `tests/staff-signin-lease.test.ts`: signed lease verification tests.
- `package.json`: `npm run test:staff-signin` runs both test files under Node's TypeScript strip-types mode.
- `docs/STAFF_SIGNIN_ID_SERIAL_LEASE_DESIGN_20261219.md`: allocator and offline lease architecture.

## Signed lease contract

The signed payload contains:
- schema version and lease UUID;
- tenant ID and device installation ID;
- device public-key SHA-256 fingerprint;
- server signing-key SHA-256 fingerprint;
- inclusive serial start/end;
- issue and expiry times;
- Sign-In ID format version;
- idempotency key.

The payload is serialized in a fixed field order before Ed25519 signing, avoiding JSON object-property ordering ambiguity. Verification checks the pinned server public key, tenant, device ID, expected device-key fingerprint, validity window, format version, serial range, and signature.

The server signing private key must remain server-side. Clients receive only the pinned server public key. The prototype also signs a fresh server challenge with the device Ed25519 key and verifies the proof against a registered device public key, binding challenge, nonce, lease, tenant, device, and request ID. Device private keys must be protected by platform secure storage.

## Important limitations — not production-ready

1. This is a utility prototype only. No HTTP API, database repository adapter, staff creation integration, login lookup, sync endpoint, or SQLite lease cursor has been implemented.
2. The utility can verify a signed device proof against a registered public key, but server challenge issuance, single-use nonce storage/consumption, device registration, protected-key generation/storage, recovery, and platform-specific keystore integration are not implemented. Do not claim clone resistance.
3. No server key rotation/key ID or revocation distribution protocol is implemented.
4. The ID helper currently contains a MOD-10 check-digit implementation. The user approved the 10-character layout, but the exact check-digit algorithm still requires explicit confirmation before production integration.
5. Neon concurrency checks were run on the disposable child branch, not as automated repository tests. The GitHub unit-test command has been added but has not yet been executed in a checked-out build environment.
6. No CI result is claimed for this branch.

## Next isolated engineering steps

1. Run `npm run test:staff-signin`, then `npm run typecheck` and `npm run build` in a clean checkout of this feature branch.
2. Integrate the proof helper with a server-issued, single-use challenge store and registered device-key lifecycle; add OS-protected key adapters and reject devices that cannot protect the private key.
3. Add a server-side allocator repository interface and contract tests against PostgreSQL; keep Neon staging child as a disposable test target only.
4. Only after the allocator authority and key lifecycle are reviewed, design API endpoints for lease issuance and assignment sync.
5. Keep existing email login and internal `StaffMember.id` untouched until a separate integration plan and approval.
