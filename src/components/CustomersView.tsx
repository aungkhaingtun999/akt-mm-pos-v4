import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Download,
  Edit3,
  Plus,
  Printer,
  Search,
  Trash2,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { CreditTransaction, Customer, Tenant } from '../types/pos';
import type { CopyDict } from '../lib/i18n';
import { formatMmk, formatShortDate, formatTimeShort } from '../lib/format';

interface CustomersViewProps {
  tenant: Tenant;
  customers: Customer[];
  creditTransactions: CreditTransaction[];
  copy: CopyDict;
  canManageManualCredit: boolean;
  onCreateCustomer: (payload: {
    tenantId: string;
    name: string;
    phone: string;
    address?: string;
    email?: string;
    notes?: string;
    creditBalanceMmk?: number;
    creditLimitMmk?: number;
  }) => Promise<void>;
  onUpdateCustomer: (
    customerId: string,
    payload: Partial<Customer>
  ) => Promise<void>;
  onDeleteCustomer: (customerId: string) => Promise<void>;
  onRecordCredit: (
    customerId: string,
    payload: {
      type: 'repayment' | 'credit_sale' | 'manual_adjustment';
      amountMmk: number;
      deltaSign?: 1 | -1;
      paymentChannel?: 'cash' | 'kbzpay' | 'wavepay' | 'bank_transfer';
      note?: string;
    }
  ) => Promise<void>;
}

type PaymentChannel = 'cash' | 'kbzpay' | 'wavepay' | 'bank_transfer';

