import React from 'react';
import { Printer, X } from 'lucide-react';
import type { Order, Tenant } from '../types/pos';
import { formatMmk, formatShortDate, formatTimeShort } from '../lib/format';

interface ReceiptModalProps {
  order: Order | null;
  tenant: Tenant;
  printLabel: string;
  closeLabel: string;
  onClose: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({
  order,
  tenant,
  printLabel,
  closeLabel,
  onClose,
}) => {
  if (!order) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Receipt Preview"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900">
            Receipt · <span className="font-mono">{order.displayId}</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label={closeLabel}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto bg-slate-50 p-5">
          <div
            id="thermal-receipt-print"
            className="mx-auto w-full max-w-[300px] border border-slate-200 bg-white p-5 font-mono text-xs text-slate-900"
          >
            <div className="border-b border-dashed border-slate-300 pb-3 text-center">
              <div className="text-sm font-bold tracking-tight text-slate-900">{tenant.name}</div>
              <div className="mt-0.5 text-[11px] text-slate-600">{tenant.city}</div>
              <div className="mt-1 text-[11px] text-slate-500">
                {formatShortDate(order.createdAt)} · {formatTimeShort(order.createdAt)}
              </div>
              <div className="mt-1 text-[11px] font-semibold">
                Order {order.displayId}
                {order.tableLabel ? ` · ${order.tableLabel}` : ''}
              </div>
              {order.customerName !== 'Walk-in Customer' && (
                <div className="mt-1 text-[10px] text-slate-600">
                  Customer: {order.customerName}{order.customerPhone ? ` · ${order.customerPhone}` : ''}{order.customerAddress ? ` · ${order.customerAddress}` : ''}
                </div>
              )}
            </div>

            <div className="border-b border-dashed border-slate-300 py-3 space-y-2">
              {order.items.map((item) => (
                <div key={item.id}>
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-slate-900">
                      {item.quantity}x {item.title}
                    </span>
                    <span className="tabular-nums shrink-0">{formatMmk(item.totalMmk)}</span>
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {item.variantTitle} · {item.sku}
                  </div>
                  {item.modifiers.length > 0 && (
                    <div className="text-[10px] text-slate-500">
                      + {item.modifiers.map((m) => m.optionLabel).join(', ')}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="border-b border-dashed border-slate-300 py-3 space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-600">Subtotal</span>
                <span className="tabular-nums">{formatMmk(order.subtotalMmk)}</span>
              </div>
              {order.discountMmk > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Discount</span>
                  <span className="tabular-nums">-{formatMmk(order.discountMmk)}</span>
                </div>
              )}
              <div className="flex justify-between text-slate-600">
                <span>Tax ({tenant.taxRatePercent}%)</span>
                <span className="tabular-nums">{formatMmk(order.taxMmk)}</span>
              </div>
              <div className="flex justify-between pt-1 text-sm font-bold text-slate-900">
                <span>TOTAL</span>
                <span className="tabular-nums">{formatMmk(order.totalMmk)}</span>
              </div>
              {order.refundedAmountMmk !== undefined && order.refundedAmountMmk > 0 && (
                <div className="flex justify-between text-red-700 font-semibold">
                  <span>REFUNDED ({order.refundSettlement || 'cash'})</span>
                  <span className="tabular-nums">-{formatMmk(order.refundedAmountMmk)}</span>
                </div>
              )}
            </div>

            <div className="pt-3 text-[11px] text-slate-600 space-y-1">
              <div className="flex justify-between">
                <span>Payment</span>
                <span className="uppercase font-medium text-slate-900">{order.paymentMethod}</span>
              </div>
              {order.paymentReferenceNo && (
                <div className="flex justify-between gap-2">
                  <span>Transaction Ref</span>
                  <span className="break-all text-right font-medium text-slate-900">{order.paymentReferenceNo}</span>
                </div>
              )}
              {order.paymentMethod === 'credit' && (
                <>
                  <div className="flex justify-between">
                    <span>Upfront Paid</span>
                    <span className="tabular-nums">{formatMmk(order.upfrontPaidMmk || 0)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-amber-800">
                    <span>Credit Charged</span>
                    <span className="tabular-nums">{formatMmk(order.creditDueMmk ?? order.totalMmk)}</span>
                  </div>
                </>
              )}
              {order.cashTenderedMmk !== undefined && (
                <>
                  <div className="flex justify-between">
                    <span>Cash Tendered</span>
                    <span className="tabular-nums">{formatMmk(order.cashTenderedMmk)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Change</span>
                    <span className="tabular-nums">{formatMmk(order.changeMmk || 0)}</span>
                  </div>
                </>
              )}
              {order.refundReason && (
                <div className="mt-1 border-t border-dashed border-slate-200 pt-1 text-[10px] text-red-700">
                  Return Reason: {order.refundReason}
                  {order.refundedBy ? ` · By ${order.refundedBy}` : ''}
                </div>
              )}
              <div className="pt-2 text-center text-[10px] text-slate-500">
                {tenant.receiptFooter}
              </div>
              <div className="text-center text-[10px] text-slate-400">
                Channel: {order.salesChannelId}
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            {closeLabel}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>{printLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
