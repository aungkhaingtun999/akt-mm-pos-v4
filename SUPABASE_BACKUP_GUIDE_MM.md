# Supabase Nightly PostgreSQL Backup

This repository uses GitHub Actions to create a nightly PostgreSQL custom-format dump of the Supabase database, encrypt it with GnuPG AES-256, verify the encrypted output, and upload it as a GitHub Actions artifact for 90 days.

## Schedule

- 02:00 Myanmar Time (UTC+06:30), every day.
- The workflow can also be started manually from GitHub Actions using **Run workflow**.
- GitHub scheduled workflows use UTC. The configured cron is `30 19 * * *`.

## Required GitHub Actions repository secrets

Configure these under **Repository → Settings → Secrets and variables → Actions → New repository secret**:

1. `SUPABASE_DB_URL`: Supabase PostgreSQL connection string. Prefer the Supabase **Session pooler** connection string for GitHub-hosted runners if the project's direct endpoint requires IPv6. Use the PostgreSQL connection string, not the Supabase REST URL or API key. Use the database password in the URI and URL-encode reserved characters in that password.
2. `BACKUP_ENCRYPTION_PASSPHRASE`: a long, unique, high-entropy passphrase used to encrypt every dump. Store it in a password manager and keep a separate secure copy. It is required to decrypt backups; losing it makes the backups unrecoverable.

Never put either value in the repository, workflow YAML, issue, pull request, or chat. Do not use `SUPABASE_SECRET_KEY`, `SUPABASE_KEY`, or an anon/publishable key as the database connection string.

## Backup format and safety

- `pg_dump --format=custom --no-owner --no-acl` creates a PostgreSQL custom-format logical backup.
- The dump is encrypted with GnuPG AES-256 before upload.
- The workflow verifies the dump's table-of-contents can be read and verifies the encrypted file by decrypting it to `/dev/null`.
- A SHA-256 checksum is uploaded beside the encrypted dump.
- The plaintext dump and temporary passphrase file are deleted from the runner before the job finishes.
- The workflow is read-only against the source database. It does not run migrations, SQL writes, seed operations, or restore commands.
- Artifacts are retained for 90 days. Download and retain important monthly/quarterly copies elsewhere if longer retention is required.

## First-run verification

After adding both secrets and merging this workflow:

1. Open **Actions → Nightly Supabase PostgreSQL Backup**.
2. Select **Run workflow** to run a first backup immediately.
3. Confirm the run succeeds and an artifact named `akt-mm-supabase-backup-<UTC timestamp>` appears.
4. Download the artifact and verify its SHA-256 checksum before archiving it.
5. Conduct a restore drill into a separate, disposable PostgreSQL database before relying on the backup for disaster recovery. Never test restore against production.

## Restore outline (separate test database only)

1. Download the encrypted `.dump.gpg` artifact and its `.sha256` file.
2. Verify the encrypted file: `sha256sum -c <file>.gpg.sha256`.
3. Decrypt with the saved passphrase: `gpg --output restore.dump --decrypt <file>.gpg`.
4. Restore to a separate compatible PostgreSQL database with `pg_restore --no-owner --no-acl --dbname="<TEST_DATABASE_URL>" restore.dump`.
5. Validate schema, row counts, extensions, and application-level behavior.

A successful `pg_dump` is not by itself proof of a successful disaster recovery. Perform and document a restore drill.

## Important limitations

GitHub Actions artifacts are convenient short-term off-site copies, not an ideal sole long-term backup repository. They expire after 90 days, are subject to repository artifact storage quotas and GitHub service availability, and may be deleted with repository/account changes. Keep an independent copy for critical production data.
