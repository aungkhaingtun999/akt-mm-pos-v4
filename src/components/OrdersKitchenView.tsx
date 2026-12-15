import React, { useMemo, useState } from 'react';
import { Download, Printer, RotateCcw, Search, Utensils, X } from 'lucide-react';
import type {
  KitchenStatus,
  Order,
  OrderStatus,
  RefundSettlementMethod,
  Tenant,
} from '../types/pos';
import type { CopyDict } from '../lib/i18n';
import { formatMmk, formatShortDate, formatTimeShort } from '../lib/format';

interface OrdersKitchenViewProps {
  tenant: Tenant;
  orders: Order[];
  copy: CopyDict;
  canProcessRefund: boolean;
  onAdvanceKitchen: (orderId: string, nextStatus: KitchenStatus) => Promise<void>;
  onRefundOrder: (
    orderId: string,
    payload: {
      action: 'refund' | 'exchange';
      reason: string;
      settlement: RefundSettlementMethod;
      restockItems: boolean;
      idempotencyKey: string;
      items: Array<{ orderLineId?: string; productId: string; variantId: string; quantity: number }>;
    }
  ) => Promise<void>;
  onPrintOrder: (order: Order) => void;
}

const KITCHEN_STAGES: KitchenStatus[] = ['pending', 'preparing', 'ready', 'served'];

const REASON_PRESETS = [
  'Customer changed mind',
  'Wrong item / size exchange',
  'Damaged / Defective item',
  'Expired / Quality issue',
  'Duplicate order',
];

