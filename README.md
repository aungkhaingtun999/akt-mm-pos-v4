# Kala POS — Multi-Tenant SaaS Point of Sale & Rental Control App

A complete 1-Core + 3-Industry-Mode POS SaaS platform modeled on Medusa v2 commerce schemas (`SalesChannel`, `StockLocation`, `Product`, `ProductVariant`, `Order`, `ShiftSession`), bundled with a dedicated **Rental Admin Control App** for managing paying shop tenants.

## Quick Start (Windows / macOS / Linux)

1. Install Node.js 20+ (LTS recommended).
2. Open Terminal / Command Prompt inside this folder and install dependencies:
   ```bash
   npm install
   ```
3. (Optional) Copy `.env.example` to `.env` and set `SUPER_ADMIN_PASSWORD` (or configure it via the First-Run Master Password Setup screen when you first open the app).
4. Start the full-stack server (Express API + Vite frontend on port 3000):
   ```bash
   npm run dev
   ```
5. Open your browser at `http://localhost:3000` (or `http://localhost:3000/#admin-control` to jump to the Rental Control App after signing in as Super Admin).

## Password Authentication & Security

- **First-Run Master Password**: On initial launch (when `SUPER_ADMIN_PASSWORD` is not set in `.env`), Kala POS prompts you to create a strong Super Admin master password (`scrypt` salted hash on the server).
- **Per-Tenant Staff Accounts**: Store Owners, Managers, and Cashiers sign in with their email and individual hashed password (`scrypt` + timing-safe verification + brute-force lockout protection after 5 failed attempts).
- **Direct Shop Links**: Inside Rental Control App, click **Copy Store Link** (`?store=<tenantId>`) to give each renting shop a direct login URL locked strictly to their own store data.

## Connecting a Live Medusa v2 Server (Optional)

In `.env`, configure `MEDUSA_BACKEND_URL`, `MEDUSA_PUBLISHABLE_KEY`, and `MEDUSA_ADMIN_TOKEN`. Without those variables, Kala POS automatically runs with its built-in Medusa-schema JSON datastore in `.data/kala-pos-db.json`.


## Application Branding & Backup / Restore

- Store Owners and Super Admins can change the application display name from **Store Settings → Application Name & Data Backup**. The name is stored server-side in `.data/app-settings.json` and is shared by the login screen and main navigation.
- **Download Full Backup** exports the complete POS database as a versioned `KALA_POS_BACKUP` JSON file with a SHA-256 integrity digest.
- **Restore Backup** accepts this versioned JSON format. It validates the required business collections and checksum, creates a timestamped `pre-restore-*.json` safety copy in `.data`, then atomically replaces the live database.
- Full backups include staff/account records and password hashes. Store backup files securely and do not share them publicly.
- Restore is destructive to the current database. Confirm the restore prompt and keep a separate copy of the latest backup before proceeding.


## Windows Launchers

- Run `INSTALL_WINDOWS.bat` once to install npm dependencies.
- Run `START_WINDOWS.bat` to launch the app.
- Read `BACKUP_AND_RECOVERY_GUIDE_MM.md` for the backup locations and recovery procedure.

## Backup Improvements in This Build

- Automatic local snapshots: one per 24-hour period, retaining the newest 30 snapshots in `.data/backups/`.
- Manual full JSON export with SHA-256 integrity digest.
- Restore validates the checksum and creates a pre-restore safety copy.
- Database writes use a validated temporary file before replacement.
- If the live database is corrupt or unreadable, startup stops and preserves a `.corrupt-*` copy; it will not silently replace business data with demo records.
- `.data/` is excluded from source archives and version control. Store separate off-device copies because local snapshots cannot protect against device or disk loss.


## Branding ownership and global backup permissions

- Application branding (application name) is controlled only by the Platform Super Admin / Application Owner. The API rejects tenant owners even if they call it directly.
- Each tenant's Store Owner may edit only their own shop display name and receipt footer through the tenant-scoped settings endpoint. These values are business/receipt branding, not application branding.
- Full application backup, global backup status, and full restore are Platform Super Admin only because the current backup contains the entire multi-tenant database. Tenant-scoped backup/restore is not exposed until a separately scoped export format and restore validation are implemented.
- UI visibility is not the security boundary; server-side role and tenant checks enforce these rules.


## Tenant-scoped backup and restore (V4)

- A signed-in Store Owner can download a backup containing only their own tenant's business data.
- The tenant backup format is `KALA_POS_TENANT_BACKUP` version 1 and includes a SHA-256 digest.
- Restore requires the same existing tenant ID and Store Owner role. It cannot create a tenant, change the tenant ID, or restore into another tenant.
- Restore validates every collection row's `tenantId`, validates the checksum, writes a tenant-only pre-restore safety snapshot, and then replaces only rows belonging to that tenant.
- Platform-controlled subscription fields and all other tenants' rows are preserved.
- Tenant backup includes staff account records and password hashes. Treat downloaded files as confidential.
- Tenant-scoped backup is manual in this version. The 24-hour automatic snapshot remains a platform/server-side full database backup controlled by the Application Owner.

- Tenant restore does not overwrite platform audit history or rental invoices. It also rejects `super_admin`/unknown staff roles and requires the currently signed-in active Store Owner account to remain present, preventing a backup from escalating privileges or silently locking out the restoring owner.

