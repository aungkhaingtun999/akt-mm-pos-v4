# Change Log — Backup & Application Branding Expansion

## Added
- Application display-name editor (preserved from the previous enhancement).
- Manual full database JSON backup with SHA-256 digest.
- Backup status endpoint showing automatic snapshot inventory, interval and retention.
- Automatic server-side snapshot: checks hourly, creates at most one snapshot per 24 hours, retains the latest 30.
- Backup payload includes application name and backup type.
- Myanmar-language backup and recovery guide.
- Windows dependency installer and launch scripts.
- SHA-256 source manifest and standard-library verification script.

## Hardened
- Database writes now go through a temporary file and JSON validation before replacement.
- Corrupt/unreadable database files are preserved under a `.corrupt-*` name and startup fails visibly; no automatic replacement with demo seed data.
- `.data/` is excluded from Git/source archives to reduce accidental exposure of business data.

## Not included / still required before production
- Off-device/cloud backup destination and credentials.
- Backup encryption-at-rest and key-management policy.
- Automated restore-drill and end-to-end browser tests.
- Dependency installation and production build/typecheck validation in this environment.
- Production hosting, HTTPS, environment secrets and operational monitoring.


## V3 — Branding ownership separation

- Restricted application name changes to Platform Super Admin / Application Owner at the API layer.
- Hid app-wide branding and full-database backup/restore controls from tenant owners in the UI.
- Kept tenant shop name and receipt footer editable only inside the tenant's own settings.
- Restricted full multi-tenant backup, backup status, and restore to Platform Super Admin.
- Documented that tenant-scoped backup/restore is a separate future feature, not currently available.


## V4 — Tenant-scoped Backup & Recovery

- Added tenant-only export endpoint and backup format with SHA-256 verification.
- Added Store Owner-only restore endpoint with tenant ID binding and per-row tenant isolation validation.
- Restore preserves other tenants and platform-controlled subscription fields.
- Creates a tenant-only pre-restore safety snapshot before writing.
- Added Store Owner-only Backup & Recovery UI; global full backup remains Application Owner-only.

- Security hardening: tenant restore cannot modify platform audit logs or rental invoices, rejects privileged/unknown staff roles, and requires the currently authenticated active Store Owner identity to remain in the restored staff set.
