import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AdminAuditLog,
  OperatorRole,
  PlatformConfig,
  StaffMember,
  StaffPermissions,
  Tenant,
  InventoryApprovalRequest,
  Product,
  Customer,
} from '../types/pos';
import { PLAN_CATALOG } from '../types/pos';
import { formatShortDate, formatTimeShort } from '../lib/format';
import { InventoryApprovalQueue } from './InventoryApprovalQueue';

interface AdminControlViewProps {
  operatorRole: OperatorRole;
  activeTenant: Tenant;
  staff: StaffMember[];
  auditLogs: AdminAuditLog[];
  platformConfig: PlatformConfig;
  approvalRequests: InventoryApprovalRequest[];
  products: Product[];
  customers: Customer[];
  currentUserId: string;
  canViewApprovals: boolean;
  canReviewApprovals: boolean;
  approvalsLoading: boolean;
  approvalsError: string | null;
  onRefreshApprovals: () => Promise<void>;
  onReviewApproval: (requestId: string, decision: 'approve' | 'reject', note: string, itemKey?: string) => Promise<void>;
  onAddStaff: (payload: {
    tenantId: string;
    name: string;
    email: string;
    role: Exclude<OperatorRole, 'super_admin'>;
    password: string;
  }) => Promise<void>;
  onAssignStaffSignInId: (staffId: string, phoneticPrefix: string) => Promise<string>;
  onUpdateStaff: (
    staffId: string,
    payload: {
      role?: Exclude<OperatorRole, 'super_admin'>;
      active?: boolean;
      password?: string;
      permissions?: Partial<StaffPermissions>;
    }
  ) => Promise<void>;
  onDeleteStaff: (staffId: string) => Promise<void>;
  onUpdatePlatform: (
    payload: Partial<PlatformConfig> & { superAdminPassword?: string }
  ) => Promise<void>;
  onResetDemo: () => Promise<void>;
}

const PERMISSION_LABELS: Array<{ key: keyof StaffPermissions; label: string }> = [
  { key: 'viewCostPrice', label: 'Cost & Margin' },
  { key: 'applyDiscount', label: 'Discounts' },
  { key: 'processRefund', label: 'Refunds' },
  { key: 'manageCatalog', label: 'Catalog Access' },
  { key: 'requestCatalogChanges', label: 'Maker: Submit Changes' },
  { key: 'approveCatalogChanges', label: 'Checker: Approve/Reject' },
  { key: 'closeShift', label: 'Close Shift' },
  { key: 'editSettings', label: 'Settings' },
];

function generateStrongPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*';
  const all = upper + lower + digits + symbols;
  const pick = (pool: string) => pool[Math.floor(Math.random() * pool.length)];
  const chars = [
    pick(upper),
    pick(lower),
    pick(digits),
    pick(symbols),
    ...Array.from({ length: 8 }, () => pick(all)),
  ];
  return chars.sort(() => Math.random() - 0.5).join('');
}

