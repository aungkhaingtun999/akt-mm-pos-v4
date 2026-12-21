import { DatabaseSync } from 'node:sqlite';

export interface SqliteCheckoutLine {
  id: string;
  productId: string;
  variantId: string | null;
  productNameSnapshot: string;
  variantNameSnapshot: string | null;
  quantityMilli: number;
  unitPriceMinor: number;
  unitCostMinor: number;
  lineTotalMinor: number;
}

export interface SqliteCheckoutInput {
  tenantId: string;
  orderId: string;
  orderNumber: string;
  requestId: string;
  requestHash: string;
  cashierStaffId: string;
  cashierNameSnapshot: string;
  customerId: string | null;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  createdAt: string;
  lines: SqliteCheckoutLine[];
}

export interface SqliteCheckoutResult {
  orderId: string;
  replayed: boolean;
}

function requireText(value: string, field: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${field} is required.`);
  }
}

function requireNonNegativeInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative safe integer.`);
  }
}

function requirePositiveInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${field} must be a positive safe integer.`);
  }
}

function validateCheckout(input: SqliteCheckoutInput): void {
  for (const [field, value] of Object.entries({
    tenantId: input.tenantId,
    orderId: input.orderId,
    orderNumber: input.orderNumber,
    requestId: input.requestId,
    requestHash: input.requestHash,
    cashierStaffId: input.cashierStaffId,
    cashierNameSnapshot: input.cashierNameSnapshot,
    createdAt: input.createdAt,
  })) requireText(value, field);

  for (const [field, value] of Object.entries({
    subtotalMinor: input.subtotalMinor,
    discountMinor: input.discountMinor,
    taxMinor: input.taxMinor,
    totalMinor: input.totalMinor,
  })) requireNonNegativeInteger(value, field);

  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new TypeError('Checkout requires at least one order line.');
  }
  for (const [index, line] of input.lines.entries()) {
    requireText(line.id, `lines[${index}].id`);
    requireText(line.productId, `lines[${index}].productId`);
    requireText(line.productNameSnapshot, `lines[${index}].productNameSnapshot`);
    requirePositiveInteger(line.quantityMilli, `lines[${index}].quantityMilli`);
    requireNonNegativeInteger(line.unitPriceMinor, `lines[${index}].unitPriceMinor`);
    requireNonNegativeInteger(line.unitCostMinor, `lines[${index}].unitCostMinor`);
    requireNonNegativeInteger(line.lineTotalMinor, `lines[${index}].lineTotalMinor`);
  }
}

/**
 * Test-stage transactional checkout repository.
 * It uses normalized SQLite tables and never opens or migrates a production database.
 * The caller must provide an already-open disposable DatabaseSync connection.
 */
export class SqlitePosDomainRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  createCheckout(input: SqliteCheckoutInput): SqliteCheckoutResult {
    validateCheckout(input);
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const prior = this.db.prepare(`
        SELECT request_hash, order_id
        FROM checkout_requests
        WHERE tenant_id = ? AND request_id = ?
      `).get(input.tenantId, input.requestId) as { request_hash: string; order_id: string } | undefined;

      if (prior) {
        if (prior.request_hash !== input.requestHash) {
          throw new Error('Checkout idempotency key was already used with a different request payload.');
        }
        this.db.exec('COMMIT;');
        return { orderId: prior.order_id, replayed: true };
      }

      const cashier = this.db.prepare(`
        SELECT name FROM staff_members
        WHERE tenant_id = ? AND id = ? AND active = 1
      `).get(input.tenantId, input.cashierStaffId) as { name: string } | undefined;
      if (!cashier) throw new Error('Active cashier was not found in the checkout tenant.');

      this.db.prepare(`
        INSERT INTO orders
          (id, tenant_id, order_number, status, cashier_staff_id, customer_id,
           subtotal_minor, discount_minor, tax_minor, total_minor, created_at)
        VALUES (?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        input.orderId, input.tenantId, input.orderNumber, input.cashierStaffId,
        input.customerId, input.subtotalMinor, input.discountMinor, input.taxMinor,
        input.totalMinor, input.createdAt,
      );

      for (const line of input.lines) {
        this.db.prepare(`
          INSERT INTO order_lines
            (id, tenant_id, order_id, product_id, variant_id, product_name_snapshot,
             variant_name_snapshot, quantity_milli, unit_price_minor, unit_cost_minor, line_total_minor)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          line.id, input.tenantId, input.orderId, line.productId, line.variantId,
          line.productNameSnapshot, line.variantNameSnapshot, line.quantityMilli,
          line.unitPriceMinor, line.unitCostMinor, line.lineTotalMinor,
        );

        let remaining = line.quantityMilli;
        const batches = this.db.prepare(`
          SELECT id, remaining_quantity_milli, unit_cost_minor
          FROM inventory_batches
          WHERE tenant_id = ? AND product_id = ? AND variant_id IS ? AND remaining_quantity_milli > 0
          ORDER BY received_at ASC, id ASC
        `).all(input.tenantId, line.productId, line.variantId) as Array<{
          id: string; remaining_quantity_milli: number; unit_cost_minor: number;
        }>;

        for (const batch of batches) {
          if (remaining === 0) break;
          const allocated = Math.min(remaining, batch.remaining_quantity_milli);
          const extendedCost = Math.round((allocated * batch.unit_cost_minor) / 1000);
          const allocationId = `alloc_${input.orderId}_${line.id}_${batch.id}`;
          this.db.prepare(`
            UPDATE inventory_batches
            SET remaining_quantity_milli = remaining_quantity_milli - ?
            WHERE tenant_id = ? AND id = ? AND remaining_quantity_milli >= ?
          `).run(allocated, input.tenantId, batch.id, allocated);

          this.db.prepare(`
            INSERT INTO inventory_batch_allocations
              (id, tenant_id, order_line_id, product_id, batch_id, quantity_milli,
               unit_cost_minor, extended_cost_minor, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            allocationId, input.tenantId, line.id, line.productId, batch.id,
            allocated, batch.unit_cost_minor, extendedCost, input.createdAt,
          );

          this.db.prepare(`
            INSERT INTO item_ledger_entries
              (id, tenant_id, product_id, batch_id, order_id, order_line_id,
               movement_type, quantity_delta_milli, unit_cost_minor, actor_staff_id,
               actor_name_snapshot, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'sale', ?, ?, ?, ?, ?)
          `).run(
            `sale_${input.orderId}_${line.id}_${batch.id}`, input.tenantId,
            line.productId, batch.id, input.orderId, line.id, -allocated,
            batch.unit_cost_minor, input.cashierStaffId, input.cashierNameSnapshot,
            input.createdAt,
          );
          remaining -= allocated;
        }
        if (remaining > 0) {
          throw new Error(`Insufficient stock for product ${line.productId}; checkout rolled back.`);
        }
      }

      this.db.prepare(`
        INSERT INTO checkout_requests
          (id, tenant_id, request_id, request_hash, order_id, cashier_staff_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        `checkout_${input.orderId}`, input.tenantId, input.requestId,
        input.requestHash, input.orderId, input.cashierStaffId, input.createdAt,
      );

      const eventId = `order.created:${input.orderId}`;
      this.db.prepare(`
        INSERT INTO operational_sync_outbox
          (id, tenant_id, event_id, aggregate_type, aggregate_id, event_type, payload_json, created_at)
        VALUES (?, ?, ?, 'order', ?, 'order.created', ?, ?)
      `).run(
        `outbox_${input.orderId}`, input.tenantId, eventId, input.orderId,
        JSON.stringify({ orderId: input.orderId, orderNumber: input.orderNumber }),
        input.createdAt,
      );

      this.db.exec('COMMIT;');
      return { orderId: input.orderId, replayed: false };
    } catch (error) {
      try { this.db.exec('ROLLBACK;'); } catch { /* preserve the original transaction error */ }
      throw error;
    }
  }
}
