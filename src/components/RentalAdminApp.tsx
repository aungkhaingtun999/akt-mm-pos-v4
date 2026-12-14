import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Link2,
  Megaphone,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  Sliders,
  Sparkles,
  Store,
  Trash2,
  X,
  Save,
} from 'lucide-react';
import type {
  AdminAuditLog,
  BusinessMode,
  PlanDefinition,
  Order,
  PlanTier,
  PlatformConfig,
  Product,
  RentalInvoice,
  StaffMember,
  Tenant,
  TenantFeatureFlags,
  TenantStatus,
} from '../types/pos';
import { PLAN_CATALOG } from '../types/pos';
import { daysUntil, formatMmk, formatShortDate, formatTimeShort } from '../lib/format';
import { describeTenantChanges, type TenantAdminUpdatePayload } from '../lib/tenant-confirmation';
import { TenantChangeConfirmDialog } from './TenantChangeConfirmDialog';

interface RentalAdminAppProps {
  tenants: Tenant[];
  plans: PlanDefinition[];
  products: Product[];
  orders: Order[];
  staff: StaffMember[];
  invoices: RentalInvoice[];
  auditLogs: AdminAuditLog[];
  platformConfig: PlatformConfig;
  onExitToStorePos: (tenantId?: string) => void;
  onCreateTenant: (payload: {
    name: string;
    city: string;
    ownerName: string;
    ownerEmail: string;
    ownerPassword?: string;
    businessMode: BusinessMode;
    planTier: PlanTier;
  }) => Promise<void>;
  onUpdateTenant: (
    tenantId: string,
    payload: TenantAdminUpdatePayload,
    confirmationText: string,
  ) => Promise<void>;
  onDeleteTenant: (tenantId: string, confirmationText: string) => Promise<void>;
  onRecordInvoice: (payload: {
    tenantId: string;
    billingCycle: 'monthly' | 'yearly';
    amountMmk: number;
    paymentChannel: 'kbzpay' | 'wavepay' | 'bank_transfer' | 'cash';
    referenceNo: string;
    periodLabel: string;
    markPaidAndRenew: boolean;
  }) => Promise<void>;
  onVerifyInvoice: (invoiceId: string) => Promise<void>;
  onUpdatePlatform: (
    payload: Partial<PlatformConfig> & { superAdminPassword?: string }
  ) => Promise<void>;
  onResetDemo: () => Promise<void>;
}

type AdminTab = 'tenants' | 'billing' | 'modules' | 'policy';
type TenantFilter = 'all' | 'active' | 'expiring' | 'trial' | 'suspended';

const DEFAULT_FLAGS: TenantFeatureFlags = {
  retailMode: true,
  restaurantMode: true,
  fashionMode: true,
  receiptPrinting: true,
  staffRbac: true,
};