export const CustomersView: React.FC<CustomersViewProps> = ({
  tenant,
  customers,
  creditTransactions,
  copy,
  canManageManualCredit,
  onCreateCustomer,
  onUpdateCustomer,
  onDeleteCustomer,
  onRecordCredit,
}) => {
  const [viewTab, setViewTab] = useState<'customers' | 'ledger'>('customers');
  const [creditFilter, setCreditFilter] = useState<'all' | 'owing'>('all');
  const [search, setSearch] = useState('');

  // Add Customer Modal
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [email, setEmail] = useState('');
  const [credit, setCredit] = useState('0');
  const [creditLimit, setCreditLimit] = useState('');
  const [notes, setNotes] = useState('');
  const [editing, setEditing] = useState<Customer | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Collect Payment Modal
  const [collectTarget, setCollectTarget] = useState<Customer | null>(null);
  const [collectAmount, setCollectAmount] = useState('');
  const [collectChannel, setCollectChannel] = useState<PaymentChannel>('cash');
  const [collectNote, setCollectNote] = useState('');
  const [collectBusy, setCollectBusy] = useState(false);
  const [collectErr, setCollectErr] = useState<string | null>(null);

  // Customer Ledger Modal
  const [ledgerCustomerId, setLedgerCustomerId] = useState<string | null>(null);
  const [manualType, setManualType] = useState<'credit_sale' | 'manual_adjustment'>('credit_sale');
  const [manualSign, setManualSign] = useState<1 | -1>(1);
  const [manualAmount, setManualAmount] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualErr, setManualErr] = useState<string | null>(null);

  const ledgerCustomer = useMemo(
    () => (ledgerCustomerId ? customers.find((c) => c.id === ledgerCustomerId) || null : null),
    [customers, ledgerCustomerId]
  );

  const ledgerCustomerTx = useMemo(
    () =>
      ledgerCustomer
        ? creditTransactions.filter((t) => t.customerId === ledgerCustomer.id)
        : [],
    [creditTransactions, ledgerCustomer]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (creditFilter === 'owing' && c.creditBalanceMmk <= 0) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.notes || '').toLowerCase().includes(q)
      );
    });
  }, [customers, search, creditFilter]);

  const filteredTransactions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return creditTransactions;
    return creditTransactions.filter(
      (t) =>
        t.customerName.toLowerCase().includes(q) ||
        t.note.toLowerCase().includes(q) ||
        (t.orderDisplayId || '').toLowerCase().includes(q) ||
        t.recordedBy.toLowerCase().includes(q)
    );
  }, [creditTransactions, search]);

  const summary = useMemo(() => {
    const totalPoints = customers.reduce((s, c) => s + c.loyaltyPoints, 0);
    const totalSpent = customers.reduce((s, c) => s + c.totalSpentMmk, 0);
    const totalCredit = customers.reduce((s, c) => s + c.creditBalanceMmk, 0);
    const owingCount = customers.filter((c) => c.creditBalanceMmk > 0).length;
    const totalRepaid = creditTransactions
      .filter((t) => t.type === 'repayment')
      .reduce((s, t) => s + t.amountMmk, 0);
    return { totalPoints, totalSpent, totalCredit, owingCount, totalRepaid };
  }, [customers, creditTransactions]);

  const exportCsvFile = (filename: string, headers: string[], rows: Array<Array<string | number>>) => {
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

  const handleExportCsv = () => {
    if (viewTab === 'ledger') {
      exportCsvFile(
        `${tenant.name.toLowerCase().replace(/\s+/g, '-')}-credit-ledger.csv`,
        ['Date', 'Customer', 'Type', 'Order Ref', 'Channel', 'Amount MMK', 'Balance After MMK', 'Staff', 'Note'],
        filteredTransactions.map((t) => [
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

    exportCsvFile(
      `${tenant.name.toLowerCase().replace(/\s+/g, '-')}-customers.csv`,
      [
        'Name',
        'Phone',
        'Address',
        'Email',
        'Visits',
        'Loyalty Points',
        'Total Spent MMK',
        'Credit Balance MMK',
        'Credit Limit MMK',
        'Notes',
      ],
      filtered.map((c) => [
        c.name,
        c.phone,
        c.address || '',
        c.email || '',
        c.visitCount,
        c.loyaltyPoints,
        c.totalSpentMmk,
        c.creditBalanceMmk,
        c.creditLimitMmk || '',
        c.notes || '',
      ])
    );
  };

  const openCollectModal = (customer: Customer) => {
    setCollectTarget(customer);
    setCollectAmount(String(customer.creditBalanceMmk));
    setCollectChannel('cash');
    setCollectNote('');
    setCollectErr(null);
  };

  const handleCollectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!collectTarget) return;
    const amt = Math.round(Number(collectAmount) || 0);
    if (amt <= 0) {
      setCollectErr('Enter a valid payment amount.');
      return;
    }
    if (!window.confirm(`Record a repayment of ${formatMmk(amt)} from ${collectTarget.name} via ${collectChannel}? This will update the customer's credit ledger.`)) return;
    setCollectBusy(true);
    setCollectErr(null);
    try {
      await onRecordCredit(collectTarget.id, {
        type: 'repayment',
        amountMmk: amt,
        paymentChannel: collectChannel,
        note: collectNote.trim() || undefined,
      });
      setCollectTarget(null);
    } catch (e2) {
      setCollectErr(e2 instanceof Error ? e2.message : 'Unable to record repayment.');
    } finally {
      setCollectBusy(false);
    }
  };

  const handleManualCreditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ledgerCustomer) return;
    const amt = Math.round(Number(manualAmount) || 0);
    if (amt <= 0) {
      setManualErr('Enter a positive MMK amount.');
      return;
    }
    const direction = manualType === 'manual_adjustment' ? (manualSign === 1 ? 'increase' : 'reduce') : 'add a credit charge';
    if (!window.confirm(`Post ${direction} of ${formatMmk(amt)} for ${ledgerCustomer.name}? This creates a permanent credit ledger entry${manualNote.trim() ? ` with note: ${manualNote.trim()}` : ''}.`)) return;
    setManualBusy(true);
    setManualErr(null);
    try {
      await onRecordCredit(ledgerCustomer.id, {
        type: manualType,
        amountMmk: amt,
        deltaSign: manualType === 'manual_adjustment' ? manualSign : 1,
        note: manualNote.trim() || undefined,
      });
      setManualAmount('');
      setManualNote('');
    } catch (e2) {
      setManualErr(e2 instanceof Error ? e2.message : 'Unable to update credit ledger.');
    } finally {
      setManualBusy(false);
    }
  };

  const txTypeLabel = (type: CreditTransaction['type']) => {
    switch (type) {
      case 'credit_sale':
        return { label: 'Credit Charge', cls: 'text-amber-700', sign: '+' };
      case 'repayment':
        return { label: 'Repayment', cls: 'text-emerald-700', sign: '-' };
      case 'refund_offset':
        return { label: 'Refund Offset', cls: 'text-blue-700', sign: '-' };
      default:
        return { label: 'Adjustment', cls: 'text-slate-700', sign: '' };
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{copy.customersTitle}</h2>
          <p className="text-xs text-slate-500">
            Track loyalty points, store credit limits, repayments, and full customer credit ledgers for{' '}
            {tenant.name}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setViewTab('customers')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                viewTab === 'customers' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Customers ({customers.length})
            </button>
            <button
              type="button"
              onClick={() => setViewTab('ledger')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                viewTab === 'ledger' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              {copy.creditLedgerTitle} ({creditTransactions.length})
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{copy.exportCsv}</span>
          </button>

          <button
            type="button"
            disabled={tenant.status === 'suspended'}
            onClick={() => {
              setErr(null);
              setShowAdd(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Customer</span>
          </button>
        </div>
      </div>

      {/* Summary Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Registered Customers</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {customers.length}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Auto-enrolled on phone checkout</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Customer Spend</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {formatMmk(summary.totalSpent)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">{summary.totalPoints} active loyalty points</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Outstanding Store Credit</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700">
            {formatMmk(summary.totalCredit)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {summary.owingCount} customer{summary.owingCount === 1 ? '' : 's'} with balance due
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Collected Repayments</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700">
            {formatMmk(summary.totalRepaid)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {creditTransactions.length} total ledger entries
          </div>
        </div>
      </div>

      {viewTab === 'customers' ? (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative max-w-sm flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search customer name, phone, or notes..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setCreditFilter('all')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  creditFilter === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                All Customers
              </button>
              <button
                type="button"
                onClick={() => setCreditFilter('owing')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  creditFilter === 'owing' ? 'bg-white text-amber-800 shadow-sm' : 'text-slate-600'
                }`}
              >
                Credit Due ({summary.owingCount})
              </button>
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="p-10 text-center">
              <Users className="mx-auto h-7 w-7 text-slate-300" />
              <p className="mt-2 text-xs text-slate-500">
                No customers match your filter. Add a customer or use phone checkout at the POS.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Phone &amp; Email</th>
                    <th className="px-4 py-3 text-right">Visits</th>
                    <th className="px-4 py-3 text-right">Loyalty Pts</th>
                    <th className="px-4 py-3 text-right">Total Spent</th>
                    <th className="px-4 py-3 text-right">Credit Balance / Limit</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{c.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {c.notes || `Joined ${formatShortDate(c.createdAt)}`}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono text-slate-800">{c.phone}</div>
                        {c.email && <div className="text-[11px] text-slate-500">{c.email}</div>}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{c.visitCount}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-blue-700">
                        {c.loyaltyPoints}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {formatMmk(c.totalSpentMmk)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <div
                          className={
                            c.creditBalanceMmk > 0 ? 'font-semibold text-amber-700' : 'text-slate-400'
                          }
                        >
                          {formatMmk(c.creditBalanceMmk)}
                        </div>
                        {c.creditLimitMmk && c.creditLimitMmk > 0 ? (
                          <div className="text-[10px] text-slate-400">
                            Limit {formatMmk(c.creditLimitMmk)}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {c.creditBalanceMmk > 0 && (
                            <button
                              type="button"
                              disabled={tenant.status === 'suspended'}
                              onClick={() => openCollectModal(c)}
                              className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Wallet className="h-3 w-3" />
                              <span>{copy.collectCreditBtn}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setLedgerCustomerId(c.id);
                              setManualErr(null);
                              setManualAmount('');
                              setManualNote('');
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                          >
                            <BookOpen className="h-3 w-3" />
                            <span>Ledger</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { setErr(null); setEditing({ ...c }); }}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => { if (window.confirm(`Delete customer ${c.name}? This cannot be undone. Existing sales and credit history should be retained.`)) void onDeleteCustomer(c.id); }}
                            className="rounded border border-slate-200 p-1 text-slate-400 hover:text-red-600"
                            aria-label="Delete customer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative max-w-sm flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search customer, order ref, staff, note..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>
            <div className="text-[11px] text-slate-500">
              Showing {filteredTransactions.length} credit ledger movements
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Date &amp; Time</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Ref / Channel</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-right">Balance After</th>
                  <th className="px-4 py-3">Staff &amp; Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      No credit transactions recorded yet. Use Credit payment at the POS or collect a balance.
                    </td>
                  </tr>
                ) : (
                  filteredTransactions.map((tx) => {
                    const meta = txTypeLabel(tx.type);
                    return (
                      <tr key={tx.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                          <div>{formatShortDate(tx.createdAt)}</div>
                          <div className="text-[11px] text-slate-400">{formatTimeShort(tx.createdAt)}</div>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setLedgerCustomerId(tx.customerId)}
                            className="font-semibold text-blue-700 hover:underline text-left"
                          >
                            {tx.customerName}
                          </button>
                        </td>
                        <td className={`px-4 py-3 font-semibold ${meta.cls}`}>{meta.label}</td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-600 uppercase">
                          {tx.orderDisplayId || tx.paymentChannel || 'MANUAL'}
                        </td>
                        <td className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${meta.cls}`}>
                          {meta.sign}
                          {formatMmk(tx.amountMmk)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatMmk(tx.balanceAfterMmk)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-slate-700">{tx.note}</div>
                          <div className="text-[11px] text-slate-400">By {tx.recordedBy}</div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Collect Credit Repayment Modal */}
      {collectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {copy.collectCreditBtn} · {collectTarget.name}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Current Balance Due: {formatMmk(collectTarget.creditBalanceMmk)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCollectTarget(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCollectSubmit} className="mt-4 space-y-3 text-xs">
              <div className="flex items-center justify-between rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                <span>Outstanding Balance</span>
                <span className="font-mono font-bold tabular-nums">
                  {formatMmk(collectTarget.creditBalanceMmk)}
                </span>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium text-slate-700">Repayment Amount (MMK)</label>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setCollectAmount(String(Math.round(collectTarget.creditBalanceMmk / 2)))
                      }
                      className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                    >
                      50%
                    </button>
                    <button
                      type="button"
                      onClick={() => setCollectAmount(String(collectTarget.creditBalanceMmk))}
                      className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                    >
                      Full Balance
                    </button>
                  </div>
                </div>
                <input
                  required
                  type="number"
                  min={1}
                  max={collectTarget.creditBalanceMmk}
                  value={collectAmount}
                  onChange={(e) => setCollectAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Payment Channel</label>
                <select
                  value={collectChannel}
                  onChange={(e) => setCollectChannel(e.target.value as PaymentChannel)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900"
                >
                  <option value="cash">Cash Drawer (adds to open shift cash)</option>
                  <option value="kbzpay">KBZPay QR</option>
                  <option value="wavepay">WavePay</option>
                  <option value="bank_transfer">Bank Transfer</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Receipt / Note (Optional)</label>
                <input
                  type="text"
                  value={collectNote}
                  onChange={(e) => setCollectNote(e.target.value)}
                  placeholder="e.g. Paid partial cash at counter"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                />
              </div>

              {collectErr && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {collectErr}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setCollectTarget(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={collectBusy}
                  className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-800 disabled:bg-slate-300"
                >
                  {collectBusy ? 'Recording...' : 'Confirm Repayment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Per-Customer Credit Statement & Ledger Modal */}
      {ledgerCustomer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-4xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex flex-col gap-3 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {copy.creditLedgerTitle} · {ledgerCustomer.name}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Phone {ledgerCustomer.phone} · {ledgerCustomer.visitCount} visits ·{' '}
                  {ledgerCustomer.loyaltyPoints} loyalty pts
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {ledgerCustomer.creditBalanceMmk > 0 && (
                  <button
                    type="button"
                    disabled={tenant.status === 'suspended'}
                    onClick={() => openCollectModal(ledgerCustomer)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:bg-slate-300"
                  >
                    <Wallet className="h-3.5 w-3.5" />
                    <span>{copy.collectCreditBtn}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    exportCsvFile(
                      `${ledgerCustomer.name.toLowerCase().replace(/\s+/g, '-')}-credit-statement.csv`,
                      ['Date', 'Type', 'Ref', 'Channel', 'Amount MMK', 'Balance After MMK', 'Staff', 'Note'],
                      ledgerCustomerTx.map((t) => [
                        t.createdAt,
                        t.type,
                        t.orderDisplayId || '',
                        t.paymentChannel || '',
                        t.amountMmk,
                        t.balanceAfterMmk,
                        t.recordedBy,
                        t.note,
                      ])
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>Print</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLedgerCustomerId(null)}
                  className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Current Balance Due</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-amber-700">
                  {formatMmk(ledgerCustomer.creditBalanceMmk)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Credit Limit</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900">
                  {ledgerCustomer.creditLimitMmk ? formatMmk(ledgerCustomer.creditLimitMmk) : 'No Limit'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Total Charged</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900">
                  {formatMmk(
                    ledgerCustomerTx
                      .filter((t) => t.type === 'credit_sale')
                      .reduce((s, t) => s + t.amountMmk, 0)
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Total Repaid / Offset</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-emerald-700">
                  {formatMmk(
                    ledgerCustomerTx
                      .filter((t) => t.type === 'repayment' || t.type === 'refund_offset')
                      .reduce((s, t) => s + t.amountMmk, 0)
                  )}
                </div>
              </div>
            </div>

            {canManageManualCredit && tenant.status !== 'suspended' && (
              <form
                onSubmit={handleManualCreditSubmit}
                className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-2.5"
              >
                <div className="font-semibold text-slate-900">
                  Post Manual Credit Entry (Manager / Owner)
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <div className="sm:col-span-3">
                    <select
                      value={manualType}
                      onChange={(e) =>
                        setManualType(e.target.value as 'credit_sale' | 'manual_adjustment')
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="credit_sale">Add Credit Charge (+)</option>
                      <option value="manual_adjustment">Balance Adjustment (+/-)</option>
                    </select>
                  </div>
                  {manualType === 'manual_adjustment' && (
                    <div className="sm:col-span-2">
                      <select
                        value={String(manualSign)}
                        onChange={(e) => setManualSign(e.target.value === '-1' ? -1 : 1)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="1">Increase (+)</option>
                        <option value="-1">Reduce (-)</option>
                      </select>
                    </div>
                  )}
                  <div className={manualType === 'manual_adjustment' ? 'sm:col-span-2' : 'sm:col-span-3'}>
                    <input
                      required
                      type="number"
                      min={1}
                      value={manualAmount}
                      onChange={(e) => setManualAmount(e.target.value)}
                      placeholder="Amount MMK"
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums"
                    />
                  </div>
                  <div className={manualType === 'manual_adjustment' ? 'sm:col-span-3' : 'sm:col-span-4'}>
                    <input
                      type="text"
                      value={manualNote}
                      onChange={(e) => setManualNote(e.target.value)}
                      placeholder="Reason / Note"
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      disabled={manualBusy}
                      className="w-full rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      {manualBusy ? 'Saving...' : 'Post Entry'}
                    </button>
                  </div>
                </div>
                {manualErr && <div className="text-[11px] text-red-600">{manualErr}</div>}
              </form>
            )}

            <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Date &amp; Time</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5">Ref / Channel</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5 text-right">Balance After</th>
                    <th className="px-3 py-2.5">Staff &amp; Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ledgerCustomerTx.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-8 text-center text-slate-500">
                        No credit transactions recorded for this customer yet.
                      </td>
                    </tr>
                  ) : (
                    ledgerCustomerTx.map((tx) => {
                      const meta = txTypeLabel(tx.type);
                      return (
                        <tr key={tx.id}>
                          <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                            {formatShortDate(tx.createdAt)} · {formatTimeShort(tx.createdAt)}
                          </td>
                          <td className={`px-3 py-2.5 font-semibold ${meta.cls}`}>{meta.label}</td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600 uppercase">
                            {tx.orderDisplayId || tx.paymentChannel || 'MANUAL'}
                          </td>
                          <td className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${meta.cls}`}>
                            {meta.sign}
                            {formatMmk(tx.amountMmk)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                            {formatMmk(tx.balanceAfterMmk)}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="text-slate-800">{tx.note}</div>
                            <div className="text-[11px] text-slate-400">By {tx.recordedBy}</div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Add Customer Modal */}
      {showAdd && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">Add Customer to {tenant.name}</h3>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (Number(credit) > 0 && !window.confirm(`Create ${name} with an opening credit balance of ${formatMmk(Number(credit))}? This creates an initial customer receivable.`)) return;
                setBusy(true);
                setErr(null);
                try {
                  await onCreateCustomer({
                    tenantId: tenant.id,
                    name,
                    phone,
                    address: address.trim() || undefined,
                    email: email || undefined,
                    notes: notes || undefined,
                    creditBalanceMmk: Number(credit) || 0,
                    creditLimitMmk: Number(creditLimit) > 0 ? Number(creditLimit) : undefined,
                  });
                  setName('');
                  setPhone('');
                  setAddress('');
                  setEmail('');
                  setNotes('');
                  setCredit('0');
                  setCreditLimit('');
                  setShowAdd(false);
                } catch (e2) {
                  setErr(e2 instanceof Error ? e2.message : 'Unable to add customer.');
                } finally {
                  setBusy(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="mb-1 block font-medium text-slate-700">Customer Name</label>
                <input
                  required
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Phone</label>
                  <input
                    required
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="09-xxxxxxxxx"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Opening Credit (MMK)</label>
                  <input
                    type="number"
                    min={0}
                    value={credit}
                    onChange={(e) => setCredit(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Address (Optional)</label>
                <textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Customer address" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Credit Limit (MMK)</label>
                  <input
                    type="number"
                    min={0}
                    value={creditLimit}
                    onChange={(e) => setCreditLimit(e.target.value)}
                    placeholder="Optional e.g. 200000"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Email (Optional)</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Notes</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Preferences, VIP notes..."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                />
              </div>
              {err && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {err}
                </div>
              )}
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  {busy ? 'Saving...' : 'Save Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Customer Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">Edit Customer · {editing.name}</h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!window.confirm(`Save changes to ${editing.name}? The credit balance will be updated directly; use the customer Ledger for an audited credit adjustment instead.`)) return;
                setBusy(true);
                setErr(null);
                try {
                  await onUpdateCustomer(editing.id, {
                    name: editing.name,
                    phone: editing.phone,
                    address: editing.address,
                    email: editing.email,
                    loyaltyPoints: editing.loyaltyPoints,
                    creditBalanceMmk: editing.creditBalanceMmk,
                    creditLimitMmk: editing.creditLimitMmk || 0,
                    notes: editing.notes,
                  });
                  setEditing(null);
                } catch (error) {
                  setErr(error instanceof Error ? error.message : 'Unable to update customer.');
                } finally {
                  setBusy(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="mb-1 block font-medium text-slate-700">Name</label>
                <input
                  required
                  type="text"
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Address</label>
                <textarea rows={2} value={editing.address || ''} onChange={(e) => setEditing({ ...editing, address: e.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900" />
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Loyalty Points</label>
                  <input
                    type="number"
                    min={0}
                    value={editing.loyaltyPoints}
                    onChange={(e) =>
                      setEditing({ ...editing, loyaltyPoints: Number(e.target.value) || 0 })
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Credit Tab (MMK)</label>
                  <input
                    type="number"
                    min={0}
                    value={editing.creditBalanceMmk}
                    onChange={(e) =>
                      setEditing({ ...editing, creditBalanceMmk: Number(e.target.value) || 0 })
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Credit Limit</label>
                  <input
                    type="number"
                    min={0}
                    value={editing.creditLimitMmk || ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        creditLimitMmk: e.target.value ? Number(e.target.value) || 0 : undefined,
                      })
                    }
                    placeholder="No limit"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Notes</label>
                <input
                  type="text"
                  value={editing.notes || ''}
                  onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                />
              </div>
              {err && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">{err}</div>}
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  {busy ? 'Saving...' : 'Update Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
