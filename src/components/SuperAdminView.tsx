import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, Eye, EyeOff, Plus, RefreshCw, ShieldAlert, Sparkles, Store, X } from 'lucide-react';
import type { BusinessMode, PlanTier, Tenant, TenantStatus } from '../types/pos';
import { PLAN_CATALOG } from '../types/pos';
import { daysUntil, formatMmk, formatShortDate } from '../lib/format';

interface SuperAdminViewProps {
  tenants: Tenant[];
  activeTenantId: string;
  onSelectTenant: (tenantId: string) => void;
  onCreateTenant: (payload: {
    name: string;
    city: string;
    ownerName: string;
    ownerEmail: string;
    ownerPassword?: string;
    businessMode: BusinessMode;
    planTier: PlanTier;
  }) => Promise<void>;
  onUpdateTenantPlan: (
    tenantId: string,
    payload: { planTier?: PlanTier; status?: TenantStatus; renewDays?: number }
  ) => Promise<void>;
}

export const SuperAdminView: React.FC<SuperAdminViewProps> = ({
  tenants,
  activeTenantId,
  onSelectTenant,
  onCreateTenant,
  onUpdateTenantPlan,
}) => {
  const [showNewModal, setShowNewModal] = useState(false);
  const [name, setName] = useState('');
  const [city, setCity] = useState('Yangon');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [showOwnerPass, setShowOwnerPass] = useState(false);
  const [copiedPass, setCopiedPass] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [businessMode, setBusinessMode] = useState<BusinessMode>('retail');
  const [planTier, setPlanTier] = useState<PlanTier>('pro');
  const [saving, setSaving] = useState(false);

  const summary = useMemo(() => {
    const active = tenants.filter((t) => t.status === 'active');
    const trial = tenants.filter((t) => t.status === 'trial');
    const suspended = tenants.filter((t) => t.status === 'suspended');
    const mrr = active.reduce((sum, t) => sum + t.monthlyFeeMmk, 0);
    return { active: active.length, trial: trial.length, suspended: suspended.length, mrr };
  }, [tenants]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      await onCreateTenant({
        name,
        city,
        ownerName,
        ownerEmail,
        ownerPassword: ownerPassword.trim() || undefined,
        businessMode,
        planTier,
      });
      setName('');
      setOwnerName('');
      setOwnerEmail('');
      setOwnerPassword('');
      setShowNewModal(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to create shop tenant.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">SaaS Tenant &amp; Subscription Console</h2>
          <p className="text-xs text-slate-500">
            Provision shop accounts, manage monthly rentals, and enforce plan limits across one Medusa core
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <a
            href="/api/export-source"
            download="kala-pos-source.zip"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download ZIP</span>
          </a>
          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Shop Tenant</span>
          </button>
        </div>
      </div>

      {/* SaaS KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Monthly Recurring Revenue</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {formatMmk(summary.mrr)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">From active paid tenants</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Active Paying Shops</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700">
            {summary.active}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Full POS &amp; catalog access</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Trial Accounts</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700">
            {summary.trial}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Approaching renewal conversion</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Suspended / Expired</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-red-600">
            {summary.suspended}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Read-only lock enforced</div>
        </div>
      </div>

      {/* Plan Comparison Matrix */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {(['starter', 'pro', 'enterprise'] as PlanTier[]).map((tier) => {
          const p = PLAN_CATALOG[tier];
          return (
            <div key={tier} className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-baseline justify-between">
                <h3 className="text-sm font-semibold text-slate-900">{p.name}</h3>
                <span className="font-mono text-sm font-bold tabular-nums text-slate-900">
                  {formatMmk(p.monthlyFeeMmk)}/mo
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">{p.targetAudience}</p>
              <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3 text-xs text-slate-700">
                <div className="flex justify-between">
                  <span className="text-slate-500">Product Catalog Cap</span>
                  <span className="font-mono font-medium tabular-nums">{p.maxProducts} items</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Staff Accounts</span>
                  <span className="font-mono font-medium tabular-nums">{p.maxStaff} users</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Stock Locations</span>
                  <span className="font-mono font-medium tabular-nums">{p.maxLocations} branches</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Offline PWA Sync</span>
                  <span className="font-medium">{p.offlineSync ? 'Included' : 'Online only'}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Tenant Directory Table */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900">Rented Store Tenants ({tenants.length})</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Store &amp; Owner</th>
                <th className="px-4 py-3">Industry Mode</th>
                <th className="px-4 py-3">Plan Tier</th>
                <th className="px-4 py-3">Status &amp; Expiry</th>
                <th className="px-4 py-3 text-right">Monthly Fee</th>
                <th className="px-4 py-3 text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tenants.map((t) => {
                const daysLeft = daysUntil(t.expiresAt);
                const isCurrent = t.id === activeTenantId;
                return (
                  <tr key={t.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">
                        {t.name}
                        {isCurrent ? ' (Viewing)' : ''}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {t.ownerName} · {t.city}
                      </div>
                    </td>
                    <td className="px-4 py-3 capitalize text-slate-700">{t.businessMode}</td>
                    <td className="px-4 py-3">
                      <select
                        value={t.planTier}
                        onChange={(e) =>
                          onUpdateTenantPlan(t.id, { planTier: e.target.value as PlanTier })
                        }
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none"
                      >
                        <option value="starter">Starter</option>
                        <option value="pro">Pro</option>
                        <option value="enterprise">Enterprise</option>
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <div
                        className={`font-medium capitalize ${
                          t.status === 'active'
                            ? 'text-emerald-700'
                            : t.status === 'trial'
                            ? 'text-amber-700'
                            : 'text-red-600'
                        }`}
                      >
                        {t.status}
                      </div>
                      <div className="font-mono text-[11px] tabular-nums text-slate-500">
                        {formatShortDate(t.expiresAt)} ({daysLeft >= 0 ? `${daysLeft}d left` : `${Math.abs(daysLeft)}d overdue`})
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {formatMmk(t.monthlyFeeMmk)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectTenant(t.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                        >
                          <Store className="h-3 w-3" />
                          <span>Open POS</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateTenantPlan(t.id, { renewDays: 30 })}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>+30d</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateTenantPlan(t.id, {
                              status: t.status === 'suspended' ? 'active' : 'suspended',
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                        >
                          <ShieldAlert className="h-3 w-3" />
                          <span>{t.status === 'suspended' ? 'Activate' : 'Suspend'}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create New Tenant Modal */}
      {showNewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">Provision New Shop Tenant</h3>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium text-slate-700">Shop Name</label>
                <input
                  required
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Golden Lotus Cafe"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Owner Name</label>
                  <input
                    required
                    type="text"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder="e.g. Zaw Min"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">City / Branch</label>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Owner Sign-In Email</label>
                <input
                  required
                  type="email"
                  value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  placeholder="owner@shop.mm"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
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
                      setOwnerPassword(gen);
                      setShowOwnerPass(true);
                      setCopiedPass(false);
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
                    type={showOwnerPass ? 'text' : 'password'}
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    placeholder="Password to share with store owner"
                    className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-20 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                    {ownerPassword && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(ownerPassword);
                          setCopiedPass(true);
                          setTimeout(() => setCopiedPass(false), 2000);
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100"
                      >
                        {copiedPass ? (
                          <Check className="h-3.5 w-3.5 text-emerald-700" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowOwnerPass((v) => !v)}
                      className="rounded p-1 text-slate-500 hover:bg-slate-100"
                    >
                      {showOwnerPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Industry Mode</label>
                  <select
                    value={businessMode}
                    onChange={(e) => setBusinessMode(e.target.value as BusinessMode)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="retail">Retail / Mini-Mart</option>
                    <option value="restaurant">Restaurant / Cafe</option>
                    <option value="fashion">Fashion / Boutique</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Rental Plan</label>
                  <select
                    value={planTier}
                    onChange={(e) => setPlanTier(e.target.value as PlanTier)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="starter">Starter (35,000 Ks)</option>
                    <option value="pro">Pro (75,000 Ks)</option>
                    <option value="enterprise">Enterprise (150,000 Ks)</option>
                  </select>
                </div>
              </div>

              {formError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {formError}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300"
                >
                  {saving ? 'Provisioning...' : 'Provision Tenant'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
