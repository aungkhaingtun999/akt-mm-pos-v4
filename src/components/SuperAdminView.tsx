import React, { useMemo, useState } from 'react';
import { Check, Copy, Eye, EyeOff, Plus, RefreshCw, ShieldAlert, Sparkles, Store, X, Pencil, Trash2, Save } from 'lucide-react';
import type { BusinessMode, PlanDefinition, PlanTier, Tenant, TenantStatus } from '../types/pos';
import { PLAN_CATALOG } from '../types/pos';
import { daysUntil, formatMmk, formatShortDate } from '../lib/format';
import { describeTenantChanges, type TenantAdminUpdatePayload } from '../lib/tenant-confirmation';
import { TenantChangeConfirmDialog } from './TenantChangeConfirmDialog';

interface SuperAdminViewProps {
  tenants: Tenant[];
  plans: PlanDefinition[];
  onCreatePlan: (payload: PlanDefinition, reason: string, confirmationText: string) => Promise<void>;
  onUpdatePlan: (tier: string, payload: Partial<PlanDefinition>, reason: string, confirmationText: string) => Promise<void>;
  onDeactivatePlan: (tier: string, reason: string, confirmationText: string) => Promise<void>;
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
    payload: TenantAdminUpdatePayload,
    confirmationText: string,
    reason: string,
  ) => Promise<void>;
  onDeleteTenant: (tenantId: string, confirmationText: string, reason: string) => Promise<void>;
  onPreviewLegacySignInIds: (tenantId: string) => Promise<{ tenantId: string; tenantName: string; totalStaff: number; activeStaff: number; alreadyAssigned: number; eligibleForAssignment: number; inactiveSkipped: number }>;
  onMigrateLegacySignInIds: (tenantId: string, reason: string, confirmationText: string) => Promise<{ tenantId: string; assignedCount: number; assignments: Array<{ staffId: string; staffName: string; signInId: string }>; message?: string }>;
}