export const RentalAdminApp: React.FC<RentalAdminAppProps> = ({
  tenants,
  plans,
  products,
  orders,
  staff,
  invoices,
  auditLogs,
  platformConfig,
  onExitToStorePos,
  onCreateTenant,
  onUpdateTenant,
  onDeleteTenant,
  onRecordInvoice,
  onVerifyInvoice,
  onUpdatePlatform,
  onResetDemo,
}) => {
  const [tab, setTab] = useState<AdminTab>('tenants');
  const [filter, setFilter] = useState<TenantFilter>('all');
  const [search, setSearch] = useState('');

  // Create Tenant Modal
  const [showNewTenant, setShowNewTenant] = useState(false);
  const [tName, setTName] = useState('');
  const [tCity, setTCity] = useState('Yangon');
  const [tOwner, setTOwner] = useState('');
  const [tEmail, setTEmail] = useState('');
  const [tPassword, setTPassword] = useState('');
  const [showTPass, setShowTPass] = useState(false);
  const [copiedTPass, setCopiedTPass] = useState(false);
  const [newTenantError, setNewTenantError] = useState<string | null>(null);
  const [tMode, setTMode] = useState<BusinessMode>('retail');
  const [tPlan, setTPlan] = useState<PlanTier>('pro');
  const activePlans = plans.filter((plan) => plan.isActive !== false);
  const createPlanTier = activePlans.some((plan) => plan.tier === tPlan) ? tPlan : (activePlans[0]?.tier || '');
  const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null);

  // Record Payment Modal
  const [showPayModal, setShowPayModal] = useState(false);
  const [payTenantId, setPayTenantId] = useState(tenants[0]?.id || '');
  const [payCycle, setPayCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [payChannel, setPayChannel] = useState<'kbzpay' | 'wavepay' | 'bank_transfer' | 'cash'>('kbzpay');
  const [payRef, setPayRef] = useState('');
  const [payPeriod, setPayPeriod] = useState('Dec 2026');
  const [payAmount, setPayAmount] = useState('');

  // Modules & Quotas Tab
  const [moduleTenantId, setModuleTenantId] = useState(tenants[0]?.id || '');
  const selectedModuleTenant = tenants.find((t) => t.id === moduleTenantId) || tenants[0];
  const [customProdInput, setCustomProdInput] = useState('');
  const [customStaffInput, setCustomStaffInput] = useState('');

  // Policy / Broadcast
  const [broadcastInput, setBroadcastInput] = useState(platformConfig.broadcastNotice || '');
  const [trialDaysInput, setTrialDaysInput] = useState(String(platformConfig.defaultTrialDays));
  const [superPassInput, setSuperPassInput] = useState('');
  const [showSuperPass, setShowSuperPass] = useState(false);
  const [policySaved, setPolicySaved] = useState<string | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Tenant draft changes and typed confirmation
  const [pendingTenantChanges, setPendingTenantChanges] = useState<Record<string, TenantAdminUpdatePayload>>({});
  const [tenantConfirm, setTenantConfirm] = useState<
    | { kind: 'update'; tenantId: string; payload: TenantAdminUpdatePayload }
    | { kind: 'delete'; tenantId: string }
    | null
  >(null);
  const [tenantConfirmBusy, setTenantConfirmBusy] = useState(false);
  const [tenantConfirmError, setTenantConfirmError] = useState<string | null>(null);
  const [moduleFlagDraft, setModuleFlagDraft] = useState<Partial<TenantFeatureFlags>>({});

  // Edit Tenant & Print Invoice Modals
  const [editingTenant, setEditingTenant] = useState<Tenant | null>(null);
  const [viewingInvoice, setViewingInvoice] = useState<RentalInvoice | null>(null);

  const metrics = useMemo(() => {
    const active = tenants.filter((t) => t.status === 'active');
    const expiring = tenants.filter((t) => {
      const d = daysUntil(t.expiresAt);
      return d >= 0 && d <= 7 && t.status !== 'suspended';
    });
    const suspended = tenants.filter((t) => t.status === 'suspended');
    const mrr = active.reduce((sum, t) => sum + t.monthlyFeeMmk, 0);
    const collectedTotal = invoices
      .filter((i) => i.status === 'paid')
      .reduce((sum, i) => sum + i.amountMmk, 0);
    const pendingInvoices = invoices.filter((i) => i.status !== 'paid').length;
    return {
      mrr,
      collectedTotal,
      expiringCount: expiring.length,
      suspendedCount: suspended.length,
      pendingInvoices,
    };
  }, [tenants, invoices]);

  const filteredTenants = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tenants.filter((t) => {
      const d = daysUntil(t.expiresAt);
      if (filter === 'active' && t.status !== 'active') return false;
      if (filter === 'trial' && t.status !== 'trial') return false;
      if (filter === 'suspended' && t.status !== 'suspended') return false;
      if (filter === 'expiring' && !(d >= 0 && d <= 7 && t.status !== 'suspended')) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.ownerName.toLowerCase().includes(q) ||
        t.city.toLowerCase().includes(q)
      );
    });
  }, [tenants, filter, search]);

  const openPaymentForTenant = (tenant: Tenant) => {
    setPayTenantId(tenant.id);
    setPayCycle('monthly');
    setPayAmount(String(tenant.monthlyFeeMmk));
    setPayRef('');
    setShowPayModal(true);
  };

  const stageTenantUpdate = (tenant: Tenant, changes: TenantAdminUpdatePayload) => {
    setPendingTenantChanges((previous) => {
      const next: TenantAdminUpdatePayload = { ...(previous[tenant.id] || {}), ...changes };
      if (changes.status !== undefined) delete next.renewDays;
      if (changes.renewDays !== undefined) delete next.status;
      if (next.planTier === tenant.planTier) delete next.planTier;
      if (next.status === tenant.status) delete next.status;
      if (next.monthlyFeeMmk === tenant.monthlyFeeMmk) delete next.monthlyFeeMmk;
      if (Object.keys(next).length === 0) {
        const copy = { ...previous };
        delete copy[tenant.id];
        return copy;
      }
      return { ...previous, [tenant.id]: next };
    });
  };

  const confirmTenantChange = async (confirmationText: string) => {
    if (!tenantConfirm) return;
    const tenant = tenants.find((item) => item.id === tenantConfirm.tenantId);
    if (!tenant) {
      setTenantConfirmError('Tenant is no longer available. Refresh the page and review again.');
      return;
    }
    setTenantConfirmBusy(true);
    setTenantConfirmError(null);
    try {
      if (tenantConfirm.kind === 'delete') {
        await onDeleteTenant(tenant.id, confirmationText);
      } else {
        await onUpdateTenant(tenant.id, tenantConfirm.payload, confirmationText);
        setPendingTenantChanges((previous) => {
          const copy = { ...previous };
          delete copy[tenant.id];
          return copy;
        });
      }
      setTenantConfirm(null);
      setEditingTenant(null);
      setModuleFlagDraft({});
    } catch (error) {
      setTenantConfirmError(error instanceof Error ? error.message : 'Unable to save tenant changes.');
    } finally {
      setTenantConfirmBusy(false);
    }
  };

  const openUpdateConfirmation = (tenant: Tenant, payload: TenantAdminUpdatePayload) => {
    setTenantConfirmError(null);
    setTenantConfirm({ kind: 'update', tenantId: tenant.id, payload });
  };

  const openDeleteConfirmation = (tenant: Tenant) => {
    setTenantConfirmError(null);
    setTenantConfirm({ kind: 'delete', tenantId: tenant.id });
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Bar Contract */}
      <header className="border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              Akt_MM Rental Control
            </span>

            <nav className="flex items-center gap-1 rounded-lg bg-slate-100 p-1" aria-label="Admin Control Sections">
              {(
                [
                  { id: 'tenants', label: 'Tenants & Access' },
                  { id: 'billing', label: `Rental Billing (${metrics.pendingInvoices})` },
                  { id: 'modules', label: 'Modules & Quotas' },
                  { id: 'policy', label: 'Broadcast & Policy' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    tab === item.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <a
              href="/api/export-source"
              download="Akt_MM-source.zip"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download ZIP</span>
            </a>
            <button
              type="button"
              onClick={() => onExitToStorePos()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Store POS View</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1360px] p-4 sm:p-6 space-y-6">
        {/* Global KPI Row */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Active Monthly Rental (MRR)</div>
            <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
              {formatMmk(metrics.mrr)}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">Across {tenants.length} provisioned shops</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Verified Payments Collected</div>
            <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700">
              {formatMmk(metrics.collectedTotal)}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">{invoices.filter((i) => i.status === 'paid').length} paid invoices</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Expiring Within 7 Days</div>
            <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700">
              {metrics.expiringCount}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">Require renewal follow-up</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Suspended / Locked Stores</div>
            <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-red-600">
              {metrics.suspendedCount}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">Checkout disabled until renewed</div>
          </div>
        </div>

        {/* TAB 1: TENANTS & ACCESS */}
        {tab === 'tenants' && (
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-col gap-3 border-b border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative w-64">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search shop, owner, or city..."
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'active', label: 'Active' },
                      { id: 'expiring', label: 'Expiring ≤7d' },
                      { id: 'trial', label: 'Trial' },
                      { id: 'suspended', label: 'Suspended' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setFilter(f.id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                        filter === f.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowNewTenant(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Rent to New Shop</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Shop &amp; Owner</th>
                    <th className="px-4 py-3">Mode &amp; Plan</th>
                    <th className="px-4 py-3">Usage / Quota</th>
                    <th className="px-4 py-3">Rental Status</th>
                    <th className="px-4 py-3 text-right">Fee / Mo</th>
                    <th className="px-4 py-3 text-right">Rental Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTenants.map((t) => {
                    const days = daysUntil(t.expiresAt);
                    const plan = t.assignedPlan || PLAN_CATALOG[t.planTier];
                    const prodCount = products.filter((p) => p.tenantId === t.id).length;
                    const staffCount = staff.filter((s) => s.tenantId === t.id).length;
                    const orderCount = orders.filter((o) => o.tenantId === t.id).length;
                    const maxProd = t.customMaxProducts || plan.maxProducts;
                    const maxStaff = t.customMaxStaff || plan.maxStaff;

                    return (
                      <tr key={t.id} className={pendingTenantChanges[t.id] ? 'bg-amber-50/70' : 'hover:bg-slate-50/70'}>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{t.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {t.ownerName} · {t.city}
                          </div>
                          {pendingTenantChanges[t.id] && <div className="mt-1 text-[10px] font-semibold text-amber-800">Unsaved changes</div>}
                        </td>
                        <td className="px-4 py-3">
                          <div className="capitalize font-medium text-slate-800">{t.businessMode}</div>
                          <select
                            value={pendingTenantChanges[t.id]?.planTier || t.planTier}
                            onChange={(e) => stageTenantUpdate(t, { planTier: e.target.value as PlanTier })}
                            className="mt-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                          >
                            {plans.filter((plan) => plan.isActive !== false || plan.tier === t.planTier).map((plan) => <option key={plan.tier} value={plan.tier}>{plan.name}{plan.isActive === false ? ' (Deactivated — existing tenant)' : ''}</option>)}
                          </select>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-slate-600">
                          <div>
                            {prodCount}/{maxProd} items · {staffCount}/{maxStaff} staff
                          </div>
                          <div className="text-slate-400">{orderCount} orders</div>
                        </td>
                        <td className="px-4 py-3">
                          <div
                            className={`font-semibold capitalize ${
                              t.status === 'active'
                                ? 'text-emerald-700'
                                : t.status === 'trial'
                                ? 'text-amber-700'
                                : 'text-red-600'
                            }`}
                          >
                            {t.status}
                            {pendingTenantChanges[t.id]?.status && pendingTenantChanges[t.id]?.status !== t.status ? ` → ${pendingTenantChanges[t.id]?.status}` : ''}
                          </div>
                          <div className="font-mono text-[11px] tabular-nums text-slate-500">
                            {formatShortDate(t.expiresAt)} ·{' '}
                            {days >= 0 ? `${days}d left` : `${Math.abs(days)}d overdue`}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatMmk(t.monthlyFeeMmk)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => openPaymentForTenant(t)}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                            >
                              <CreditCard className="h-3 w-3" />
                              <span>Pay &amp; Renew</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => stageTenantUpdate(t, { renewDays: 7 })}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                            >
                              <RefreshCw className="h-3 w-3" />
                              <span>+7d</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                stageTenantUpdate(t, {
                                  status: t.status === 'suspended' ? 'active' : 'suspended',
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                            >
                              <ShieldAlert className="h-3 w-3" />
                              <span>{t.status === 'suspended' ? 'Unlock' : 'Suspend'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const storeUrl = `${window.location.origin}/?store=${t.id}`;
                                navigator.clipboard?.writeText(storeUrl);
                                setCopiedLinkId(t.id);
                                setTimeout(() => setCopiedLinkId(null), 2000);
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                            >
                              {copiedLinkId === t.id ? (
                                <Check className="h-3 w-3 text-emerald-700" />
                              ) : (
                                <Link2 className="h-3 w-3" />
                              )}
                              <span>{copiedLinkId === t.id ? 'Copied' : 'Store Link'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onExitToStorePos(t.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                            >
                              <Store className="h-3 w-3" />
                              <span>Open POS</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingTenant({ ...t })}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                            >
                              <Edit3 className="h-3 w-3" />
                              <span>Edit</span>
                            </button>
                            {pendingTenantChanges[t.id] && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openUpdateConfirmation(t, pendingTenantChanges[t.id])}
                                  className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-2 py-1 text-[11px] font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
                                >
                                  <Save className="h-3 w-3" />
                                  <span>Save Changes</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingTenantChanges((previous) => {
                                    const copy = { ...previous };
                                    delete copy[t.id];
                                    return copy;
                                  })}
                                  className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                                >
                                  Cancel
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: RENTAL BILLING & INVOICES */}
        {tab === 'billing' && (
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Rental Invoices &amp; Payment Verification</h2>
                <p className="text-xs text-slate-500">
                  Record KBZPay, WavePay, or Bank receipts to automatically renew tenant rental periods
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const headers = ['Invoice', 'Shop', 'Plan', 'Cycle', 'Period', 'Channel', 'Reference', 'Status', 'Amount MMK'];
                    const rows = invoices.map((i) => [
                      i.invoiceNumber,
                      `"${i.tenantName.replace(/"/g, '""')}"`,
                      i.planTier,
                      i.billingCycle,
                      `"${i.periodLabel}"`,
                      i.paymentChannel,
                      i.referenceNo,
                      i.status,
                      i.amountMmk,
                    ]);
                    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
                    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'Akt_MM-rental-invoices.csv';
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const first = tenants[0];
                    if (first) openPaymentForTenant(first);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Record Rental Payment</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Invoice</th>
                    <th className="px-4 py-3">Tenant Store</th>
                    <th className="px-4 py-3">Cycle &amp; Period</th>
                    <th className="px-4 py-3">Payment Channel &amp; Ref</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-mono font-semibold text-slate-900">{inv.invoiceNumber}</div>
                        <div className="text-[11px] text-slate-500">{formatShortDate(inv.createdAt)}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{inv.tenantName}</div>
                        <div className="text-[11px] capitalize text-slate-500">{inv.planTier} plan</div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <span className="capitalize">{inv.billingCycle}</span> · {inv.periodLabel}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                        <span className="uppercase font-semibold text-slate-800">{inv.paymentChannel.replace('_', ' ')}</span>
                        {' · '}
                        {inv.referenceNo}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-semibold capitalize ${
                            inv.status === 'paid'
                              ? 'text-emerald-700'
                              : inv.status === 'pending'
                              ? 'text-amber-700'
                              : 'text-red-600'
                          }`}
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {formatMmk(inv.amountMmk)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setViewingInvoice(inv)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                          >
                            <Printer className="h-3 w-3" />
                            <span>Invoice</span>
                          </button>
                          {inv.status !== 'paid' ? (
                            <button
                              type="button"
                              onClick={() => onVerifyInvoice(inv.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              <span>Verify &amp; Renew</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              Paid {inv.paidAt ? formatShortDate(inv.paidAt) : ''}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: PER-TENANT MODULES & QUOTAS */}
        {tab === 'modules' && selectedModuleTenant && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Sliders className="h-4 w-4 text-blue-700" />
                <span>Select Rented Tenant</span>
              </div>
              <div className="space-y-1.5">
                {tenants.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setModuleTenantId(t.id);
                      setCustomProdInput(t.customMaxProducts ? String(t.customMaxProducts) : '');
                      setCustomStaffInput(t.customMaxStaff ? String(t.customMaxStaff) : '');
                      setModuleFlagDraft({});
                    }}
                    className={`flex w-full items-center justify-between rounded-lg border px-3 py-2.5 text-left text-xs ${
                      selectedModuleTenant.id === t.id
                        ? 'border-blue-700 bg-blue-50 text-blue-950'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div>
                      <div className="font-semibold">{t.name}</div>
                      <div className="text-[11px] text-slate-500 capitalize">
                        {t.planTier} · {t.businessMode}
                      </div>
                    </div>
                    <span className="text-[11px] capitalize text-slate-500">{t.status}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-8 space-y-5">
              <div className="border-b border-slate-200 pb-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Module Access &amp; Custom Quotas — {selectedModuleTenant.name}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Enable or restrict industry modes and override default plan limits for this tenant
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-xs">
                {(
                  [
                    { key: 'retailMode', label: 'Retail / Barcode Mode' },
                    { key: 'restaurantMode', label: 'Restaurant / Kitchen KOT Mode' },
                    { key: 'fashionMode', label: 'Fashion / Size-Color Matrix Mode' },
                    { key: 'receiptPrinting', label: '80mm Thermal Receipt Printing' },
                    { key: 'staffRbac', label: 'Multi-Staff Accounts & RBAC Controls' },
                  ] as const
                ).map((item) => {
                  const flags = { ...(selectedModuleTenant.featureFlags || DEFAULT_FLAGS), ...moduleFlagDraft };
                  const enabled = flags[item.key];
                  return (
                    <label
                      key={item.key}
                      className="flex items-center justify-between rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50"
                    >
                      <span className="font-medium text-slate-800">{item.label}</span>
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) =>
                          setModuleFlagDraft((previous) => ({ ...previous, [item.key]: e.target.checked }))
                        }
                        className="h-4 w-4 rounded border-slate-300 text-blue-700"
                      />
                    </label>
                  );
                })}
              </div>
              {Object.keys(moduleFlagDraft).length > 0 && (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span className="mr-auto text-[11px] font-semibold text-amber-800">Unsaved module changes</span>
                  <button type="button" onClick={() => setModuleFlagDraft({})} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600">Cancel</button>
                  <button
                    type="button"
                    onClick={() => openUpdateConfirmation(selectedModuleTenant, { featureFlags: moduleFlagDraft })}
                    className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                  >
                    Save Module Changes
                  </button>
                </div>
              )}

              <div className="border-t border-slate-200 pt-4 space-y-3">
                <h4 className="text-xs font-semibold text-slate-900">Custom Quota Overrides (Optional)</h4>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">
                      Max Products (Plan default: {(selectedModuleTenant.assignedPlan || PLAN_CATALOG[selectedModuleTenant.planTier]).maxProducts})
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={customProdInput}
                      onChange={(e) => setCustomProdInput(e.target.value)}
                      placeholder="Leave empty for plan default"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">
                      Max Staff (Plan default: {(selectedModuleTenant.assignedPlan || PLAN_CATALOG[selectedModuleTenant.planTier]).maxStaff})
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={customStaffInput}
                      onChange={(e) => setCustomStaffInput(e.target.value)}
                      placeholder="Leave empty for plan default"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() =>
                      openUpdateConfirmation(selectedModuleTenant, {
                        customMaxProducts: customProdInput ? Number(customProdInput) : null,
                        customMaxStaff: customStaffInput ? Number(customStaffInput) : null,
                      })
                    }
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    Save Quota Overrides
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: BROADCAST & POLICY */}
        {tab === 'policy' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-6 space-y-4">
              <div className="flex items-center gap-2">
                <Megaphone className="h-4 w-4 text-blue-700" />
                <h3 className="text-sm font-semibold text-slate-900">Broadcast Notice &amp; Global Lock</h3>
              </div>

              <div className="text-xs">
                <label className="mb-1 block font-medium text-slate-700">
                  Announcement Banner to All Rented Stores
                </label>
                <textarea
                  rows={2}
                  value={broadcastInput}
                  onChange={(e) => setBroadcastInput(e.target.value)}
                  placeholder="e.g. Monthly billing due on 5th. KBZPay QR updated in Store Settings."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Default Trial Days</label>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={trialDaysInput}
                    onChange={(e) => setTrialDaysInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    New Super Admin Password (Optional)
                  </label>
                  {platformConfig.superAdminEnvControlled ? (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                      Set via <span className="font-mono font-semibold">SUPER_ADMIN_PASSWORD</span> env
                    </div>
                  ) : (
                    <div className="relative">
                      <input
                        type={showSuperPass ? 'text' : 'password'}
                        value={superPassInput}
                        onChange={(e) => setSuperPassInput(e.target.value)}
                        placeholder="Leave blank to keep current"
                        className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-9 text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSuperPass((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-700"
                      >
                        {showSuperPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2 text-xs">
                <label className="flex items-center justify-between rounded-lg border border-slate-200 p-3 cursor-pointer">
                  <span className="font-medium text-slate-800">Enforce Plan Quotas</span>
                  <input
                    type="checkbox"
                    checked={platformConfig.enforcePlanLimits}
                    onChange={(e) => onUpdatePlatform({ enforcePlanLimits: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                </label>
                <label className="flex items-center justify-between rounded-lg border border-slate-200 p-3 cursor-pointer">
                  <span className="font-medium text-slate-800">Global Read-Only Maintenance Mode</span>
                  <input
                    type="checkbox"
                    checked={platformConfig.maintenanceReadOnly}
                    onChange={(e) => onUpdatePlatform({ maintenanceReadOnly: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-red-600"
                  />
                </label>
              </div>

              {policyError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {policyError}
                </div>
              )}

              {policySaved && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                  {policySaved}
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={onResetDemo}
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
                >
                  Reset Demo Data
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setPolicySaved(null);
                    setPolicyError(null);
                    try {
                      await onUpdatePlatform({
                        broadcastNotice: broadcastInput,
                        defaultTrialDays: Number(trialDaysInput) || 14,
                        ...(superPassInput.trim()
                          ? { superAdminPassword: superPassInput.trim() }
                          : {}),
                      });
                      setSuperPassInput('');
                      setPolicySaved('Global broadcast & platform policy saved.');
                    } catch (err) {
                      setPolicyError(
                        err instanceof Error ? err.message : 'Unable to save platform policy.'
                      );
                    }
                  }}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Save &amp; Broadcast
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white lg:col-span-6 overflow-hidden">
              <div className="border-b border-slate-200 px-5 py-3.5">
                <h3 className="text-sm font-semibold text-slate-900">Recent Platform Audit Trail</h3>
              </div>
              <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100">
                {auditLogs.slice(0, 20).map((log) => (
                  <div key={log.id} className="px-5 py-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">{log.action}</span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-400">
                        {formatShortDate(log.createdAt)} · {formatTimeShort(log.createdAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 text-slate-600">
                      {log.tenantName} — {log.detail}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">By {log.actorName}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Provision New Shop Modal */}
      {showNewTenant && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">Provision New Rented Shop</h3>
              <button
                type="button"
                onClick={() => setShowNewTenant(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setNewTenantError(null);
                setBusy(true);
                try {
                  await onCreateTenant({
                    name: tName,
                    city: tCity,
                    ownerName: tOwner,
                    ownerEmail: tEmail,
                    ownerPassword: tPassword.trim() || undefined,
                    businessMode: tMode,
                    planTier: createPlanTier,
                  });
                  setTName('');
                  setTOwner('');
                  setTEmail('');
                  setTPassword('');
                  setShowNewTenant(false);
                } catch (err) {
                  setNewTenantError(
                    err instanceof Error ? err.message : 'Unable to provision tenant.'
                  );
                } finally {
                  setBusy(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="mb-1 block font-medium text-slate-700">Shop Name</label>
                <input
                  required
                  type="text"
                  value={tName}
                  onChange={(e) => setTName(e.target.value)}
                  placeholder="e.g. Yangon Corner Mart"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Owner Name</label>
                  <input
                    required
                    type="text"
                    value={tOwner}
                    onChange={(e) => setTOwner(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">City</label>
                  <input
                    type="text"
                    value={tCity}
                    onChange={(e) => setTCity(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Owner Sign-In Email</label>
                <input
                  required
                  type="email"
                  value={tEmail}
                  onChange={(e) => setTEmail(e.target.value)}
                  placeholder="owner@shop.mm"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium text-slate-700">Owner Initial Password (8+ chars)</label>
                  <button
                    type="button"
                    onClick={() => {
                      const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
                      const lower = 'abcdefghijkmnopqrstuvwxyz';
                      const digits = '23456789';
                      const symbols = '!@#$%&*';
                      const all = upper + lower + digits + symbols;
                      const pick = (pool: string) => pool[Math.floor(Math.random() * pool.length)];
                      const gen = [
                        pick(upper),
                        pick(lower),
                        pick(digits),
                        pick(symbols),
                        ...Array.from({ length: 8 }, () => pick(all)),
                      ]
                        .sort(() => Math.random() - 0.5)
                        .join('');
                      setTPassword(gen);
                      setShowTPass(true);
                      setCopiedTPass(false);
                    }}
                    className="inline-flex items-center gap-1 font-medium text-blue-700 hover:text-blue-800"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>Generate Strong</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    required
                    minLength={8}
                    type={showTPass ? 'text' : 'password'}
                    value={tPassword}
                    onChange={(e) => setTPassword(e.target.value)}
                    placeholder="Password to send to shop owner"
                    className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-20 font-mono"
                  />
                  <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                    {tPassword && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(tPassword);
                          setCopiedTPass(true);
                          setTimeout(() => setCopiedTPass(false), 2000);
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100"
                      >
                        {copiedTPass ? (
                          <Check className="h-3.5 w-3.5 text-emerald-700" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowTPass((v) => !v)}
                      className="rounded p-1 text-slate-500 hover:bg-slate-100"
                    >
                      {showTPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Industry Mode</label>
                  <select
                    value={tMode}
                    onChange={(e) => setTMode(e.target.value as BusinessMode)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2"
                  >
                    <option value="retail">Retail / Mini-Mart</option>
                    <option value="restaurant">Restaurant / Cafe</option>
                    <option value="fashion">Fashion / Boutique</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Plan Tier</label>
                  <select
                    value={createPlanTier}
                    onChange={(e) => setTPlan(e.target.value as PlanTier)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2"
                  >
                    {activePlans.map((plan) => <option key={plan.tier} value={plan.tier}>{plan.name} ({formatMmk(plan.monthlyFeeMmk)})</option>)}
                  </select>
                </div>
              </div>
              {newTenantError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {newTenantError}
                </div>
              )}
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowNewTenant(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800"
                >
                  {busy ? 'Creating...' : 'Create Shop Tenant'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Rental Payment Modal */}
      {showPayModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">Record Rental Payment &amp; Renew</h3>
              <button
                type="button"
                onClick={() => setShowPayModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                try {
                  await onRecordInvoice({
                    tenantId: payTenantId,
                    billingCycle: payCycle,
                    amountMmk: Number(payAmount) || 35000,
                    paymentChannel: payChannel,
                    referenceNo: payRef,
                    periodLabel: payPeriod,
                    markPaidAndRenew: true,
                  });
                  setShowPayModal(false);
                } finally {
                  setBusy(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="mb-1 block font-medium text-slate-700">Rented Store</label>
                <select
                  value={payTenantId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setPayTenantId(nextId);
                    const found = tenants.find((t) => t.id === nextId);
                    if (found) {
                      setPayAmount(
                        String(payCycle === 'yearly' ? found.monthlyFeeMmk * 10 : found.monthlyFeeMmk)
                      );
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2"
                >
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.planTier})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Billing Cycle</label>
                  <select
                    value={payCycle}
                    onChange={(e) => {
                      const nextCycle = e.target.value as 'monthly' | 'yearly';
                      setPayCycle(nextCycle);
                      const found = tenants.find((t) => t.id === payTenantId);
                      if (found) {
                        setPayAmount(
                          String(nextCycle === 'yearly' ? found.monthlyFeeMmk * 10 : found.monthlyFeeMmk)
                        );
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2"
                  >
                    <option value="monthly">Monthly (+30 Days)</option>
                    <option value="yearly">Yearly (+365 Days)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Amount (MMK)</label>
                  <input
                    required
                    type="number"
                    min={0}
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Payment Channel</label>
                  <select
                    value={payChannel}
                    onChange={(e) =>
                      setPayChannel(e.target.value as 'kbzpay' | 'wavepay' | 'bank_transfer' | 'cash')
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2"
                  >
                    <option value="kbzpay">KBZPay</option>
                    <option value="wavepay">WavePay</option>
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="cash">Cash</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Billing Period</label>
                  <input
                    type="text"
                    value={payPeriod}
                    onChange={(e) => setPayPeriod(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Transaction Reference No.</label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="e.g. KBZ-8841209"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                />
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowPayModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-800"
                >
                  {busy ? 'Recording...' : 'Confirm Payment & Extend'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Tenant Modal */}
      {editingTenant && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Edit Rented Shop · {editingTenant.name}
              </h3>
              <button
                type="button"
                onClick={() => setEditingTenant(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                openUpdateConfirmation(editingTenant, {
                  name: editingTenant.name.trim(),
                  city: editingTenant.city.trim(),
                  ownerName: editingTenant.ownerName.trim(),
                  ownerEmail: editingTenant.ownerEmail.trim(),
                  businessMode: editingTenant.businessMode,
                  monthlyFeeMmk: editingTenant.monthlyFeeMmk,
                  expiresAt: editingTenant.expiresAt,
                });
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="mb-1 block font-medium text-slate-700">Shop Name</label>
                <input
                  required
                  type="text"
                  value={editingTenant.name}
                  onChange={(e) => setEditingTenant({ ...editingTenant, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Owner Name</label>
                  <input
                    required
                    type="text"
                    value={editingTenant.ownerName}
                    onChange={(e) =>
                      setEditingTenant({ ...editingTenant, ownerName: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">City</label>
                  <input
                    type="text"
                    value={editingTenant.city}
                    onChange={(e) => setEditingTenant({ ...editingTenant, city: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Industry Mode</label>
                  <select
                    value={editingTenant.businessMode}
                    onChange={(e) =>
                      setEditingTenant({
                        ...editingTenant,
                        businessMode: e.target.value as BusinessMode,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2"
                  >
                    <option value="retail">Retail / Mini-Mart</option>
                    <option value="restaurant">Restaurant / Cafe</option>
                    <option value="fashion">Fashion / Boutique</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Custom Fee (MMK/mo)</label>
                  <input
                    type="number"
                    min={0}
                    value={editingTenant.monthlyFeeMmk}
                    onChange={(e) =>
                      setEditingTenant({
                        ...editingTenant,
                        monthlyFeeMmk: Number(e.target.value) || 0,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Expiry Date</label>
                <input
                  type="date"
                  value={editingTenant.expiresAt.slice(0, 10)}
                  onChange={(e) =>
                    setEditingTenant({
                      ...editingTenant,
                      expiresAt: new Date(e.target.value).toISOString(),
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                />
              </div>

              <div className="flex items-center justify-between border-t border-slate-200 pt-3">
                {tenants.length > 1 ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => openDeleteConfirmation(editingTenant)}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-medium text-red-700 hover:bg-red-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete Shop</span>
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingTenant(null)}
                    className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800"
                  >
                    Save Changes
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Printable Rental Invoice Modal */}
      {tenantConfirm && (() => {
        const tenant = tenants.find((item) => item.id === tenantConfirm.tenantId);
        if (!tenant) return null;
        const action = tenantConfirm.kind === 'delete' ? 'DELETE' as const : 'SAVE' as const;
        const summary = tenantConfirm.kind === 'delete'
          ? ['Permanently remove this shop and all records linked to this tenant.']
          : describeTenantChanges(tenant, tenantConfirm.payload, plans);
        return (
          <TenantChangeConfirmDialog
            key={`${tenant.id}-${tenantConfirm.kind}`}
            open
            tenantName={tenant.name}
            action={action}
            summary={summary}
            busy={tenantConfirmBusy}
            error={tenantConfirmError}
            onCancel={() => { if (!tenantConfirmBusy) setTenantConfirm(null); }}
            onConfirm={confirmTenantChange}
          />
        );
      })()}

      {viewingInvoice && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <div className="font-display text-base font-bold text-slate-900">
                  Akt_MM POS SaaS Invoice
                </div>
                <div className="font-mono text-xs text-slate-500">
                  {viewingInvoice.invoiceNumber}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewingInvoice(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 print:hidden"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Billed Tenant</span>
                <span className="font-semibold text-slate-900">{viewingInvoice.tenantName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Subscription Tier</span>
                <span className="capitalize font-medium text-slate-800">
                  {viewingInvoice.planTier} ({viewingInvoice.billingCycle})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Billing Period</span>
                <span className="text-slate-800">{viewingInvoice.periodLabel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Payment Channel</span>
                <span className="uppercase font-mono text-slate-800">
                  {viewingInvoice.paymentChannel.replace('_', ' ')} · {viewingInvoice.referenceNo}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Status</span>
                <span className="capitalize font-semibold text-slate-900">
                  {viewingInvoice.status}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-3 text-sm font-bold text-slate-900">
                <span>Total Amount</span>
                <span className="font-mono tabular-nums">{formatMmk(viewingInvoice.amountMmk)}</span>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2 print:hidden">
              <button
                type="button"
                onClick={() => setViewingInvoice(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>Print Invoice</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
