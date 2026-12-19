# Staff Sign-In ID — Non-Destructive Authentication Integration Plan

Date: 2026-12-19
Repository: `aungkhaingtun999/akt-mm-pos-v4`
Branch: `feature/staff-signin-id-preservation-20261219`
Status: design only; no staff/auth runtime changes in this document.

## 1. Verified current identity model

The current `StaffMember` interface contains:
- `id`: the existing internal staff identity;
- `tenantId`;
- `name`, `email`, `role`;
- `passwordHash` and `hasPassword`;
- `active`, `permissions`, `createdAt`.

The current staff login route (`POST /api/auth/login`) authenticates by normalized email and password. On success, the session `AuthUser.id` is set to `matched.id` (the existing internal StaffMember ID). Password verification uses `matched.passwordHash`.

The staff update route finds the member by `member.id`; password changes update `member.passwordHash` and invalidate sessions for `member.id`. Staff creation currently generates an internal `stf_...` ID. This internal ID is therefore a critical identity key and must not be replaced with the new Sign-In ID.

## 2. Required non-destructive rule

The new Sign-In ID is an **additional login identifier**, not a replacement for the internal staff identity.

For an existing staff account:
- Keep `StaffMember.id` byte-for-byte unchanged.
- Keep `tenantId` unchanged.
- Keep `passwordHash` byte-for-byte unchanged unless the user explicitly changes the password through the existing password workflow.
- Keep email login working.
- Do not rewrite historical orders, refunds, shifts, sales, inventory movements, maker-checker records, audit rows, session subjects, or foreign references.
- Do not create a second staff account for the same person merely to issue a Sign-In ID.
- The authenticated `AuthUser.id`, JWT/session subject, authorization checks, and all actor references continue to use the existing `StaffMember.id`.

## 3. Preferred identity mapping

Use a separate identity mapping rather than overloading the internal primary key:

```text
staff_signin_identities
  sign_in_id          PRIMARY KEY / UNIQUE globally
  tenant_id           NOT NULL
  staff_id            NOT NULL -> existing StaffMember.id
  assigned_at         NOT NULL
  status              active | revoked
  format_version      NOT NULL
  lease_id            nullable until assigned through lease flow
  UNIQUE (tenant_id, staff_id)
```

The exact final relational constraints and foreign-key target must be reconciled with the normalized POS schema before implementation. Do not apply SQL to any shared database during this phase.

The mapping is one-to-one for active identity assignment:
- One Sign-In ID maps to one existing staff identity.
- One staff identity has at most one active Sign-In ID.
- A Sign-In ID is never recycled or silently reassigned, including after staff deactivation.
- Reissue/recovery requires an explicit audited workflow; it must not mutate the internal staff ID.

## 4. Login behavior after approval

A future staff login request may accept either:
- existing email; or
- new 10-character Sign-In ID.

The server must resolve either identifier to the same existing `StaffMember` record, then verify the existing `passwordHash`. On success, it must construct `AuthUser.id = StaffMember.id` exactly as today.

For Sign-In ID lookup:
- normalize and validate only the approved ID format;
- resolve by exact indexed Sign-In ID;
- verify tenant/store scope where required;
- use the same account-active check, password verification, lockout, session creation, and authorization flow;
- use a rate-limit key that cannot be bypassed by alternating email and Sign-In ID for the same staff account;
- avoid revealing whether an ID or email exists;
- do not allow App Owner/Super Admin login to use Staff Sign-In IDs.

The final check-digit algorithm remains unapproved. Do not enforce the prototype MOD-10 formula, issue production IDs, or expose final validation until the user explicitly approves the exact algorithm.

## 5. Data preservation and proof required

Before any runtime integration, create test fixtures that contain:
- a stable staff `id`;
- a known password hash;
- linked orders/sales and refunds;
- linked shift records;
- linked inventory/maker-checker actions;
- linked audit entries and session subjects.

Then assign a Sign-In ID through the test-only flow and prove:
1. Staff `id` is unchanged.
2. Password hash is unchanged.
3. Email login still succeeds with the same password.
4. Sign-In ID login resolves to the same `AuthUser.id`.
5. Historical transaction counts and foreign references are unchanged.
6. Audit actor references still point to the same staff identity.
7. Session invalidation and lockout work consistently across both login identifiers.
8. Duplicate Sign-In IDs and cross-tenant binding attempts fail closed.
9. Disabled staff cannot log in using either identifier.
10. No staff password hash, raw password, token, or device private key enters the offline sync outbox.

Use immutable before/after hashes or exact fixture comparisons where appropriate. Do not use live staff records or production credentials in these tests.

## 6. Offline lease boundary

The signed lease prototype may reserve a serial for an offline registration draft, but reservation is not account creation or authentication.

A pending offline staff registration must not:
- create an active StaffMember;
- become eligible to log in;
- change an existing staff identity;
- overwrite a password hash;
- alter transaction/audit history.

Only the authoritative server-side sync/approval process may bind an issued Sign-In ID to an existing/new StaffMember. Conflicts must be quarantined, never auto-merged.

## 7. Current implementation gaps

- `StaffMember` currently has no `signInId` field or identity relation.
- The current login route accepts email only for Staff.
- The signed lease and offline cursor are isolated prototypes; no route or staff creation/login integration exists.
- The current SQLite runtime foundation is not connected to `server.ts`; the existing runtime still uses local JSON and may hydrate that JSON from Supabase at startup.
- The check-digit formula is not approved.

## 8. Next safe implementation sequence

1. Add fixture-only identity mapping tests using synthetic staff and synthetic transaction/audit references.
2. Define the normalized SQLite staff and identity mapping schema without applying it to any existing database.
3. Implement a test-only resolver that maps email or Sign-In ID to the same internal staff ID; do not wire the live login route yet.
4. Prove all preservation assertions and tenant/lockout behavior.
5. Obtain explicit approval for the check-digit algorithm and any user-facing ID format enforcement.
6. Only then prepare a separate runtime integration patch and review its diff before any live path is changed.

## Safety status

No live staff record was changed. No existing ID, email, password hash, session, transaction, shift, or audit entry was changed. No SQL/RPC was executed. No production, Supabase, Neon, Render, deployment, PR, or merge action was performed.