## Supabase PostgreSQL persistence

The production server can use Supabase PostgreSQL as the authoritative database while retaining the existing POS data contract.

1. Review and apply `supabase/migrations/202612140001_akt_mm_database.sql` once in the intended Supabase project's SQL Editor. The migration creates the 14 application collection tables, database revision metadata, application-name metadata, and the server-only load/save RPCs. It enables RLS and revokes direct access from `anon` and `authenticated`.
2. Configure server-only `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in Render. `sb_secret_...` is preferred. The `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_KEY` fallback may contain either a current `sb_secret_...` key or a legacy JWT whose role is `service_role`; publishable/anon keys are rejected. The variable name does not change the required key privilege: every configured key is validated before startup.
3. For the first start against an empty Supabase database only, set `AKT_MM_POS_SUPABASE_BOOTSTRAP=local` to import the existing local `.data/kala-pos-db.json`, or `AKT_MM_POS_SUPABASE_BOOTSTRAP=seed` to initialize demo data. `local` refuses to seed if the local database file is absent. Choose deliberately; do not set `seed` when you intend to preserve existing local records.
4. After the first successful initialization, remove `AKT_MM_POS_SUPABASE_BOOTSTRAP`. Supabase is authoritative on later starts and the local JSON file is only a mirror.

### Staff active-session registry adapter

The tenant staff active-session registry is separate from the POS business-state persistence adapter.

- The default `AKT_MM_POS_STAFF_SESSION_REGISTRY_PROVIDER=supabase` keeps the existing Supabase REST RPC adapter.
- To use Neon for the staff session registry in a staging environment, set `AKT_MM_POS_STAFF_SESSION_REGISTRY_PROVIDER=neon` and provide a server-only `NEON_DATABASE_URL` using the dedicated `akt_mm_session_runtime` database role.
- The Neon adapter calls the seven staff-session PostgreSQL functions using parameterized SQL through `@neondatabase/serverless`. It refuses connection URLs for non-Neon hosts and refuses roles other than `akt_mm_session_runtime`.
- This setting changes only the active-session/revocation registry. POS business-state persistence continues to use the existing Supabase adapter and local storage behavior; it is not migrated to Neon by this setting.
- **Neon privilege model differs from the Supabase migration:** the Supabase functions are `SECURITY INVOKER` and use `service_role` grants. The staging Neon setup uses `SECURITY DEFINER` functions owned by `akt_mm_staging_owner`; the app runtime role receives EXECUTE on those functions and no direct table privileges. Do not assume applying the Supabase migration alone reproduces the Neon staging permissions.
- To provision a new NON-PRODUCTION Neon registry consistently: create the dedicated `akt_mm_staging_owner` and `akt_mm_session_runtime` roles, apply `supabase/migrations/202612180001_single_active_staff_session.sql`, then apply `supabase/migrations/202612180002_staff_session_acquire_result.sql`, then apply `supabase/migrations/202612180003_confirmed_staff_session_takeover.sql`, and finally run `supabase/neon/202612180001_staff_session_registry_security.sql` as the Neon database administrator. The hardening script checks prerequisites and changes only the two session tables and seven RPCs. Run its read-only verification queries afterward; the runtime role must have no direct table grants and EXECUTE on all seven functions. Never paste the connection string into source control or chat.
- Do not configure Neon as the production registry or apply production migrations as part of PR validation. Keep the PR in Draft while staging adapter/runtime checks are pending; after all required checks pass, mark it Ready for Review. Merge and production rollout require separate approval.
- The acquisition result RPC returns `acquired`, `already_active`, or `recently_revoked`. A user who confirms takeover is re-authenticated by password and the `akt_mm_get_active_staff_session_jti` RPC obtains the current opaque session identifier and the atomic compare-and-swap `akt_mm_takeover_staff_session` RPC replaces that exact live session under the same tenant/user advisory lock; a failed or stale takeover returns no token. The API maps an active device to `STAFF_ALREADY_SIGNED_IN` and the five-second post-administrative-revocation clock-skew guard to `STAFF_SESSION_RECENTLY_REVOKED`, asking the user to wait briefly before retrying. The original boolean RPC remains as a compatibility wrapper. Revocation tombstones are retained to protect against stale tokens; do not delete them wholesale. Define retention only after the maximum session-token lifetime plus clock-skew allowance is established.
- Optional PR CI app-runtime verification: add the staging-only connection string as the GitHub Actions repository secret `AKT_MM_POS_NEON_SESSION_RESULT_STAGING_DATABASE_URL`. It must target the `akt_mm_staging` database and use the `akt_mm_session_runtime` role. The CI job boots the actual app in isolated Test Mode, races two logins for one staff identity, checks that exactly one device wins, logs out, verifies the next login succeeds, and cleans up the isolated session. If the secret is absent, this one staging-only step is explicitly skipped; the disposable PostgreSQL integration and local mocked-registry runtime tests still run.


Production startup fails closed when Supabase configuration is missing or invalid. Local development may continue using the JSON datastore when Supabase is not configured; tests always use isolated local storage. Each successful mutation is acknowledged only after the revision-checked Supabase transaction succeeds. A cloud write failure returns HTTP 503 and blocks further API access until the server restarts and reloads the committed cloud state.

The secret key bypasses RLS and must remain server-side only. Never place it in browser variables, source control, or client bundles.