export const OrdersKitchenView: React.FC<OrdersKitchenViewProps> = ({
  tenant,
  orders,
  copy,
  canProcessRefund,
  onAdvanceKitchen,
  onRefundOrder,
  onPrintOrder,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [viewTab, setViewTab] = useState<'orders' | 'kitchen'>(
    tenant.businessMode === 'restaurant' ? 'kitchen' : 'orders'
  );

  // Interactive Refund / Exchange Modal state
  const [refundTarget, setRefundTarget] = useState<Order | null>(null);
  const [refundAction, setRefundAction] = useState<'refund' | 'exchange'>('refund');
  const [refundSettlement, setRefundSettlement] = useState<RefundSettlementMethod>('cash');
  const [refundReason, setRefundReason] = useState('Customer changed mind');
  const [restockItems, setRestockItems] = useState(true);
  const [returnQtyMap, setReturnQtyMap] = useState<Record<string, number>>({});
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundErr, setRefundErr] = useState<string | null>(null);
  const [refundIdempotencyKey, setRefundIdempotencyKey] = useState<string | null>(null);
  const [refundLocked, setRefundLocked] = useState(false);

  const lineKey = (line: Order['items'][number], index: number) =>
    line.id || `${line.productId}::${line.variantId}::legacy-${index}`;

  const openRefundModal = (order: Order) => {
    const lineCount = new Map<string, number>();
    for (const line of order.items) {
      const pair = `${line.productId}::${line.variantId}`;
      lineCount.set(pair, (lineCount.get(pair) || 0) + 1);
    }
    const refundedByLine = new Map<string, number>();
    const legacyRefundedByPair = new Map<string, number>();
    for (const refunded of order.refundedItems || []) {
      const pair = `${refunded.productId}::${refunded.variantId}`;
      if (refunded.orderLineId) {
        refundedByLine.set(refunded.orderLineId, (refundedByLine.get(refunded.orderLineId) || 0) + refunded.quantity);
      } else {
        legacyRefundedByPair.set(pair, (legacyRefundedByPair.get(pair) || 0) + refunded.quantity);
      }
    }
    const initQty: Record<string, number> = {};
    order.items.forEach((line, index) => {
      const pair = `${line.productId}::${line.variantId}`;
      const ambiguousLegacyRefund = (lineCount.get(pair) || 0) > 1 && (legacyRefundedByPair.get(pair) || 0) > 0;
      const legacyQty = lineCount.get(pair) === 1 ? (legacyRefundedByPair.get(pair) || 0) : 0;
      initQty[lineKey(line, index)] = ambiguousLegacyRefund
        ? 0
        : Math.max(0, line.quantity - (refundedByLine.get(line.id) || 0) - legacyQty);
    });
    setReturnQtyMap(initQty);
    setRefundAction(tenant.businessMode === 'fashion' ? 'exchange' : 'refund');
    setRefundSettlement(order.paymentMethod === 'credit' ? 'credit_offset' : 'cash');
    setRefundReason('Customer changed mind');
    setRestockItems(true);
    setRefundErr(null);
    setRefundTarget(order);
  };

  const refundPreview = useMemo(() => {
    if (!refundTarget) return { totalCount: 0, amountMmk: 0 };
    const lineCount = new Map<string, number>();
    for (const line of refundTarget.items) {
      const pair = `${line.productId}::${line.variantId}`;
      lineCount.set(pair, (lineCount.get(pair) || 0) + 1);
    }
    const refundedByLine = new Map<string, number>();
    const legacyRefundedByPair = new Map<string, number>();
    for (const refunded of refundTarget.refundedItems || []) {
      const pair = `${refunded.productId}::${refunded.variantId}`;
      if (refunded.orderLineId) refundedByLine.set(refunded.orderLineId, (refundedByLine.get(refunded.orderLineId) || 0) + refunded.quantity);
      else legacyRefundedByPair.set(pair, (legacyRefundedByPair.get(pair) || 0) + refunded.quantity);
    }
    let grossReturning = 0;
    let totalCount = 0;
    let allRemainingSelected = true;

    refundTarget.items.forEach((li, index) => {
      const pair = `${li.productId}::${li.variantId}`;
      const ambiguousLegacyRefund = (lineCount.get(pair) || 0) > 1 && (legacyRefundedByPair.get(pair) || 0) > 0;
      const legacyQty = lineCount.get(pair) === 1 ? (legacyRefundedByPair.get(pair) || 0) : 0;
      const rem = ambiguousLegacyRefund ? 0 : Math.max(0, li.quantity - (refundedByLine.get(li.id) || 0) - legacyQty);
      const picked = Math.min(rem, Math.max(0, returnQtyMap[lineKey(li, index)] || 0));
      if (picked < rem) allRemainingSelected = false;
      totalCount += picked;
      grossReturning += picked * li.unitPriceMmk;
    });

    const maxRemAmt = Math.max(0, refundTarget.totalMmk - (refundTarget.refundedAmountMmk || 0));
    const amountMmk =
      totalCount === 0
        ? 0
        : allRemainingSelected
        ? maxRemAmt
        : Math.min(
            maxRemAmt,
            Math.max(
              1,
              Math.round((grossReturning / Math.max(1, refundTarget.subtotalMmk)) * refundTarget.totalMmk)
            )
          );
    return { totalCount, amountMmk };
  }, [refundTarget, returnQtyMap]);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      if (!q) return true;
      return (
        o.displayId.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        (o.cashierName || '').toLowerCase().includes(q) ||
        o.items.some((i) => i.title.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q))
      );
    });
  }, [orders, search, statusFilter]);

  const activeKitchenTickets = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.kitchenStatus &&
          o.kitchenStatus !== 'served' &&
          (o.status === 'completed' || o.status === 'partial_refund')
      ),
    [orders]
  );

  const handleExportOrdersCsv = () => {
    const headers = [
      'Order',
      'Date',
      'Customer',
      'Cashier',
      'Phone',
      'Payment',
      'Status',
      'Total MMK',
      'Refunded MMK',
      'Refund Reason',
    ];
    const rows = filteredOrders.map((o) => [
      o.displayId,
      o.createdAt,
      `"${o.customerName.replace(/"/g, '""')}"`,
      o.cashierName || 'Unassigned (legacy order)',
      o.customerPhone || '',
      o.paymentMethod,
      o.status,
      o.totalMmk,
      o.refundedAmountMmk || 0,
      `"${(o.refundReason || '').replace(/"/g, '""')}"`,
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tenant.name.toLowerCase().replace(/\s+/g, '-')}-orders.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {tenant.businessMode === 'restaurant' ? copy.ordersKitchenTitle : copy.ordersTitle}
          </h2>
          <p className="text-xs text-slate-500">
            {orders.length} recorded orders · Sales channel {tenant.salesChannelId}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportOrdersCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{copy.exportCsv}</span>
          </button>

          {tenant.businessMode === 'restaurant' && (
            <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
              <button
                type="button"
                onClick={() => setViewTab('kitchen')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  viewTab === 'kitchen' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Kitchen Queue ({activeKitchenTickets.length})
              </button>
              <button
                type="button"
                onClick={() => setViewTab('orders')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  viewTab === 'orders' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                All Receipts ({orders.length})
              </button>
            </div>
          )}
        </div>
      </div>

      {tenant.businessMode === 'restaurant' && viewTab === 'kitchen' ? (
        activeKitchenTickets.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
            <Utensils className="mx-auto h-7 w-7 text-slate-300" />
            <p className="mt-2 text-sm font-medium text-slate-700">Kitchen queue is clear</p>
            <p className="mt-1 text-xs text-slate-500">
              Completed restaurant orders from POS Terminal appear here as Kitchen Order Tickets.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {activeKitchenTickets.map((ticket) => {
              const currentIdx = KITCHEN_STAGES.indexOf(ticket.kitchenStatus || 'pending');
              const nextStage = KITCHEN_STAGES[currentIdx + 1];

              return (
                <div
                  key={ticket.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div>
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                      <div>
                        <div className="font-mono text-sm font-bold text-slate-900">{ticket.displayId}</div>
                        <div className="text-[11px] text-slate-500">
                          {ticket.tableLabel || 'Takeaway'} · {formatTimeShort(ticket.createdAt)}
                        </div>
                      </div>
                      <span
                        className={`text-xs font-semibold capitalize ${
                          ticket.kitchenStatus === 'ready'
                            ? 'text-emerald-700'
                            : ticket.kitchenStatus === 'preparing'
                            ? 'text-amber-700'
                            : 'text-slate-700'
                        }`}
                      >
                        {ticket.kitchenStatus}
                      </span>
                    </div>

                    <ul className="mt-3 space-y-2 text-xs">
                      {ticket.items.map((item) => (
                        <li key={item.id} className="flex items-start justify-between gap-2">
                          <div>
                            <span className="font-mono font-semibold text-slate-900">{item.quantity}x </span>
                            <span className="font-medium text-slate-900">{item.title}</span>
                            <div className="text-[11px] text-slate-500">{item.variantTitle}</div>
                            {item.modifiers.length > 0 && (
                              <div className="text-[11px] text-amber-800">
                                {item.modifiers.map((m) => m.optionLabel).join(', ')}
                              </div>
                            )}
                            {item.note && (
                              <div className="text-[11px] font-medium text-blue-700">Note: {item.note}</div>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {nextStage && (
                    <div className="mt-4 border-t border-slate-100 pt-3">
                      <button
                        type="button"
                        onClick={() => onAdvanceKitchen(ticket.id, nextStage)}
                        className="w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold capitalize text-white hover:bg-slate-800"
                      >
                        Mark as {nextStage}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search order ID, customer, or SKU..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['all', 'completed', 'partial_refund', 'exchanged', 'refunded'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize whitespace-nowrap ${
                    statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  {st === 'partial_refund' ? 'Partial Refund' : st}
                </button>
              ))}
            </div>
          </div>

          {filteredOrders.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No orders match your current filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Order</th>
                    <th className="px-4 py-3">Customer / Context</th>
                    <th className="px-4 py-3">Cashier</th>
                    <th className="px-4 py-3">Items</th>
                    <th className="px-4 py-3">Payment</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Net / Total</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredOrders.map((order) => {
                    const refundedAmt = order.refundedAmountMmk || 0;
                    const canReturnMore =
                      canProcessRefund &&
                      order.status !== 'refunded' &&
                      order.status !== 'exchanged' &&
                      refundedAmt < order.totalMmk;

                    return (
                      <tr key={order.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-mono font-semibold text-slate-900">{order.displayId}</div>
                          <div className="text-[11px] text-slate-500">
                            {formatShortDate(order.createdAt)} · {formatTimeShort(order.createdAt)}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{order.customerName}</div>
                          <div className="text-[11px] text-slate-500">
                            {order.tableLabel || order.customerPhone || order.businessMode}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-700">
                          <div className="font-medium">{order.cashierName || 'Unassigned'}</div>
                          {!order.cashierName && <div className="text-[10px] text-amber-700">Legacy record</div>}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {order.items.reduce((acc, i) => acc + i.quantity, 0)} items
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`uppercase font-mono text-[11px] font-medium ${
                              order.paymentMethod === 'credit' ? 'text-amber-700' : 'text-slate-700'
                            }`}
                          >
                            {order.paymentMethod}
                          </span>
                          {order.paymentMethod === 'credit' && (order.creditDueMmk || 0) > 0 && (
                            <div className="text-[10px] text-amber-700 font-mono">
                              Due {formatMmk(order.creditDueMmk || 0)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`font-medium capitalize ${
                              order.status === 'completed'
                                ? 'text-emerald-700'
                                : order.status === 'exchanged' || order.status === 'partial_refund'
                                ? 'text-amber-700'
                                : 'text-red-600'
                            }`}
                          >
                            {order.status === 'partial_refund' ? 'Partial Refund' : order.status}
                          </span>
                          {order.refundReason && (
                            <div className="text-[10px] text-slate-500 max-w-[160px] truncate">
                              {order.refundReason}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          <div className="font-semibold text-slate-900">
                            {formatMmk(Math.max(0, order.totalMmk - refundedAmt))}
                          </div>
                          {refundedAmt > 0 && (
                            <div className="text-[10px] text-red-600">
                              -{formatMmk(refundedAmt)} refunded
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onPrintOrder(order)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                            >
                              <Printer className="h-3 w-3" />
                              <span>Receipt</span>
                            </button>
                            {canReturnMore && (
                              <button
                                type="button"
                                onClick={() => openRefundModal(order)}
                                className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                              >
                                <RotateCcw className="h-3 w-3" />
                                <span>{copy.refundActionLabel}</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Full / Partial Refund & Exchange Modal */}
      {refundTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {copy.refundActionLabel} · <span className="font-mono">{refundTarget.displayId}</span>
                </h3>
                <p className="text-[11px] text-slate-500">
                  {refundTarget.customerName} · Original {formatMmk(refundTarget.totalMmk)} ({refundTarget.paymentMethod})
                </p>
              </div>
              <button
                type="button"
                disabled={refundLocked}
                onClick={() => setRefundTarget(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={refundLocked}
                  onClick={() => { setRefundAction('refund'); setRefundIdempotencyKey(null); }}
                  className={`rounded-lg border py-2 font-semibold ${
                    refundAction === 'refund'
                      ? 'border-red-600 bg-red-50 text-red-900'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Refund (ပြန်အမ်းငွေ)
                </button>
                <button
                  type="button"
                  disabled={refundLocked}
                  onClick={() => { setRefundAction('exchange'); setRefundIdempotencyKey(null); }}
                  className={`rounded-lg border py-2 font-semibold ${
                    refundAction === 'exchange'
                      ? 'border-amber-600 bg-amber-50 text-amber-900'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Exchange (ပစ္စည်းလဲလှယ်)
                </button>
              </div>

              <div>
                <div className="mb-1.5 font-semibold text-slate-900">Select Items &amp; Return Quantities</div>
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {refundTarget.items.map((li, index) => {
                    const key = lineKey(li, index);
                    const sameVariantCount = refundTarget.items.filter((line) =>
                      line.productId === li.productId && line.variantId === li.variantId
                    ).length;
                    const legacyRefunded = (refundTarget.refundedItems || [])
                      .filter((r) => !r.orderLineId && r.productId === li.productId && r.variantId === li.variantId)
                      .reduce((sum, r) => sum + r.quantity, 0);
                    const lineRefunded = (refundTarget.refundedItems || [])
                      .filter((r) => r.orderLineId === li.id)
                      .reduce((sum, r) => sum + r.quantity, 0);
                    const ambiguousLegacy = sameVariantCount > 1 && legacyRefunded > 0;
                    const maxRem = ambiguousLegacy ? 0 : Math.max(0, li.quantity - lineRefunded - (sameVariantCount === 1 ? legacyRefunded : 0));
                    const picked = returnQtyMap[key] || 0;
                    return (
                      <div key={li.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-slate-900 truncate">{li.title}</div>
                          <div className="text-[11px] text-slate-500">
                            {li.variantTitle} · {formatMmk(li.unitPriceMmk)} each (Max {maxRem} of {li.quantity})
                          </div>
                          <div className="mt-0.5 text-[10px] text-slate-400">
                            {li.id ? `Sale line ${li.id.slice(0, 8)}` : `Legacy sale line ${index + 1} (ID unavailable)`}
                            {li.modifiers?.length ? ` · ${li.modifiers.map((modifier) => `${modifier.groupName}: ${modifier.optionLabel}`).join(', ')}` : ''}
                          </div>
                          {ambiguousLegacy && (
                            <div className="mt-1 rounded bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
                              Previous refund records do not identify the original sale line. This item is locked to prevent an incorrect refund. Ask an Owner to reconcile the legacy refund before continuing.
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={refundLocked}
                            onClick={() =>
                              { setRefundIdempotencyKey(null); setReturnQtyMap((prev) => ({
                                ...prev,
                                [key]: Math.max(0, (prev[key] || 0) - 1),
                              })); }
                            }
                            className="h-7 w-7 rounded border border-slate-200 font-mono text-slate-700 hover:bg-slate-100"
                          >
                            -
                          </button>
                          <span className="w-7 text-center font-mono font-semibold tabular-nums">
                            {picked}
                          </span>
                          <button
                            type="button"
                            disabled={refundLocked}
                            onClick={() =>
                              { setRefundIdempotencyKey(null); setReturnQtyMap((prev) => ({
                                ...prev,
                                [key]: Math.min(maxRem, (prev[key] || 0) + 1),
                              })); }
                            }
                            className="h-7 w-7 rounded border border-slate-200 font-mono text-slate-700 hover:bg-slate-100"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Refund Settlement Channel</label>
                  <select
                    value={refundSettlement}
                    disabled={refundLocked}
                    onChange={(e) => { setRefundSettlement(e.target.value as RefundSettlementMethod); setRefundIdempotencyKey(null); }}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900"
                  >
                    <option value="cash">Cash Drawer Payout</option>
                    <option value="digital">Digital Transfer (KBZPay / WavePay)</option>
                    <option value="credit_offset">Offset Customer Credit Debt</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Return Reason</label>
                  <select
                    value={REASON_PRESETS.includes(refundReason) ? refundReason : 'custom'}
                    disabled={refundLocked}
                    onChange={(e) => {
                      if (e.target.value !== 'custom') { setRefundReason(e.target.value); setRefundIdempotencyKey(null); }
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900"
                  >
                    {REASON_PRESETS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                    <option value="custom">Custom reason...</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Reason Note</label>
                <input
                  type="text"
                  value={refundReason}
                  disabled={refundLocked}
                  onChange={(e) => { setRefundReason(e.target.value); setRefundIdempotencyKey(null); }}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                />
              </div>

              <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={restockItems}
                  disabled={refundLocked}
                  onChange={(e) => { setRestockItems(e.target.checked); setRefundIdempotencyKey(null); }}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>
                  Restock returned items back into active inventory &amp; record <span className="font-mono">return_restock</span> in Item Ledger (uncheck if damaged/spoiled)
                </span>
              </label>

              <div className="flex items-center justify-between rounded-lg bg-slate-900 px-4 py-3 text-white">
                <div>
                  <div className="text-[11px] text-slate-300">Refund / Exchange Value ({refundPreview.totalCount} units)</div>
                  <div className="text-[11px] text-slate-400">
                    {refundSettlement === 'cash'
                      ? 'Deducts from open Cash Drawer'
                      : refundSettlement === 'credit_offset'
                      ? 'Reduces customer receivable balance'
                      : 'Digital return settlement'}
                  </div>
                </div>
                <div className="font-mono text-lg font-bold tabular-nums">
                  {formatMmk(refundPreview.amountMmk)}
                </div>
              </div>

              {refundErr && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {refundErr}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  disabled={refundLocked}
                  onClick={() => setRefundTarget(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={refundBusy || refundPreview.totalCount === 0}
                  onClick={async () => {
                    setRefundBusy(true);
                    setRefundLocked(true);
                    setRefundErr(null);
                    try {
                      const items = refundTarget.items
                        .map((line, index) => ({
                          orderLineId: line.id,
                          productId: line.productId,
                          variantId: line.variantId,
                          quantity: returnQtyMap[lineKey(line, index)] || 0,
                        }))
                        .filter((item) => item.quantity > 0);
                      const idempotencyKey = refundIdempotencyKey || crypto.randomUUID();
                      setRefundIdempotencyKey(idempotencyKey);
                      await onRefundOrder(refundTarget.id, {
                        action: refundAction,
                        reason: refundReason,
                        settlement: refundSettlement,
                        restockItems,
                        idempotencyKey,
                        items,
                      });
                      setRefundTarget(null);
                      setRefundIdempotencyKey(null);
                      setRefundLocked(false);
                    } catch (err) {
                      const status = typeof err === 'object' && err !== null && 'status' in err ? Number(err.status) : 0;
                      if (status >= 400 && status < 500) {
                        setRefundIdempotencyKey(null);
                        setRefundLocked(false);
                      }
                      setRefundErr(err instanceof Error ? err.message : 'Refund failed.');
                    } finally {
                      setRefundBusy(false);
                    }
                  }}
                  className="rounded-lg bg-red-600 px-4 py-2 font-semibold text-white hover:bg-red-700 disabled:bg-slate-300"
                >
                  {refundBusy ? 'Processing...' : refundLocked ? 'Retry same request' : `Confirm ${refundAction === 'exchange' ? 'Exchange' : 'Refund'}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
