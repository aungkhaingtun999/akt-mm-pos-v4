-- Synthetic SQLite staff table fixture matching the current StaffMember contract.
-- TEST FIXTURE ONLY: not a production migration and never applied to existing data.
-- Mirrors src/types/pos.ts StaffMember fields using local SQLite column names.

CREATE TABLE staff_members (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('store_owner', 'manager', 'cashier')),
  password_hash TEXT,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  permissions_json TEXT NOT NULL CHECK (
    json_valid(permissions_json)
    AND json_type(permissions_json) = 'object'
    AND json_type(permissions_json, '$.viewCostPrice') = 'true' OR
    (json_valid(permissions_json) AND json_type(permissions_json) = 'object'
      AND json_type(permissions_json, '$.viewCostPrice') = 'false')
  ),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id)
) STRICT;

-- The current API enforces case-insensitive email uniqueness within each tenant.
CREATE UNIQUE INDEX staff_members_tenant_email_unique
  ON staff_members (tenant_id, lower(trim(email)));

-- Internal StaffMember identity and tenant ownership are immutable.
CREATE TRIGGER staff_members_identity_immutable
BEFORE UPDATE OF id, tenant_id ON staff_members
WHEN OLD.id <> NEW.id OR OLD.tenant_id <> NEW.tenant_id
BEGIN
  SELECT RAISE(ABORT, 'internal staff identity and tenant binding are immutable');
END;
