import React, { useState } from 'react';
import {
  decryptBackupText,
  ENCRYPTED_BACKUP_FORMAT,
  encryptBackupText,
  isEncryptedBackupEnvelope,
} from '../lib/backup-crypto';
import { Download, Plus, Trash2 } from 'lucide-react';
import type { BusinessMode, MedusaStatus, RestaurantTable, Tenant } from '../types/pos';
import { PLAN_CATALOG } from '../types/pos';
import type { CopyDict } from '../lib/i18n';

interface StoreSettingsViewProps {
  tenant: Tenant;
  appName: string;
  isApplicationOwner: boolean;
  isTenantOwner: boolean;
  authToken: string;
  onSaveAppName: (name: string) => Promise<void>;
  medusaStatus: MedusaStatus;
  tables: RestaurantTable[];
  copy: CopyDict;
  onSaveSettings: (
    tenantId: string,
    payload: {
      name: string;
      businessMode: BusinessMode;
      taxRatePercent: number;
      receiptFooter: string;
    }
  ) => Promise<void>;
  onAddTable: (payload: { tenantId: string; label: string; seats: number }) => Promise<void>;
  onDeleteTable: (tableId: string) => Promise<void>;
}

export const StoreSettingsView: React.FC<StoreSettingsViewProps> = ({
  tenant,
  appName,
  isApplicationOwner,
  isTenantOwner,
  authToken,
  onSaveAppName,
  medusaStatus,
  tables,
  copy,
  onSaveSettings,
  onAddTable,
  onDeleteTable,
}) => {
  const [appNameDraft, setAppNameDraft] = useState(appName);
  const [appNameBusy, setAppNameBusy] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [backupPassphraseConfirm, setBackupPassphraseConfirm] = useState('');
  const [name, setName] = useState(tenant.name);
  const [businessMode, setBusinessMode] = useState<BusinessMode>(tenant.businessMode);
  const [taxRatePercent, setTaxRatePercent] = useState(String(tenant.taxRatePercent));
  const [receiptFooter, setReceiptFooter] = useState(tenant.receiptFooter);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [newTableLabel, setNewTableLabel] = useState('');
  const [newTableSeats, setNewTableSeats] = useState('4');

  const plan = PLAN_CATALOG[tenant.planTier];

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    try {
      await onSaveSettings(tenant.id, {
        name,
        businessMode,
        taxRatePercent: Number(taxRatePercent) || 0,
        receiptFooter,
      });
      setSavedMsg('Store settings & industry mode updated.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {isApplicationOwner && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Application Owner Controls · App Branding &amp; Global Backup</h3>
            <p className="mt-1 text-xs text-slate-500">Platform-wide controls. Only the Application Owner can rename the application or export/restore the complete multi-tenant database.</p>
          </div>
          <form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => {
            e.preventDefault(); setAppNameBusy(true); setBackupMessage(null);
            try { await onSaveAppName(appNameDraft.trim()); setBackupMessage('Application name saved.'); }
            catch (err) { setBackupMessage(err instanceof Error ? err.message : 'Unable to save application name.'); }
            finally { setAppNameBusy(false); }
          }}>
            <label className="min-w-[220px] flex-1 text-xs font-medium text-slate-700">Application Name
              <input value={appNameDraft} maxLength={48} onChange={(e) => setAppNameDraft(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="My POS App" />
            </label>
            <button disabled={appNameBusy || !appNameDraft.trim()} className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
              {appNameBusy ? 'Saving...' : 'Save App Name'}
            </button>
          </form>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-slate-700">
              Backup Passphrase (minimum 12 characters)
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                value={backupPassphrase}
                onChange={(e) => setBackupPassphrase(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                placeholder="Enter backup passphrase"
              />
            </label>
            <label className="text-xs font-medium text-slate-700">
              Confirm Passphrase (for new backup)
              <input
                type="password"
                autoComplete="new-password"
                maxLength={256}
                value={backupPassphraseConfirm}
                onChange={(e) => setBackupPassphraseConfirm(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                placeholder="Confirm backup passphrase"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={backupBusy} onClick={async () => {
              if (backupPassphrase.length < 12 || backupPassphrase.length > 256) {
                setBackupMessage('Passphrase must contain 12–256 characters.');
                return;
              }
              if (backupPassphrase !== backupPassphraseConfirm) {
                setBackupMessage('Passphrase confirmation does not match.');
                return;
              }

              setBackupBusy(true);
              setBackupMessage(null);
              try {
                const res = await fetch('/api/backup', {
                  headers: { Authorization: `Bearer ${authToken}` },
                });
                if (!res.ok) {
                  const j = await res.json().catch(() => ({}));
                  throw new Error(j.error || 'Backup download failed.');
                }

                const backupText = await res.text();
                const backupData = JSON.parse(backupText);
                if (backupData?.format !== 'KALA_POS_BACKUP' || backupData?.version !== 1) {
                  throw new Error('Server returned an unsupported backup format.');
                }

                const encryptedText = await encryptBackupText(backupText, backupPassphrase);
                const blob = new Blob([encryptedText], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `akt-mm-pos-full-backup-${new Date().toISOString().slice(0, 10)}.enc.json`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.setTimeout(() => URL.revokeObjectURL(url), 1000);

                setBackupMessage('Encrypted full backup downloaded successfully. Keep your passphrase safe.');
              } catch (err) {
                setBackupMessage(err instanceof Error ? err.message : 'Encrypted backup failed.');
              } finally {
                setBackupBusy(false);
                setBackupPassphrase('');
                setBackupPassphraseConfirm('');
              }
            }} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-800 disabled:opacity-50">
              {backupBusy ? 'Working...' : 'Download Encrypted Full Backup'}
            </button>
            <label className="cursor-pointer rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900">
              Restore Backup (Encrypted or Legacy JSON)
              <input type="file" accept=".json,application/json" className="hidden" disabled={backupBusy} onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;

                setBackupBusy(true);
                setBackupMessage(null);
                try {
                  const fileText = await file.text();
                  let backupText = fileText;
                  let parsed = JSON.parse(fileText);

                  if (parsed?.format === ENCRYPTED_BACKUP_FORMAT) {
                    if (!isEncryptedBackupEnvelope(parsed)) {
                      throw new Error('Encrypted backup format is invalid or unsupported.');
                    }
                    if (backupPassphrase.length < 12) {
                      throw new Error('Enter the backup passphrase (minimum 12 characters) before restoring.');
                    }
                    backupText = await decryptBackupText(fileText, backupPassphrase);
                    parsed = JSON.parse(backupText);
                  } else {
                    if (!window.confirm(
                      'WARNING: This is an unencrypted legacy JSON backup. It may contain password hashes and staff records. Continue only if this file is trusted and stored securely.'
                    )) return;
                  }

                  if (parsed?.format !== 'KALA_POS_BACKUP' || parsed?.version !== 1) {
                    throw new Error('Unsupported or invalid full backup file.');
                  }

                  if (!window.confirm(
                    'Restore this backup? Current business data will be replaced. A safety backup will be created first.'
                  )) return;

                  const res = await fetch('/api/backup/restore', {
                    method: 'POST',
                    headers: {
                      Authorization: `Bearer ${authToken}`,
                      'Content-Type': 'application/json',
                    },
                    body: JSON.stringify(parsed),
                  });
                  const result = await res.json().catch(() => ({}));
                  if (!res.ok) throw new Error(result.error || 'Restore failed.');

                  setBackupMessage(`${result.message} Safety copy: ${result.safetyBackup}`);
                  window.setTimeout(() => window.location.reload(), 1200);
                } catch (err) {
                  setBackupMessage(err instanceof Error ? err.message : 'Restore failed.');
                } finally {
                  setBackupBusy(false);
                  setBackupPassphrase('');
                  setBackupPassphraseConfirm('');
                }
              }} />
            </label>
          </div>
          <button type="button" disabled={backupBusy} onClick={async () => {
            setBackupBusy(true);
            setBackupMessage(null);
            try {
              const res = await fetch('/api/backup/status', {
                headers: { Authorization: `Bearer ${authToken}` },
              });
              const status = await res.json();
              if (!res.ok) throw new Error(status.error || 'Unable to read backup status.');
              const latest = status.backups?.[0];
              setBackupMessage(
                `Automatic backup: every ${status.intervalHours} hours · Retention: ${status.retentionCount} copies · ${status.backups?.length || 0} local snapshots · Latest: ${latest ? new Date(latest.createdAt).toLocaleString() : 'Not created yet'}`
              );
            } catch (err) {
              setBackupMessage(err instanceof Error ? err.message : 'Unable to read backup status.');
            } finally {
              setBackupBusy(false);
            }
          }} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-800 disabled:opacity-50">
            Check Automatic Backup Status
          </button>
          {backupMessage && <p className="text-xs text-slate-600" role="status">{backupMessage}</p>}
          <p className="text-[11px] text-slate-500">
            Encrypted backups use AES-256-GCM and PBKDF2. The passphrase is never stored by the server.
            Keep it separately: a lost passphrase cannot be recovered. Legacy plain JSON backups remain
            restorable after an explicit warning. Automatic server snapshots remain local and do not
            protect against disk loss. Full backups contain staff records and password hashes.
          </p>
        </section>
      )}
      {isTenantOwner && (
        <section className="rounded-xl border border-blue-200 bg-white p-5 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">My Shop · Backup &amp; Recovery</h3>
            <p className="mt-1 text-xs text-slate-500">
              Export or restore only this shop's records. Other tenants, application branding, and subscription settings are excluded and cannot be changed here.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={backupBusy} onClick={async () => {
              setBackupBusy(true); setBackupMessage(null);
              try {
                const res = await fetch('/api/tenant-backup', { headers: { Authorization: `Bearer ${authToken}` } });
                if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Shop backup download failed.'); }
                const blob = await res.blob(); const url = URL.createObjectURL(blob);
                const a = document.createElement('a'); a.href = url;
                a.download = `kala-pos-${tenant.id}-backup-${new Date().toISOString().slice(0,10)}.json`;
                document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
                setBackupMessage('This shop backup downloaded successfully.');
              } catch (err) { setBackupMessage(err instanceof Error ? err.message : 'Shop backup failed.'); }
              finally { setBackupBusy(false); }
            }} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-800 disabled:opacity-50">
              {backupBusy ? 'Working...' : 'Download My Shop Backup'}
            </button>
            <label className="cursor-pointer rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900">
              Restore My Shop Backup
              <input type="file" accept=".json,application/json" className="hidden" disabled={backupBusy} onChange={async (e) => {
                const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
                if (!window.confirm(`Restore backup for ${tenant.name}? Only this shop's records will be replaced. Other shops and subscription settings will remain unchanged. A safety copy of this shop will be created first.`)) return;
                setBackupBusy(true); setBackupMessage(null);
                try {
                  const parsed = JSON.parse(await file.text());
                  const res = await fetch('/api/tenant-backup/restore', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify(parsed),
                  });
                  const result = await res.json().catch(() => ({}));
                  if (!res.ok) throw new Error(result.error || 'Shop restore failed.');
                  setBackupMessage(`${result.message} Safety copy: ${result.safetyBackup}`);
                  window.setTimeout(() => window.location.reload(), 1200);
                } catch (err) { setBackupMessage(err instanceof Error ? err.message : 'Shop restore failed.'); }
                finally { setBackupBusy(false); }
              }} />
            </label>
          </div>
          {backupMessage && <p className="text-xs text-slate-600" role="status">{backupMessage}</p>}
          <p className="text-[11px] text-slate-500">
            Backup includes this shop's products, sales, customers, stock ledger, shifts, expenses, tables, staff accounts and password hashes. Keep the file private. Restore requires the same existing shop ID and the currently signed-in active Store Owner account.
          </p>
        </section>
      )}

      <div>
        <h2 className="text-lg font-semibold text-slate-900">{copy.settingsTitle}</h2>
        <p className="text-xs text-slate-500">
          Tenant-only settings: customize this shop name and its receipt text. These changes do not rename the application or affect other tenants.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <form
          onSubmit={handleSave}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7"
        >
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Shop Name (Receipt Header)</label>
            <input
              required
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">
              Active POS Industry Mode (1 Core + Mode Toggle)
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  {
                    id: 'retail' as const,
                    flagKey: 'retailMode' as const,
                    title: 'Retail / Mini-Mart',
                    desc: 'Barcode scanner, expiry dates, rapid cash checkout',
                  },
                  {
                    id: 'restaurant' as const,
                    flagKey: 'restaurantMode' as const,
                    title: 'Restaurant / Cafe',
                    desc: 'Floor table map, item modifiers, Kitchen KOT queue',
                  },
                  {
                    id: 'fashion' as const,
                    flagKey: 'fashionMode' as const,
                    title: 'Fashion / Boutique',
                    desc: 'Size × Color matrix picker & 14-day exchange flow',
                  },
                ]
              ).map((m) => {
                const enabledByPlatform = tenant.featureFlags?.[m.flagKey] !== false;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={!enabledByPlatform}
                    onClick={() => setBusinessMode(m.id)}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      businessMode === m.id
                        ? 'border-blue-700 bg-blue-50 text-blue-950'
                        : enabledByPlatform
                        ? 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        : 'border-slate-100 bg-slate-50 text-slate-400 opacity-70 cursor-not-allowed'
                    }`}
                  >
                    <div className="text-xs font-semibold">{m.title}</div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      {enabledByPlatform ? m.desc : 'Disabled by Rental Admin'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Commercial Tax (%)</label>
              <input
                type="number"
                min={0}
                max={30}
                value={taxRatePercent}
                onChange={(e) => setTaxRatePercent(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Active Subscription Plan</label>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700">
                {plan.name} · Max {tenant.customMaxProducts || plan.maxProducts} products ·{' '}
                {tenant.customMaxStaff || plan.maxStaff} staff
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">80mm Receipt Footer (Your Shop)</label>
            <textarea
              rows={2}
              value={receiptFooter}
              onChange={(e) => setReceiptFooter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          {savedMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {savedMsg}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              {saving ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        </form>

        {/* Medusa Schema Mapping & Integration Checklist */}
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Medusa Architecture Mapping</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Server-side commerce adapter status and tenant resource IDs
            </p>
          </div>

          <div className="space-y-2 rounded-lg bg-slate-50 p-3.5 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Engine Mode</span>
              <span className="font-medium text-slate-900">{medusaStatus.backendUrlLabel}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Sales Channel ID</span>
              <span className="font-mono text-slate-900">{tenant.salesChannelId}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Stock Location ID</span>
              <span className="font-mono text-slate-900">{tenant.stockLocationId}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Tenant Scope Key</span>
              <span className="font-mono text-slate-900">{tenant.id}</span>
            </div>
          </div>

          <div className="border-t border-slate-200 pt-3">
            <div className="text-xs font-semibold text-slate-900">
              To connect your custom Medusa codebase:
            </div>
            <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
              <li>1. <span className="font-mono text-[11px] text-slate-800">medusa-config.ts</span> &amp; <span className="font-mono text-[11px] text-slate-800">package.json</span> (Medusa v1/v2 version check)</li>
              <li>2. Custom module models in <span className="font-mono text-[11px] text-slate-800">src/modules/</span> (tenant, shift, KOT fields)</li>
              <li>3. Custom Store/Admin routes in <span className="font-mono text-[11px] text-slate-800">src/api/</span></li>
              <li>4. Live Medusa URL &amp; token via server <span className="font-mono text-[11px] text-slate-800">.env</span> variables</li>
            </ul>
          </div>

          <div className="border-t border-slate-200 pt-3">
            <a
              href="/api/export-source"
              download="kala-pos-source.zip"
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download Project Source (.zip)</span>
            </a>
          </div>
        </div>
      </div>

      {tenant.businessMode === 'restaurant' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Floor Tables &amp; Seating Zones</h3>
            <p className="text-xs text-slate-500">
              Add dining tables or VIP rooms that appear in the Restaurant POS selector
            </p>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newTableLabel.trim()) return;
              await onAddTable({
                tenantId: tenant.id,
                label: newTableLabel.trim(),
                seats: Number(newTableSeats) || 4,
              });
              setNewTableLabel('');
            }}
            className="flex flex-wrap items-center gap-2 text-xs"
          >
            <input
              required
              type="text"
              value={newTableLabel}
              onChange={(e) => setNewTableLabel(e.target.value)}
              placeholder="e.g. Table 07 or VIP Room 1"
              className="w-56 rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
            />
            <input
              type="number"
              min={1}
              max={24}
              value={newTableSeats}
              onChange={(e) => setNewTableSeats(e.target.value)}
              className="w-24 rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Table</span>
            </button>
          </form>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6 text-xs">
            {tables.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
              >
                <div>
                  <div className="font-semibold text-slate-900">{t.label}</div>
                  <div className="text-[11px] text-slate-500">{t.seats} seats · {t.status}</div>
                </div>
                {t.status === 'available' && (
                  <button
                    type="button"
                    onClick={() => onDeleteTable(t.id)}
                    className="rounded p-1 text-slate-400 hover:text-red-600"
                    aria-label="Delete table"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