export const AdminControlView: React.FC<AdminControlViewProps> = ({
  operatorRole,
  activeTenant,
  staff,
  auditLogs,
  platformConfig,
  approvalRequests,
  products,
  customers,
  currentUserId,
  canViewApprovals,
  canReviewApprovals,
  approvalsLoading,
  approvalsError,
  onRefreshApprovals,
  onReviewApproval,
  onAddStaff,
  onAssignStaffSignInId,
  onUpdateStaff,
  onDeleteStaff,
  onUpdatePlatform,
  onResetDemo,
}) => {
  const [tab, setTab] = useState<'staff' | 'platform' | 'audit' | 'approvals'>(operatorRole === 'cashier' && canViewApprovals ? 'approvals' : 'staff');
  const [showAddStaff, setShowAddStaff] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<Exclude<OperatorRole, 'super_admin'>>('cashier');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [copiedNewPass, setCopiedNewPass] = useState(false);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [assigningStaffId, setAssigningStaffId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [staffDrafts, setStaffDrafts] = useState<Record<string, {
    role?: Exclude<OperatorRole, 'super_admin'>;
    active?: boolean;
    permissions?: Partial<StaffPermissions>;
  }>>({});

  // Reset password modal for existing staff
  const [passwordTarget, setPasswordTarget] = useState<StaffMember | null>(null);
  const [resetPassValue, setResetPassValue] = useState('');
  const [resetPassConfirm, setResetPassConfirm] = useState('');
  const [showResetPass, setShowResetPass] = useState(false);
  const [copiedResetPass, setCopiedResetPass] = useState(false);
  const [resetPassError, setResetPassError] = useState<string | null>(null);

  // Platform settings local state
  const [trialDays, setTrialDays] = useState(String(platformConfig.defaultTrialDays));
  const [superPassword, setSuperPassword] = useState('');
  const [showSuperPassword, setShowSuperPassword] = useState(false);
  const [platformSaved, setPlatformSaved] = useState<string | null>(null);
  const [platformError, setPlatformError] = useState<string | null>(null);
  const [platformEnforcePlanLimits, setPlatformEnforcePlanLimits] = useState(platformConfig.enforcePlanLimits);
  const [platformMaintenanceReadOnly, setPlatformMaintenanceReadOnly] = useState(platformConfig.maintenanceReadOnly);
  const [platformBusy, setPlatformBusy] = useState(false);

  const [auditSearch, setAuditSearch] = useState('');

  const isSuperAdmin = operatorRole === 'super_admin';
  const canManageStaff = isSuperAdmin || operatorRole === 'store_owner';
  const plan = activeTenant.assignedPlan || PLAN_CATALOG[activeTenant.planTier];

  const defaultPermissionsForRole = (role: Exclude<OperatorRole, 'super_admin'>): StaffPermissions => {
    if (role === 'store_owner') return {
      viewCostPrice: true, applyDiscount: true, processRefund: true, manageCatalog: true,
      requestCatalogChanges: false, approveCatalogChanges: true, closeShift: true, editSettings: true,
    };
    if (role === 'manager') return {
      viewCostPrice: true, applyDiscount: true, processRefund: true, manageCatalog: true,
      requestCatalogChanges: true, approveCatalogChanges: false, closeShift: true, editSettings: false,
    };
    return {
      viewCostPrice: false, applyDiscount: false, processRefund: false, manageCatalog: false,
      requestCatalogChanges: false, approveCatalogChanges: false, closeShift: true, editSettings: false,
    };
  };

  const stageStaffChange = (
    member: StaffMember,
    change: { role?: Exclude<OperatorRole, 'super_admin'>; active?: boolean; permissions?: Partial<StaffPermissions> },
  ) => {
    setStaffDrafts((previous) => {
      const existing = previous[member.id] || {};
      const nextRole = change.role ?? existing.role ?? member.role;
      const basePermissions = change.role !== undefined
        ? (change.role === member.role ? member.permissions : defaultPermissionsForRole(nextRole))
        : { ...member.permissions, ...(existing.permissions || {}) };
      const permissions = change.permissions
        ? { ...basePermissions, ...change.permissions }
        : (change.role !== undefined ? basePermissions : existing.permissions);
      const next = { ...existing, ...change, ...(permissions ? { permissions } : {}) };
      if (next.role === member.role) delete next.role;
      if (next.active === member.active) delete next.active;
      if (permissions && Object.keys(permissions).every((key) =>
        permissions[key as keyof StaffPermissions] === member.permissions[key as keyof StaffPermissions]
      )) delete next.permissions;
      if (Object.keys(next).length === 0) {
        const copy = { ...previous };
        delete copy[member.id];
        return copy;
      }
      return { ...previous, [member.id]: next };
    });
  };

  const saveStaffChanges = async (member: StaffMember) => {
    const draft = staffDrafts[member.id];
    if (!draft) return;
    const changeSummary = [
      draft.role ? `role: ${member.role} → ${draft.role}` : '',
      draft.active !== undefined ? `account: ${draft.active ? 'enable' : 'disable'}` : '',
      draft.permissions ? `permissions: ${Object.entries(draft.permissions).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value ? 'ON' : 'OFF'}`).join(', ')}` : '',
    ].filter(Boolean).join('; ');
    if (!window.confirm(`Save staff changes for ${member.name}? ${changeSummary}. These changes affect this staff member's access immediately.`)) return;
    setStaffError(null);
    setSaving(true);
    try {
      await onUpdateStaff(member.id, draft);
      setStaffDrafts((previous) => {
        const copy = { ...previous };
        delete copy[member.id];
        return copy;
      });
    } catch (err) {
      setStaffError(err instanceof Error ? err.message : 'Unable to save staff changes.');
    } finally {
      setSaving(false);
    }
  };

  const visibleLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (!isSuperAdmin && log.tenantId && log.tenantId !== activeTenant.id) return false;
      if (!q) return true;
      return (
        log.actorName.toLowerCase().includes(q) ||
        log.action.toLowerCase().includes(q) ||
        log.tenantName.toLowerCase().includes(q) ||
        log.detail.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditSearch, isSuperAdmin, activeTenant.id]);

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setStaffError(null);
    setSaving(true);
    try {
      await onAddStaff({
        tenantId: activeTenant.id,
        name: newName,
        email: newEmail,
        role: newRole,
        password: newPassword,
      });
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      setShowAddStaff(false);
    } catch (err) {
      setStaffError(err instanceof Error ? err.message : 'Unable to add staff member.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveStaffPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordTarget) return;
    setResetPassError(null);
    if (resetPassValue !== resetPassConfirm) {
      setResetPassError('Passwords do not match.');
      return;
    }
    setSaving(true);
    try {
      await onUpdateStaff(passwordTarget.id, { password: resetPassValue });
      setPasswordTarget(null);
      setResetPassValue('');
      setResetPassConfirm('');
    } catch (err) {
      setResetPassError(err instanceof Error ? err.message : 'Unable to update staff password.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Admin Access &amp; Staff Control</h2>
          <p className="text-xs text-slate-500">
            Role-based permissions and password credentials for {activeTenant.name} · Staff Quota{' '}
            <span className="font-mono tabular-nums">
              {staff.length}/{activeTenant.customMaxStaff || plan.maxStaff}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          {operatorRole !== 'cashier' && (
          <button
            type="button"
            onClick={() => setTab('staff')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              tab === 'staff' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Staff &amp; Permissions ({staff.length})
          </button>
          )}
          {canViewApprovals && (
            <button
              type="button"
              onClick={() => setTab('approvals')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${tab === 'approvals' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
            >
              Approval Queue ({approvalRequests.filter((request) => request.status === 'pending').length})
            </button>
          )}
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => setTab('platform')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                tab === 'platform' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Platform Controls
            </button>
          )}
          {operatorRole !== 'cashier' && (
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              tab === 'audit' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Audit Trail ({visibleLogs.length})
          </button>
          )}
        </div>
      </div>

      {tab === 'staff' && operatorRole !== 'cashier' && (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-xs text-slate-600">
              {canManageStaff
                ? 'Toggle individual POS permissions or assign strong scrypt-hashed staff passwords.'
                : 'Read-only view. Only Store Owner or Super Admin can edit staff permissions.'}
            </div>
            {canManageStaff && (
              <button
                type="button"
                onClick={() => {
                  setStaffError(null);
                  setShowAddStaff(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Staff Account</span>
              </button>
            )}
          </div>

          {staffError && !showAddStaff && (
            <div className="mx-4 mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {staffError}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Staff Member</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Password Auth</th>
                  <th className="px-4 py-3">Granular Permissions</th>
                  <th className="px-4 py-3">Account</th>
                  {canManageStaff && <th className="px-4 py-3 text-right">Remove</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staff.map((member) => {
                  const draft = staffDrafts[member.id] || {};
                  const displayedRole = draft.role ?? member.role;
                  const displayedActive = draft.active ?? member.active;
                  const displayedPermissions = { ...member.permissions, ...(draft.permissions || {}) };
                  const hasPendingChanges = Object.keys(draft).length > 0;
                  return (
                  <tr key={member.id} className={hasPendingChanges ? 'bg-amber-50/60' : 'hover:bg-slate-50/70'}>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{member.name}</div>
                      <div className="text-[11px] text-slate-500">{member.email}</div>
                      <div className="mt-1 flex items-center gap-2">
                        {member.signInId ? (
                          <span className="rounded bg-blue-50 px-2 py-0.5 font-mono text-[11px] font-semibold tracking-wide text-blue-800">{member.signInId}</span>
                        ) : (
                          <span className="text-[10px] text-amber-700">Sign-In ID not assigned</span>
                        )}
                        {canManageStaff && !member.signInId && member.active && (
                          <button
                            type="button"
                            disabled={assigningStaffId === member.id}
                            onClick={async () => {
                              const prefix = window.prompt(`Enter the 3-letter phonetic prefix for ${member.name} (A-Z):`)?.trim().toUpperCase() || '';
                              if (!/^[A-Z]{3}$/.test(prefix)) {
                                setStaffError('Assignment cancelled. Enter exactly 3 English letters.');
                                return;
                              }
                              setAssigningStaffId(member.id);
                              setStaffError(null);
                              try {
                                const assigned = await onAssignStaffSignInId(member.id, prefix);
                                if (assigned) setStaffError(`Sign-In ID assigned to ${member.name}: ${assigned}`);
                              } catch (error) {
                                setStaffError(error instanceof Error ? error.message : 'Unable to assign Sign-In ID.');
                              } finally {
                                setAssigningStaffId(null);
                              }
                            }}
                            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {assigningStaffId === member.id ? 'Assigning…' : 'Assign ID'}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        disabled={!canManageStaff}
                        value={displayedRole}
                        onChange={(e) => stageStaffChange(member, {
                          role: e.target.value as Exclude<OperatorRole, 'super_admin'>,
                        })}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 disabled:bg-slate-50"
                      >
                        <option value="store_owner">Store Owner</option>
                        <option value="manager">Manager</option>
                        <option value="cashier">Cashier</option>
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[11px] font-medium whitespace-nowrap ${
                            member.hasPassword ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {member.hasPassword ? 'Configured' : 'Password Needed'}
                        </span>
                        {canManageStaff && (
                          <button
                            type="button"
                            onClick={() => {
                              setPasswordTarget(member);
                              setResetPassValue('');
                              setResetPassConfirm('');
                              setResetPassError(null);
                              setShowResetPass(false);
                              setCopiedResetPass(false);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                          >
                            <KeyRound className="h-3 w-3" />
                            <span>{member.hasPassword ? 'Reset' : 'Set Password'}</span>
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {PERMISSION_LABELS.map((perm) => {
                          const enabled = displayedPermissions[perm.key];
                          return (
                            <button
                              key={perm.key}
                              type="button"
                              disabled={!canManageStaff}
                              onClick={() => stageStaffChange(member, {
                                permissions: { [perm.key]: !enabled },
                              })}
                              className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                enabled
                                  ? 'border-blue-200 bg-blue-50 text-blue-900'
                                  : 'border-slate-200 bg-white text-slate-400'
                              } disabled:cursor-not-allowed`}
                            >
                              {perm.label}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={!canManageStaff}
                        onClick={() => stageStaffChange(member, { active: !displayedActive })}
                        className={`text-xs font-semibold ${
                          displayedActive ? 'text-emerald-700' : 'text-red-600'
                        } disabled:cursor-not-allowed`}
                      >
                        {displayedActive ? 'Active' : 'Disabled'}
                      </button>
                    </td>
                    {canManageStaff && (
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {hasPendingChanges && (
                            <>
                              <button
                                type="button"
                                onClick={() => setStaffDrafts((previous) => {
                                  const copy = { ...previous };
                                  delete copy[member.id];
                                  return copy;
                                })}
                                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void saveStaffChanges(member)}
                                className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                              >
                                <Check className="h-3 w-3" />
                                Save Changes
                              </button>
                            </>
                          )}
                          {member.active && (
                            <button
                              type="button"
                              onClick={() => {
                                const confirmed = window.confirm(
                                  `Deactivate ${member.name}? They will lose login access, but their sales, approvals, and audit history will be retained. You can reactivate this account later.`
                                );
                                if (confirmed) void onDeleteStaff(member.id).catch((err) => {
                                  setStaffError(err instanceof Error ? err.message : 'Unable to deactivate staff member.');
                                });
                              }}
                              className="rounded-md p-1.5 text-slate-400 hover:bg-amber-50 hover:text-amber-700"
                              aria-label={`Deactivate ${member.name}`}
                              title="Deactivate account (history retained)"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'platform' && isSuperAdmin && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-blue-700" />
              <h3 className="text-sm font-semibold text-slate-900">Global SaaS Policy Controls</h3>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 text-xs">
              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Default Trial Days (New Tenants)
                </label>
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={trialDays}
                  onChange={(e) => setTrialDays(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Rotate Super Admin Password (Optional)
                </label>
                {platformConfig.superAdminEnvControlled ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                    Managed via <span className="font-mono font-semibold">SUPER_ADMIN_PASSWORD</span> env
                  </div>
                ) : (
                  <div className="relative">
                    <input
                      type={showSuperPassword ? 'text' : 'password'}
                      value={superPassword}
                      onChange={(e) => setSuperPassword(e.target.value)}
                      placeholder="Leave blank to keep current"
                      className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-9 text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSuperPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-700"
                    >
                      {showSuperPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2.5 border-t border-slate-100 pt-3 text-xs">
              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
                <div>
                  <div className="font-semibold text-slate-900">Enforce Plan Product &amp; Staff Quotas</div>
                  <div className="text-[11px] text-slate-500">
                    Block adding products or staff beyond Starter / Pro limits
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={platformEnforcePlanLimits}
                  onChange={(e) => setPlatformEnforcePlanLimits(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
                <div>
                  <div className="font-semibold text-slate-900">Global Maintenance Read-Only Lock</div>
                  <div className="text-[11px] text-slate-500">
                    Pause checkout and catalog writes across all tenant stores during maintenance
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={platformMaintenanceReadOnly}
                  onChange={(e) => setPlatformMaintenanceReadOnly(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-red-600"
                />
              </label>
            </div>

            {(platformEnforcePlanLimits !== platformConfig.enforcePlanLimits || platformMaintenanceReadOnly !== platformConfig.maintenanceReadOnly) && (
              <p className="text-[11px] font-semibold text-amber-700">Unsaved platform policy changes — click Save Platform Policy to apply.</p>
            )}

            {platformError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {platformError}
              </div>
            )}

            {platformSaved && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                {platformSaved}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={platformBusy}
                onClick={() => {
                  setPlatformEnforcePlanLimits(platformConfig.enforcePlanLimits);
                  setPlatformMaintenanceReadOnly(platformConfig.maintenanceReadOnly);
                  setTrialDays(String(platformConfig.defaultTrialDays));
                  setSuperPassword('');
                  setPlatformError(null);
                  setPlatformSaved(null);
                }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Discard Changes
              </button>
              <button
                type="button"
                disabled={platformBusy}
                onClick={async () => {
                  const changes = [
                    platformEnforcePlanLimits !== platformConfig.enforcePlanLimits ? `quota enforcement ${platformEnforcePlanLimits ? 'ON' : 'OFF'}` : '',
                    platformMaintenanceReadOnly !== platformConfig.maintenanceReadOnly ? `GLOBAL READ-ONLY LOCK ${platformMaintenanceReadOnly ? 'ENABLE' : 'DISABLE'}` : '',
                    `default trial length ${Number(trialDays) || 14} days`,
                    superPassword.trim() ? 'Super Admin password change' : '',
                  ].filter(Boolean).join('; ');
                  if (!window.confirm(`Apply these platform-wide changes? ${changes}. The maintenance lock can pause checkout and catalog writes for every tenant.`)) return;
                  setPlatformBusy(true);
                  setPlatformSaved(null);
                  setPlatformError(null);
                  try {
                    await onUpdatePlatform({
                      defaultTrialDays: Number(trialDays) || 14,
                      enforcePlanLimits: platformEnforcePlanLimits,
                      maintenanceReadOnly: platformMaintenanceReadOnly,
                      ...(superPassword.trim() ? { superAdminPassword: superPassword.trim() } : {}),
                    });
                    setSuperPassword('');
                    setPlatformSaved('Platform controls saved.');
                  } catch (err) {
                    setPlatformError(
                      err instanceof Error ? err.message : 'Unable to save platform policy.'
                    );
                  } finally {
                    setPlatformBusy(false);
                  }
                }}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {platformBusy ? 'Saving...' : 'Save Platform Policy'}
              </button>
            </div>
          </div>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
            <h3 className="text-sm font-semibold text-slate-900">Environment &amp; Demo Reset</h3>
            <p className="text-xs text-slate-500">
              Restore all tenants, starter products, orders, shifts, and staff accounts back to the clean factory seed while preserving your Super Admin password.
            </p>
            <button
              type="button"
              onClick={onResetDemo}
              className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Demo Database</span>
            </button>
          </div>
        </div>
      )}

      {tab === 'approvals' && canViewApprovals && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <InventoryApprovalQueue
            requests={approvalRequests}
            products={products}
            customers={customers}
            canReview={canReviewApprovals}
            currentUserId={currentUserId}
            loading={approvalsLoading}
            error={approvalsError}
            onRefresh={onRefreshApprovals}
            onReview={onReviewApproval}
          />
        </div>
      )}

      {tab === 'audit' && operatorRole !== 'cashier' && (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 p-4">
            <div className="relative max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Search actor, store, or action..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Operator</th>
                  <th className="px-4 py-3">Store / Scope</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-slate-500 whitespace-nowrap">
                      {formatShortDate(log.createdAt)} · {formatTimeShort(log.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{log.actorName}</div>
                      <div className="text-[11px] capitalize text-slate-500">
                        {log.actorRole.replace('_', ' ')}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{log.tenantName}</td>
                    <td className="px-4 py-3 font-semibold text-slate-900">{log.action}</td>
                    <td className="px-4 py-3 text-slate-600">{log.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add Staff Modal */}
      {showAddStaff && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">Add Staff to {activeTenant.name}</h3>
              <button
                type="button"
                onClick={() => setShowAddStaff(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateStaff} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium text-slate-700">Full Name</label>
                <input
                  required
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Wai Yan Lin"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Sign-In Email</label>
                <input
                  required
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="staff@shop.mm"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Role</label>
                <select
                  value={newRole}
                  onChange={(e) =>
                    setNewRole(e.target.value as Exclude<OperatorRole, 'super_admin'>)
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                >
                  <option value="cashier">Cashier</option>
                  <option value="manager">Manager</option>
                  <option value="store_owner">Store Owner</option>
                </select>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium text-slate-700">Initial Password (8+ chars)</label>
                  <button
                    type="button"
                    onClick={() => {
                      const generated = generateStrongPassword();
                      setNewPassword(generated);
                      setShowNewPassword(true);
                      setCopiedNewPass(false);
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
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Letters + numbers or symbol"
                    className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-20 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                    {newPassword && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(newPassword);
                          setCopiedNewPass(true);
                          setTimeout(() => setCopiedNewPass(false), 2000);
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100"
                      >
                        {copiedNewPass ? (
                          <Check className="h-3.5 w-3.5 text-emerald-700" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((v) => !v)}
                      className="rounded p-1 text-slate-500 hover:bg-slate-100"
                    >
                      {showNewPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              {staffError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {staffError}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddStaff(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300"
                >
                  {saving ? 'Adding...' : 'Create Staff'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Set / Reset Staff Password Modal */}
      {passwordTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Set Password · {passwordTarget.name}
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-500">{passwordTarget.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setPasswordTarget(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveStaffPassword} className="mt-4 space-y-3 text-xs">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium text-slate-700">New Password (8+ chars)</label>
                  <button
                    type="button"
                    onClick={() => {
                      const generated = generateStrongPassword();
                      setResetPassValue(generated);
                      setResetPassConfirm(generated);
                      setShowResetPass(true);
                      setCopiedResetPass(false);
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
                    type={showResetPass ? 'text' : 'password'}
                    value={resetPassValue}
                    onChange={(e) => setResetPassValue(e.target.value)}
                    placeholder="Enter strong password"
                    className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-20 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                    {resetPassValue && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(resetPassValue);
                          setCopiedResetPass(true);
                          setTimeout(() => setCopiedResetPass(false), 2000);
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100"
                      >
                        {copiedResetPass ? (
                          <Check className="h-3.5 w-3.5 text-emerald-700" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowResetPass((v) => !v)}
                      className="rounded p-1 text-slate-500 hover:bg-slate-100"
                    >
                      {showResetPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Confirm Password</label>
                <input
                  required
                  minLength={8}
                  type={showResetPass ? 'text' : 'password'}
                  value={resetPassConfirm}
                  onChange={(e) => setResetPassConfirm(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              {resetPassError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {resetPassError}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setPasswordTarget(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300"
                >
                  {saving ? 'Updating...' : 'Save Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
