# Supabase PostgreSQL Backup and Restore Runbook

Status: V2 backup and isolated Neon restore drill verified on 2026-12-18.
Scope: operational instructions for the GitHub Actions backup workflow. This document does not authorize production restore, deployment, or database changes.

## Secrets

Configure these as GitHub Actions repository secrets. Never paste their values into issues, chat, workflow logs, or commits.

- `SUPABASE_DB_URL`: PostgreSQL connection URL for the intended Supabase database.
- `BACKUP_ENCRYPTION_PASSPHRASE_V2`: current encryption passphrase for new backups.
- `BACKUP_RESTORE_NEON_DATABASE_URL`: connection URL for the isolated Neon restore-drill database only.

The workflow must fail if a required secret is missing. Do not add a silent fallback to an old passphrase. Keep any previous passphrase in a separately secured offline password manager for as long as backups encrypted with it must remain recoverable. Rotating a key does not re-encrypt historical artifacts.

## Create a backup

1. Open Actions -> Nightly Supabase PostgreSQL Backup.
2. Select the intended branch and run manually only when a manual run is required; the scheduled workflow runs independently on its configured schedule.
3. Confirm the backup job succeeds through PostgreSQL custom-format dump, AES-256 encryption, checksum creation, and artifact upload.
4. Confirm the artifact is present, not expired, and record its run ID, artifact name, creation date, and expiry date in the operator's backup inventory.
5. Never treat a green workflow badge alone as proof of recoverability; perform isolated restore drills periodically.

The workflow currently retains uploaded artifacts for 90 days. Download and store required backups in a second secure location under the organization's retention policy; GitHub artifact retention is not a permanent archive.

## Verified V2 restore drill

On 2026-12-18, workflow run #8 completed both jobs successfully:

- Backup job: PostgreSQL custom-format dump, AES-256 encryption, artifact upload.
- Restore job: downloaded the artifact from the same run, verified SHA-256, decrypted using V2, and restored only the `public` schema into Neon database `backup_restore_drill`.
- Target validation required a Neon hostname, database name `backup_restore_drill`, and role `akt_mm_staging_owner`; non-empty or unexpected targets were refused.
- Verification reported PostgreSQL 17.12, 17 `public.akt_mm_*` tables, and zero unvalidated foreign keys.
- The disposable target was not Production, Neon main, or the active staging branch.

This proves that this specific V2 artifact could be decrypted and its selected PostgreSQL schema restored to the isolated test database. It does not prove restoration of Supabase-managed `auth`, `storage`, `realtime`, `vault`, secrets, edge functions, project settings, or external object storage.

## Production recovery procedure — approval required

Do not restore directly into Production as part of a routine drill.

Before a real recovery:
1. Declare the incident and identify the exact target project/database and point-in-time objective.
2. Confirm the artifact checksum and identify which passphrase version encrypted it.
3. Confirm the passphrase is available from the approved secure password manager. Never rotate or discard the only key that can decrypt retained backups.
4. Take and verify a fresh backup of the current target before any destructive recovery.
5. Restore to a separate isolated database first; validate schema, critical table counts, tenant boundaries, indexes, constraints, RLS policies, and representative business records.
6. Obtain explicit owner approval for the production recovery window and exact target.
7. Follow the provider-specific Supabase recovery procedure for managed schemas and services; do not assume a PostgreSQL `public` dump restores the entire Supabase project.
8. Record the operator, artifact/run ID, key version (never the key), target, validation results, and approval.

## Safety and rollback

- The restore-drill job is guarded to manual dispatch on the dedicated V2 rotation branch and validates its Neon target before connecting.
- The drill restores only `public` into a dedicated empty Neon database.
- Never point `BACKUP_RESTORE_NEON_DATABASE_URL` at Supabase Production, Neon main, or a customer database.
- If a drill fails, preserve the encrypted artifact and logs, fix the isolated test setup, and rerun only against a newly verified disposable target.
- Do not delete or overwrite existing artifacts during key rotation.
- A successful drill is not permission to merge, deploy, or run a production restore; each requires separate explicit approval.