export const SuperAdminView: React.FC<SuperAdminViewProps> = ({
  tenants,
  plans,
  onCreatePlan,
  onUpdatePlan,
  onDeactivatePlan,
  activeTenantId,
  onSelectTenant,
  onCreateTenant,
  onUpdateTenantPlan,
  onDeleteTenant,
  onPreviewLegacySignInIds,
  onMigrateLegacySignInIds,
}) => {
  const [showNewModal, setShowNewModal] = useState(false);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [editingPlanTier, setEditingPlanTier] = useState<string | null>(null);
  const [planDraft, setPlanDraft] = useState<PlanDefinition>({ tier: '', name: '', targetAudience: '', monthlyFeeMmk: 35000, maxProducts: 50, maxStaff: 2, maxLocations: 1, offlineSync: false });
  const [planReason, setPlanReason] = useState('');
  const [planConfirmation, setPlanConfirmation] = useState('');
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [deactivatingPlanTier, setDeactivatingPlanTier] = useState<string | null>(null);
  const [deactivationReason, setDeactivationReason] = useState('');
  const [deactivationConfirmation, setDeactivationConfirmation] = useState('');
  const [deactivationBusy, setDeactivationBusy] = useState(false);
  const [deactivationError, setDeactivationError] = useState<string | null>(null);
  const [pendingTenantChanges, setPendingTenantChanges] = useState<Record<string, { kind: 'update'; payload: TenantAdminUpdatePayload } | { kind: 'delete' }>>({});
  const [editingTenant, setEditingTenant] = useState<Tenant | null>(null);
  const [confirmingTenant, setConfirmingTenant] = useState<{ tenantId: string; kind: 'update' | 'delete' } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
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
  const [migrationTenantId, setMigrationTenantId] = useState('');
  const [migrationPreview, setMigrationPreview] = useState<Awaited<ReturnType<typeof onPreviewLegacySignInIds>> | null>(null);
  const [migrationReason, setMigrationReason] = useState('');
  const [migrationConfirmation, setMigrationConfirmation] = useState('');
  const [migrationBusy, setMigrationBusy] = useState(false);
  const [migrationError, setMigrationError] = useState<string | null>(null);
  const [migrationResult, setMigrationResult] = useState<Awaited<ReturnType<typeof onMigrateLegacySignInIds>> | null>(null);
  const activePlans = plans.filter((plan) => plan.isActive !== false);
  const createPlanTier = activePlans.some((plan) => plan.tier === planTier) ? planTier : (activePlans[0]?.tier || '');

  const summary = useMemo(() => {
    const active = tenants.filter((t) => t.status === 'active');
    const trial = tenants.filter((t) => t.status === 'trial');
    const suspended = tenants.filter((t) => t.status === 'suspended');
    const mrr = active.reduce((sum, t) => sum + t.monthlyFeeMmk, 0);
    return { active: active.length, trial: trial.length, suspended: suspended.length, mrr };
  }, [tenants]);

  const stageTenantUpdate = (tenant: Tenant, changes: TenantAdminUpdatePayload) => {
    setPendingTenantChanges((previous) => {
      const existing = previous[tenant.id];
      if (existing?.kind === 'delete') return previous;
      const next: TenantAdminUpdatePayload = {
        ...(existing?.kind === 'update' ? existing.payload : {}),
        ...changes,
      };
      if (changes.status !== undefined) delete next.renewDays;
      if (changes.renewDays !== undefined) delete next.status;
      if (next.name === tenant.name) delete next.name;
      if (next.city === tenant.city) delete next.city;
      if (next.ownerName === tenant.ownerName) delete next.ownerName;
      if (next.ownerEmail === tenant.ownerEmail) delete next.ownerEmail;
      if (next.businessMode === tenant.businessMode) delete next.businessMode;
      if (next.planTier === tenant.planTier) delete next.planTier;
      if (next.status === tenant.status) delete next.status;
      if (next.monthlyFeeMmk === tenant.monthlyFeeMmk) delete next.monthlyFeeMmk;
      if (next.featureFlags) {
        const current = tenant.featureFlags || {
          retailMode: true, restaurantMode: true, fashionMode: true,
          receiptPrinting: true, staffRbac: true,
        };
        const flags = { ...next.featureFlags };
        for (const key of Object.keys(flags) as Array<keyof typeof flags>) {
          if (flags[key] === current[key]) delete flags[key];
        }
        if (Object.keys(flags).length) next.featureFlags = flags;
        else delete next.featureFlags;
      }
      if (Object.keys(next).length === 0) {
        const copy = { ...previous };
        delete copy[tenant.id];
        return copy;
      }
      return { ...previous, [tenant.id]: { kind: 'update', payload: next } };
    });
  };

  const stageTenantDelete = (tenantId: string) => {
    setPendingTenantChanges((previous) => ({ ...previous, [tenantId]: { kind: 'delete' } }));
  };

  const openTenantConfirmation = (tenantId: string, kind: 'update' | 'delete') => {
    setConfirmError(null);
    setConfirmingTenant({ tenantId, kind });
  };

  const handleConfirmTenantChange = async (confirmationText: string, reason: string) => {
    if (!confirmingTenant) return;
    const tenant = tenants.find((item) => item.id === confirmingTenant.tenantId);
    if (!tenant) {
      setConfirmError('Tenant is no longer available. Refresh the page and review again.');
      return;
    }
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      if (confirmingTenant.kind === 'delete') {
        await onDeleteTenant(tenant.id, confirmationText, reason);
      } else {
        const pending = pendingTenantChanges[tenant.id];
        if (!pending || pending.kind !== 'update') throw new Error('No pending tenant changes were found.');
        await onUpdateTenantPlan(tenant.id, pending.payload, confirmationText, reason);
      }
      setPendingTenantChanges((previous) => {
        const copy = { ...previous };
        delete copy[tenant.id];
        return copy;
      });
      setConfirmingTenant(null);
      setEditingTenant(null);
    } catch (error) {
      setConfirmError(error instanceof Error ? error.message : 'Unable to save tenant changes.');
    } finally {
      setConfirmBusy(false);
    }
  };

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
        planTier: createPlanTier,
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
            Provision shop accounts, manage monthly rentals, and enforce plan limits across the platform
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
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

      {/* Legacy Sign-In ID migration — preview is read-only; assignment requires typed confirmation. */}
      <section className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Legacy Tenant Sign-In ID Migration</h3>
          <p className="mt-1 text-xs text-slate-600">Preview active staff without IDs first. No account is changed until the explicit migration confirmation is submitted.</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <select aria-label="Legacy tenant to preview" value={migrationTenantId} onChange={(event) => {
            setMigrationTenantId(event.target.value); setMigrationPreview(null); setMigrationResult(null);
            setMigrationConfirmation(''); setMigrationReason(''); setMigrationError(null);
          }} className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
            <option value="">Select a tenant…</option>
            {tenants.map((tenant) => <option key={tenant.id} value={tenant.id}>{tenant.name} ({tenant.id})</option>)}
          </select>
          <button type="button" disabled={!migrationTenantId || migrationBusy} onClick={async () => {
            setMigrationBusy(true); setMigrationError(null); setMigrationResult(null);
            try { setMigrationPreview(await onPreviewLegacySignInIds(migrationTenantId)); setMigrationConfirmation(''); }
            catch (error) { setMigrationError(error instanceof Error ? error.message : 'Preview failed.'); }
            finally { setMigrationBusy(false); }
          }} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">
            {migrationBusy ? 'Working…' : 'Preview Only'}
          </button>
        </div>
        {migrationPreview && migrationPreview.tenantId === migrationTenantId && (
          <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
            <div className="text-xs font-semibold text-slate-800">{migrationPreview.tenantName} — Preview</div>
            <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
              <div>Total staff: <strong>{migrationPreview.totalStaff}</strong></div>
              <div>Active: <strong>{migrationPreview.activeStaff}</strong></div>
              <div>Already assigned: <strong>{migrationPreview.alreadyAssigned}</strong></div>
              <div>Eligible: <strong>{migrationPreview.eligibleForAssignment}</strong></div>
              <div>Inactive skipped: <strong>{migrationPreview.inactiveSkipped}</strong></div>
            </div>
            {migrationPreview.eligibleForAssignment > 0 ? (
              <div className="border-t border-slate-100 pt-3 space-y-2">
                <p className="text-xs text-amber-800">This will assign permanent Sign-In IDs to {migrationPreview.eligibleForAssignment} active staff accounts. Existing staff IDs, password hashes and transaction history must remain unchanged.</p>
                <label className="block text-xs font-medium text-slate-700">Reason (10–500 characters)
                  <textarea value={migrationReason} maxLength={500} onChange={(event) => setMigrationReason(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2" rows={2}/>
                </label>
                <label className="block text-xs font-medium text-slate-700">Type exactly: <strong>ASSIGN SIGN-IN IDS {migrationTenantId}</strong>
                  <input value={migrationConfirmation} onChange={(event) => setMigrationConfirmation(event.target.value)} autoComplete="off" className="mt-1 w-full rounded-lg border border-slate-300 p-2 font-mono"/>
                </label>
                <button type="button" disabled={migrationBusy || migrationReason.trim().length < 10 || migrationConfirmation !== `ASSIGN SIGN-IN IDS ${migrationTenantId}`} onClick={async () => {
                  setMigrationBusy(true); setMigrationError(null);
                  try {
                    const result = await onMigrateLegacySignInIds(migrationTenantId, migrationReason.trim(), migrationConfirmation);
                    setMigrationResult(result); setMigrationPreview(null); setMigrationConfirmation('');
                  } catch (error) { setMigrationError(error instanceof Error ? error.message : 'Migration failed.'); }
                  finally { setMigrationBusy(false); }
                }} className="rounded-lg bg-amber-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">
                  {migrationBusy ? 'Assigning…' : 'Confirm & Assign Sign-In IDs'}
                </button>
              </div>
            ) : <p className="text-xs text-emerald-700">No active unassigned staff found. No migration is required.</p>}
          </div>
        )}
        {migrationError && <p role="alert" className="rounded bg-red-50 p-2 text-xs text-red-700">{migrationError}</p>}
        {migrationResult && (
          <div className="rounded-lg border border-emerald-200 bg-white p-3 space-y-2">
            <p className="text-xs font-semibold text-emerald-800">Migration completed: {migrationResult.assignedCount} Sign-In IDs assigned.</p>
            {migrationResult.message && <p className="text-xs text-slate-600">{migrationResult.message}</p>}
            {migrationResult.assignments.map((item) => <div key={item.staffId} className="flex justify-between gap-3 text-xs"><span>{item.staffName}</span><strong className="font-mono">{item.signInId}</strong></div>)}
          </div>
        )}
      </section>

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
      <div className="flex items-center justify-between"><h3 className="text-sm font-semibold text-slate-900">Subscription Plans ({plans.length})</h3><button type="button" onClick={() => { setEditingPlanTier(null); setPlanDraft({ tier: '', name: '', targetAudience: '', monthlyFeeMmk: 35000, maxProducts: 50, maxStaff: 2, maxLocations: 1, offlineSync: false }); setPlanReason(''); setPlanConfirmation(''); setPlanError(null); setShowPlanModal(true); }} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white">+ Create Plan</button></div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {plans.map((p) => {
          const tier = p.tier;
          return (
            <div key={tier} className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-baseline gap-2"><h3 className="text-sm font-semibold text-slate-900">{p.name}</h3><span className="text-[10px] text-slate-400">{p.tier}</span></div>
                <div className="flex items-center gap-1">
                  <span className={p.isActive === false ? "rounded bg-slate-100 px-2 py-1 text-[10px] text-slate-500" : "rounded bg-emerald-50 px-2 py-1 text-[10px] text-emerald-700"}>{p.isActive === false ? "Deactivated" : "Active"}</span>
                  <button type="button" onClick={() => { setEditingPlanTier(p.tier); setPlanDraft({ ...p }); setPlanReason(""); setPlanConfirmation(""); setPlanError(null); setShowPlanModal(true); }} className="rounded border px-2 py-1 text-[11px] font-medium text-slate-700">Edit</button>
                  {p.isActive !== false && <button type="button" onClick={() => { setDeactivatingPlanTier(p.tier); setDeactivationReason(""); setDeactivationConfirmation(""); setDeactivationError(null); }} className="rounded border border-red-200 px-2 py-1 text-[11px] font-medium text-red-700">Deactivate</button>}
                </div>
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
                const pending = pendingTenantChanges[t.id];
                const pendingPayload = pending?.kind === 'update' ? pending.payload : null;
                return (
                  <tr key={t.id} className={pending ? 'bg-amber-50/70' : 'hover:bg-slate-50/70'}>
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
                        value={pendingPayload?.planTier || t.planTier}
                        disabled={pending?.kind === 'delete'}
                        onChange={(e) => stageTenantUpdate(t, { planTier: e.target.value as PlanTier })}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none disabled:opacity-50"
                      >
                        {plans.filter((plan) => plan.isActive !== false || plan.tier === t.planTier).map((plan) => <option key={plan.tier} value={plan.tier}>{plan.name}{plan.isActive === false ? ' (Deactivated — existing tenant)' : ''}</option>)}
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
                        {pendingPayload?.status && pendingPayload.status !== t.status ? ` → ${pendingPayload.status}` : ''}
                      </div>
                      {pending && <div className="mt-1 text-[10px] font-semibold text-amber-800">Unsaved changes</div>}
                      <div className="font-mono text-[11px] tabular-nums text-slate-500">
                        {formatShortDate(t.expiresAt)} ({daysLeft >= 0 ? `${daysLeft}d left` : `${Math.abs(daysLeft)}d overdue`})
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {formatMmk(t.monthlyFeeMmk)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex min-w-[210px] flex-wrap items-center justify-end gap-1.5">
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
                          disabled={pending?.kind === 'delete'}
                          onClick={() => stageTenantUpdate(t, { renewDays: 30 })}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap disabled:opacity-50"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>+30d</span>
                        </button>
                        <button
                          type="button"
                          disabled={pending?.kind === 'delete'}
                          onClick={() => stageTenantUpdate(t, { status: t.status === 'suspended' ? 'active' : 'suspended' })}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap disabled:opacity-50"
                        >
                          <ShieldAlert className="h-3 w-3" />
                          <span>{t.status === 'suspended' ? 'Activate' : 'Suspend'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={pending?.kind === 'delete'}
                          onClick={() => setEditingTenant({
                            ...t,
                            ...(pendingPayload ? {
                              name: pendingPayload.name ?? t.name,
                              city: pendingPayload.city ?? t.city,
                              ownerName: pendingPayload.ownerName ?? t.ownerName,
                              ownerEmail: pendingPayload.ownerEmail ?? t.ownerEmail,
                              businessMode: pendingPayload.businessMode ?? t.businessMode,
                              planTier: pendingPayload.planTier ?? t.planTier,
                              status: pendingPayload.status ?? t.status,
                              monthlyFeeMmk: pendingPayload.monthlyFeeMmk ?? (pendingPayload.planTier ? (plans.find((p) => p.tier === pendingPayload.planTier)?.monthlyFeeMmk ?? t.monthlyFeeMmk) : t.monthlyFeeMmk),
                              expiresAt: pendingPayload.expiresAt ?? t.expiresAt,
                              customMaxProducts: pendingPayload.customMaxProducts === null ? undefined : pendingPayload.customMaxProducts ?? t.customMaxProducts,
                              customMaxStaff: pendingPayload.customMaxStaff === null ? undefined : pendingPayload.customMaxStaff ?? t.customMaxStaff,
                              featureFlags: pendingPayload.featureFlags ? {
                                ...(t.featureFlags || {
                                  retailMode: true, restaurantMode: true, fashionMode: true,
                                  receiptPrinting: true, staffRbac: true,
                                }),
                                ...pendingPayload.featureFlags,
                              } : t.featureFlags,
                            } : {}),
                          })}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap disabled:opacity-50"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>Edit</span>
                        </button>
                        {pending && (
                          <>
                            <button
                              type="button"
                              onClick={() => openTenantConfirmation(t.id, pending.kind)}
                              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold text-white whitespace-nowrap ${pending.kind === 'delete' ? 'bg-red-700 hover:bg-red-800' : 'bg-blue-700 hover:bg-blue-800'}`}
                            >
                              <Save className="h-3 w-3" />
                              <span>{pending.kind === 'delete' ? 'Review Delete' : 'Save Changes'}</span>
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
                        {!pending && (
                          <button
                            type="button"
                            onClick={() => stageTenantDelete(t.id)}
                            disabled={tenants.length <= 1}
                            className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100 whitespace-nowrap disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Delete</span>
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
      </div>

      {editingTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Edit Tenant · {editingTenant.name}</h3>
                <p className="text-xs text-slate-500">Changes are staged first and are not saved yet.</p>
              </div>
              <button type="button" onClick={() => setEditingTenant(null)} className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <form className="mt-4 space-y-3 text-xs" onSubmit={(event) => {
              event.preventDefault();
              const original = tenants.find((item) => item.id === editingTenant.id);
              if (!original) return;
              stageTenantUpdate(original, {
                name: editingTenant.name.trim(),
                city: editingTenant.city.trim(),
                ownerName: editingTenant.ownerName.trim(),
                ownerEmail: editingTenant.ownerEmail.trim(),
                businessMode: editingTenant.businessMode,
              });
              setEditingTenant(null);
            }}>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Shop Name</label>
                <input required value={editingTenant.name} onChange={(event) => setEditingTenant({ ...editingTenant, name: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Owner Name</label>
                  <input required value={editingTenant.ownerName} onChange={(event) => setEditingTenant({ ...editingTenant, ownerName: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">City / Branch</label>
                  <input required value={editingTenant.city} onChange={(event) => setEditingTenant({ ...editingTenant, city: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Owner Email</label>
                <input required type="email" value={editingTenant.ownerEmail} onChange={(event) => setEditingTenant({ ...editingTenant, ownerEmail: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Industry Mode</label>
                <select value={editingTenant.businessMode} onChange={(event) => setEditingTenant({ ...editingTenant, businessMode: event.target.value as BusinessMode })} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <option value="retail">Retail / Mini-Mart</option>
                  <option value="restaurant">Restaurant / Cafe</option>
                  <option value="fashion">Fashion / Boutique</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button type="button" onClick={() => setEditingTenant(null)} className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700">Cancel</button>
                <button type="submit" className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white">Stage Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {confirmingTenant && (() => {
        const tenant = tenants.find((item) => item.id === confirmingTenant.tenantId);
        if (!tenant) return null;
        const pending = pendingTenantChanges[tenant.id];
        const action = confirmingTenant.kind === 'delete' ? 'DELETE' as const : 'SAVE' as const;
        const summary = confirmingTenant.kind === 'delete'
          ? ['Permanently remove this shop and its tenant-linked records.']
          : pending?.kind === 'update' ? describeTenantChanges(tenant, pending.payload, plans) : [];
        return (
          <TenantChangeConfirmDialog
            key={`${tenant.id}-${confirmingTenant.kind}`}
            open
            tenantName={tenant.name}
            action={action}
            summary={summary}
            busy={confirmBusy}
            error={confirmError}
            onCancel={() => { if (!confirmBusy) setConfirmingTenant(null); }}
            onConfirm={handleConfirmTenantChange}
          />
        );
      })()}


      {showPlanModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form className="w-full max-w-xl space-y-3 rounded-xl bg-white p-5 shadow-xl" onSubmit={async (event) => {
            event.preventDefault(); setPlanBusy(true); setPlanError(null);
            const reason = planReason.trim();
            try {
              if (editingPlanTier) await onUpdatePlan(editingPlanTier, planDraft, reason, planConfirmation.trim());
              else await onCreatePlan(planDraft, reason, planConfirmation.trim());
              setShowPlanModal(false);
            } catch (error) { setPlanError(error instanceof Error ? error.message : 'Unable to create plan.'); }
            finally { setPlanBusy(false); }
          }}>
            <div className="flex items-center justify-between"><h3 className="font-semibold">{editingPlanTier ? 'Edit Subscription Plan' : 'Create Subscription Plan'}</h3><button type="button" onClick={() => setShowPlanModal(false)}><X className="h-4 w-4"/></button></div>
            <div className="grid grid-cols-2 gap-3">
              <label>Plan Code<input required pattern="[a-z0-9][a-z0-9_-]{1,39}" value={planDraft.tier} disabled={Boolean(editingPlanTier)} onChange={e=>setPlanDraft({...planDraft,tier:e.target.value.toLowerCase()})} placeholder="business_plus" className="mt-1 w-full rounded border p-2"/></label>
              <label>Plan Name<input required maxLength={60} value={planDraft.name} onChange={e=>setPlanDraft({...planDraft,name:e.target.value})} className="mt-1 w-full rounded border p-2"/></label>
              <label>Monthly Fee (MMK)<input required type="number" min="1" step="1" value={planDraft.monthlyFeeMmk} onChange={e=>setPlanDraft({...planDraft,monthlyFeeMmk:Number(e.target.value)})} className="mt-1 w-full rounded border p-2"/></label>
              <label>Max Products<input required type="number" min="1" step="1" value={planDraft.maxProducts} onChange={e=>setPlanDraft({...planDraft,maxProducts:Number(e.target.value)})} className="mt-1 w-full rounded border p-2"/></label>
              <label>Max Staff<input required type="number" min="1" step="1" value={planDraft.maxStaff} onChange={e=>setPlanDraft({...planDraft,maxStaff:Number(e.target.value)})} className="mt-1 w-full rounded border p-2"/></label>
              <label>Max Branches<input required type="number" min="1" step="1" value={planDraft.maxLocations} onChange={e=>setPlanDraft({...planDraft,maxLocations:Number(e.target.value)})} className="mt-1 w-full rounded border p-2"/></label>
            </div>
            <label className="block">Target Audience<input value={planDraft.targetAudience} onChange={e=>setPlanDraft({...planDraft,targetAudience:e.target.value})} className="mt-1 w-full rounded border p-2"/></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={planDraft.offlineSync} onChange={e=>setPlanDraft({...planDraft,offlineSync:e.target.checked})}/> Offline Sync included</label>
            <label className="block">Reason (10–500 characters)<textarea required minLength={10} maxLength={500} value={planReason} onChange={e=>setPlanReason(e.target.value)} className="mt-1 w-full rounded border p-2"/></label>
            <label className="block text-xs">Type exactly: <strong>{editingPlanTier ? `SAVE PLAN ${editingPlanTier.toUpperCase()}` : `CREATE PLAN ${planDraft.tier.toUpperCase()}`}</strong><input required value={planConfirmation} onChange={e=>setPlanConfirmation(e.target.value)} className="mt-1 w-full rounded border p-2" autoComplete="off"/></label>
            {planError && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{planError}</p>}
            <div className="flex justify-end gap-2"><button type="button" onClick={()=>setShowPlanModal(false)} className="rounded border px-3 py-2">Cancel</button><button disabled={planBusy || !planDraft.tier || planReason.trim().length<10 || planConfirmation.trim() !== (editingPlanTier ? `SAVE PLAN ${editingPlanTier.toUpperCase()}` : `CREATE PLAN ${planDraft.tier.toUpperCase()}`)} className="rounded bg-blue-700 px-3 py-2 font-semibold text-white disabled:opacity-50">{planBusy?'Saving…':editingPlanTier?'Save Plan':'Create Plan'}</button></div>
          </form>
        </div>
      )}

      {deactivatingPlanTier && (() => {
        const plan = plans.find((item) => item.tier === deactivatingPlanTier);
        if (!plan) return null;
        const expected = `DEACTIVATE PLAN ${deactivatingPlanTier.toUpperCase()}`;
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
            <form className="w-full max-w-lg space-y-3 rounded-xl bg-white p-5 shadow-xl" onSubmit={async (event) => {
              event.preventDefault(); setDeactivationBusy(true); setDeactivationError(null);
              try {
                await onDeactivatePlan(deactivatingPlanTier, deactivationReason.trim(), deactivationConfirmation.trim());
                setDeactivatingPlanTier(null);
              } catch (error) { setDeactivationError(error instanceof Error ? error.message : 'Unable to deactivate plan.'); }
              finally { setDeactivationBusy(false); }
            }}>
              <h3 className="font-semibold text-red-700">Deactivate {plan.name}?</h3>
              <p className="text-sm text-slate-600">New tenants cannot select this plan. Existing tenants keep their current plan and limits. No tenant, invoice, or sales data is deleted.</p>
              <label className="block text-sm">Reason (10–500 characters)<textarea required minLength={10} maxLength={500} value={deactivationReason} onChange={(e) => setDeactivationReason(e.target.value)} className="mt-1 w-full rounded border p-2"/></label>
              <label className="block text-sm">Type exactly: <strong>{expected}</strong><input required value={deactivationConfirmation} onChange={(e) => setDeactivationConfirmation(e.target.value)} className="mt-1 w-full rounded border p-2" autoComplete="off"/></label>
              {deactivationError && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{deactivationError}</p>}
              <div className="flex justify-end gap-2"><button type="button" onClick={() => setDeactivatingPlanTier(null)} disabled={deactivationBusy} className="rounded border px-3 py-2">Cancel</button><button type="submit" disabled={deactivationBusy || deactivationReason.trim().length < 10 || deactivationConfirmation.trim() !== expected} className="rounded bg-red-700 px-3 py-2 font-semibold text-white disabled:opacity-50">{deactivationBusy ? 'Deactivating…' : 'Confirm Deactivation'}</button></div>
            </form>
          </div>
        );
      })()}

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
                    value={createPlanTier}
                    onChange={(e) => setPlanTier(e.target.value as PlanTier)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    {activePlans.map((plan) => <option key={plan.tier} value={plan.tier}>{plan.name} ({formatMmk(plan.monthlyFeeMmk)})</option>)}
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
