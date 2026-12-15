-- Akt_MM SQLite extension: expenses, held tickets, audit, rental invoices and platform config
-- Migration: 0003_finance_audit_and_platform
-- Local operational database only. Sensitive platform credentials remain local-only.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('inventory', 'utilities', 'rent', 'staff', 'other')),
  title TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  paid_from_cash_drawer INTEGER NOT NULL CHECK (paid_from_cash_drawer IN (0, 1)),
  recorded_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS expenses_tenant_created_idx
  ON expenses(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS held_tickets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  label TEXT NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT,
  table_id TEXT,
  service_type TEXT CHECK (service_type IN ('dine_in', 'takeaway')),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  items_json TEXT NOT NULL CHECK (json_valid(items_json) AND json_type(items_json) = 'array'),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, table_id) REFERENCES restaurant_tables(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS held_tickets_tenant_created_idx
  ON held_tickets(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id TEXT PRIMARY KEY,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('super_admin', 'store_owner', 'manager', 'cashier')),
  tenant_id TEXT,
  tenant_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS admin_audit_tenant_created_idx
  ON admin_audit_logs(tenant_id, created_at);

CREATE INDEX IF NOT EXISTS admin_audit_actor_created_idx
  ON admin_audit_logs(actor_role, created_at);

CREATE TRIGGER IF NOT EXISTS admin_audit_logs_no_update
BEFORE UPDATE ON admin_audit_logs
BEGIN
  SELECT RAISE(ABORT, 'admin_audit_logs is append-only');
END;

CREATE TRIGGER IF NOT EXISTS admin_audit_logs_no_delete
BEFORE DELETE ON admin_audit_logs
BEGIN
  SELECT RAISE(ABORT, 'admin_audit_logs is append-only');
END;

CREATE TABLE IF NOT EXISTS rental_invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  invoice_number TEXT NOT NULL,
  tenant_name_snapshot TEXT NOT NULL,
  plan_tier TEXT NOT NULL,
  billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('monthly', 'yearly')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  payment_channel TEXT NOT NULL CHECK (payment_channel IN ('kbzpay', 'wavepay', 'bank_transfer', 'cash')),
  reference_no TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('paid', 'pending', 'overdue')),
  period_label TEXT NOT NULL,
  paid_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_number),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((status = 'paid' AND paid_at IS NOT NULL) OR status <> 'paid')
) STRICT;

CREATE INDEX IF NOT EXISTS rental_invoices_tenant_status_idx
  ON rental_invoices(tenant_id, status, created_at);

-- Singleton local platform settings. Never serialize this row into tenant snapshots
-- or the cloud outbox: it may contain password hashes, encrypted TOTP material,
-- and recovery-code hashes.
CREATE TABLE IF NOT EXISTS local_platform_config (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  default_trial_days INTEGER NOT NULL CHECK (default_trial_days >= 0),
  enforce_plan_limits INTEGER NOT NULL CHECK (enforce_plan_limits IN (0, 1)),
  maintenance_read_only INTEGER NOT NULL CHECK (maintenance_read_only IN (0, 1)),
  super_admin_password_hash TEXT,
  super_admin_password_configured INTEGER CHECK (super_admin_password_configured IN (0, 1)),
  super_admin_env_controlled INTEGER CHECK (super_admin_env_controlled IN (0, 1)),
  super_admin_name TEXT,
  super_admin_totp_enabled INTEGER CHECK (super_admin_totp_enabled IN (0, 1)),
  super_admin_totp_secret_encrypted TEXT,
  super_admin_totp_secret_iv TEXT,
  super_admin_totp_secret_auth_tag TEXT,
  super_admin_totp_last_counter INTEGER,
  super_admin_recovery_code_hashes_json TEXT
    CHECK (super_admin_recovery_code_hashes_json IS NULL OR
           (json_valid(super_admin_recovery_code_hashes_json) AND
            json_type(super_admin_recovery_code_hashes_json) = 'array')),
  broadcast_notice TEXT
) STRICT;

-- Prevent accidental multi-row or alternate-key configuration records.
CREATE TRIGGER IF NOT EXISTS local_platform_config_no_delete
BEFORE DELETE ON local_platform_config
BEGIN
  SELECT RAISE(ABORT, 'local platform config singleton cannot be deleted');
END;
