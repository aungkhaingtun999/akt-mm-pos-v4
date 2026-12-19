-- Staff Sign-In identity mapping (SQLite draft, 2026-12-19).
-- TEST-ONLY DRAFT. Do not apply to a live database.
-- Prerequisite: future normalized POS schema provides staff_members(id, tenant_id)
-- with UNIQUE(tenant_id, id). This migration does not create or modify staff_members.
-- Use only the synthetic fixture in tests until that schema is formally established.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS staff_signin_identities (
  identity_id TEXT PRIMARY KEY NOT NULL,
  sign_in_id TEXT NOT NULL UNIQUE
    CHECK (
      length(sign_in_id) = 10
      AND sign_in_id GLOB '[A-Z][A-Z][A-Z][A-Z][0-9][0-9][0-9][0-9][0-9][0-9]'
    ),
  tenant_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  format_version INTEGER NOT NULL CHECK (format_version = 1),
  assigned_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (tenant_id, staff_id)
    REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  UNIQUE (tenant_id, staff_id),
  CHECK (
    (status = 'active' AND revoked_at IS NULL)
    OR (status = 'revoked' AND revoked_at IS NOT NULL)
  )
) STRICT;

CREATE INDEX IF NOT EXISTS idx_staff_signin_identity_staff_active
  ON staff_signin_identities (tenant_id, staff_id, status);

CREATE TRIGGER IF NOT EXISTS trg_staff_signin_identity_no_delete
BEFORE DELETE ON staff_signin_identities
BEGIN
  SELECT RAISE(ABORT, 'staff Sign-In identity mappings are permanent; revoke instead of deleting');
END;

CREATE TRIGGER IF NOT EXISTS trg_staff_signin_identity_immutable
BEFORE UPDATE ON staff_signin_identities
WHEN OLD.identity_id <> NEW.identity_id
  OR OLD.sign_in_id <> NEW.sign_in_id
  OR OLD.tenant_id <> NEW.tenant_id
  OR OLD.staff_id <> NEW.staff_id
  OR OLD.format_version <> NEW.format_version
  OR OLD.assigned_at <> NEW.assigned_at
  OR OLD.status <> 'active'
  OR NEW.status <> 'revoked'
  OR NEW.revoked_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'staff Sign-In identity keys are immutable; only active-to-revoked transition is allowed');
END;

-- Application must verify allocator/lease authority before assignment,
-- preserve AuthUser.id as staff_members.id, and verify the existing password hash.
-- No checksum formula is implemented here; structural validation only.
