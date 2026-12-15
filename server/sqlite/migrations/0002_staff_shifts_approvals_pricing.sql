-- Akt_MM SQLite extension: staff, shifts, Maker-Checker, pricing rules
-- Migration: 0002_staff_shifts_approvals_pricing
-- Local SQLite schema only. Does not alter server routes or Supabase.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS staff_members (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('store_owner', 'manager', 'cashier')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS staff_members_tenant_active_idx
  ON staff_members(tenant_id, active, role);

CREATE TABLE IF NOT EXISTS staff_permissions (
  tenant_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  view_cost_price INTEGER NOT NULL DEFAULT 0 CHECK (view_cost_price IN (0, 1)),
  apply_discount INTEGER NOT NULL DEFAULT 0 CHECK (apply_discount IN (0, 1)),
  process_refund INTEGER NOT NULL DEFAULT 0 CHECK (process_refund IN (0, 1)),
  manage_catalog INTEGER NOT NULL DEFAULT 0 CHECK (manage_catalog IN (0, 1)),
  request_catalog_changes INTEGER NOT NULL DEFAULT 0 CHECK (request_catalog_changes IN (0, 1)),
  approve_catalog_changes INTEGER NOT NULL DEFAULT 0 CHECK (approve_catalog_changes IN (0, 1)),
  close_shift INTEGER NOT NULL DEFAULT 0 CHECK (close_shift IN (0, 1)),
  edit_settings INTEGER NOT NULL DEFAULT 0 CHECK (edit_settings IN (0, 1)),
  PRIMARY KEY (tenant_id, staff_id),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff_members(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (NOT (request_catalog_changes = 1 AND approve_catalog_changes = 1))
) STRICT;

-- Staff credentials are local-only and must never enter cloud snapshots/outbox.
CREATE TABLE IF NOT EXISTS staff_local_credentials (
  tenant_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  password_hash TEXT,
  has_password INTEGER NOT NULL DEFAULT 0 CHECK (has_password IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, staff_id),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff_members(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS shift_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  cashier_id TEXT,
  cashier_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  opening_cash_minor INTEGER NOT NULL DEFAULT 0 CHECK (opening_cash_minor >= 0),
  cash_sales_minor INTEGER NOT NULL DEFAULT 0 CHECK (cash_sales_minor >= 0),
  digital_sales_minor INTEGER NOT NULL DEFAULT 0 CHECK (digital_sales_minor >= 0),
  credit_sales_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_sales_minor >= 0),
  refund_cash_minor INTEGER NOT NULL DEFAULT 0 CHECK (refund_cash_minor >= 0),
  credit_collected_cash_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_collected_cash_minor >= 0),
  expected_cash_minor INTEGER NOT NULL DEFAULT 0,
  actual_cash_minor INTEGER,
  variance_minor INTEGER,
  order_count INTEGER NOT NULL DEFAULT 0 CHECK (order_count >= 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, cashier_id) REFERENCES staff_members(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((status = 'open' AND closed_at IS NULL) OR (status = 'closed' AND closed_at IS NOT NULL))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS shift_one_open_per_cashier_idx
  ON shift_sessions(tenant_id, cashier_id)
  WHERE status = 'open' AND cashier_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS shift_sessions_tenant_opened_idx
  ON shift_sessions(tenant_id, opened_at);

CREATE TABLE IF NOT EXISTS restaurant_tables (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  label TEXT NOT NULL,
  seats INTEGER NOT NULL DEFAULT 1 CHECK (seats > 0),
  status TEXT NOT NULL CHECK (status IN ('available', 'occupied', 'billing')),
  active_order_id TEXT,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, active_order_id) REFERENCES orders(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS inventory_approval_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN (
    'product_create', 'product_update', 'product_delete',
    'bulk_import', 'stock_adjustment', 'ledger_entry', 'pricing_rule_upsert'
  )),
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  maker_id TEXT NOT NULL,
  maker_name TEXT NOT NULL,
  maker_role TEXT NOT NULL CHECK (maker_role IN ('store_owner', 'manager', 'cashier')),
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  before_snapshot_json TEXT CHECK (before_snapshot_json IS NULL OR json_valid(before_snapshot_json)),
  created_at TEXT NOT NULL,
  checker_id TEXT,
  checker_name TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  applied_at TEXT,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, maker_id) REFERENCES staff_members(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, checker_id) REFERENCES staff_members(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (checker_id IS NULL OR checker_id <> maker_id),
  CHECK (
    (status = 'pending' AND checker_id IS NULL AND reviewed_at IS NULL AND applied_at IS NULL)
    OR
    (status IN ('approved', 'rejected') AND checker_id IS NOT NULL AND reviewed_at IS NOT NULL)
  ),
  CHECK (status <> 'approved' OR applied_at IS NOT NULL)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS inventory_one_pending_action_idx
  ON inventory_approval_requests(tenant_id, maker_id, action, id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS inventory_approval_queue_idx
  ON inventory_approval_requests(tenant_id, status, created_at);

CREATE TRIGGER IF NOT EXISTS inventory_approval_maker_immutable
BEFORE UPDATE OF tenant_id, action, maker_id, maker_name, maker_role, payload_json, before_snapshot_json, created_at
ON inventory_approval_requests
BEGIN
  SELECT RAISE(ABORT, 'approval request submission is immutable');
END;

CREATE TRIGGER IF NOT EXISTS inventory_approval_terminal_immutable
BEFORE UPDATE OF status ON inventory_approval_requests
WHEN OLD.status IN ('approved', 'rejected') AND NEW.status <> OLD.status
BEGIN
  SELECT RAISE(ABORT, 'reviewed approval request cannot be reopened');
END;

CREATE TABLE IF NOT EXISTS pricing_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('customer_special', 'promotion', 'wholesale', 'minimum')),
  version INTEGER NOT NULL CHECK (version >= 1),
  unit_price_minor INTEGER CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0),
  minimum_selling_price_minor INTEGER CHECK (minimum_selling_price_minor IS NULL OR minimum_selling_price_minor >= 0),
  customer_id TEXT,
  min_quantity TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  effective_from TEXT,
  effective_to TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, variant_id, kind, version),
  FOREIGN KEY (tenant_id, product_id, variant_id)
    REFERENCES product_variants(tenant_id, product_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, customer_id)
    REFERENCES customers(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to >= effective_from),
  CHECK (
    (kind = 'minimum' AND minimum_selling_price_minor IS NOT NULL)
    OR
    (kind <> 'minimum' AND unit_price_minor IS NOT NULL)
  )
) STRICT;

CREATE INDEX IF NOT EXISTS pricing_rules_lookup_idx
  ON pricing_rules(tenant_id, product_id, variant_id, status, kind, version);

CREATE INDEX IF NOT EXISTS pricing_rules_customer_idx
  ON pricing_rules(tenant_id, customer_id, status)
  WHERE customer_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS pricing_rules_approved_immutable
BEFORE UPDATE ON pricing_rules
WHEN OLD.status = 'approved'
BEGIN
  SELECT RAISE(ABORT, 'approved pricing rule versions are immutable; create a new version');
END;

CREATE TRIGGER IF NOT EXISTS pricing_rules_no_delete_approved
BEFORE DELETE ON pricing_rules
WHEN OLD.status = 'approved'
BEGIN
  SELECT RAISE(ABORT, 'approved pricing rule versions cannot be deleted');
END;
