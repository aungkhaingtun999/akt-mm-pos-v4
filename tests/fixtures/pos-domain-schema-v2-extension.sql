-- TEST-ONLY POS domain extension v2.
-- Apply only after pos-domain-schema-v1.sql in a fresh disposable SQLite database.
-- Never apply to production, customer, Render, Supabase, Neon main, or Firebase data.
-- All money uses INTEGER minor units; quantities use INTEGER milli-units.
-- Every business record is tenant-scoped with composite foreign keys.

CREATE TABLE expense_categories (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE expenses (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  category_id TEXT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  description TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'kbzpay', 'wavepay', 'bank_transfer', 'other')),
  recorded_by_staff_id TEXT NOT NULL,
  recorded_by_snapshot TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES expense_categories(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by_staff_id) REFERENCES staff_members(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX expenses_tenant_date_idx ON expenses(tenant_id, occurred_at, id);

CREATE TABLE refunds (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  refund_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'voided')),
  reason TEXT NOT NULL,
  subtotal_minor INTEGER NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor INTEGER NOT NULL CHECK (tax_minor >= 0),
  total_minor INTEGER NOT NULL CHECK (total_minor > 0),
  settlement_method TEXT NOT NULL CHECK (settlement_method IN ('cash', 'kbzpay', 'wavepay', 'bank_transfer', 'store_credit', 'original_method')),
  processed_by_staff_id TEXT NOT NULL,
  processed_by_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, refund_number),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, processed_by_staff_id) REFERENCES staff_members(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE refund_lines (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  refund_id TEXT NOT NULL,
  order_line_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  refund_amount_minor INTEGER NOT NULL CHECK (refund_amount_minor >= 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, refund_id) REFERENCES refunds(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, order_line_id, product_id) REFERENCES order_lines(tenant_id, id, product_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TRIGGER refunds_no_update BEFORE UPDATE ON refunds
BEGIN SELECT RAISE(ABORT, 'refund records are immutable; use a compensating record'); END;
CREATE TRIGGER refunds_no_delete BEFORE DELETE ON refunds
BEGIN SELECT RAISE(ABORT, 'refund records are retained'); END;
CREATE TRIGGER refund_lines_no_update BEFORE UPDATE ON refund_lines
BEGIN SELECT RAISE(ABORT, 'refund lines are immutable'); END;
CREATE TRIGGER refund_lines_no_delete BEFORE DELETE ON refund_lines
BEGIN SELECT RAISE(ABORT, 'refund lines are retained'); END;

CREATE TABLE held_tickets (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  ticket_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('held', 'resumed', 'converted', 'voided')),
  customer_id TEXT,
  cashier_staff_id TEXT NOT NULL,
  cart_snapshot_json TEXT NOT NULL CHECK (json_valid(cart_snapshot_json) AND json_type(cart_snapshot_json) = 'object'),
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, ticket_number),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, cashier_staff_id) REFERENCES staff_members(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE pricing_rules (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('fixed_price', 'percentage_discount', 'quantity_tier', 'time_window')),
  priority INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  starts_at TEXT,
  ends_at TEXT,
  rule_payload_json TEXT NOT NULL CHECK (json_valid(rule_payload_json) AND json_type(rule_payload_json) = 'object'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_staff_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by_staff_id) REFERENCES staff_members(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
) STRICT;

CREATE TABLE rental_invoices (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  invoice_number TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'issued', 'partially_paid', 'paid', 'overdue', 'voided')),
  subtotal_minor INTEGER NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  tax_minor INTEGER NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor INTEGER NOT NULL CHECK (total_minor >= 0),
  due_at TEXT,
  created_by_staff_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_number),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_staff_id) REFERENCES staff_members(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE rental_invoice_lines (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  product_id TEXT,
  variant_id TEXT,
  description_snapshot TEXT NOT NULL,
  quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  line_total_minor INTEGER NOT NULL CHECK (line_total_minor >= 0),
  rental_starts_at TEXT,
  rental_ends_at TEXT,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES rental_invoices(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id, variant_id) REFERENCES product_variants(tenant_id, product_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (rental_ends_at IS NULL OR rental_starts_at IS NULL OR rental_ends_at > rental_starts_at)
) STRICT;

CREATE TABLE rental_invoice_payments (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'kbzpay', 'wavepay', 'bank_transfer', 'other')),
  received_by_staff_id TEXT NOT NULL,
  received_by_snapshot TEXT NOT NULL,
  reference TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES rental_invoices(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, received_by_staff_id) REFERENCES staff_members(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TRIGGER rental_invoice_payments_no_update BEFORE UPDATE ON rental_invoice_payments
BEGIN SELECT RAISE(ABORT, 'rental payment history is immutable'); END;
CREATE TRIGGER rental_invoice_payments_no_delete BEFORE DELETE ON rental_invoice_payments
BEGIN SELECT RAISE(ABORT, 'rental payment history is retained'); END;

-- Idempotency record and order creation are expected to be committed in one transaction.
CREATE TABLE checkout_requests (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  order_id TEXT NOT NULL,
  cashier_staff_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, request_id),
  UNIQUE (tenant_id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, cashier_staff_id) REFERENCES staff_members(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE TABLE operational_sync_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  UNIQUE (tenant_id, event_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX operational_sync_outbox_pending_idx
  ON operational_sync_outbox(tenant_id, created_at, id)
  WHERE delivered_at IS NULL;

CREATE TRIGGER operational_sync_outbox_no_update_payload
BEFORE UPDATE ON operational_sync_outbox
WHEN OLD.id <> NEW.id OR OLD.tenant_id <> NEW.tenant_id OR OLD.event_id <> NEW.event_id
  OR OLD.aggregate_type <> NEW.aggregate_type OR OLD.aggregate_id <> NEW.aggregate_id
  OR OLD.event_type <> NEW.event_type OR OLD.payload_json <> NEW.payload_json
  OR OLD.created_at <> NEW.created_at
BEGIN SELECT RAISE(ABORT, 'outbox event payload and identity are immutable'); END;

CREATE TRIGGER operational_sync_outbox_no_delete BEFORE DELETE ON operational_sync_outbox
BEGIN SELECT RAISE(ABORT, 'outbox events are retained'); END;
