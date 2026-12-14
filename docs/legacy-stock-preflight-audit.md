# Legacy Stock Preflight Audit

This tool reads an explicitly selected legacy JSON database file and prints a JSON report to stdout.

## Run

```powershell
npm run audit:legacy-stock -- "C:\\path\\to\\kala-pos-db.json"
```

The command:
- Reads the supplied file bytes without changing them.
- Reports the source file SHA-256 and byte length.
- Parses the top-level JSON object and audits tenant/product/variant/location ownership and legacy `inventoryQty`.
- Prints the report to stdout; exit code 0 means no blockers, 2 means audit blockers, and 1 means the file could not be read or parsed.

## Safety

- Supply an explicit path; there is no implicit default database path.
- Does not import `server.ts`, call `ensureDb()` or `saveDb()`, or normalize legacy state.
- Does not create a backup, write a report file, modify JSON, open SQLite, run a migration, or connect to Supabase.
- A successful preflight means only that the source data passed these checks. It does not authorize or execute migration.
