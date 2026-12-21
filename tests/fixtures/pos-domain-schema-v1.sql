-- TEST-ONLY normalized POS domain schema v1.
-- Fresh disposable SQLite fixture only. Never apply to customer, production, Render,
-- Neon main, Supabase, or any database containing legacy/customer data.
-- Monetary truth uses INTEGER minor units; quantities use INTEGER milli-units.
-- No SKU/barcode uniqueness rule is imposed pending product/restock policy approval.

PRAGMA foreign_keys = ON;

CREATE TABLE tenants (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE staff_members (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL CHECK (role IN ('store_owner', 'manager', 'cashier')),
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  permissions_json TEXT NOT NULL CHECK (json_valid(permissions_json) AND json_type(permissions_json) = 'object'),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE UNIQUE INDEX staff_members_tenant_email_unique
  ON staff_members (tenant_id, lower(trim(email)));

CREATE TRIGGER staff_members_identity_immutable
BEFORE UPDATE OF id, tenant_id ON staff_members
WHEN OLD.id <> NEW.id OR OLD.tenant_id <> NEW.tenant_id
BEGIN
  SELECT RAISE(ABORT, 'internal staff identity and tenant binding are immutable');
END;

CREATE TRIGGER staff_members_no_delete
BEFORE DELETE ON staff_members
BEGIN
  SELECT RAISE(ABORT, 'staff records are retained; deactivate instead of deleting');
END;

CREATE TABLE staff_signin_identities (
  identity_id TEXT PRIMARY KEY NOT NULL,
  sign_in_id TEXT NOT NULL UNIQUE CHECK (
    length(sign_in_id) = 10
    AND sign_in_id GLOB '[A-Z][A-Z][A-Z][A-Z][0-9][0-9][0-9][0-9][0-9][0-9]'
  ),
  tenant_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  format_version INTEGER NOT NULL CHECK (format_version = 1),
  assigned_at TEXT NOT NULL,
  revoked_at TEXT,
  UNIQUE (tenant_id, staff_id),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((status = 'active' AND revoked_at IS NULL) OR (status = 'revoked' AND revoked_at IS NOT NULL))
) STRICT;

CREATE TRIGGER staff_signin_identity_no_delete
BEFORE DELETE ON staff_signin_identities
BEGIN
  SELECT RAISE(ABORT, 'Sign-In identity mappings are permanent; revoke instead of deleting');
END;

CREATE TRIGGER staff_signin_identity_immutable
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
  SELECT RAISE(ABORT, 'Sign-In identity keys are immutable; only active-to-revoked is allowed');
END;

CREATE TABLE customers (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT,
  email TEXT,
  loyalty_points INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
  total_spent_minor INTEGER NOT NULL DEFAULT 0 CHECK (total_spent_minor >= 0),
  visit_count INTEGER NOT NULL DEFAULT 0 CHECK (visit_count >= 0),
  credit_balance_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_balance_minor >= 0),
  credit_limit_minor INTEGER CHECK (credit_limit_minor IS NULL OR credit_limit_minor >= 0),
  notes TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE products (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sku TEXT,
  barcode TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE product_variants (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sku TEXT,
  barcode TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  UNIQUE (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE orders (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  order_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'paid', 'partially_refunded', 'refunded', 'voided')),
  cashier_staff_id TEXT NOT NULL,
  customer_id TEXT,
  subtotal_minor INTEGER NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  tax_minor INTEGER NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor INTEGER NOT NULL CHECK (total_minor >= 0),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_number),
  FOREIGN KEY (tenant_id, cashier_staff_id) REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE credit_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name_snapshot TEXT NOT NULL,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('credit_sale', 'repayment', 'refund_offset', 'manual_adjustment')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  balance_after_minor INTEGER NOT NULL CHECK (balance_after_minor >= 0),
  payment_channel TEXT CHECK (payment_channel IS NULL OR payment_channel IN ('cash', 'kbzpay', 'wavepay', 'bank_transfer')),
  order_id TEXT,
  order_display_id TEXT,
  note TEXT NOT NULL,
  recorded_by_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX credit_transactions_customer_history_idx
  ON credit_transactions (tenant_id, customer_id, created_at, id);

CREATE TRIGGER credit_transactions_no_update
BEFORE UPDATE ON credit_transactions
BEGIN
  SELECT RAISE(ABORT, 'credit transaction history is immutable');
END;

CREATE TRIGGER credit_transactions_no_delete
BEFORE DELETE ON credit_transactions
BEGIN
  SELECT RAISE(ABORT, 'credit transaction history is retained');
END;

CREATE TABLE order_lines (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  variant_id TEXT,
  product_name_snapshot TEXT NOT NULL,
  variant_name_snapshot TEXT,
  quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  unit_cost_minor INTEGER NOT NULL CHECK (unit_cost_minor >= 0),
  line_total_minor INTEGER NOT NULL CHECK (line_total_minor >= 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, id),
  UNIQUE (tenant_id, id, product_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id, variant_id) REFERENCES product_variants (tenant_id, product_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE inventory_batches (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  variant_id TEXT,
  received_quantity_milli INTEGER NOT NULL CHECK (received_quantity_milli > 0),
  remaining_quantity_milli INTEGER NOT NULL CHECK (
    remaining_quantity_milli >= 0 AND remaining_quantity_milli <= received_quantity_milli
  ),
  unit_cost_minor INTEGER NOT NULL CHECK (unit_cost_minor >= 0),
  received_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, product_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id, variant_id) REFERENCES product_variants (tenant_id, product_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE inventory_batch_allocations (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  order_line_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
  unit_cost_minor INTEGER NOT NULL CHECK (unit_cost_minor >= 0),
  extended_cost_minor INTEGER NOT NULL CHECK (extended_cost_minor >= 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, order_line_id, product_id) REFERENCES order_lines (tenant_id, id, product_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, batch_id, product_id) REFERENCES inventory_batches (tenant_id, id, product_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE item_ledger_entries (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  batch_id TEXT,
  order_id TEXT,
  order_line_id TEXT,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('receipt', 'sale', 'refund', 'adjustment', 'transfer')),
  quantity_delta_milli INTEGER NOT NULL CHECK (quantity_delta_milli <> 0),
  unit_cost_minor INTEGER CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0),
  actor_staff_id TEXT,
  actor_name_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, batch_id, product_id) REFERENCES inventory_batches (tenant_id, id, product_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, order_line_id, product_id) REFERENCES order_lines (tenant_id, id, product_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, actor_staff_id) REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;


-- Operational identity links: all actor references point to immutable internal Staff IDs.
CREATE TABLE shift_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  cashier_staff_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  opening_cash_minor INTEGER NOT NULL CHECK (opening_cash_minor >= 0),
  closing_cash_minor INTEGER CHECK (closing_cash_minor IS NULL OR closing_cash_minor >= 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cashier_staff_id) REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((status = 'open' AND closed_at IS NULL) OR (status = 'closed' AND closed_at IS NOT NULL))
) STRICT;

CREATE TABLE inventory_approval_requests (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  maker_staff_id TEXT NOT NULL,
  checker_staff_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  request_payload_json TEXT NOT NULL CHECK (json_valid(request_payload_json)),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decision_audit_id TEXT,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, maker_staff_id) REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, checker_staff_id) REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, decision_audit_id) REFERENCES admin_audit_logs (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK (checker_staff_id IS NULL OR checker_staff_id <> maker_staff_id),
  CHECK (
    (status = 'pending' AND checker_staff_id IS NULL AND decided_at IS NULL AND decision_audit_id IS NULL)
    OR (status IN ('approved', 'rejected') AND checker_staff_id IS NOT NULL AND decided_at IS NOT NULL AND decision_audit_id IS NOT NULL)
    OR (status = 'cancelled' AND decided_at IS NOT NULL AND decision_audit_id IS NULL)
  )
) STRICT;

CREATE TRIGGER inventory_approval_request_active_maker_guard
BEFORE INSERT ON inventory_approval_requests
WHEN NOT EXISTS (
  SELECT 1 FROM staff_members
  WHERE tenant_id = NEW.tenant_id
    AND id = NEW.maker_staff_id
    AND active = 1
    AND json_extract(permissions_json, '$.requestCatalogChanges') = 1
)
BEGIN
  SELECT RAISE(ABORT, 'approval maker must be active and hold requestCatalogChanges permission in the same tenant');
END;

CREATE TRIGGER inventory_approval_request_active_checker_guard
BEFORE UPDATE ON inventory_approval_requests
WHEN OLD.status = 'pending'
  AND NEW.status IN ('approved', 'rejected')
  AND NOT EXISTS (
    SELECT 1 FROM staff_members
    WHERE tenant_id = NEW.tenant_id
      AND id = NEW.checker_staff_id
      AND active = 1
      AND json_extract(permissions_json, '$.approveCatalogChanges') = 1
  )
BEGIN
  SELECT RAISE(ABORT, 'approval checker must be active and hold approveCatalogChanges permission in the same tenant');
END;

CREATE TRIGGER inventory_approval_request_transition_guard
BEFORE UPDATE ON inventory_approval_requests
WHEN OLD.status <> 'pending'
  OR NEW.id <> OLD.id
  OR NEW.tenant_id <> OLD.tenant_id
  OR NEW.maker_staff_id <> OLD.maker_staff_id
  OR NEW.request_payload_json <> OLD.request_payload_json
  OR NEW.created_at <> OLD.created_at
  OR (NEW.status = 'pending' AND (
    NEW.checker_staff_id IS NOT OLD.checker_staff_id
    OR NEW.decided_at IS NOT OLD.decided_at
  ))
BEGIN
  SELECT RAISE(ABORT, 'approval requests are immutable after decision; only pending decisions are allowed');
END;

CREATE TABLE admin_audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  actor_staff_id TEXT,
  actor_name_snapshot TEXT NOT NULL,
  actor_role_snapshot TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details_json TEXT NOT NULL CHECK (json_valid(details_json)),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_staff_id) REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TRIGGER inventory_approval_request_existing_audit_guard
BEFORE UPDATE ON inventory_approval_requests
WHEN OLD.status = 'pending'
  AND NEW.status IN ('approved', 'rejected')
  AND EXISTS (
    SELECT 1 FROM admin_audit_logs
    WHERE tenant_id = NEW.tenant_id AND id = NEW.decision_audit_id
  )
BEGIN
  SELECT RAISE(ABORT, 'approval audit event must be newly inserted for this decision');
END;

CREATE TRIGGER admin_audit_logs_approval_decision_link_guard
BEFORE INSERT ON admin_audit_logs
WHEN EXISTS (
    SELECT 1 FROM inventory_approval_requests
    WHERE tenant_id = NEW.tenant_id AND decision_audit_id = NEW.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM inventory_approval_requests
    WHERE tenant_id = NEW.tenant_id
      AND id = NEW.entity_id
      AND decision_audit_id = NEW.id
      AND checker_staff_id = NEW.actor_staff_id
      AND decided_at = NEW.created_at
      AND NEW.entity_type = 'inventory_approval_request'
      AND (
        (status = 'approved' AND NEW.action = 'inventory.approval.approve')
        OR (status = 'rejected' AND NEW.action = 'inventory.approval.reject')
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'approval audit event does not match the terminal decision');
END;


CREATE TRIGGER admin_audit_logs_single_approval_decision_guard
BEFORE INSERT ON admin_audit_logs
WHEN NEW.entity_type = 'inventory_approval_request'
  AND NEW.action IN ('inventory.approval.approve', 'inventory.approval.reject')
  AND EXISTS (
    SELECT 1 FROM admin_audit_logs
    WHERE tenant_id = NEW.tenant_id
      AND entity_type = NEW.entity_type
      AND entity_id = NEW.entity_id
      AND action IN ('inventory.approval.approve', 'inventory.approval.reject')
  )
BEGIN
  SELECT RAISE(ABORT, 'duplicate approval decision audit event');
END;

CREATE TRIGGER admin_audit_logs_no_update
BEFORE UPDATE ON admin_audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit log entries are immutable');
END;

CREATE TRIGGER admin_audit_logs_no_delete
BEFORE DELETE ON admin_audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit log entries are retained');
END;

CREATE TABLE staff_auth_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  subject_staff_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (tenant_id, subject_staff_id) REFERENCES staff_members (tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
