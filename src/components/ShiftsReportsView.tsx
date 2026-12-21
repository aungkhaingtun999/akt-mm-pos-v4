import React, { useMemo, useState } from 'react';
import type { OperatorRole } from '../types/pos';
import { matchesCashierSalesFilter, resolveCashierSalesFilter } from '../lib/cashier-sales';
import {
  BarChart3,
  BookOpen,
  Boxes,
  Download,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import type {
  CreditTransaction,
  Customer,
  ExpenseCategory,
  ExpenseRecord,
  ItemLedgerEntry,
  Order,
  PaymentMethod,
  Product,
  ShiftSession,
  Tenant,
} from '../types/pos';
import type { CopyDict } from '../lib/i18n';
import { daysUntil, formatMmk, formatShortDate, formatTimeShort } from '../lib/format';

interface ShiftsReportsViewProps {
  tenant: Tenant;
  currentCashierId: string;
  currentCashierName: string;
  currentCashierRole: OperatorRole;
  orders: Order[];
  products: Product[];
  customers: Customer[];
  creditTransactions: CreditTransaction[];
  itemLedger: ItemLedgerEntry[];
  shifts: ShiftSession[];
  expenses: ExpenseRecord[];
  copy: CopyDict;
  canManageExpenses: boolean;
  canViewCost: boolean;
  onOpenShift: (cashierName: string, openingCashMmk: number) => Promise<void>;
  onCloseShift: (shiftId: string, actualCashMmk: number) => Promise<void>;
  onCreateExpense: (payload: {
    tenantId: string;
    category: ExpenseCategory;
    title: string;
    amountMmk: number;
    paidFromCashDrawer: boolean;
  }) => Promise<void>;
  onDeleteExpense: (expenseId: string) => Promise<void>;
}

type DateRangeFilter = 'today' | '7d' | '30d' | 'all' | 'custom';
type ReportTab = 'overview' | 'sales' | 'products' | 'refunds' | 'credit' | 'inventory';

export const ShiftsReportsView: React.FC<ShiftsReportsViewProps> = ({
  tenant,
  currentCashierId,
  currentCashierName,
  currentCashierRole,
  orders,
  products,
  customers,
  creditTransactions,
  itemLedger,
  shifts,
  expenses,
  copy,
  canManageExpenses,
  canViewCost,
  onOpenShift,
  onCloseShift,
  onCreateExpense,
  onDeleteExpense,
}) => {
  const openShift = shifts.find((s) => s.status === 'open' && (s.cashierId ? s.cashierId === currentCashierId : s.cashierName === currentCashierName));
  const [cashierName] = useState(currentCashierName || tenant.ownerName);
  const [openingCash, setOpeningCash] = useState('100000');
  const [actualCash, setActualCash] = useState(
    openShift ? String(openShift.expectedCashMmk) : '100000'
  );
  const [dateRange, setDateRange] = useState<DateRangeFilter>('all');
  const [customFrom, setCustomFrom] = useState(() =>
    new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)
  );
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [reportTab, setReportTab] = useState<ReportTab>('sales');
  const [cashierFilter, setCashierFilter] = useState('all');
  const isCashierView = currentCashierRole === 'cashier';
  const effectiveCashierFilter = resolveCashierSalesFilter(currentCashierRole, currentCashierId, cashierFilter);
  const [paymentFilter, setPaymentFilter] = useState('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [shiftActionError, setShiftActionError] = useState<string | null>(null);

  // Expense Modal
  const [showExpenseModal, setShowExpenseModal] = useState(false);
  const [expCategory, setExpCategory] = useState<ExpenseCategory>('inventory');
  const [expTitle, setExpTitle] = useState('');
  const [expAmount, setExpAmount] = useState('10000');
  const [expFromDrawer, setExpFromDrawer] = useState(false);
  const [expenseDeleteTarget, setExpenseDeleteTarget] = useState<ExpenseRecord | null>(null);
  const [expenseDeleteText, setExpenseDeleteText] = useState('');
  const [expenseDeleteBusy, setExpenseDeleteBusy] = useState(false);
  const [expenseDeleteError, setExpenseDeleteError] = useState<string | null>(null);

  const inRange = (iso: string): boolean => {
    if (dateRange === 'all') return true;
    const d = new Date(iso);
    const now = new Date();
    if (dateRange === 'today') {
      return d.toDateString() === now.toDateString();
    }
    if (dateRange === 'custom') {
      const day = iso.slice(0, 10);
      if (customFrom && day < customFrom) return false;
      if (customTo && day > customTo) return false;
      return true;
    }
    const diffDays = (now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24);
    return diffDays >= 0 && (dateRange === '7d' ? diffDays < 7 : diffDays < 30);
  };

  const scopedOrders = useMemo(
    () => orders.filter((o) => inRange(o.createdAt)),
    [orders, dateRange, customFrom, customTo]
  );
  const cashierOptions = useMemo(() => {
    const unique = new Map<string, string>();
    for (const order of scopedOrders) {
      const key = order.cashierId || (order.cashierName ? `legacy-name:${order.cashierName}` : 'unassigned');
      const label = order.cashierName || 'Unassigned (legacy)';
      unique.set(key, label);
    }
    return Array.from(unique.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [scopedOrders]);

  const salesOrders = useMemo(() => {
    const query = orderSearch.trim().toLowerCase();
    return scopedOrders.filter((order) => {
      if (!matchesCashierSalesFilter(order, effectiveCashierFilter)) return false;
      if (paymentFilter !== 'all' && order.paymentMethod !== paymentFilter) return false;
      if (!query) return true;
      return order.displayId.toLowerCase().includes(query) ||
        order.customerName.toLowerCase().includes(query) ||
        (order.cashierName || 'unassigned').toLowerCase().includes(query) ||
        order.items.some((item) => item.title.toLowerCase().includes(query) || item.sku.toLowerCase().includes(query));
    });
  }, [scopedOrders, effectiveCashierFilter, paymentFilter, orderSearch]);

  const salesSummary = useMemo(() => {
    const byCashier = new Map<string, { key: string; name: string; orders: number; gross: number; discounts: number; refunds: number; net: number; cash: number; digital: number; credit: number }>();
    const byDay = new Map<string, { day: string; orders: number; gross: number; discounts: number; refunds: number; net: number }>();
    const paymentTotals: Record<PaymentMethod, number> = { cash: 0, kbzpay: 0, wavepay: 0, card: 0, split: 0, credit: 0 };
    let gross = 0;
    let discounts = 0;
    let refunds = 0;
    let tax = 0;
    let noShiftOrders = 0;
    let cashGross = 0;
    let digitalGross = 0;
    let creditGross = 0;
    for (const order of salesOrders) {
      const refunded = Math.min(order.totalMmk, Math.max(0, order.refundedAmountMmk || 0));
      const net = Math.max(0, order.totalMmk - refunded);
      gross += order.totalMmk;
      discounts += order.discountMmk || 0;
      if (!order.shiftId) noShiftOrders += 1;
      refunds += refunded;
      tax += order.totalMmk > 0 ? Math.round(order.taxMmk * net / order.totalMmk) : 0;
      paymentTotals[order.paymentMethod] += net;
      if (order.paymentMethod === 'cash') cashGross += net;
      else if (order.paymentMethod === 'credit') creditGross += net;
      else if (order.paymentMethod === 'split') {
        const splitTotal = Math.max(0, (order.splitCashMmk || 0) + (order.splitDigitalMmk || 0));
        if (splitTotal > 0) {
          const splitCashNet = Math.round(net * (order.splitCashMmk || 0) / splitTotal);
          cashGross += splitCashNet;
          digitalGross += net - splitCashNet;
        } else digitalGross += net;
      } else digitalGross += net;
      const key = order.cashierId || (order.cashierName ? `legacy-name:${order.cashierName}` : 'unassigned');
      const name = order.cashierName || 'Unassigned (legacy)';
      const cashier = byCashier.get(key) || { key, name, orders: 0, gross: 0, discounts: 0, refunds: 0, net: 0, cash: 0, digital: 0, credit: 0 };
      cashier.orders += 1;
      cashier.gross += order.totalMmk;
      cashier.discounts += order.discountMmk || 0;
      cashier.refunds += refunded;
      cashier.net += net;
      if (order.paymentMethod === 'cash') cashier.cash += net;
      else if (order.paymentMethod === 'credit') cashier.credit += net;
      else if (order.paymentMethod === 'split') {
        const splitTotal = Math.max(0, (order.splitCashMmk || 0) + (order.splitDigitalMmk || 0));
        if (splitTotal > 0) {
          const splitCashNet = Math.round(net * (order.splitCashMmk || 0) / splitTotal);
          cashier.cash += splitCashNet;
          cashier.digital += net - splitCashNet;
        } else cashier.digital += net;
      } else cashier.digital += net;
      byCashier.set(key, cashier);
      const day = order.createdAt.slice(0, 10);
      const daily = byDay.get(day) || { day, orders: 0, gross: 0, discounts: 0, refunds: 0, net: 0 };
      daily.orders += 1;
      daily.gross += order.totalMmk;
      daily.discounts += order.discountMmk || 0;
      daily.refunds += refunded;
      daily.net += net;
      byDay.set(day, daily);
    }
    return {
      count: salesOrders.length, gross, discounts, noShiftOrders, refunds, net: Math.max(0, gross - refunds), tax,
      cash: cashGross, digital: digitalGross, credit: creditGross, paymentTotals,
      byCashier: Array.from(byCashier.values()).sort((a, b) => b.net - a.net),
      byDay: Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day)),
    };
  }, [salesOrders]);

  const scopedExpenses = useMemo(
    () => expenses.filter((e) => inRange(e.createdAt)),
    [expenses, dateRange, customFrom, customTo]
  );
  const scopedCreditTx = useMemo(
    () => creditTransactions.filter((t) => inRange(t.createdAt)),
    [creditTransactions, dateRange, customFrom, customTo]
  );
  const scopedLedger = useMemo(
    () => itemLedger.filter((l) => inRange(l.createdAt)),
    [itemLedger, dateRange, customFrom, customTo]
  );

  const variantCostMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) {
      for (const v of p.variants) {
        map.set(v.id, v.costMmk);
      }
    }
    return map;
  }, [products]);

  const productCategoryMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of products) {
      map.set(p.id, p.category);
    }
    return map;
  }, [products]);

  const metrics = useMemo(() => {
    let grossBilled = 0;
    let totalRefunds = 0;
    let netTax = 0;
    let totalCogs = 0;

    const byMethod: Record<PaymentMethod, number> = {
      cash: 0,
      kbzpay: 0,
      wavepay: 0,
      card: 0,
      split: 0,
      credit: 0,
    };

    const prodMap = new Map<
      string,
      {
        productId: string;
        title: string;
        category: string;
        qtySold: number;
        qtyReturned: number;
        grossSales: number;
        refundedAmt: number;
        cogs: number;
      }
    >();

    const catMap = new Map<
      string,
      { category: string; unitsNet: number; netRevenue: number; cogs: number }
    >();

    for (const ord of scopedOrders) {
      grossBilled += ord.totalMmk;
      const ordRefunded = ord.refundedAmountMmk || 0;
      totalRefunds += ordRefunded;
      const ordNetTotal = Math.max(0, ord.totalMmk - ordRefunded);
      const netRatio = ord.totalMmk > 0 ? ordNetTotal / ord.totalMmk : 0;
      netTax += Math.round(ord.taxMmk * netRatio);
      byMethod[ord.paymentMethod] = (byMethod[ord.paymentMethod] || 0) + ordNetTotal;

      const returnedQtyByVar = new Map<string, { qty: number; restockedQty: number; amt: number }>();
      for (const ret of ord.refundedItems || []) {
        const key = `${ret.productId}::${ret.variantId}`;
        const prev = returnedQtyByVar.get(key) || { qty: 0, restockedQty: 0, amt: 0 };
        prev.qty += ret.quantity;
        if (ret.restocked) prev.restockedQty += ret.quantity;
        prev.amt += ret.amountMmk;
        returnedQtyByVar.set(key, prev);
      }

      for (const item of ord.items) {
        const unitCost = variantCostMap.get(item.variantId) ?? Math.round(item.unitPriceMmk * 0.6);
        const retInfo = returnedQtyByVar.get(`${item.productId}::${item.variantId}`);
        const restockedQty = retInfo?.restockedQty || 0;
        const netCogsQty = Math.max(0, item.quantity - restockedQty);
        const lineCogs = unitCost * netCogsQty;
        totalCogs += lineCogs;

        const category = productCategoryMap.get(item.productId) || 'General';
        const prevProd = prodMap.get(item.productId) || {
          productId: item.productId,
          title: item.title,
          category,
          qtySold: 0,
          qtyReturned: 0,
          grossSales: 0,
          refundedAmt: 0,
          cogs: 0,
        };
        prevProd.qtySold += item.quantity;
        prevProd.qtyReturned += retInfo?.qty || 0;
        prevProd.grossSales += item.totalMmk;
        prevProd.refundedAmt += retInfo?.amt || 0;
        prevProd.cogs += lineCogs;
        prodMap.set(item.productId, prevProd);

        const prevCat = catMap.get(category) || {
          category,
          unitsNet: 0,
          netRevenue: 0,
          cogs: 0,
        };
        prevCat.unitsNet += Math.max(0, item.quantity - (retInfo?.qty || 0));
        prevCat.netRevenue += Math.max(0, item.totalMmk - (retInfo?.amt || 0));
        prevCat.cogs += lineCogs;
        catMap.set(category, prevCat);
      }
    }

    const netRevenue = Math.max(0, grossBilled - totalRefunds);
    const netSalesExclTax = Math.max(0, netRevenue - netTax);
    const totalExpenses = scopedExpenses.reduce((acc, e) => acc + e.amountMmk, 0);
    const grossProfit = netSalesExclTax - totalCogs;
    const netProfit = grossProfit - totalExpenses;

    const productPerformance = Array.from(prodMap.values())
      .map((p) => {
        const netQty = Math.max(0, p.qtySold - p.qtyReturned);
        const netRev = Math.max(0, p.grossSales - p.refundedAmt);
        const profit = netRev - p.cogs;
        const marginPct = netRev > 0 ? Math.round((profit / netRev) * 100) : 0;
        return { ...p, netQty, netRev, profit, marginPct };
      })
      .sort((a, b) => b.netRev - a.netRev);

    const categorySummary = Array.from(catMap.values()).sort(
      (a, b) => b.netRevenue - a.netRevenue
    );

    const activeOrderCount = scopedOrders.filter((o) => o.status !== 'refunded').length;

    return {
      orderCount: scopedOrders.length,
      activeOrderCount,
      grossBilled,
      totalRefunds,
      netRevenue,
      netSalesExclTax,
      netTax,
      totalCogs,
      grossProfit,
      totalExpenses,
      netProfit,
      avgOrder: activeOrderCount > 0 ? Math.round(netRevenue / activeOrderCount) : 0,
      byMethod,
      productPerformance,
      topProducts: productPerformance.slice(0, 5),
      categorySummary,
    };
  }, [scopedOrders, scopedExpenses, variantCostMap, productCategoryMap]);

  const refundStats = useMemo(() => {
    const refundedOrders = scopedOrders.filter(
      (o) =>
        (o.refundedAmountMmk || 0) > 0 ||
        o.status === 'refunded' ||
        o.status === 'partial_refund' ||
        o.status === 'exchanged'
    );
    let totalAmount = 0;
    let restockedUnits = 0;
    let damagedUnits = 0;
    let cashRefund = 0;
    let digitalRefund = 0;
    let creditOffsetRefund = 0;

    for (const o of refundedOrders) {
      const amt = o.refundedAmountMmk ?? o.totalMmk;
      totalAmount += amt;
      if (o.refundSettlement === 'digital') digitalRefund += amt;
      else if (o.refundSettlement === 'credit_offset') creditOffsetRefund += amt;
      else cashRefund += amt;

      for (const r of o.refundedItems || []) {
        if (r.restocked) restockedUnits += r.quantity;
        else damagedUnits += r.quantity;
      }
    }
    return {
      refundedOrders,
      totalAmount,
      restockedUnits,
      damagedUnits,
      cashRefund,
      digitalRefund,
      creditOffsetRefund,
    };
  }, [scopedOrders]);

  const creditStats = useMemo(() => {
    const totalReceivable = customers.reduce((s, c) => s + c.creditBalanceMmk, 0);
    const owingCustomers = customers
      .filter((c) => c.creditBalanceMmk > 0)
      .sort((a, b) => b.creditBalanceMmk - a.creditBalanceMmk);
    const chargedInPeriod = scopedCreditTx
      .filter((t) => t.type === 'credit_sale')
      .reduce((s, t) => s + t.amountMmk, 0);
    const collectedInPeriod = scopedCreditTx
      .filter((t) => t.type === 'repayment' || t.type === 'refund_offset')
      .reduce((s, t) => s + t.amountMmk, 0);
    return { totalReceivable, owingCustomers, chargedInPeriod, collectedInPeriod };
  }, [customers, scopedCreditTx]);

  const inventoryStats = useMemo(() => {
    let skuCount = 0;
    let totalUnits = 0;
    let totalCostVal = 0;
    let totalRetailVal = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let expiringCount = 0;

    const skuRows: Array<{
      productId: string;
      title: string;
      variantTitle: string;
      sku: string;
      category: string;
      qty: number;
      costMmk: number;
      priceMmk: number;
      costVal: number;
      retailVal: number;
      expiryDate?: string;
      state: 'out' | 'low' | 'healthy';
    }> = [];

    for (const p of products) {
      const isExp = Boolean(p.expiryDate && daysUntil(p.expiryDate) <= 30);
      if (isExp) expiringCount += 1;
      for (const v of p.variants) {
        skuCount += 1;
        totalUnits += v.inventoryQty;
        const costVal = v.inventoryQty * v.costMmk;
        const retailVal = v.inventoryQty * v.priceMmk;
        totalCostVal += costVal;
        totalRetailVal += retailVal;
        const state: 'out' | 'low' | 'healthy' =
          v.inventoryQty <= 0
            ? 'out'
            : v.inventoryQty <= v.lowStockThreshold
            ? 'low'
            : 'healthy';
        if (state === 'out') outOfStockCount += 1;
        else if (state === 'low') lowStockCount += 1;

        skuRows.push({
          productId: p.id,
          title: p.title,
          variantTitle: v.title,
          sku: v.sku,
          category: p.category,
          qty: v.inventoryQty,
          costMmk: v.costMmk,
          priceMmk: v.priceMmk,
          costVal,
          retailVal,
          expiryDate: p.expiryDate,
          state,
        });
      }
    }

    return {
      skuCount,
      totalUnits,
      totalCostVal,
      totalRetailVal,
      potentialMargin: totalRetailVal - totalCostVal,
      lowStockCount,
      outOfStockCount,
      expiringCount,
      skuRows: skuRows.sort((a, b) => b.retailVal - a.retailVal),
    };
  }, [products]);

  const exportCsv = (filename: string, headers: string[], rows: Array<Array<string | number>>) => {
    const esc = (v: string | number) => {
      const s = String(v ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    };
    const csv = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportActiveReportCsv = () => {
    const slug = tenant.name.toLowerCase().replace(/\s+/g, '-');
    if (reportTab === 'sales') {
      exportCsv(
        `${slug}-sales-detail-report.csv`,
        ['Order ID', 'Date', 'Cashier', 'Cashier ID', 'Shift ID', 'Shift Status', 'Customer', 'Payment', 'Status', 'Subtotal MMK', 'Discount MMK', 'Tax MMK', 'Gross MMK', 'Refunded MMK', 'Net MMK'],
        salesOrders.map((o) => [
          o.displayId, o.createdAt, o.cashierName || 'Unassigned (legacy)', o.cashierId || '', o.shiftId || '', o.shiftId ? 'Shift assigned' : 'No shift',
          o.customerName, o.paymentMethod, o.status, o.subtotalMmk, o.discountMmk, o.taxMmk,
          o.totalMmk, Math.min(o.totalMmk, Math.max(0, o.refundedAmountMmk || 0)),
          Math.max(0, o.totalMmk - (o.refundedAmountMmk || 0)),
        ])
      );
      return;
    }

    if (reportTab === 'products') {
      const headers = canViewCost
        ? ['Product', 'Category', 'Sold Qty', 'Returned Qty', 'Net Qty', 'Gross Sales MMK', 'Refunds MMK', 'Net Sales MMK', 'COGS MMK', 'Profit MMK', 'Margin %']
        : ['Product', 'Category', 'Sold Qty', 'Returned Qty', 'Net Qty', 'Gross Sales MMK', 'Refunds MMK', 'Net Sales MMK'];
      exportCsv(
        `${slug}-product-profit-report.csv`,
        headers,
        metrics.productPerformance.map((p) =>
          canViewCost
            ? [p.title, p.category, p.qtySold, p.qtyReturned, p.netQty, p.grossSales, p.refundedAmt, p.netRev, p.cogs, p.profit, p.marginPct]
            : [p.title, p.category, p.qtySold, p.qtyReturned, p.netQty, p.grossSales, p.refundedAmt, p.netRev]
        )
      );
      return;
    }

    if (reportTab === 'refunds') {
      exportCsv(
        `${slug}-refunds-report.csv`,
        ['Order ID', 'Date', 'Customer', 'Status', 'Settlement', 'Refunded MMK', 'Reason', 'Staff'],
        refundStats.refundedOrders.map((o) => [
          o.displayId,
          o.refundedAt || o.createdAt,
          o.customerName,
          o.status,
          o.refundSettlement || 'cash',
          o.refundedAmountMmk ?? o.totalMmk,
          o.refundReason || '',
          o.refundedBy || '',
        ])
      );
      return;
    }

    if (reportTab === 'credit') {
      exportCsv(
        `${slug}-credit-report.csv`,
        ['Date', 'Customer', 'Type', 'Order Ref', 'Channel', 'Amount MMK', 'Balance After MMK', 'Staff', 'Note'],
        scopedCreditTx.map((t) => [
          t.createdAt,
          t.customerName,
          t.type,
          t.orderDisplayId || '',
          t.paymentChannel || '',
          t.amountMmk,
          t.balanceAfterMmk,
          t.recordedBy,
          t.note,
        ])
      );
      return;
    }

    if (reportTab === 'inventory') {
      exportCsv(
        `${slug}-inventory-valuation.csv`,
        canViewCost
          ? ['SKU', 'Product', 'Variant', 'Category', 'Stock Qty', 'Unit Cost MMK', 'Unit Price MMK', 'Cost Value MMK', 'Retail Value MMK', 'Expiry']
          : ['SKU', 'Product', 'Variant', 'Category', 'Stock Qty', 'Unit Price MMK', 'Retail Value MMK', 'Expiry'],
        inventoryStats.skuRows.map((r) =>
          canViewCost
            ? [r.sku, r.title, r.variantTitle, r.category, r.qty, r.costMmk, r.priceMmk, r.costVal, r.retailVal, r.expiryDate || '']
            : [r.sku, r.title, r.variantTitle, r.category, r.qty, r.priceMmk, r.retailVal, r.expiryDate || '']
        )
      );
      return;
    }

    exportCsv(
      `${slug}-sales-pnl-report.csv`,
      ['Order ID', 'Date', 'Customer', 'Payment', 'Status', 'Subtotal', 'Discount', 'Tax', 'Total MMK', 'Refunded MMK', 'Net MMK'],
      scopedOrders.map((o) => [
        o.displayId,
        o.createdAt,
        o.customerName,
        o.paymentMethod,
        o.status,
        o.subtotalMmk,
        o.discountMmk,
        o.taxMmk,
        o.totalMmk,
        o.refundedAmountMmk || 0,
        Math.max(0, o.totalMmk - (o.refundedAmountMmk || 0)),
      ])
    );
  };

  const handlePrintReport = () => {
    const previousTitle = document.title;
    const cleanup = () => {
      document.body.classList.remove('report-print-mode');
      document.title = previousTitle;
    };

    document.title = `Akt_MM Report - ${tenant.name}`;
    document.body.classList.add('report-print-mode');
    window.addEventListener('afterprint', cleanup, { once: true });

    try {
      window.print();
    } catch (error) {
      window.removeEventListener('afterprint', cleanup);
      cleanup();
      throw error;
    }
  };

  return (
    <div id="business-report-print" className="space-y-5">
      <div className="hidden print:block mb-4 border-b border-slate-300 pb-3">
        <div className="font-display text-xl font-bold text-slate-900">Akt_MM_+959267772367</div>
        <div className="mt-1 text-sm font-semibold text-slate-700">{copy.shiftsTitle} · {tenant.name}</div>
        <div className="mt-1 text-xs text-slate-500">Printed {formatShortDate(new Date().toISOString())}</div>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{copy.shiftsTitle}</h2>
          <p className="text-xs text-slate-500">
            Multi-report analytics, P&amp;L, refunds, receivables, stock valuation &amp; shifts for{' '}
            {tenant.name}
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: '7d', label: '7 Days' },
                { id: '30d', label: '30 Days' },
                { id: 'all', label: 'All Time' },
                { id: 'custom', label: 'Custom' },
              ] as const
            ).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setDateRange(r.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                  dateRange === r.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          {dateRange === 'custom' && (
            <div className="flex items-center gap-1.5 text-xs">
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
              />
            </div>
          )}

          <button
            type="button"
            onClick={handleExportActiveReportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{copy.exportCsv}</span>
          </button>

          <button
            type="button"
            onClick={handlePrintReport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Print Report</span>
          </button>
        </div>
      </div>

      {/* Report Center Tabs */}
      <div className="no-print flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-3">
        {(
          [
            { id: 'sales', label: 'Sales Report', icon: BarChart3 },
            { id: 'overview', label: copy.reportsTabOverview, icon: BarChart3 },
            { id: 'products', label: copy.reportsTabProducts, icon: Boxes },
            { id: 'refunds', label: `${copy.reportsTabRefunds} (${refundStats.refundedOrders.length})`, icon: RotateCcw },
            { id: 'credit', label: `${copy.reportsTabCredit} (${creditStats.owingCustomers.length})`, icon: Wallet },
            { id: 'inventory', label: copy.reportsTabInventory, icon: BookOpen },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = reportTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setReportTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                active
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* SALES REPORT: cashier accountability and daily sales */}
      {reportTab === 'sales' && (
        <div className="space-y-5">
          <div className="no-print flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-4">
            {isCashierView ? (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800" aria-label="My Sales filter">
                My Sales · {currentCashierName || 'Signed-in cashier'}
              </div>
            ) : (
              <>
                <label className="text-xs font-medium text-slate-600">Cashier</label>
                <select value={cashierFilter} onChange={(e) => setCashierFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
                  <option value="all">All Cashiers</option>
                  {cashierOptions.map((cashier) => <option key={cashier.id} value={cashier.id}>{cashier.name}</option>)}
                </select>
              </>
            )}
            <label className="text-xs font-medium text-slate-600">Payment</label>
            <select value={paymentFilter} onChange={(e) => setPaymentFilter(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
              <option value="all">All Methods</option>
              <option value="cash">Cash</option><option value="kbzpay">KBZPay</option><option value="wavepay">WavePay</option>
              <option value="card">Card / MPU</option><option value="split">Split</option><option value="credit">Credit</option>
            </select>
            <input value={orderSearch} onChange={(e) => setOrderSearch(e.target.value)} placeholder="Search order, customer, cashier or item" className="min-w-[220px] flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs" />
            <button type="button" onClick={() => { setCashierFilter('all'); setPaymentFilter('all'); setOrderSearch(''); setDateRange('all'); }} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium">Reset</button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {[
              ['Orders', String(salesSummary.count)],
              ['Gross Sales', formatMmk(salesSummary.gross)],
              ['Discounts', formatMmk(salesSummary.discounts)],
              ['Refunds', formatMmk(salesSummary.refunds)],
              ['Net Sales', formatMmk(salesSummary.net)],
              ['Sales without Shift', String(salesSummary.noShiftOrders)],
              ['Cash / Digital / Credit', `${formatMmk(salesSummary.cash)} / ${formatMmk(salesSummary.digital)} / ${formatMmk(salesSummary.credit)}`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">{label}</div>
                <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900">{value}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">Sales by Cashier</h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500"><tr><th className="p-2">Cashier</th><th className="p-2 text-right">Orders</th><th className="p-2 text-right">Gross</th><th className="p-2 text-right">Discount</th><th className="p-2 text-right">Refunds</th><th className="p-2 text-right">Net Sales</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {salesSummary.byCashier.length === 0 ? <tr><td colSpan={6} className="p-6 text-center text-slate-500">No sales in selected period.</td></tr> : salesSummary.byCashier.map((row) => (
                      <tr key={row.key}><td className="p-2 font-medium">{row.name}</td><td className="p-2 text-right tabular-nums">{row.orders}</td><td className="p-2 text-right tabular-nums">{formatMmk(row.gross)}</td><td className="p-2 text-right tabular-nums">{formatMmk(row.discounts)}</td><td className="p-2 text-right tabular-nums text-red-600">{formatMmk(row.refunds)}</td><td className="p-2 text-right font-semibold tabular-nums">{formatMmk(row.net)}</td></tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-[10px] text-amber-700">Orders without saved cashier identity are shown as Unassigned (legacy), never guessed.</p>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">Daily Sales Trend</h3>
              <div className="mt-3 space-y-2">
                {salesSummary.byDay.slice(-14).map((row) => {
                  const width = salesSummary.net > 0 ? Math.max(2, row.net / Math.max(...salesSummary.byDay.map((d) => d.net), 1) * 100) : 0;
                  return <div key={row.day} className="grid grid-cols-[84px_1fr_auto] items-center gap-2 text-xs"><span className="text-slate-500">{row.day}</span><div className="h-2 overflow-hidden rounded bg-slate-100"><div className="h-full rounded bg-blue-700" style={{ width: `${width}%` }} /></div><span className="text-right"><span className="block font-mono tabular-nums">{formatMmk(row.net)}</span><span className="block text-[10px] text-amber-700">Discount {formatMmk(row.discounts)}</span></span></div>;
                })}
                {salesSummary.byDay.length === 0 && <p className="text-xs text-slate-500">No sales in selected period.</p>}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5"><h3 className="text-sm font-semibold text-slate-900">Order-by-Order Sales Detail</h3><p className="mt-1 text-xs text-slate-500">Date range, cashier, payment and search filters apply to this table and CSV export.</p></div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500"><tr><th className="p-3">Date / Time</th><th className="p-3">Order</th><th className="p-3">Cashier</th><th className="p-3">Customer</th><th className="p-3">Payment</th><th className="p-3">Shift</th><th className="p-3 text-right">Discount</th><th className="p-3 text-right">Gross</th><th className="p-3 text-right">Refund</th><th className="p-3 text-right">Net</th><th className="p-3">Status</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {salesOrders.length === 0 ? <tr><td colSpan={11} className="p-8 text-center text-slate-500">No matching sales records.</td></tr> : [...salesOrders].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).map((o) => (
                    <tr key={o.id} className="hover:bg-slate-50"><td className="p-3 whitespace-nowrap">{formatShortDate(o.createdAt)} {formatTimeShort(o.createdAt)}</td><td className="p-3 font-semibold">{o.displayId}</td><td className="p-3">{o.cashierName || <span className="text-amber-700">Unassigned (legacy)</span>}</td><td className="p-3">{o.customerName}</td><td className="p-3 capitalize">{o.paymentMethod.replace('_',' ')}</td><td className="p-3">{o.shiftId ? 'Assigned' : <span className="text-amber-700">No shift</span>}</td><td className="p-3 text-right tabular-nums">{formatMmk(o.discountMmk || 0)}</td><td className="p-3 text-right tabular-nums">{formatMmk(o.totalMmk)}</td><td className="p-3 text-right tabular-nums text-red-600">{formatMmk(o.refundedAmountMmk || 0)}</td><td className="p-3 text-right font-semibold tabular-nums">{formatMmk(Math.max(0,o.totalMmk-(o.refundedAmountMmk||0)))}</td><td className="p-3 capitalize">{o.status.replace('_',' ')}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: P&L, Payment Channels, Shifts & Expenses */}
      {reportTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Net Sales (After Refunds, Excl. Tax)</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {formatMmk(metrics.netSalesExclTax)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {metrics.orderCount} orders · Refunds {formatMmk(metrics.totalRefunds)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Discounts Given</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700">
                {formatMmk(scopedOrders.reduce((sum, order) => sum + (order.discountMmk || 0), 0))}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Total discounts on sales in selected period</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Tax Collected (After Refunds)</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {formatMmk(metrics.netTax)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Shown separately; excluded from profit</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Gross Receipts (After Refunds, Incl. Tax)</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {formatMmk(metrics.netRevenue)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Net sales + tax collected</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{copy.cogsLabel}</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {canViewCost ? formatMmk(metrics.totalCogs) : 'Hidden'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Net sales excl. tax: {formatMmk(metrics.netSalesExclTax)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{copy.totalExpenses}</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700">
                {formatMmk(metrics.totalExpenses)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {scopedExpenses.length} recorded cash-outs
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">{copy.netProfit}</div>
              <div
                className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                  metrics.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'
                }`}
              >
                {canViewCost ? formatMmk(metrics.netProfit) : 'Hidden'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                After refunds, COGS, tax &amp; expenses
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Cash Drawer Control */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
              <h3 className="text-sm font-semibold text-slate-900">
                {openShift ? 'Close Active Cash Drawer Shift' : 'Open Your Cash Drawer Shift'}
              </h3>
              {!openShift && (
                <p className="mt-1 text-xs text-slate-500">
                  Each signed-in cashier opens their own shift. A Store Owner or Manager can open a shift for their own account, but cannot open it on behalf of another cashier.
                </p>
              )}
              {shiftActionError && (
                <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {shiftActionError}
                </div>
              )}

              {openShift ? (
                <div className="mt-4 space-y-3 text-xs">
                  <div className="space-y-2 rounded-lg bg-slate-50 p-3.5">
                    <div className="flex justify-between">
                      <span className="text-slate-600">Cashier</span>
                      <span className="font-semibold text-slate-900">{openShift.cashierName}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Opening Float</span>
                      <span className="font-mono tabular-nums">{formatMmk(openShift.openingCashMmk)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Cash Sales (incl. upfront)</span>
                      <span className="font-mono tabular-nums">{formatMmk(openShift.cashSalesMmk)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Digital Sales (KBZ/Wave/Card)</span>
                      <span className="font-mono tabular-nums">{formatMmk(openShift.digitalSalesMmk)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Credit Tab Sales</span>
                      <span className="font-mono tabular-nums text-amber-700">
                        {formatMmk(openShift.creditSalesMmk || 0)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Credit Cash Collected</span>
                      <span className="font-mono tabular-nums text-emerald-700">
                        +{formatMmk(openShift.creditCollectedCashMmk || 0)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Cash Refunds Paid Out</span>
                      <span className="font-mono tabular-nums text-red-600">
                        -{formatMmk(openShift.refundCashMmk || 0)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-slate-200 pt-2 font-semibold text-slate-900">
                      <span>Expected Cash in Drawer</span>
                      <span className="font-mono tabular-nums">{formatMmk(openShift.expectedCashMmk)}</span>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block font-medium text-slate-700">Counted Actual Cash (MMK)</label>
                    <input
                      type="number"
                      min={0}
                      value={actualCash}
                      onChange={(e) => setActualCash(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setShiftActionError(null);
                      try {
                        await onCloseShift(openShift.id, Number(actualCash) || 0);
                      } catch (error) {
                        setShiftActionError(error instanceof Error ? error.message : 'Unable to close your shift.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    {busy ? 'Closing...' : 'Reconcile & Close Shift'}
                  </button>
                </div>
              ) : (
                <div className="mt-4 space-y-3 text-xs">
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">Cashier (signed-in account)</label>
                    <input
                      type="text"
                      value={cashierName}
                      readOnly
                      aria-readonly="true"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">Opening Cash Float (MMK)</label>
                    <input
                      type="number"
                      min={0}
                      value={openingCash}
                      onChange={(e) => setOpeningCash(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setShiftActionError(null);
                      try {
                        await onOpenShift(cashierName, Number(openingCash) || 0);
                      } catch (error) {
                        setShiftActionError(error instanceof Error ? error.message : 'Unable to open your shift.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-800"
                  >
                    {busy ? 'Opening...' : 'Open Cash Drawer Shift'}
                  </button>
                </div>
              )}
            </div>

            {/* Payment Channel Breakdown + Top Products */}
            <div className="space-y-5 lg:col-span-7">
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-semibold text-slate-900">
                  Net Payment Channel Breakdown (After Refunds)
                </h3>
                <div className="mt-4 space-y-3 text-xs">
                  {(
                    [
                      ['Cash Drawer', metrics.byMethod.cash],
                      ['KBZPay QR', metrics.byMethod.kbzpay],
                      ['WavePay', metrics.byMethod.wavepay],
                      ['Card / MPU', metrics.byMethod.card],
                      ['Split Tender', metrics.byMethod.split],
                      ['Credit Tab', metrics.byMethod.credit],
                    ] as const
                  ).map(([label, amount]) => {
                    const pct =
                      metrics.netRevenue > 0 ? Math.round((amount / metrics.netRevenue) * 100) : 0;
                    return (
                      <div key={label} className="space-y-1">
                        <div className="flex justify-between">
                          <span className="font-medium text-slate-700">{label}</span>
                          <span className="font-mono tabular-nums text-slate-900">
                            {formatMmk(amount)} · {pct}%
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                          <div className="h-full bg-blue-700" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-semibold text-slate-900">Top Selling Products</h3>
                {metrics.topProducts.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-500">No sales recorded in selected range.</p>
                ) : (
                  <div className="mt-3 divide-y divide-slate-100 text-xs">
                    {metrics.topProducts.map((tp, idx) => (
                      <div key={tp.productId} className="flex items-center justify-between py-2">
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono text-[11px] text-slate-400">0{idx + 1}.</span>
                          <span className="font-medium text-slate-900">{tp.title}</span>
                        </div>
                        <div className="font-mono tabular-nums text-slate-700">
                          {tp.netQty} net sold ·{' '}
                          <span className="font-semibold text-slate-900">{formatMmk(tp.netRev)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Operating Expenses / Cash-Out Ledger */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Operating Expenses &amp; Cash-Out Ledger
                </h3>
                <p className="text-xs text-slate-500">
                  Track daily store spending and optional cash drawer payouts
                </p>
              </div>
              {canManageExpenses && (
                <button
                  type="button"
                  onClick={() => setShowExpenseModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{copy.logExpense}</span>
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Description</th>
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3">Recorded By</th>
                    <th className="px-4 py-3">Funding Source</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    {canManageExpenses && <th className="px-4 py-3 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {scopedExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        No operating expenses recorded for this period.
                      </td>
                    </tr>
                  ) : (
                    scopedExpenses.map((exp) => (
                      <tr key={exp.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{exp.title}</div>
                          <div className="text-[11px] text-slate-500">
                            {formatShortDate(exp.createdAt)} · {formatTimeShort(exp.createdAt)}
                          </div>
                        </td>
                        <td className="px-4 py-3 capitalize text-slate-600">{exp.category}</td>
                        <td className="px-4 py-3 text-slate-600">{exp.recordedBy}</td>
                        <td className="px-4 py-3 text-slate-600">
                          {exp.paidFromCashDrawer ? 'Cash Drawer Deducted' : 'Bank / Petty Cash'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-red-700">
                          -{formatMmk(exp.amountMmk)}
                        </td>
                        {canManageExpenses && (
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => { setExpenseDeleteTarget(exp); setExpenseDeleteText(''); setExpenseDeleteError(null); }}
                              className="rounded border border-slate-200 p-1 text-slate-400 hover:text-red-600"
                              aria-label="Delete expense"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Shift Audit History */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">Shift Audit History</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Cashier</th>
                    <th className="px-4 py-3">Opened</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Orders</th>
                    <th className="px-4 py-3 text-right">Expected Cash</th>
                    <th className="px-4 py-3 text-right">Actual Cash</th>
                    <th className="px-4 py-3 text-right">Variance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shifts.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-medium text-slate-900">{s.cashierName}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {formatShortDate(s.openedAt)} · {formatTimeShort(s.openedAt)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-medium capitalize ${
                            s.status === 'open' ? 'text-emerald-700' : 'text-slate-600'
                          }`}
                        >
                          {s.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{s.orderCount}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatMmk(s.expectedCashMmk)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {s.actualCashMmk !== undefined ? formatMmk(s.actualCashMmk) : '—'}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums ${
                          s.varianceMmk === undefined
                            ? 'text-slate-400'
                            : s.varianceMmk === 0
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {s.varianceMmk !== undefined ? formatMmk(s.varianceMmk) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Product & Category Profit Report */}
      {reportTab === 'products' && (
        <div className="space-y-5">
          {metrics.categorySummary.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {metrics.categorySummary.map((cat) => (
                <div key={cat.category} className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs font-medium text-slate-500">{cat.category}</div>
                  <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900">
                    {formatMmk(cat.netRevenue)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {cat.unitsNet} net units
                    {canViewCost ? ` · Profit ${formatMmk(cat.netRevenue - cat.cogs)}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Item-by-Item Sales &amp; Profit Report
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Product</th>
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3 text-right">Sold</th>
                    <th className="px-4 py-3 text-right">Returned</th>
                    <th className="px-4 py-3 text-right">Net Qty</th>
                    <th className="px-4 py-3 text-right">Net Sales</th>
                    {canViewCost && <th className="px-4 py-3 text-right">COGS</th>}
                    {canViewCost && <th className="px-4 py-3 text-right">Gross Profit</th>}
                    {canViewCost && <th className="px-4 py-3 text-right">Margin</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.productPerformance.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                        No product sales in selected date range.
                      </td>
                    </tr>
                  ) : (
                    metrics.productPerformance.map((p) => (
                      <tr key={p.productId} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-semibold text-slate-900">{p.title}</td>
                        <td className="px-4 py-3 text-slate-600">{p.category}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{p.qtySold}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700">
                          {p.qtyReturned}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                          {p.netQty}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatMmk(p.netRev)}
                        </td>
                        {canViewCost && (
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
                            {formatMmk(p.cogs)}
                          </td>
                        )}
                        {canViewCost && (
                          <td
                            className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                              p.profit >= 0 ? 'text-emerald-700' : 'text-red-600'
                            }`}
                          >
                            {formatMmk(p.profit)}
                          </td>
                        )}
                        {canViewCost && (
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                            {p.marginPct}%
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Refunds & Returns Report */}
      {reportTab === 'refunds' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Total Refunded Amount</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-red-700">
                {formatMmk(refundStats.totalAmount)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Across {refundStats.refundedOrders.length} orders
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Items Restocked vs Damaged</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {refundStats.restockedUnits} / {refundStats.damagedUnits}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Restocked into stock / damaged write-off
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Cash &amp; Digital Payouts</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900">
                {formatMmk(refundStats.cashRefund)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Digital: {formatMmk(refundStats.digitalRefund)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Credit Tab Offsets</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-blue-700">
                {formatMmk(refundStats.creditOffsetRefund)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Applied to customer tabs</div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Refunds, Partial Returns &amp; Exchanges Log
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Order Ref</th>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">Returned Items</th>
                    <th className="px-4 py-3">Settlement &amp; Reason</th>
                    <th className="px-4 py-3 text-right">Refunded MMK</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {refundStats.refundedOrders.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                        No refunds or exchanges recorded in this period.
                      </td>
                    </tr>
                  ) : (
                    refundStats.refundedOrders.map((o) => (
                      <tr key={o.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-mono font-semibold text-slate-900">{o.displayId}</div>
                          <div className="text-[11px] text-slate-400">
                            {formatShortDate(o.refundedAt || o.createdAt)} ·{' '}
                            {formatTimeShort(o.refundedAt || o.createdAt)}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-700">{o.customerName}</td>
                        <td className="px-4 py-3 capitalize font-medium text-amber-700">
                          {o.status.replace('_', ' ')}
                        </td>
                        <td className="px-4 py-3 text-[11px] text-slate-600">
                          {o.refundedItems && o.refundedItems.length > 0
                            ? o.refundedItems
                                .map(
                                  (r) =>
                                    `${r.quantity}× ${r.title} (${
                                      r.restocked ? 'restocked' : 'damaged'
                                    })`
                                )
                                .join(', ')
                            : `${o.items.length} line item(s)`}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-800 capitalize">
                            {(o.refundSettlement || 'cash').replace('_', ' ')}
                            {o.refundedBy ? ` · By ${o.refundedBy}` : ''}
                          </div>
                          <div className="text-[11px] text-slate-500">{o.refundReason || '—'}</div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-red-700">
                          -{formatMmk(o.refundedAmountMmk ?? o.totalMmk)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Customer Credit & Receivables Report */}
      {reportTab === 'credit' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Total Outstanding Receivables</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700">
                {formatMmk(creditStats.totalReceivable)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {creditStats.owingCustomers.length} customer(s) with credit due
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Credit Issued (Period)</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {formatMmk(creditStats.chargedInPeriod)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">New credit charges</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Repayments &amp; Offsets (Period)</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700">
                {formatMmk(creditStats.collectedInPeriod)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Collected in selected range</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Net Credit Movement</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {formatMmk(creditStats.chargedInPeriod - creditStats.collectedInPeriod)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Issued minus collected</div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Customer Receivables Aging &amp; Credit Limits
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Phone</th>
                    <th className="px-4 py-3 text-right">Credit Limit</th>
                    <th className="px-4 py-3 text-right">Balance Due</th>
                    <th className="px-4 py-3 text-right">Limit Used</th>
                    <th className="px-4 py-3">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {creditStats.owingCustomers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        All customer credit balances are settled (0 Ks outstanding).
                      </td>
                    </tr>
                  ) : (
                    creditStats.owingCustomers.map((c) => {
                      const pct =
                        c.creditLimitMmk && c.creditLimitMmk > 0
                          ? Math.round((c.creditBalanceMmk / c.creditLimitMmk) * 100)
                          : null;
                      return (
                        <tr key={c.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-semibold text-slate-900">{c.name}</td>
                          <td className="px-4 py-3 font-mono text-slate-700">{c.phone}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
                            {c.creditLimitMmk ? formatMmk(c.creditLimitMmk) : 'No Limit'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-amber-700">
                            {formatMmk(c.creditBalanceMmk)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            {pct !== null ? `${pct}%` : '—'}
                          </td>
                          <td className="px-4 py-3 text-slate-500">{c.notes || '—'}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Credit Ledger Movements ({scopedCreditTx.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3 text-right">Balance After</th>
                    <th className="px-4 py-3">Staff &amp; Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {scopedCreditTx.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        No credit transactions in selected range.
                      </td>
                    </tr>
                  ) : (
                    scopedCreditTx.slice(0, 50).map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                          {formatShortDate(t.createdAt)} · {formatTimeShort(t.createdAt)}
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900">{t.customerName}</td>
                        <td className="px-4 py-3 capitalize font-medium text-slate-700">
                          {t.type.replace('_', ' ')}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                          {formatMmk(t.amountMmk)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
                          {formatMmk(t.balanceAfterMmk)}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {t.note} · <span className="text-slate-400">{t.recordedBy}</span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Inventory Valuation & Item Ledger Summary */}
      {reportTab === 'inventory' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Total Stock On-Hand</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {inventoryStats.totalUnits.toLocaleString()}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {inventoryStats.skuCount} SKUs · {inventoryStats.lowStockCount} low ·{' '}
                {inventoryStats.outOfStockCount} out
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Stock Cost Valuation</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {canViewCost ? formatMmk(inventoryStats.totalCostVal) : 'Hidden'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">At current unit cost</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Retail Stock Value</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-blue-700">
                {formatMmk(inventoryStats.totalRetailVal)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {canViewCost
                  ? `Potential margin ${formatMmk(inventoryStats.potentialMargin)}`
                  : `${inventoryStats.expiringCount} expiring/expired`}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Stock Ledger Movements</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {scopedLedger.length}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                In selected period · {inventoryStats.expiringCount} expiring/expired products
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">SKU Inventory Valuation</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">SKU</th>
                    <th className="px-4 py-3">Product &amp; Variant</th>
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3 text-right">Qty</th>
                    {canViewCost && <th className="px-4 py-3 text-right">Cost Value</th>}
                    <th className="px-4 py-3 text-right">Retail Value</th>
                    <th className="px-4 py-3">State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inventoryStats.skuRows.map((row) => (
                    <tr key={row.sku + row.variantTitle} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">{row.sku}</td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{row.title}</div>
                        <div className="text-[11px] text-slate-500">{row.variantTitle}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{row.category}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        {row.qty}
                      </td>
                      {canViewCost && (
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                          {formatMmk(row.costVal)}
                        </td>
                      )}
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {formatMmk(row.retailVal)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-medium capitalize ${
                            row.state === 'out'
                              ? 'text-red-600'
                              : row.state === 'low'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                          }`}
                        >
                          {row.state}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Recent Cross-SKU Item Ledger Movements ({scopedLedger.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Date &amp; Time</th>
                    <th className="px-4 py-3">Product &amp; SKU</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3 text-right">Change</th>
                    <th className="px-4 py-3 text-right">Balance After</th>
                    <th className="px-4 py-3">Staff &amp; Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {scopedLedger.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        No stock ledger movements in selected period.
                      </td>
                    </tr>
                  ) : (
                    scopedLedger.slice(0, 60).map((e) => (
                      <tr key={e.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                          {formatShortDate(e.createdAt)} · {formatTimeShort(e.createdAt)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{e.productTitle}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {e.sku} · {e.variantTitle}
                          </div>
                        </td>
                        <td className="px-4 py-3 capitalize font-medium text-slate-700">
                          {e.type.replace('_', ' ')}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                            e.qtyDelta > 0
                              ? 'text-emerald-700'
                              : e.qtyDelta < 0
                              ? 'text-red-600'
                              : 'text-slate-500'
                          }`}
                        >
                          {e.qtyDelta > 0 ? `+${e.qtyDelta}` : e.qtyDelta}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900">
                          {e.balanceAfter}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {e.referenceId ? <><span className="text-[10px] font-medium text-slate-400">Reference No.: </span>{e.referenceId} · </> : ''}
                          {e.note} · <span className="text-slate-400">{e.actorName}</span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Add Expense Modal */}
      {showExpenseModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">{copy.logExpense}</h3>
              <button
                type="button"
                onClick={() => setShowExpenseModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!window.confirm(`Record expense "${expTitle}" for ${formatMmk(Number(expAmount) || 0)}? Funding source: ${expFromDrawer ? 'active cash drawer' : 'bank / petty cash'}. This will be included in expense and cash reporting.`)) return;
                setBusy(true);
                try {
                  await onCreateExpense({
                    tenantId: tenant.id,
                    category: expCategory,
                    title: expTitle,
                    amountMmk: Number(expAmount) || 0,
                    paidFromCashDrawer: expFromDrawer,
                  });
                  setExpTitle('');
                  setShowExpenseModal(false);
                } finally {
                  setBusy(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="mb-1 block font-medium text-slate-700">Expense Description</label>
                <input
                  required
                  type="text"
                  value={expTitle}
                  onChange={(e) => setExpTitle(e.target.value)}
                  placeholder="e.g. Ice block, Plastic bags, Electricity bill"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Category</label>
                  <select
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value as ExpenseCategory)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                  >
                    <option value="inventory">Stock / Supplies</option>
                    <option value="utilities">Utilities / Water / Power</option>
                    <option value="staff">Staff Meal / Allowance</option>
                    <option value="rent">Shop Rent</option>
                    <option value="other">Other Expense</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Amount (MMK)</label>
                  <input
                    required
                    type="number"
                    min={100}
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 rounded-lg bg-slate-50 p-3 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={expFromDrawer}
                  onChange={(e) => setExpFromDrawer(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>Paid directly from active Cash Drawer (updates expected shift cash)</span>
              </label>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowExpenseModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  {busy ? 'Saving...' : 'Record Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Destructive action confirmation: expense deletion */}
      {expenseDeleteTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="expense-delete-title">
          <form
            className="w-full max-w-md space-y-4 rounded-xl border border-red-200 bg-white p-5 shadow-2xl"
            onSubmit={async (e) => {
              e.preventDefault();
              if (expenseDeleteText.trim() !== 'DELETE' || expenseDeleteBusy) return;
              setExpenseDeleteBusy(true);
              setExpenseDeleteError(null);
              try {
                await onDeleteExpense(expenseDeleteTarget.id);
                setExpenseDeleteTarget(null);
                setExpenseDeleteText('');
              } catch (error) {
                setExpenseDeleteError(error instanceof Error ? error.message : 'Expense could not be deleted. Please try again.');
              } finally {
                setExpenseDeleteBusy(false);
              }
            }}
          >
            <div className="flex items-start gap-3">
              <div className="rounded-full bg-red-100 p-2 text-red-700"><Trash2 className="h-5 w-5" /></div>
              <div>
                <h3 id="expense-delete-title" className="text-base font-semibold text-red-800">Delete expense record?</h3>
                <p className="mt-1 text-sm text-slate-600">This is a destructive, audited action. Confirm the exact record before continuing.</p>
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <div className="font-semibold text-slate-900">{expenseDeleteTarget.title}</div>
              <div className="mt-1 text-slate-600">{expenseDeleteTarget.category} · {expenseDeleteTarget.recordedBy}</div>
              <div className="mt-1 font-mono font-semibold text-red-700">-{formatMmk(expenseDeleteTarget.amountMmk)}</div>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Type DELETE to confirm</label>
              <input autoFocus value={expenseDeleteText} onChange={(e) => setExpenseDeleteText(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" placeholder="DELETE" autoComplete="off" />
            </div>
            {expenseDeleteError && <p role="alert" className="text-sm text-red-700">{expenseDeleteError}</p>}
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" disabled={expenseDeleteBusy} onClick={() => { setExpenseDeleteTarget(null); setExpenseDeleteText(''); setExpenseDeleteError(null); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={expenseDeleteText.trim() !== 'DELETE' || expenseDeleteBusy} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">{expenseDeleteBusy ? 'Deleting…' : 'Confirm Delete'}</button>
            </div>
          </form>
        </div>
      )}

    </div>
  );
};
