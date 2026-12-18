# Persistent Device Sessions — Implementation Design

## Goal

Allow the same staff account to sign in on more than one device while making every active session visible, revocable, and persistent across Render restarts and multiple server instances.

## Current behavior confirmed in source

- Staff login issues a signed 12-hour HMAC session token.
- The token contains a random JTI, subject, role, tenant, issue time, and expiry.
- Login does not register a device or a server-side session row.
- Logging in on a second device does not revoke the first device.
- Logout revocation and subject-wide invalidation are held in process memory.
- A Render restart loses those revocation records.
- Supabase is the production source of truth; Neon is only a disposable backup-restore drill target.

## Proposed policy

1. Multi-device sign-in is allowed by default. A second login must not silently terminate the first device.
2. Each successful login creates a server-side session record keyed by a cryptographically random JTI.
3. Each session records account ID, tenant ID, role, created time, last-seen time, expiry, revoked time, and a user-supplied device label plus coarse client metadata.
4. The raw bearer token is never stored. Store only a SHA-256 digest of the JTI or token identifier.
5. The signed token remains short-lived (12 hours) and must match a non-revoked, non-expired server-side session on every authenticated request.
6. A user can list their own sessions and revoke one selected session. Revoking the current session signs that device out.
7. A Store Owner can view/revoke sessions only for staff in their own tenant. Platform Super Admin can manage sessions platform-wide.
8. Logout revokes only the current session.
9. Password changes, staff deactivation, and account deletion revoke all sessions for the affected account.
10. No automatic “one account, one device” restriction is introduced without a separate product decision.

## Persistence and failure behavior

- The session registry belongs in a dedicated Supabase table, separate from the POS snapshot collections.
- Only the server-side Supabase secret/service role may access the table. RLS is enabled and browser roles receive no grants.
- Neon is not used for authentication, session validation, or runtime failover.
- If Supabase is unavailable, session creation/revocation/validation must fail closed. Do not fall back to an in-memory-only session acceptance path.
- Session list/revoke endpoints must use tenant and role checks on the server; UI filtering is not an authorization boundary.

## Device identity and privacy

- Do not rely on browser fingerprinting as a stable or secure device identity.
- The client may generate a random per-install device ID and store it locally; the server treats it only as a display/grouping hint, not proof of identity.
- Device labels are user-editable and sanitized. User-Agent is optional, truncated, and treated as untrusted metadata.
- Never store passwords, bearer tokens, or secret keys in the session table.

## Required implementation and verification

- Add a transactional Supabase migration for the session registry and indexes.
- Add a server-only session store with atomic create, validate/touch, list, revoke-one, and revoke-all operations.
- Register sessions only after password and (for Super Admin) MFA verification succeed.
- Validate the persistent session in authentication middleware before protected handlers execute.
- Add endpoints to list sessions and revoke a selected session, with tenant scoping.
- Keep existing POS data and backup/restore formats unchanged.
- Tests must cover two concurrent devices, logout of one device without logging out the other, explicit remote revoke, password change, staff deactivation, expiry, restart persistence, database outage (fail closed), and cross-tenant access denial.
- Run typecheck, production build, unit/regression tests, and browser E2E before requesting merge.

## Deployment gate

The migration must be reviewed and explicitly applied to the intended Supabase project before enabling the feature in production. No Production SQL, Render environment, deployment, or merge is authorized by this design document.
