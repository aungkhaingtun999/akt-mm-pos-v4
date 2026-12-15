-- Akt_MM SQLite core foundation schema
-- Migration: 0001_core_foundation
-- Local operational database only. Never commit customer database files.
-- Monetary values are integer minor units (MMK * 100); convert at API boundaries.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS local_schema_migrations (
  version TEXT PRIMARY KEY,
  checksum_sha256 TEXT NOT NULL CHECK (length(checksum_sha256) = 64),
  applied_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  owner_email TEXT NOT NULL DEFAULT '',
  business_mode TEXT NOT NULL CHECK (business_mode IN ('retail', 'restaurant', 'fashion')),
  plan_tier TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'trial', 'suspended')),
  expires_at TEXT NOT NULL,
  monthly_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (monthly_fee_minor >= 0),
  tax_rate_basis_points INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_basis_points >= 0),
  receipt_footer TEXT NOT NULL DEFAULT '',
  sales_channel_id TEXT NOT NULL,
  stock_location_id TEXT NOT NULL,
  staff_count INTEGER NOT NULL DEFAULT 0 CHECK (staff_count >= 0),
  created_at TEXT NOT NULL,
  UNIQUE (id, business_mode)
) STRICT;

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  title TEXT NOT NULL,
  handle TEXT NOT NULL,
  category TEXT NOT NULL,
  unit TEXT,
  supplier TEXT,
  batch_no TEXT,
  description TEXT,
  tax_exempt INTEGER CHECK (tax_exempt IN (0, 1)),
  thumbnail_url TEXT,
  expiry_date TEXT,
  modifiers_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(modifiers_json)),
  created_at TEXT NOT NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS product_variants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  title TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL DEFAULT '',
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  cost_minor INTEGER NOT NULL CHECK (cost_minor >= 0),
  inventory_qty TEXT NOT NULL,
  low_stock_threshold TEXT NOT NULL DEFAULT '0',
  options_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(options_json)),
  UNIQUE (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS product_variants_tenant_sku_idx
  ON product_variants(tenant_id, sku);
CREATE INDEX IF NOT EXISTS product_variants_tenant_barcode_idx
  ON product_variants(tenant_id, barcode);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  address TEXT,
  email TEXT,
  loyalty_points INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
  total_spent_minor INTEGER NOT NULL DEFAULT 0 CHECK (total_spent_minor >= 0),
  visit_count INTEGER NOT NULL DEFAULT 0 CHECK (visit_count >= 0),
  credit_balance_minor INTEGER NOT NULL DEFAULT 0,
  credit_limit_minor INTEGER,
  notes TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS customers_tenant_phone_idx ON customers(tenant_id, phone);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  checkout_request_id TEXT,
  checkout_request_fingerprint TEXT,
  display_id TEXT NOT NULL,
  sales_channel_id TEXT NOT NULL,
  cashier_id TEXT,
  cashier_name TEXT,
  shift_id TEXT,
  customer_id TEXT,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  customer_address TEXT,
  business_mode TEXT NOT NULL CHECK (business_mode IN ('retail', 'restaurant', 'fashion')),
  table_id TEXT,
  table_label TEXT,
  service_type TEXT CHECK (service_type IN ('dine_in', 'takeaway')),
  kitchen_status TEXT CHECK (kitchen_status IN ('pending', 'preparing', 'ready', 'served')),
  status TEXT NOT NULL CHECK (status IN ('completed', 'partial_refund', 'exchanged', 'refunded')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'kbzpay', 'wavepay', 'card', 'split', 'credit')),
  payment_reference_no TEXT,
  cash_tendered_minor INTEGER,
  change_minor INTEGER,
  split_cash_minor INTEGER,
  split_digital_minor INTEGER,
  upfront_paid_minor INTEGER,
  credit_due_minor INTEGER,
  subtotal_minor INTEGER NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  tax_minor INTEGER NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor INTEGER NOT NULL CHECK (total_minor >= 0),
  refunded_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (refunded_amount_minor >= 0),
  refunded_at TEXT,
  refund_reason TEXT,
  refund_settlement TEXT CHECK (refund_settlement IN ('cash', 'digital', 'credit_offset')),
  refunded_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, checkout_request_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, cashier_id) REFERENCES staff_members(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, shift_id) REFERENCES shift_sessions(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, table_id) REFERENCES restaurant_tables(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE INDEX IF NOT EXISTS orders_tenant_created_idx ON orders(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS orders_tenant_customer_idx ON orders(tenant_id, customer_id);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  title_snapshot TEXT NOT NULL,
  variant_title_snapshot TEXT NOT NULL,
  sku_snapshot TEXT NOT NULL DEFAULT '',
  quantity TEXT NOT NULL,
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  applied_pricing_rule_id TEXT,
  applied_pricing_rule_version INTEGER,
  pricing_source TEXT CHECK (pricing_source IN ('customer_special', 'promotion', 'wholesale', 'retail')),
  unit_cost_minor INTEGER CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0),
  total_minor INTEGER NOT NULL CHECK (total_minor >= 0),
  note TEXT,
  UNIQUE (tenant_id, order_id, id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id, variant_id)
    REFERENCES product_variants(tenant_id, product_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS order_item_modifiers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_item_id TEXT NOT NULL,
  group_name TEXT NOT NULL,
  option_label TEXT NOT NULL,
  extra_minor INTEGER NOT NULL DEFAULT 0 CHECK (extra_minor >= 0),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES order_items(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS credit_transactions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name_snapshot TEXT NOT NULL,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('credit_sale', 'repayment', 'refund_offset', 'manual_adjustment')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  balance_after_minor INTEGER NOT NULL,
  payment_channel TEXT CHECK (payment_channel IN ('cash', 'kbzpay', 'wavepay', 'bank_transfer')),
  order_id TEXT,
  order_display_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS credit_transactions_tenant_customer_idx
  ON credit_transactions(tenant_id, customer_id, created_at);

CREATE TABLE IF NOT EXISTS item_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_title_snapshot TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  variant_title_snapshot TEXT NOT NULL,
  sku_snapshot TEXT NOT NULL DEFAULT '',
  entry_type TEXT NOT NULL CHECK (entry_type IN ('opening_stock', 'purchase_in', 'sale', 'return_restock', 'damage_out', 'adjustment', 'csv_import')),
  quantity_delta TEXT NOT NULL,
  balance_after TEXT NOT NULL,
  unit_cost_minor INTEGER CHECK (unit_cost_minor IS NULL OR unit_cost_minor >= 0),
  unit_price_minor INTEGER CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0),
  reference_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, product_id, variant_id)
    REFERENCES product_variants(tenant_id, product_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS item_ledger_tenant_variant_idx
  ON item_ledger(tenant_id, variant_id, created_at);

CREATE TRIGGER IF NOT EXISTS item_ledger_no_update
BEFORE UPDATE ON item_ledger
BEGIN
  SELECT RAISE(ABORT, 'item_ledger is append-only; add a compensating entry');
END;

CREATE TRIGGER IF NOT EXISTS item_ledger_no_delete
BEFORE DELETE ON item_ledger
BEGIN
  SELECT RAISE(ABORT, 'item_ledger is append-only; deletion is prohibited');
END;

CREATE TRIGGER IF NOT EXISTS credit_transactions_no_update
BEFORE UPDATE ON credit_transactions
BEGIN
  SELECT RAISE(ABORT, 'credit_transactions is append-only; add a compensating entry');
END;

CREATE TRIGGER IF NOT EXISTS credit_transactions_no_delete
BEFORE DELETE ON credit_transactions
BEGIN
  SELECT RAISE(ABORT, 'credit_transactions is append-only; deletion is prohibited');
END;

CREATE TABLE IF NOT EXISTS device_sequences (
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  next_sequence INTEGER NOT NULL CHECK (next_sequence >= 1),
  PRIMARY KEY (tenant_id, device_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS outbox_operations (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  local_sequence INTEGER NOT NULL CHECK (local_sequence >= 1),
  operation_type TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  status TEXT NOT NULL CHECK (status IN ('pending', 'in_flight', 'acknowledged', 'conflict')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  cloud_receipt_json TEXT CHECK (cloud_receipt_json IS NULL OR json_valid(cloud_receipt_json)),
  last_error TEXT,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, device_id, local_sequence),
  FOREIGN KEY (tenant_id, device_id) REFERENCES device_sequences(tenant_id, device_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS outbox_pending_idx
  ON outbox_operations(tenant_id, status, device_id, local_sequence);

CREATE TRIGGER IF NOT EXISTS outbox_no_terminal_reopen
BEFORE UPDATE OF status ON outbox_operations
WHEN OLD.status IN ('acknowledged', 'conflict') AND NEW.status <> OLD.status
BEGIN
  SELECT RAISE(ABORT, 'terminal outbox operation cannot be reopened');
END;

CREATE TABLE IF NOT EXISTS refund_idempotency_receipts (
  tenant_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  refund_amount_minor INTEGER NOT NULL CHECK (refund_amount_minor >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, request_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;


CREATE TRIGGER IF NOT EXISTS refund_receipts_no_update
BEFORE UPDATE ON refund_idempotency_receipts
BEGIN
  SELECT RAISE(ABORT, 'refund idempotency receipts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS refund_receipts_no_delete
BEFORE DELETE ON refund_idempotency_receipts
BEGIN
  SELECT RAISE(ABORT, 'refund idempotency receipts are immutable');
END;
