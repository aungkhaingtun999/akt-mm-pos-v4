# Staff Active Session — Production Rollout & Rollback Runbook

Status: PREPARED FOR REVIEW ONLY. This document does not authorize a production migration, merge, or deployment.

## Scope and invariants

- PR #77 adds one active tenant-staff session per (tenant_id, user_id).
- Supabase remains the POS business-data store. Neon is optional for the isolated session registry only; do not switch Production to Neon as part of this rollout.
- The app defaults `AKT_MM_POS_STAFF_SESSION_REGISTRY_PROVIDER` to `supabase`.
- Super Admin MFA is outside this tenant-staff session policy.
- Never delete revocation-history rows as a rollback shortcut. Session JWTs currently live for 12 hours.

## Preconditions — all required before production approval

1. Confirm the exact release commit and successful CI, PostgreSQL integration, concurrency, API runtime, and browser E2E checks on that commit.
2. Confirm a recent recoverable Supabase backup exists. Verify the backup/restore procedure and identify the recovery point; do not assume a backup exists merely because a backup feature is documented.
3. Record current Render deployment ID, currently deployed commit, environment-variable names (not values), and a known-good rollback deployment.
4. Confirm Production is configured to use the Supabase session registry. Do not add a Neon connection string or change the provider to Neon for this release.
5. Review the three Supabase migrations and confirm the target project/environment before applying. Never run the Neon hardening SQL against Supabase.
6. Schedule a low-traffic maintenance window and ensure the operator can verify login/logout and tenant-scoped behavior immediately afterward.
7. Confirm there is an explicit, tested operator path to redeploy the previous Render release. If unavailable, stop.

## Deployment sequence

1. Take/confirm the recoverable database backup and record its timestamp/reference.
2. Apply, in order, to the intended Production Supabase project:
   - `202612180001_single_active_staff_session.sql`
   - `202612180002_staff_session_acquire_result.sql`
   - `202612180003_confirmed_staff_session_takeover.sql`
3. Verify the two registry tables and all seven required RPCs exist; verify RLS and grants match the migration expectations. Do not expose direct table access to client roles.
4. Deploy the reviewed application commit to Render with the provider set to `supabase` (or leave it unset to use the default). Do not alter unrelated environment variables.
5. Verify:
   - tenant staff login succeeds;
   - a second device for the same tenant/staff receives the confirmation prompt; after explicit confirmation the old device is rejected and only the new device remains active;
   - a different tenant's same staff identifier remains isolated;
   - logout revokes the exact session and permits a subsequent login;
   - password reset/deactivation revokes existing sessions;
   - Super Admin MFA remains unaffected;
   - POS sales, inventory, and business-data persistence still work.
6. Record results, deployment ID, commit SHA, migration timestamp, and any incidents. Stop rollout on any unexpected 5xx, login lockout, cross-tenant behavior, or business-data regression.

## Rollback — application first, schema retained

Trigger rollback for widespread login failures, incorrect tenant isolation, unexpected session revocation, or POS business-data regression.

1. Stop further rollout and record the incident time and affected tenant/staff identifiers without collecting passwords or tokens.
2. Redeploy the last known-good Render application release. Do not merge or deploy additional feature changes during incident response.
3. Keep the additive registry tables and RPCs in place initially. The pre-PR application does not depend on them; retaining them avoids destructive schema changes during an incident.
4. Verify the previous application can start, staff can authenticate, and POS business-data reads/writes work.
5. Understand the security trade-off: rolling back the application removes the new single-active-device enforcement. Existing registry rows may remain unused; do not treat that as proof that old app sessions are revoked.
6. If the previous app still has authentication problems, use the established account recovery process and database recovery plan. Restore a database backup only for confirmed data corruption and only after assessing the impact on POS transactions written since that backup.
7. Preserve revocation history. Do not truncate or drop the registry tables during emergency rollback.

## Schema cleanup — separate future change only

Dropping the new tables/functions is NOT part of the emergency rollback. Any eventual cleanup requires a separately reviewed SQL change, proof that no deployed application version uses the RPCs, a verified backup, and explicit production approval. Do not delete revocation records merely because the five-second login guard has elapsed; token lifetime is 12 hours.

## Current limitations / stop conditions

- This PR does not provide an application feature flag that disables single-session enforcement while retaining the rest of the new code.
- No dedicated reverse migration is included. The safe immediate rollback is application redeployment while retaining additive schema.
- Production migration, Render deployment, Neon Production provisioning, and PR merge require separate explicit authorization.
- If Render rollback capability, backup recoverability, or Production migration state cannot be confirmed, do not proceed.
